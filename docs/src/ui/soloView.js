/**
 * タブ1: 一人麻雀（牌効率実戦トレーニング）ビュー＆ゲームロジック
 */

import {
  createShuffledWall,
  emptyCounts,
  getDoraFromIndicator,
  handToJapaneseString,
  parseHandString,
  tileToShortLabel,
  tilesToCounts,
} from '../engine/tiles.js';
import { analyzeHand14 } from '../engine/efficiency.js';
import { evaluateWinningHand } from '../engine/scoring.js';
import { generateOnePointAdvice, generateRoundSummaryAdvice } from '../coach/coach.js';
import { renderTileButtonHtml, renderTileSvg } from './tileSvg.js';

const MAX_TURNS = 18;

const SHANTEN_TEXT = (sh) => {
  if (sh === -1) return '和了';
  if (sh === 0) return 'テンパイ';
  if (sh === 1) return '1シャンテン';
  return `${sh}シャンテン`;
};

const GRADE_SYMBOL = {
  best: '◎',
  good: '○',
  ok: '△',
  miss: '✕',
  back: '戻',
};

export class SoloTrainer {
  constructor(containerEl, onCoachContextUpdate) {
    this.container = containerEl;
    this.onCoachContextUpdate = onCoachContextUpdate;

    this.guideMode = true; // ガイドON（受け入れ枚数バッジ＋5ブロック視覚分解表示）
    this.confirmTapMode = typeof window !== 'undefined' && window.innerWidth <= 900;
    this.selectedIndex = null;
    this.useRedFives = true;
    this.isDealer = true;
    this.isCustomMode = false;
    this.dealPreset = 'random'; // 'random' | 'iishanten' | 'sixblock'

    this.startNewRound();
  }

  /**
   * 特訓プリセットに応じた配牌14枚＋残り山を生成
   */
  dealPresetHand() {
    if (this.dealPreset === 'random') {
      const wall = createShuffledWall(this.useRedFives);
      const doraIndicator = wall.pop();
      const hand = wall.splice(0, 14);
      return { wall, doraIndicator, hand };
    }

    // 目的の条件（1シャンテン、または6ブロック過多）に合う手牌を高速探索
    let fallback = null;
    for (let attempt = 0; attempt < 250; attempt++) {
      const wall = createShuffledWall(this.useRedFives);
      const doraIndicator = wall.pop();
      const hand = wall.splice(0, 14);
      const counts = tilesToCounts(hand);
      const ana = analyzeHand14(counts, { computeLookahead: false });

      if (this.dealPreset === 'iishanten') {
        if (ana.minShantenAfterDiscard === 1) {
          return { wall, doraIndicator, hand };
        }
        if (!fallback || ana.minShantenAfterDiscard < fallback.sh) {
          fallback = { wall, doraIndicator, hand, sh: ana.minShantenAfterDiscard };
        }
      } else if (this.dealPreset === 'sixblock') {
        if (ana.currentBlocks.blockCount >= 6 && ana.minShantenAfterDiscard <= 2) {
          return { wall, doraIndicator, hand };
        }
        if (!fallback || ana.currentBlocks.blockCount > fallback.blk) {
          fallback = { wall, doraIndicator, hand, blk: ana.currentBlocks.blockCount };
        }
      }
    }
    return { wall: fallback.wall, doraIndicator: fallback.doraIndicator, hand: fallback.hand };
  }

  startNewRound() {
    this.isCustomMode = false;
    const dealt = this.dealPresetHand();
    this.wall = dealt.wall;
    this.doraIndicator = dealt.doraIndicator;
    this.doraId = getDoraFromIndicator(this.doraIndicator.id);

    // 配牌13枚＋第1ツモ1枚＝14枚
    const firstDraw = dealt.hand.pop();
    const initial13 = dealt.hand;
    initial13.sort((a, b) => a.id - b.id || (b.isRed ? 1 : 0) - (a.isRed ? 1 : 0));
    this.hand = [...initial13, firstDraw];
    this.tsumoUid = firstDraw.uid;

    this.discards = []; // { tile, turn, handSnapshot, analysisSnapshot, chosenCandidate }
    this.turn = 1;
    this.isRiichi = false;
    this.riichiArmed = false;
    this.riichiTurn = null;
    this.selectedIndex = null;
    this.status = 'playing'; // 'playing' | 'won' | 'exhausted'
    this.winEval = null;
    this.lastFeedback = null;
    this.reviewIndex = null; // 過去の打牌を振り返り中のインデックス

    this.recomputeAnalysis();
    this.render();
    this.pushCoachContext(null, false, false);
  }

  loadCustomHand(handStr, doraStr) {
    const parsed = parseHandString(handStr);
    if (parsed.tiles.length !== 14) {
      throw new Error(`手牌はちょうど14枚で入力してください（現在 ${parsed.tiles.length}枚）`);
    }
    for (let id = 0; id < 34; id++) {
      if (parsed.counts[id] > 4) {
        throw new Error(`同じ牌（${tileToShortLabel(id)}）は4枚までしか入れられません（現在 ${parsed.counts[id]}枚）`);
      }
    }
    const doraParsed = parseHandString(doraStr || '4m');
    if (doraParsed.tiles.length < 1) {
      throw new Error('ドラ表示牌を1枚指定してください（例: 4m）');
    }
    const doraIndId = doraParsed.tiles[0].id;
    if (parsed.counts[doraIndId] >= 4) {
      throw new Error(`手牌に4枚ある牌（${tileToShortLabel(doraIndId)}）はドラ表示牌に指定できません`);
    }

    this.isCustomMode = true;
    this.doraIndicator = { id: doraIndId, isRed: false, uid: -1 };
    this.doraId = getDoraFromIndicator(this.doraIndicator.id);
    this.hand = parsed.tiles.map((t, i) => ({ ...t, uid: 1000 + i }));
    this.tsumoUid = this.hand[this.hand.length - 1].uid;

    // 残りの山を作る（自由手牌から続けてツモ切りもできる！）
    const usedCounts = tilesToCounts(this.hand);
    usedCounts[this.doraIndicator.id]++;
    const fullWall = createShuffledWall(this.useRedFives);
    this.wall = [];
    const seen = emptyCounts();
    for (const tile of fullWall) {
      if (seen[tile.id] < usedCounts[tile.id]) {
        seen[tile.id]++;
      } else {
        this.wall.push(tile);
      }
    }

    this.discards = [];
    this.turn = 5;
    this.isRiichi = false;
    this.riichiArmed = false;
    this.riichiTurn = null;
    this.selectedIndex = null;
    this.status = 'playing';
    this.winEval = null;
    this.lastFeedback = {
      type: 'info',
      text: '自由手牌を読み込みました！牌をクリックして打牌するか、右のAIコーチに質問できます。',
    };
    this.reviewIndex = null;

    this.recomputeAnalysis();
    this.render();
    this.pushCoachContext(null, false, false);
  }

  getExternalVisibleCounts() {
    const ext = emptyCounts();
    ext[this.doraIndicator.id]++;
    for (const d of this.discards) {
      ext[d.tile.id]++;
    }
    return ext;
  }

  recomputeAnalysis() {
    const counts = tilesToCounts(this.hand);
    const redFiveIdsInHand = this.hand.filter((t) => t.isRed).map((t) => t.id);
    this.analysis = analyzeHand14(counts, {
      externalVisible: this.getExternalVisibleCounts(),
      doraIds: [this.doraId],
      redFiveIdsInHand,
      seatWind: this.isDealer ? 27 : 28,
      roundWind: 27,
      computeLookahead: true,
    });
  }

  pushCoachContext(chosenDiscardId = null, announce = false, openDrawer = false, autoAsk = null) {
    const reviewItem = this.reviewIndex !== null ? this.discards[this.reviewIndex] : null;
    const lastDisc = this.discards.length > 0 ? this.discards[this.discards.length - 1] : null;
    const exhaustedUseLast = !reviewItem && this.status === 'exhausted' && lastDisc;
    const analysis = reviewItem ? reviewItem.analysisSnapshot : exhaustedUseLast ? lastDisc.analysisSnapshot : this.analysis;
    const handTiles = reviewItem ? reviewItem.handSnapshot : exhaustedUseLast ? lastDisc.handSnapshot : this.hand;
    const chosen = reviewItem ? reviewItem.tile.id : chosenDiscardId;
    const turn = reviewItem ? reviewItem.turn : this.turn;
    const label = reviewItem
      ? `一人麻雀（${reviewItem.turn}巡目の振り返り：${tileToShortLabel(reviewItem.tile.id)}切り）`
      : this.status === 'won'
      ? `一人麻雀（${this.turn}巡目・ツモアガリ）`
      : this.status === 'exhausted'
      ? `一人麻雀（18巡終了・振り返り）`
      : `一人麻雀（${this.turn}巡目・${SHANTEN_TEXT(analysis.currentShanten)}）`;

    const lastDiscardPayload = lastDisc
      ? {
          turn: lastDisc.turn,
          tileId: lastDisc.tile.id,
          isRed: Boolean(lastDisc.tile.isRed),
          wasRiichiBefore: Boolean(lastDisc.wasRiichiBefore),
          wastedRedFive: Boolean(lastDisc.wastedRedFive),
          analysis: lastDisc.analysisSnapshot,
          context: {
            handTiles: lastDisc.handSnapshot,
            doraIndicator: this.doraIndicator.id,
            turn: lastDisc.turn,
            isRiichi: Boolean(lastDisc.wasRiichiBefore),
            seatWind: this.isDealer ? 27 : 28,
            roundWind: 27,
          },
        }
      : null;

    const tsumoTile = handTiles.find((t) => t.uid === (reviewItem ? reviewItem.tsumoUidSnapshot : this.tsumoUid));
    this.onCoachContextUpdate({
      source: 'solo',
      label,
      analysis,
      chosenDiscardId: chosen,
      context: {
        handTiles,
        doraIndicator: this.doraIndicator.id,
        turn,
        isRiichi: reviewItem ? reviewItem.wasRiichiBefore : this.isRiichi,
        tsumoTileId: tsumoTile ? tsumoTile.id : null,
        seatWind: this.isDealer ? 27 : 28,
        roundWind: 27,
        lastDiscard: lastDiscardPayload,
      },
      announce,
      openDrawer,
      autoAsk,
    });
  }

  /**
   * 1手戻す（Undo）：直前に切った牌の局面に完全復元（練習時の誤タップ・別ルート検証用）
   */
  undoLastDiscard() {
    if (this.discards.length === 0) return;
    const prev = this.discards.pop();
    // 次のツモがすでに引かれていたら山に戻す（アガリ直後のUndoも含む）
    if ((this.status === 'playing' || this.status === 'won') && this.hand.length === 14) {
      const drawnIdx = this.hand.findIndex((t) => t.uid === this.tsumoUid);
      if (drawnIdx >= 0) {
        this.wall.unshift(this.hand[drawnIdx]);
      }
    }
    this.hand = prev.handSnapshot.map((t) => ({ ...t }));
    this.tsumoUid = prev.tsumoUidSnapshot;
    this.turn = prev.turn;
    this.isRiichi = prev.wasRiichiBefore;
    this.riichiArmed = false;
    if (!this.isRiichi) this.riichiTurn = null;
    this.status = 'playing';
    this.winEval = null;
    this.reviewIndex = null;
    this.selectedIndex = null;
    this.lastFeedback = {
      type: 'info',
      text: `${this.turn}巡目の打牌前に戻しました。別の牌を試してみましょう。`,
    };
    this.recomputeAnalysis();
    this.render();
    this.pushCoachContext(null, false, false);
  }

  /**
   * 現在の待ち牌一覧を取得（リーチ中、またはテンパイ候補選択時）
   */
  getCurrentWaitsInfo() {
    if (this.status !== 'playing') return null;
    if (this.isRiichi) {
      // ツモ牌を除いた13枚の待ちを計算（＝ツモ切りしたときの待ち）
      const tsumoTile = this.hand.find((t) => t.uid === this.tsumoUid);
      if (!tsumoTile) return null;
      const cand = this.analysis.candidates.find((c) => c.discard === tsumoTile.id);
      if (!cand || cand.shanten !== 0) return null;
      return {
        label: 'リーチ待ち牌',
        waits: cand.ukeireTiles.filter((u) => u.remaining >= 0),
        totalRemaining: cand.ukeireCount,
      };
    }
    if (this.analysis.minShantenAfterDiscard === 0) {
      const targetTile = this.selectedIndex !== null ? this.hand[this.selectedIndex] : null;
      const cand =
        (targetTile && this.analysis.candidates.find((c) => c.discard === targetTile.id && c.shanten === 0)) ||
        this.analysis.candidates.find((c) => c.shanten === 0);
      if (!cand) return null;
      return {
        label: `${tileToShortLabel(cand.discard)}切り時の待ち牌`,
        waits: cand.ukeireTiles,
        totalRemaining: cand.ukeireCount,
      };
    }
    return null;
  }

  declareTsumoWin() {
    if (!this.analysis.isAgari) return;
    const counts = tilesToCounts(this.hand);
    const winTile = this.hand.find((t) => t.uid === this.tsumoUid) || this.hand[this.hand.length - 1];
    const doraCount = counts[this.doraId] || 0;
    const redDoraCount = this.hand.filter((t) => t.isRed).length;

    this.winEval = evaluateWinningHand(counts, {
      winTile: winTile.id,
      isTsumo: true,
      isMenzen: true,
      isRiichi: this.isRiichi,
      isIppatsu: this.isRiichi && this.riichiTurn === this.turn - 1,
      isHaitei: this.turn >= MAX_TURNS,
      isDealer: this.isDealer,
      seatWind: this.isDealer ? 27 : 28,
      roundWind: 27,
      doraCount,
      redDoraCount,
    });
    this.status = 'won';
    this.render();
    this.pushCoachContext(null, false, false);
  }

  discardByIndex(idx) {
    if (this.status !== 'playing') return;
    if (idx < 0 || idx >= this.hand.length) return;
    // リーチ宣言完了後（次巡以降）はツモ切りのみ
    if (this.isRiichi && this.hand[idx].uid !== this.tsumoUid) {
      this.lastFeedback = {
        type: 'warn',
        text: 'リーチ中はツモ切り（一番右の牌）のみ切れます！',
      };
      this.render();
      return;
    }

    const wasRiichiBefore = this.isRiichi;
    let isRiichiDeclarationTile = false;

    // リーチ宣言準備中（riichiArmed）はテンパイを維持できる牌であればどれでも切れる
    if (this.riichiArmed) {
      const targetTile = this.hand[idx];
      const cand = this.analysis.candidates.find((c) => c.discard === targetTile.id);
      if (!cand || cand.shanten !== 0) {
        this.lastFeedback = {
          type: 'warn',
          text: 'リーチ宣言するには、テンパイを維持できる牌（浮き上がっている牌）を切ってください！',
        };
        this.render();
        return;
      }
      // この打牌でリーチ成立（次のツモ番からツモ切り固定）
      this.isRiichi = true;
      this.riichiTurn = this.turn;
      this.riichiArmed = false;
      isRiichiDeclarationTile = true;
    }

    this.reviewIndex = null;
    this.selectedIndex = null;
    const handSnapshot = this.hand.map((t) => ({ ...t }));
    const tsumoUidSnapshot = this.tsumoUid;
    const analysisSnapshot = this.analysis;
    const discarded = this.hand.splice(idx, 1)[0];
    const wastedRedFive =
      !wasRiichiBefore && discarded.isRed && this.hand.some((t) => t.id === discarded.id && !t.isRed);
    const chosenCand = analysisSnapshot.candidates.find((c) => c.discard === discarded.id);
    const bestCand = analysisSnapshot.bestCandidate;

    this.discards.push({
      tile: discarded,
      turn: this.turn,
      handSnapshot,
      tsumoUidSnapshot,
      wasRiichiBefore,
      wastedRedFive,
      isRiichiTile: isRiichiDeclarationTile,
      analysisSnapshot,
      chosenCandidate: chosenCand,
      bestCandidate: bestCand,
    });

    // フィードバック文生成
    const dLabel = tileToShortLabel(discarded.id, discarded.isRed);
    const bLabel = tileToShortLabel(bestCand.discard);
    if (wasRiichiBefore) {
      this.lastFeedback = {
        type: 'info',
        text: `リーチ中（${this.turn}巡目）：${dLabel}をツモ切りしました（手牌固定のため評価対象外）`,
        reviewTarget: this.discards.length - 1,
      };
    } else if (wastedRedFive) {
      this.lastFeedback = {
        type: 'warn',
        text: `赤ドラ注意（${this.turn}巡目）：通常の${tileToShortLabel(discarded.id)}があるのに赤5を切ってしまいました。通常5から切るのが得です。`,
        reviewTarget: this.discards.length - 1,
      };
    } else if (chosenCand.grade === 'best') {
      this.lastFeedback = {
        type: 'good',
        text: `◎ ${this.turn}巡目：${dLabel}切りは最善手！（有効牌 ${chosenCand.ukeireKinds}種${chosenCand.ukeireCount}枚）`,
        reviewTarget: this.discards.length - 1,
      };
    } else if (chosenCand.isShantenBack) {
      this.lastFeedback = {
        type: 'miss',
        text: `✕ ${this.turn}巡目：${dLabel}切りはシャンテン戻し。最善は ${bLabel}切り（${bestCand.ukeireCount}枚）でした。クリックして振り返れます。`,
        reviewTarget: this.discards.length - 1,
      };
    } else {
      const diff = bestCand.ukeireCount - chosenCand.ukeireCount;
      this.lastFeedback = {
        type: chosenCand.grade === 'good' ? 'good' : 'warn',
        text: `${chosenCand.gradeLabel}（${this.turn}巡目：${dLabel}切り / ${chosenCand.ukeireCount}枚）— 最善は ${bLabel}切り（${bestCand.ukeireCount}枚${diff > 0 ? `・ロス${diff}枚` : ''}）`,
        reviewTarget: this.discards.length - 1,
      };
    }

    // 18巡終了チェック
    if (this.turn >= MAX_TURNS || this.wall.length === 0) {
      this.hand.sort((a, b) => a.id - b.id || (b.isRed ? 1 : 0) - (a.isRed ? 1 : 0));
      this.status = 'exhausted';
      this.render();
      this.pushCoachContext(discarded.id, false);
      return;
    }

    // 理牌して次ツモ
    this.hand.sort((a, b) => a.id - b.id || (b.isRed ? 1 : 0) - (a.isRed ? 1 : 0));
    const nextTile = this.wall.shift();
    this.hand.push(nextTile);
    this.tsumoUid = nextTile.uid;
    this.turn++;

    this.recomputeAnalysis();
    this.render();

    // 直前の打牌がミスなら自動的にその打牌の振り返りコンテキストではなく最新局面に更新しつつ、直前打牌が気になったら1クリックで聞ける
    this.pushCoachContext(null, false);
  }

  getRoundStats() {
    // リーチ後の強制ツモ切りは採点対象外にする（誤減点防止）
    const evaluated = this.discards.filter((d) => !d.wasRiichiBefore);
    if (evaluated.length === 0) {
      return { bestRate: 100, avgLoss: 0, totalTurns: 0, missCount: 0 };
    }
    let bestHits = 0;
    let totalLoss = 0;
    let missCount = 0;
    for (const d of evaluated) {
      if (d.chosenCandidate.grade === 'best' && !d.wastedRedFive) bestHits++;
      if (d.chosenCandidate.grade === 'miss' || d.chosenCandidate.grade === 'back') missCount++;
      totalLoss += d.chosenCandidate.ukeireLoss ?? 8;
    }
    return {
      bestRate: Math.round((bestHits / evaluated.length) * 100),
      avgLoss: (totalLoss / evaluated.length).toFixed(1),
      totalTurns: evaluated.length,
      missCount,
    };
  }

  renderBlockVisualizer(blocks, shantenDetail = null) {
    const isSpecialChiitoi =
      shantenDetail?.type === 'chiitoi' && shantenDetail.chiitoi < shantenDetail.standard;
    const isSpecialKokushi =
      shantenDetail?.type === 'kokushi' && shantenDetail.kokushi < shantenDetail.standard;
    const groups = [];
    for (const m of blocks.melds) {
      groups.push({
        kind: 'meld',
        label: m.type === 'koutsu' ? '刻子(完成)' : '順子(完成)',
        tiles: m.tiles,
      });
    }
    for (const p of blocks.pairs) {
      groups.push({ kind: 'pair', label: '対子(頭候補)', tiles: p.tiles });
    }
    for (const t of blocks.taatsu) {
      const lbl = t.type === 'ryanmen' ? '両面ターツ' : t.type === 'kanchan' ? 'カンチャン' : 'ペンチャン';
      groups.push({
        kind: t.type === 'ryanmen' ? 'ryanmen' : 'bad',
        label: lbl,
        tiles: t.tiles,
      });
    }
    if (blocks.isolated.length > 0) {
      groups.push({ kind: 'iso', label: '孤立牌', tiles: blocks.isolated });
    }

    const statusBadge = isSpecialChiitoi
      ? '<span class="pill pill--gold">七対子ルート（7対子を目指す）</span>'
      : isSpecialKokushi
      ? '<span class="pill pill--gold">国士無双ルート（13種を集める）</span>'
      : blocks.blockStatus === 'ideal'
      ? '<span class="pill pill--emerald">5ブロック（適正）</span>'
      : blocks.blockStatus === 'over'
      ? `<span class="pill" style="border-color:#fca5a5;color:#fecaca;">${blocks.blockCount}ブロック（過多：弱いターツを払う）</span>`
      : `<span class="pill pill--gold">${blocks.blockCount}ブロック（不足：強い孤立牌を残す）</span>`;

    const groupsHtml = groups
      .map(
        (g) => `
        <div class="block-chip block-chip--${g.kind}">
          <div class="block-chip-label">${g.label}</div>
          <div class="block-chip-tiles">${g.tiles.map((id) => renderTileSvg(id, { size: 'xs', isDora: id === this.doraId })).join('')}</div>
        </div>
      `
      )
      .join('');

    return `
      <div class="block-viz-bar">
        <div class="flex-between mb-8">
          <strong style="font-size:12px;">5ブロック分解</strong>
          ${statusBadge}
        </div>
        <div class="block-viz-groups">${groupsHtml}</div>
      </div>
    `;
  }

  renderOnePointCard(activeAnalysis, activeHand, isReview) {
    // 局終了時は「この局の牌譜振り返りワンポイント」を表示
    if (this.status !== 'playing' && !isReview) {
      const sum = generateRoundSummaryAdvice({
        mode: 'solo',
        discards: this.discards,
        status: this.status,
        turn: this.turn,
        winEval: this.winEval,
      });
      if (!sum) return '';
      return `
        <div class="onepoint-card is-${sum.tone}">
          <div class="flex-between">
            <div>
              <div class="onepoint-head">
                <span class="onepoint-badge">先生のワンポイント</span>
                <span class="onepoint-tag">${sum.tag}</span>
              </div>
              <div class="onepoint-title">${sum.title}</div>
              <div class="onepoint-body">${sum.body}</div>
            </div>
            ${
              sum.reviewIndex !== null && sum.reviewIndex >= 0
                ? `<button type="button" class="btn btn-primary btn-xs" data-review-idx="${sum.reviewIndex}">その巡目を再現</button>`
                : ''
            }
          </div>
        </div>
      `;
    }

    // ガイドOFF（実戦採点モード）では打牌前のネタバレを避けるため非表示（振り返り中は表示）
    if (!this.guideMode && !isReview) return '';

    const reviewItem = isReview ? this.discards[this.reviewIndex] : null;
    const tip = generateOnePointAdvice(activeAnalysis, {
      handTiles: activeHand,
      doraIndicator: this.doraIndicator.id,
      turn: reviewItem ? reviewItem.turn : this.turn,
      isRiichi: reviewItem ? reviewItem.wasRiichiBefore : this.isRiichi,
      seatWind: this.isDealer ? 27 : 28,
      roundWind: 27,
    });
    if (!tip) return '';
    this._lastOnePointAsk = tip.askPrompt;

    return `
      <div class="onepoint-card is-${tip.tone}">
        <div class="flex-between">
          <div>
            <div class="onepoint-head">
              <span class="onepoint-badge">先生のワンポイント${isReview ? `（${reviewItem.turn}巡目）` : ''}</span>
              <span class="onepoint-tag">${tip.tag}</span>
            </div>
            <div class="onepoint-title">${tip.title}</div>
            <div class="onepoint-body">${tip.body}</div>
          </div>
          <button type="button" class="btn btn-outline btn-xs" data-solo-ask-onepoint>詳しく聞く</button>
        </div>
      </div>
    `;
  }

  renderPrevDiscardCard() {
    if (this.discards.length === 0 || this.reviewIndex !== null) return '';
    const last = this.discards[this.discards.length - 1];
    // リーチ後の強制ツモ切りはロス扱いせず中立表示
    if (last.wasRiichiBefore) {
      return `
        <div class="prev-eval-card">
          <div class="flex-between">
            <div class="prev-eval-tiles">
              <div class="prev-eval-col">
                <span class="prev-eval-label">1つ前の打牌（${last.turn}巡目）</span>
                <div class="flex-row">
                  ${renderTileSvg(last.tile.id, { isRed: last.tile.isRed, size: 'sm', isDora: last.tile.id === this.doraId })}
                  <div>
                    <strong>${tileToShortLabel(last.tile.id, last.tile.isRed)}ツモ切り</strong>
                    <span class="pill" style="margin-left:4px;">リーチ中（固定）</span>
                    <div class="muted-text" style="font-size:12px;">リーチ宣言済みのためツモ切りのみ可能です</div>
                  </div>
                </div>
              </div>
            </div>
            <button type="button" class="btn btn-outline btn-xs" data-review-idx="${this.discards.length - 1}">当時の手牌を見る</button>
          </div>
        </div>
      `;
    }
    if (last.wastedRedFive) {
      return `
        <div class="prev-eval-card is-warn">
          <div class="flex-between">
            <div class="prev-eval-tiles">
              <div class="prev-eval-col">
                <span class="prev-eval-label">1つ前の打牌（${last.turn}巡目）</span>
                <div class="flex-row">
                  ${renderTileSvg(last.tile.id, { isRed: true, size: 'sm', isDora: last.tile.id === this.doraId })}
                  <div>
                    <strong>${tileToShortLabel(last.tile.id, true)}切り</strong>
                    <span class="pill" style="margin-left:4px;">赤ドラ損注意</span>
                    <div class="muted-text" style="font-size:12px;">通常${tileToShortLabel(last.tile.id)}が残っているため、通常5から切って赤5を残すのが得でした</div>
                  </div>
                </div>
              </div>
            </div>
            <div class="flex-row">
              <button type="button" class="btn btn-outline btn-xs" data-review-idx="${this.discards.length - 1}">当時の手牌を見る</button>
              <button type="button" class="btn btn-primary btn-xs" data-solo-eval-prev>この1打をAI評価</button>
            </div>
          </div>
        </div>
      `;
    }
    const chosen = last.chosenCandidate;
    const best = last.bestCandidate;
    const isBest = chosen.grade === 'best';
    const diff = best.ukeireCount - chosen.ukeireCount;
    const toneClass =
      chosen.grade === 'best' ? '' : chosen.grade === 'good' || chosen.grade === 'ok' ? 'is-warn' : 'is-miss';

    return `
      <div class="prev-eval-card ${toneClass}">
        <div class="flex-between">
          <div class="prev-eval-tiles">
            <div class="prev-eval-col">
              <span class="prev-eval-label">1つ前の打牌（${last.turn}巡目）</span>
              <div class="flex-row">
                ${renderTileSvg(last.tile.id, { isRed: last.tile.isRed, size: 'sm', isDora: last.tile.id === this.doraId })}
                <div>
                  <strong>${tileToShortLabel(last.tile.id, last.tile.isRed)}切り</strong>
                  <span class="pill" style="margin-left:4px;">${chosen.gradeLabel}</span>
                  <div class="muted-text" style="font-size:12px;">有効牌 ${chosen.ukeireKinds}種${chosen.ukeireCount}枚（${chosen.rank}位）</div>
                </div>
              </div>
            </div>
            ${
              !isBest
                ? `
              <div class="prev-eval-divider">vs</div>
              <div class="prev-eval-col">
                <span class="prev-eval-label">当時の最善手</span>
                <div class="flex-row">
                  ${renderTileSvg(best.discard, { size: 'sm', isDora: best.discard === this.doraId })}
                  <div>
                    <strong>${tileToShortLabel(best.discard)}切り</strong>
                    <div class="muted-text" style="font-size:12px;">有効牌 ${best.ukeireKinds}種${best.ukeireCount}枚${diff > 0 ? `（ロス ${diff}枚）` : '（形・打点優位）'}</div>
                  </div>
                </div>
              </div>
            `
                : ''
            }
          </div>
          <div class="flex-row">
            <button type="button" class="btn btn-outline btn-xs" data-review-idx="${this.discards.length - 1}">当時の手牌を見る</button>
            <button type="button" class="btn btn-primary btn-xs" data-solo-eval-prev>この1打をAI評価</button>
          </div>
        </div>
      </div>
    `;
  }

  render() {
    const stats = this.getRoundStats();
    const isReview = this.reviewIndex !== null;
    const activeAnalysis = isReview ? this.discards[this.reviewIndex].analysisSnapshot : this.analysis;
    const activeHand = isReview ? this.discards[this.reviewIndex].handSnapshot : this.hand;
    const activeChosenId = isReview ? this.discards[this.reviewIndex].tile.id : null;

    const candidateByDiscard = new Map(activeAnalysis.candidates.map((c) => [c.discard, c]));
    const canRiichi =
      !isReview &&
      this.status === 'playing' &&
      !this.isRiichi &&
      this.analysis.minShantenAfterDiscard === 0;

    // 手牌HTML
    const handHtml = activeHand
      .map((tile, idx) => {
        const cand = candidateByDiscard.get(tile.id);
        const isLastTsumo = idx === activeHand.length - 1 && activeHand.length === 14;
        let badge = '';
        let badgeType = '';
        if (this.guideMode || isReview) {
          if (cand) {
            badge = cand.isShantenBack ? '戻' : `${cand.ukeireCount}枚`;
            badgeType = cand.grade;
          }
        }
        const isTenpaiDiscard = this.riichiArmed && !isReview && cand && cand.shanten === 0;
        const isConfirmSelected = !isReview && this.confirmTapMode && this.selectedIndex === idx;
        const disabledInRiichi = !isReview && this.isRiichi && tile.uid !== this.tsumoUid;
        return renderTileButtonHtml(tile, {
          size: 'lg',
          index: idx,
          isTsumoGap: isLastTsumo,
          isDora: tile.id === this.doraId,
          badge,
          badgeType,
          selected: (isReview && tile.id === activeChosenId) || isTenpaiDiscard || isConfirmSelected,
          clickable: !isReview && this.status === 'playing' && !disabledInRiichi,
          dataAttr: `data-solo-discard ${disabledInRiichi ? 'data-disabled-tile="1"' : ''}`,
        });
      })
      .join('');

    // 河（捨て牌履歴）HTML
    const riverHtml =
      this.discards.length === 0
        ? '<span class="muted-text" style="font-size:12px;">まだ打牌していません。手牌をクリックして切ってみましょう！</span>'
        : this.discards
            .map((d, i) => {
              const sym = d.wasRiichiBefore ? '・' : d.wastedRedFive ? '△' : (GRADE_SYMBOL[d.chosenCandidate.grade] || '・');
              const dotClass = d.wasRiichiBefore || d.wastedRedFive ? 'grade-ok' : `grade-${d.chosenCandidate.grade}`;
              return `
                <button type="button" class="river-item ${this.reviewIndex === i ? 'is-reviewing' : ''} ${d.isRiichiTile ? 'is-riichi-river' : ''}" data-review-idx="${i}" title="${d.turn}巡目: ${tileToShortLabel(d.tile.id, d.tile.isRed)}切り${d.isRiichiTile ? '【リーチ宣言牌】' : d.wasRiichiBefore ? '【リーチ中ツモ切り】' : d.wastedRedFive ? '【赤ドラ損注意】' : ` (${d.chosenCandidate.gradeLabel})`} — クリックで当時の局面を再現">
                  ${renderTileSvg(d.tile.id, { isRed: d.tile.isRed, size: 'sm', isDora: d.tile.id === this.doraId })}
                  <span class="river-grade-dot ${dotClass}">${sym}</span>
                </button>
              `;
            })
            .join('');

    // 上位候補テーブル（ガイドON、振り返り中、または局終了時に表示）
    const showAnalysisTable = this.guideMode || isReview || this.status !== 'playing';
    const maxUk = Math.max(1, activeAnalysis.bestUkeireCount);
    const analysisRowsHtml = activeAnalysis.candidates
      .slice(0, 6)
      .map((c) => {
        const pct = Math.min(100, Math.round((c.ukeireCount / maxUk) * 100));
        const gwText = c.goodWaitRate !== null ? `${Math.round(c.goodWaitRate * 100)}%` : '-';
        const ukeIcons = c.ukeireTiles
          .filter((u) => u.remaining > 0)
          .slice(0, 8)
          .map(
            (u) =>
              `<span title="${tileToShortLabel(u.id)} (残り${u.remaining}枚)">${renderTileSvg(u.id, { size: 'xs' })}</span>`
          )
          .join('');
        const isBest = c.rank === 1;
        const isChosen = activeChosenId !== null && c.discard === activeChosenId;
        return `
          <tr class="${isBest ? 'is-best-row' : ''} ${isChosen ? 'is-chosen-row' : ''}">
            <td><strong>${c.rank}位</strong></td>
            <td>
              <div class="flex-row">
                ${renderTileSvg(c.discard, { size: 'xs', isDora: c.discard === this.doraId })}
                <strong>${tileToShortLabel(c.discard)}切り</strong>
              </div>
            </td>
            <td><span class="pill" style="padding:2px 7px;font-size:11px;">${c.gradeLabel}</span></td>
            <td>
              <span class="ukeire-bar-wrap"><span class="ukeire-bar-fill" style="width:${pct}%"></span></span>
              <strong>${c.ukeireCount}枚</strong> <span class="muted-text">(${c.ukeireKinds}種)</span>
            </td>
            <td>${gwText}</td>
            <td><div class="ukeire-tiles-inline">${ukeIcons || '<span class="muted-text">なし</span>'}</div></td>
          </tr>
        `;
      })
      .join('');

    // アガリ・流局バナー
    let endBannerHtml = '';
    if (this.status === 'won' && this.winEval) {
      const yakuChips = this.winEval.yaku
        .map((y) => `<span class="pill pill--gold">${y.name} (${y.han}翻)</span>`)
        .join(' ');
      endBannerHtml = `
        <div class="card" style="border-color: var(--accent); background: var(--accent-soft);">
          <div class="flex-between">
            <div>
              <h3 style="margin:0 0 6px; color: var(--accent);">ツモアガリ（${this.turn}巡目）</h3>
              <div class="flex-row mb-8">${yakuChips}</div>
              <div style="font-size:20px; font-weight:900;">
                ${this.winEval.isYakuman ? this.winEval.points.limitName : `${this.winEval.han}翻 ${this.winEval.fu}符 ${this.winEval.points.limitName}`}
                — ${this.winEval.points.text}（計 ${this.winEval.points.total.toLocaleString()}点）
              </div>
              <div class="muted-text mt-12">符内訳：${this.winEval.fuDetails.join(' / ')}</div>
            </div>
            <button type="button" class="btn btn-primary" data-solo-new>次の局を打つ</button>
          </div>
        </div>
      `;
    } else if (this.status === 'exhausted') {
      const finalSh = this.discards[this.discards.length - 1]?.chosenCandidate?.shanten ?? 1;
      endBannerHtml = `
        <div class="card">
          <div class="flex-between">
            <div>
              <h3 style="margin:0 0 6px;">18巡終了（${finalSh === 0 ? 'テンパイ流局' : `${finalSh}シャンテン`}）</h3>
              <p class="muted-text" style="margin:0;">河の牌をクリックすると、その巡目の手牌を再現して振り返れます。</p>
            </div>
            <button type="button" class="btn btn-primary" data-solo-new>新しい配牌</button>
          </div>
        </div>
      `;
    }

    this.container.innerHTML = `
      <div class="card" style="padding: 10px 14px;">
        <div class="flex-between">
          <div class="flex-row">
            <button type="button" class="btn btn-primary btn-sm" data-solo-new>新しい配牌</button>
            <button type="button" class="btn btn-outline btn-sm" data-solo-undo ${this.discards.length === 0 ? 'disabled' : ''}>1手戻す</button>
            <select id="solo-preset-select" class="text-input" style="width:auto;padding:5px 8px;font-size:12.5px;">
              <option value="random" ${this.dealPreset === 'random' ? 'selected' : ''}>標準配牌</option>
              <option value="iishanten" ${this.dealPreset === 'iishanten' ? 'selected' : ''}>1シャンテン特訓</option>
              <option value="sixblock" ${this.dealPreset === 'sixblock' ? 'selected' : ''}>6ブロック整理特訓</option>
            </select>
            <button type="button" class="btn btn-outline btn-sm ${this.guideMode ? 'is-active' : ''}" data-solo-toggle-guide>
              ${this.guideMode ? 'ガイド: ON' : 'ガイド: OFF'}
            </button>
            <button type="button" class="btn btn-outline btn-sm ${this.confirmTapMode ? 'is-active' : ''}" data-solo-toggle-confirm title="ONにすると2回タップで打牌します（誤タップ防止）">
              ${this.confirmTapMode ? '2タップ確認: ON' : '1タップ打牌'}
            </button>
            <button type="button" class="btn btn-outline btn-sm" data-solo-toggle-dealer>
              ${this.isDealer ? '親（東家）' : '子（南家）'}
            </button>
            <button type="button" class="btn btn-outline btn-sm" id="btn-open-custom-hand">手牌入力</button>
          </div>
          <div class="flex-row">
            <span class="pill pill--emerald">最善率 ${stats.bestRate}%</span>
            <span class="pill">平均ロス ${stats.avgLoss}枚</span>
          </div>
        </div>
      </div>

      ${endBannerHtml}

      <!-- メイン雀卓 -->
      <div class="mahjong-table">
        <div class="table-topbar">
          <div class="status-pills">
            <span class="pill pill--gold">${this.isDealer ? '東1局 東家' : '東1局 南家'} / ${isReview ? `${this.discards[this.reviewIndex].turn}巡目（振り返り中）` : `${this.turn} / ${MAX_TURNS}巡目`}</span>
            <span class="pill pill--emerald">${SHANTEN_TEXT(activeAnalysis.currentShanten)}</span>
            <span class="pill">${
              activeAnalysis.currentShantenDetail?.type === 'chiitoi' &&
              activeAnalysis.currentShantenDetail.chiitoi < activeAnalysis.currentShantenDetail.standard
                ? '七対子ルート'
                : activeAnalysis.currentShantenDetail?.type === 'kokushi' &&
                  activeAnalysis.currentShantenDetail.kokushi < activeAnalysis.currentShantenDetail.standard
                ? '国士無双ルート'
                : `${activeAnalysis.currentBlocks.blockCount}ブロック${
                    activeAnalysis.currentBlocks.blockStatus === 'over'
                      ? ' (過多)'
                      : activeAnalysis.currentBlocks.blockStatus === 'ideal'
                      ? ' (適正)'
                      : ' (不足)'
                  }`
            }</span>
            ${this.isRiichi ? '<span class="pill" style="background:#b91c1c;border-color:#fca5a5;color:#fff;">リーチ中</span>' : ''}
          </div>

          <div class="dora-box">
            <span>ドラ表示</span>
            ${renderTileSvg(this.doraIndicator.id, { size: 'xs' })}
            <span>→ ドラ: <strong>${tileToShortLabel(this.doraId)}</strong></span>
          </div>
        </div>

        <!-- 河（打牌履歴） -->
        <div class="river-section">
          <div class="river-title">
            <span>河（捨て牌履歴 — クリックで当時の手牌を再現してAIコーチに質問できます）</span>
            ${isReview ? '<button type="button" class="btn btn-gold btn-xs" data-exit-review>現在の巡目に戻る</button>' : ''}
          </div>
          <div class="river-grid">${riverHtml}</div>
        </div>

        <!-- アクション（アガリ・リーチ・リーチ中ツモ切り） -->
        ${
          !isReview && this.status === 'playing' && (this.analysis.isAgari || canRiichi || this.isRiichi)
            ? `
          <div class="flex-row mb-8" style="justify-content:center;">
            ${
              this.analysis.isAgari
                ? '<button type="button" class="btn btn-gold" data-solo-tsumo style="font-size:14px;padding:9px 22px;">ツモ和了</button>'
                : ''
            }
            ${
              canRiichi && !this.analysis.isAgari
                ? `<button type="button" class="btn ${this.riichiArmed ? 'btn-gold' : 'btn-danger'} btn-sm" data-solo-riichi>
                    ${this.riichiArmed ? 'リーチ宣言中（テンパイ牌を選択 / クリックで取消）' : 'リーチ宣言'}
                  </button>`
                : ''
            }
            ${
              this.isRiichi && !this.analysis.isAgari
                ? '<button type="button" class="btn btn-primary btn-sm" data-solo-tsumogiri>ツモ切り</button>'
                : ''
            }
          </div>
        `
            : ''
        }

        <!-- テンパイ待ち牌バー -->
        ${(() => {
          if (isReview) return '';
          const wi = this.getCurrentWaitsInfo();
          if (!wi || wi.waits.length === 0) return '';
          const tilesHtml = wi.waits
            .map((w) => `<span class="wait-pill">${renderTileSvg(w.id, { size: 'xs' })}<span>残${w.remaining}</span></span>`)
            .join('');
          return `
            <div class="waits-bar">
              <strong style="font-size:12px;color:#fde68a;">${wi.label}（計${wi.totalRemaining}枚）</strong>
              <div class="flex-row" style="gap:5px;">${tilesHtml}</div>
            </div>
          `;
        })()}

        <!-- 5ブロック視覚分解（ガイドONまたは振り返り時） -->
        ${this.guideMode || isReview ? this.renderBlockVisualizer(activeAnalysis.currentBlocks, activeAnalysis.currentShantenDetail) : ''}

        <!-- 手牌14枚 -->
        <div class="hand-row">
          ${handHtml}
        </div>
        <div style="text-align:center;font-size:11.5px;color:rgba(255,255,255,0.75);margin-top:4px;">
          ${
            isReview
              ? '振り返りモード中：右の解説パネルで当時の打牌について質問できます'
              : this.status === 'playing'
              ? this.confirmTapMode && this.selectedIndex !== null && this.hand[this.selectedIndex]
                ? `「${tileToShortLabel(this.hand[this.selectedIndex].id, this.hand[this.selectedIndex].isRed)}」を選択中 — もう一度タップすると切ります`
                : this.confirmTapMode
                ? '切る牌を1回タップして確認 → もう一度タップで打牌します'
                : '切る牌をクリックしてください（一番右の少し離れた牌がツモ牌です）'
              : '局が終了しました。「新しい配牌」で次の局を始めましょう。'
          }
        </div>
      </div>

      <!-- 先生のワンポイントアドバイス -->
      ${this.renderOnePointCard(activeAnalysis, activeHand, isReview)}

      <!-- 1つ前の打牌評価カード -->
      ${this.renderPrevDiscardCard()}

      <!-- 操作メッセージ（警告・Undo等） -->
      ${
        this.lastFeedback && !isReview && this.lastFeedback.reviewTarget === undefined
          ? `
        <div class="feedback-banner ${this.lastFeedback.type === 'miss' ? 'is-miss' : this.lastFeedback.type === 'warn' ? 'is-warn' : ''}">
          <span>${this.lastFeedback.text}</span>
        </div>
      `
          : ''
      }

      <!-- 牌効率・受け入れ詳細テーブル -->
      <div class="card">
        <div class="flex-between mb-8">
          <h3 style="margin:0;font-size:14px;">打牌候補の牌効率比較（${isReview ? `${this.discards[this.reviewIndex].turn}巡目` : '現在の手牌'}）</h3>
          <button type="button" class="btn btn-outline btn-xs" data-ask-coach-now>この局面を解説</button>
        </div>
        ${
          showAnalysisTable
            ? `
          <div style="overflow-x:auto;">
            <table class="analysis-table">
              <thead>
                <tr>
                  <th>順位</th>
                  <th>打牌</th>
                  <th>評価</th>
                  <th>有効牌（受け入れ）</th>
                  <th>次巡良形率</th>
                  <th>主な有効牌</th>
                </tr>
              </thead>
              <tbody>${analysisRowsHtml}</tbody>
            </table>
          </div>
        `
            : `
          <p class="muted-text" style="margin:6px 0 0;">
            実戦採点モードのため解析表を隠しています。自分で考えて打牌すると直後に評価が表示されます（上の「ガイド表示」をONにするとリアルタイムで確認できます）。
          </p>
        `
        }
      </div>
    `;

    this.bindEvents();
  }

  bindEvents() {
    this.container.querySelectorAll('[data-solo-discard]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.disabledTile === '1') return;
        const idx = Number(btn.dataset.index);
        if (this.confirmTapMode && !this.isRiichi) {
          if (this.selectedIndex === idx) {
            this.discardByIndex(idx);
          } else {
            this.selectedIndex = idx;
            this.render();
          }
        } else {
          this.discardByIndex(idx);
        }
      });
    });

    const tsumogiriBtn = this.container.querySelector('[data-solo-tsumogiri]');
    if (tsumogiriBtn) {
      tsumogiriBtn.addEventListener('click', () => {
        const idx = this.hand.findIndex((t) => t.uid === this.tsumoUid);
        this.discardByIndex(idx >= 0 ? idx : this.hand.length - 1);
      });
    }

    const undoBtn = this.container.querySelector('[data-solo-undo]');
    if (undoBtn) {
      undoBtn.addEventListener('click', () => this.undoLastDiscard());
    }

    const confirmBtn = this.container.querySelector('[data-solo-toggle-confirm]');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', () => {
        this.confirmTapMode = !this.confirmTapMode;
        this.selectedIndex = null;
        this.render();
      });
    }

    this.container.querySelectorAll('[data-solo-new]').forEach((btn) => {
      btn.addEventListener('click', () => this.startNewRound());
    });

    const presetSel = this.container.querySelector('#solo-preset-select');
    if (presetSel) {
      presetSel.addEventListener('change', (e) => {
        this.dealPreset = e.target.value;
        this.startNewRound();
      });
    }

    const toggleGuide = this.container.querySelector('[data-solo-toggle-guide]');
    if (toggleGuide) {
      toggleGuide.addEventListener('click', () => {
        this.guideMode = !this.guideMode;
        this.render();
      });
    }

    const toggleDealer = this.container.querySelector('[data-solo-toggle-dealer]');
    if (toggleDealer) {
      toggleDealer.addEventListener('click', () => {
        this.isDealer = !this.isDealer;
        this.recomputeAnalysis();
        this.render();
        this.pushCoachContext(null, false);
      });
    }

    const riichiBtn = this.container.querySelector('[data-solo-riichi]');
    if (riichiBtn) {
      riichiBtn.addEventListener('click', () => {
        this.riichiArmed = !this.riichiArmed;
        this.lastFeedback = this.riichiArmed
          ? {
              type: 'good',
              text: 'リーチ宣言準備：浮き上がっているテンパイ維持牌から好きな牌を切ってリーチを確定してください。',
            }
          : {
              type: 'info',
              text: 'リーチ宣言をキャンセルしました。',
            };
        this.render();
      });
    }

    const tsumoBtn = this.container.querySelector('[data-solo-tsumo]');
    if (tsumoBtn) {
      tsumoBtn.addEventListener('click', () => this.declareTsumoWin());
    }

    this.container.querySelectorAll('[data-review-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.reviewIndex = Number(el.dataset.reviewIdx);
        this.render();
        this.pushCoachContext(this.discards[this.reviewIndex].tile.id, true, true);
      });
    });

    const exitRev = this.container.querySelector('[data-exit-review]');
    if (exitRev) {
      exitRev.addEventListener('click', () => {
        this.reviewIndex = null;
        this.render();
        this.pushCoachContext(null, false, false);
      });
    }

    const evalPrevBtn = this.container.querySelector('[data-solo-eval-prev]');
    if (evalPrevBtn && this.discards.length > 0) {
      evalPrevBtn.addEventListener('click', () => {
        const last = this.discards[this.discards.length - 1];
        const tLabel = tileToShortLabel(last.tile.id, last.tile.isRed);
        this.pushCoachContext(
          null,
          false,
          true,
          `1つ前に切った${last.turn}巡目の${tLabel}切りを評価してください。良かった点や、もっと良い打牌があれば理由も教えてください。`
        );
      });
    }

    const askOnePointBtn = this.container.querySelector('[data-solo-ask-onepoint]');
    if (askOnePointBtn) {
      askOnePointBtn.addEventListener('click', () => {
        this.pushCoachContext(
          this.reviewIndex !== null ? this.discards[this.reviewIndex].tile.id : null,
          false,
          true,
          this._lastOnePointAsk || 'この局面のポイントを詳しく教えてください'
        );
      });
    }

    const askBtn = this.container.querySelector('[data-ask-coach-now]');
    if (askBtn) {
      askBtn.addEventListener('click', () => {
        this.pushCoachContext(this.reviewIndex !== null ? this.discards[this.reviewIndex].tile.id : null, true, true);
      });
    }

    const customBtn = this.container.querySelector('#btn-open-custom-hand');
    if (customBtn) {
      customBtn.addEventListener('click', () => {
        document.getElementById('custom-hand-modal').hidden = false;
      });
    }
  }
}
