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
import { renderTileButtonHtml, renderTileSvg } from './tileSvg.js';

const MAX_TURNS = 18;

const SHANTEN_TEXT = (sh) => {
  if (sh === -1) return '🎉 アガリ！';
  if (sh === 0) return '🔥 テンパイ！';
  if (sh === 1) return '⚡ イーシャンテン';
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
    this.status = 'playing'; // 'playing' | 'won' | 'exhausted'
    this.winEval = null;
    this.lastFeedback = null;
    this.reviewIndex = null; // 過去の打牌を振り返り中のインデックス

    this.recomputeAnalysis();
    this.render();
    this.pushCoachContext(null, true);
  }

  loadCustomHand(handStr, doraStr) {
    const parsed = parseHandString(handStr);
    if (parsed.tiles.length !== 14) {
      throw new Error(`手牌はちょうど14枚で入力してください（現在 ${parsed.tiles.length}枚）`);
    }
    const doraParsed = parseHandString(doraStr || '4m');
    if (doraParsed.tiles.length < 1) {
      throw new Error('ドラ表示牌を1枚指定してください（例: 4m）');
    }

    this.isCustomMode = true;
    this.doraIndicator = { id: doraParsed.tiles[0].id, isRed: false, uid: -1 };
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
    this.status = 'playing';
    this.winEval = null;
    this.lastFeedback = {
      type: 'info',
      text: '自由手牌を読み込みました！牌をクリックして打牌するか、右のAIコーチに質問できます。',
    };
    this.reviewIndex = null;

    this.recomputeAnalysis();
    this.render();
    this.pushCoachContext(null, true);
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

  pushCoachContext(chosenDiscardId = null, announce = false) {
    const reviewItem = this.reviewIndex !== null ? this.discards[this.reviewIndex] : null;
    const analysis = reviewItem ? reviewItem.analysisSnapshot : this.analysis;
    const handTiles = reviewItem ? reviewItem.handSnapshot : this.hand;
    const chosen = reviewItem ? reviewItem.tile.id : chosenDiscardId;
    const turn = reviewItem ? reviewItem.turn : this.turn;
    const label = reviewItem
      ? `一人麻雀（${reviewItem.turn}巡目の振り返り：${tileToShortLabel(reviewItem.tile.id)}切り）`
      : `一人麻雀（${this.turn}巡目・${SHANTEN_TEXT(analysis.currentShanten)}）`;

    const lastDisc = this.discards.length > 0 ? this.discards[this.discards.length - 1] : null;
    const lastDiscardPayload = lastDisc
      ? {
          turn: lastDisc.turn,
          tileId: lastDisc.tile.id,
          analysis: lastDisc.analysisSnapshot,
          context: {
            handTiles: lastDisc.handSnapshot,
            doraIndicator: this.doraIndicator.id,
            turn: lastDisc.turn,
          },
        }
      : null;

    this.onCoachContextUpdate({
      source: 'solo',
      label,
      analysis,
      chosenDiscardId: chosen,
      context: {
        handTiles,
        doraIndicator: this.doraIndicator.id,
        turn,
        lastDiscard: lastDiscardPayload,
      },
      announce,
    });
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
    }

    this.reviewIndex = null;
    const handSnapshot = this.hand.map((t) => ({ ...t }));
    const analysisSnapshot = this.analysis;
    const discarded = this.hand.splice(idx, 1)[0];
    const chosenCand = analysisSnapshot.candidates.find((c) => c.discard === discarded.id);
    const bestCand = analysisSnapshot.bestCandidate;

    this.discards.push({
      tile: discarded,
      turn: this.turn,
      handSnapshot,
      analysisSnapshot,
      chosenCandidate: chosenCand,
      bestCandidate: bestCand,
    });

    // フィードバック文生成
    const dLabel = tileToShortLabel(discarded.id, discarded.isRed);
    const bLabel = tileToShortLabel(bestCand.discard);
    if (chosenCand.grade === 'best') {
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
    if (this.discards.length === 0) {
      return { bestRate: 100, avgLoss: 0, totalTurns: 0, missCount: 0 };
    }
    let bestHits = 0;
    let totalLoss = 0;
    let missCount = 0;
    for (const d of this.discards) {
      if (d.chosenCandidate.grade === 'best') bestHits++;
      if (d.chosenCandidate.grade === 'miss' || d.chosenCandidate.grade === 'back') missCount++;
      totalLoss += d.chosenCandidate.ukeireLoss ?? 8;
    }
    return {
      bestRate: Math.round((bestHits / this.discards.length) * 100),
      avgLoss: (totalLoss / this.discards.length).toFixed(1),
      totalTurns: this.discards.length,
      missCount,
    };
  }

  renderBlockVisualizer(blocks) {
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

    const statusBadge =
      blocks.blockStatus === 'ideal'
        ? '<span class="pill pill--emerald">ちょうど5ブロック（理想形）</span>'
        : blocks.blockStatus === 'over'
        ? `<span class="pill" style="border-color:var(--rose);color:var(--rose);">${blocks.blockCount}ブロック（過多：弱いターツを払う）</span>`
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
          <strong style="font-size:12px;">🧩 5ブロック視覚分解（現在の手牌構造）</strong>
          ${statusBadge}
        </div>
        <div class="block-viz-groups">${groupsHtml}</div>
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
        const disabledInRiichi = !isReview && this.isRiichi && tile.uid !== this.tsumoUid;
        return renderTileButtonHtml(tile, {
          size: 'lg',
          index: idx,
          isTsumoGap: isLastTsumo,
          isDora: tile.id === this.doraId,
          badge,
          badgeType,
          selected: (isReview && tile.id === activeChosenId) || isTenpaiDiscard,
          clickable: !isReview && this.status === 'playing' && !disabledInRiichi,
          dataAttr: 'data-solo-discard',
        });
      })
      .join('');

    // 河（捨て牌履歴）HTML
    const riverHtml =
      this.discards.length === 0
        ? '<span class="muted-text" style="font-size:12px;">まだ打牌していません。手牌をクリックして切ってみましょう！</span>'
        : this.discards
            .map((d, i) => {
              const sym = GRADE_SYMBOL[d.chosenCandidate.grade] || '・';
              return `
                <button type="button" class="river-item ${this.reviewIndex === i ? 'is-reviewing' : ''}" data-review-idx="${i}" title="${d.turn}巡目: ${tileToShortLabel(d.tile.id)}切り (${d.chosenCandidate.gradeLabel}) — クリックで当時の局面を再現">
                  ${renderTileSvg(d.tile.id, { isRed: d.tile.isRed, size: 'sm', isDora: d.tile.id === this.doraId })}
                  <span class="river-grade-dot grade-${d.chosenCandidate.grade}">${sym}</span>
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
        <div class="card" style="border-color: var(--gold); background: linear-gradient(135deg, rgba(245,185,66,0.16), rgba(16,185,129,0.12));">
          <div class="flex-between">
            <div>
              <h3 style="margin:0 0 6px; color: var(--gold);">🎉 ツモアガリ！（${this.turn}巡目）</h3>
              <div class="flex-row mb-8">${yakuChips}</div>
              <div style="font-size:22px; font-weight:900;">
                ${this.winEval.isYakuman ? this.winEval.points.limitName : `${this.winEval.han}翻 ${this.winEval.fu}符 ${this.winEval.points.limitName}`}
                — ${this.winEval.points.text}（計 ${this.winEval.points.total.toLocaleString()}点）
              </div>
              <div class="muted-text mt-12">符内訳：${this.winEval.fuDetails.join(' / ')}</div>
            </div>
            <button type="button" class="btn btn-gold" data-solo-new>次の局を打つ</button>
          </div>
        </div>
      `;
    } else if (this.status === 'exhausted') {
      const finalSh = this.discards[this.discards.length - 1]?.chosenCandidate?.shanten ?? 1;
      endBannerHtml = `
        <div class="card" style="border-color: var(--sky);">
          <div class="flex-between">
            <div>
              <h3 style="margin:0 0 6px;">🏁 18巡終了（${finalSh === 0 ? 'テンパイ流局！' : `${finalSh}シャンテン`}）</h3>
              <p class="muted-text" style="margin:0;">河の捨て牌をクリックすると、その巡目の手牌を再現してAIコーチに振り返り質問ができます！</p>
            </div>
            <button type="button" class="btn btn-primary" data-solo-new>新しい配牌で打つ</button>
          </div>
        </div>
      `;
    }

    this.container.innerHTML = `
      <!-- コントロールバー -->
      <div class="card" style="padding: 12px 16px;">
        <div class="flex-between">
          <div class="flex-row">
            <button type="button" class="btn btn-primary btn-sm" data-solo-new>🔄 新しい配牌</button>
            <select id="solo-preset-select" class="text-input" style="width:auto;padding:5px 9px;font-size:12px;" title="牌効率の集中特訓モードを選べます">
              <option value="random" ${this.dealPreset === 'random' ? 'selected' : ''}>🎲 ランダム配牌（標準）</option>
              <option value="iishanten" ${this.dealPreset === 'iishanten' ? 'selected' : ''}>⚡ イーシャンテン集中特訓</option>
              <option value="sixblock" ${this.dealPreset === 'sixblock' ? 'selected' : ''}>🧩 6ブロック整理特訓</option>
            </select>
            <button type="button" class="btn btn-outline btn-sm ${this.guideMode ? 'is-active' : ''}" data-solo-toggle-guide>
              ${this.guideMode ? '💡 ガイド表示: ON' : '🎯 実戦採点モード（ヒントOFF）'}
            </button>
            <button type="button" class="btn btn-outline btn-sm" data-solo-toggle-dealer>
              ${this.isDealer ? '👑 親（東家）' : '🙋 子（南家）'}
            </button>
            <button type="button" class="btn btn-outline btn-sm" id="btn-open-custom-hand">
              ✏️ 自由手牌
            </button>
          </div>
          <div class="flex-row">
            <span class="pill pill--emerald">最善一致率: ${stats.bestRate}%</span>
            <span class="pill">平均ロス: ${stats.avgLoss}枚</span>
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
            <span class="pill">${activeAnalysis.currentBlocks.blockCount}ブロック${activeAnalysis.currentBlocks.blockStatus === 'over' ? ' (過多)' : activeAnalysis.currentBlocks.blockStatus === 'ideal' ? ' (適正)' : ' (不足)'}</span>
            ${this.isRiichi ? '<span class="pill" style="background:#e11d48;color:#fff;">🔴 リーチ中</span>' : ''}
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

        <!-- アクション（アガリ・リーチ） -->
        ${
          !isReview && this.status === 'playing' && (this.analysis.isAgari || canRiichi)
            ? `
          <div class="flex-row mb-8" style="justify-content:center;">
            ${
              this.analysis.isAgari
                ? '<button type="button" class="btn btn-gold" data-solo-tsumo style="font-size:15px;padding:10px 24px;">🎉 ツモ！アガリを宣言して点数計算</button>'
                : ''
            }
            ${
              canRiichi
                ? `<button type="button" class="btn ${this.riichiArmed ? 'btn-gold' : 'btn-danger'} btn-sm" data-solo-riichi>
                    ${this.riichiArmed ? '🔴 リーチ宣言中（テンパイになる牌を選んで切る / クリックで取消）' : '🔴 リーチを宣言する（次にテンパイ打牌を選択）'}
                  </button>`
                : ''
            }
          </div>
        `
            : ''
        }

        <!-- 5ブロック視覚分解（ガイドONまたは振り返り時） -->
        ${this.guideMode || isReview ? this.renderBlockVisualizer(activeAnalysis.currentBlocks) : ''}

        <!-- 手牌14枚 -->
        <div class="hand-row">
          ${handHtml}
        </div>
        <div style="text-align:center;font-size:11.5px;color:rgba(255,255,255,0.75);margin-top:4px;">
          ${
            isReview
              ? '⏪ 振り返りモード中：右のAIコーチパネルで当時の打牌について質問できます'
              : this.status === 'playing'
              ? '切る牌をクリックしてください（一番右の少し離れた牌がツモ牌です）'
              : '局が終了しました。「新しい配牌」で次の局を始めましょう！'
          }
        </div>
      </div>

      <!-- 直前打牌フィードバック -->
      ${
        this.lastFeedback && !isReview
          ? `
        <div class="feedback-banner ${this.lastFeedback.type === 'miss' ? 'is-miss' : this.lastFeedback.type === 'warn' ? 'is-warn' : ''}">
          <div class="flex-between">
            <span>${this.lastFeedback.text}</span>
            ${
              this.lastFeedback.reviewTarget !== undefined
                ? `<button type="button" class="btn btn-outline btn-xs" data-review-idx="${this.lastFeedback.reviewTarget}">🔍 この1打を詳しく見る</button>`
                : ''
            }
          </div>
        </div>
      `
          : ''
      }

      <!-- 牌効率・受け入れ詳細テーブル -->
      <div class="card">
        <div class="flex-between mb-8">
          <h3 style="margin:0;font-size:14px;">📊 厳密牌効率データ（${isReview ? `${this.discards[this.reviewIndex].turn}巡目` : '現在の手牌'}の上位打牌候補）</h3>
          <button type="button" class="btn btn-outline btn-xs" data-ask-coach-now>💬 この局面をAIコーチに解説してもらう</button>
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
        const idx = Number(btn.dataset.index);
        this.discardByIndex(idx);
      });
    });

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
              text: '🔴 リーチ宣言準備！浮き上がっている「テンパイ維持牌」から好きな牌を切ってリーチを確定してください。',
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
        this.pushCoachContext(this.discards[this.reviewIndex].tile.id, true);
      });
    });

    const exitRev = this.container.querySelector('[data-exit-review]');
    if (exitRev) {
      exitRev.addEventListener('click', () => {
        this.reviewIndex = null;
        this.render();
        this.pushCoachContext(null, false);
      });
    }

    const askBtn = this.container.querySelector('[data-ask-coach-now]');
    if (askBtn) {
      askBtn.addEventListener('click', () => {
        this.pushCoachContext(this.reviewIndex !== null ? this.discards[this.reviewIndex].tile.id : null, true);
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
