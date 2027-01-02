/**
 * 4人麻雀（東風戦）対局エンジン＆現代麻雀CPU AI
 * - 0: あなた, 1: 下家CPU, 2: 対面CPU, 3: 上家CPU
 * - ポン・チー・リーチ・ロン・ツモ・フリテン・流局ノーテン罰符・連荘・本場・供託対応
 * - 毎巡、あなたの手牌に対して「牌効率＋守備安全度＋押し引き判定」を算出
 */

import {
  createShuffledWall,
  emptyCounts,
  getDoraFromIndicator,
  getNumber,
  getSuit,
  isHonor,
  tileToShortLabel,
  tilesToCounts,
} from './tiles.js';
import { calculateShanten } from './shanten.js';
import { analyzeHand14 } from './efficiency.js';
import { evaluateWinningHand } from './scoring.js';
import {
  evaluateCallDecision,
  evaluateHandSafety,
  evaluatePushFold,
  evaluateRiichiDecision,
} from './defense.js';

const PLAYER_NAMES = ['あなた', '下家 CPU（攻め）', '対面 CPU（バランス）', '上家 CPU（守備）'];
const CPU_STYLES = ['human', 'aggressive', 'balanced', 'defensive'];
const WIND_LABELS = ['東', '南', '西', '北'];

function sortTiles(arr) {
  arr.sort((a, b) => a.id - b.id || (b.isRed ? 1 : 0) - (a.isRed ? 1 : 0));
}

export class Match4Engine {
  constructor(options = {}) {
    this.rng = options.rng || Math.random;
    this.totalRounds = options.totalRounds || 4; // 東風戦（東1〜東4局）
    this.resetMatch();
  }

  resetMatch() {
    this.scores = [25000, 25000, 25000, 25000];
    this.roundIndex = 0; // 0:東1, 1:東2, 2:東3, 3:東4
    this.dealerSeat = 0; // 0..3
    this.honba = 0;
    this.riichiSticks = 0;
    this.matchStats = {
      roundsPlayed: 0,
      playerWins: 0,
      playerDealIns: 0,
      playerRiichiCount: 0,
      playerCallRounds: 0,
      pushFoldChecks: 0,
      pushFoldMatches: 0,
    };
    this.startRound();
  }

  startRound() {
    this.wall = createShuffledWall(true, this.rng);
    // 王牌14枚を分離（うち1枚をドラ表示牌、1枚を裏ドラ表示牌）
    this.deadWall = this.wall.splice(0, 14);
    this.doraIndicator = this.deadWall[0];
    this.uraDoraIndicator = this.deadWall[1];
    this.doraId = getDoraFromIndicator(this.doraIndicator.id);
    this.uraDoraId = getDoraFromIndicator(this.uraDoraIndicator.id);

    this.roundWind = 27; // 東場
    this.players = [0, 1, 2, 3].map((seat) => {
      const hand = this.wall.splice(0, 13);
      sortTiles(hand);
      const seatWind = 27 + ((seat - this.dealerSeat + 4) % 4);
      return {
        seat,
        name: PLAYER_NAMES[seat],
        style: CPU_STYLES[seat],
        seatWind,
        seatWindLabel: WIND_LABELS[seatWind - 27],
        isDealer: seat === this.dealerSeat,
        hand,
        openMelds: [], // { type: 'pon'|'chi', tiles: [{id,isRed}], fromSeat, calledTileId }
        discards: [], // { tile, isRiichiTile, isTsumogiri }
        genbutsuSet: new Set(),
        isRiichi: false,
        riichiTurn: null,
        riichiTileId: null,
        ippatsuAvailable: false,
        justCalled: false,
        forbiddenDiscardIds: new Set(),
        tempFuriten: false,
        riichiFuriten: false,
        lastDrawnUid: null,
      };
    });

    this.currentSeat = this.dealerSeat;
    this.turnNumber = 1;
    this.actionLog = [`${this.getRoundTitle()} 開始（ドラ：${tileToShortLabel(this.doraId)}）`];
    this.pendingClaim = null;
    this.roundResult = null;
    this.riichiArmed = false; // プレイヤーがリーチ宣言ボタンを押した直後
    this.playerAnalysis = null;
    this.playerSafetyMap = null;
    this.playerPushFold = null;
    this.playerRiichiAdvice = null;
    this.lastTurnFeedback = null;

    // 親の第1ツモ
    this.drawForSeat(this.currentSeat);
  }

  getRoundTitle() {
    return `東${this.roundIndex + 1}局${this.honba > 0 ? ` ${this.honba}本場` : ''}`;
  }

  /**
   * 特定プレイヤー視点の全見え枚数（自分の手牌＋全員の河＋全員の副露＋ドラ表示牌）
   */
  getVisibleCountsFor(seat) {
    const vis = emptyCounts();
    vis[this.doraIndicator.id]++;
    for (const t of this.players[seat].hand) vis[t.id]++;
    for (const p of this.players) {
      for (const d of p.discards) vis[d.tile.id]++;
      for (const m of p.openMelds) {
        for (const t of m.tiles) vis[t.id]++;
      }
    }
    return vis;
  }

  /**
   * 特定プレイヤーの現在の脅威相手（リーチ者、または2副露以上の仕掛け者）
   */
  getThreatsFor(seat) {
    return this.players.filter(
      (p) => p.seat !== seat && (p.isRiichi || p.openMelds.length >= 2)
    );
  }

  /**
   * プレイヤーが指定牌でロン/ツモ和了できるか判定（役あり必須・ロンの場合はフリテン確認）
   */
  checkWinForSeat(seat, extraTile, isTsumo) {
    const p = this.players[seat];
    const closedCounts = tilesToCounts(p.hand);
    let redCount = p.hand.filter((t) => t.isRed).length;
    if (extraTile) {
      closedCounts[extraTile.id]++;
      if (extraTile.isRed) redCount++;
    }

    // 副露分の赤ドラ＆ドラ
    let doraCount = closedCounts[this.doraId] || 0;
    let uraCount = p.isRiichi ? closedCounts[this.uraDoraId] || 0 : 0;
    for (const m of p.openMelds) {
      for (const t of m.tiles) {
        if (t.isRed) redCount++;
        if (t.id === this.doraId) doraCount++;
        if (p.isRiichi && t.id === this.uraDoraId) uraCount++;
      }
    }

    const sh = calculateShanten(closedCounts, p.openMelds.length).shanten;
    if (sh !== -1) return null;

    // ロン時のフリテンチェック（現物フリテン・同巡フリテン・リーチ後フリテン）
    if (!isTsumo && extraTile) {
      if (p.tempFuriten || p.riichiFuriten) {
        return null;
      }
      const waitIds = this.getWaitTileIds(seat);
      const myDiscardIds = new Set(p.discards.map((d) => d.tile.id));
      if (waitIds.some((w) => myDiscardIds.has(w))) {
        return null;
      }
    }

    const winTileId = extraTile
      ? extraTile.id
      : p.hand.find((t) => t.uid === p.lastDrawnUid)?.id ?? p.hand[p.hand.length - 1].id;

    const openMeldsSimple = p.openMelds.map((m) => ({
      type: m.type === 'pon' ? 'koutsu' : 'shuntsu',
      tiles: m.tiles.map((t) => t.id),
    }));

    const ev = evaluateWinningHand(closedCounts, {
      openMelds: openMeldsSimple,
      winTile: winTileId,
      isTsumo,
      isMenzen: p.openMelds.length === 0,
      isRiichi: p.isRiichi,
      isIppatsu: p.isRiichi && p.ippatsuAvailable,
      isHaitei: isTsumo && this.wall.length === 0,
      isHoutei: !isTsumo && this.wall.length === 0,
      isDealer: p.isDealer,
      seatWind: p.seatWind,
      roundWind: this.roundWind,
      doraCount,
      redDoraCount: redCount,
      uraDoraCount: uraCount,
    });

    return ev.isValid ? ev : null;
  }

  /**
   * 13枚（非ツモ番）状態の待ち牌ID一覧を取得
   */
  getWaitTileIds(seat) {
    const p = this.players[seat];
    const counts = tilesToCounts(p.hand);
    if (calculateShanten(counts, p.openMelds.length).shanten !== 0) return [];
    const waits = [];
    for (let t = 0; t < 34; t++) {
      if (counts[t] >= 4) continue;
      counts[t]++;
      if (calculateShanten(counts, p.openMelds.length).shanten === -1) {
        waits.push(t);
      }
      counts[t]--;
    }
    return waits;
  }

  /**
   * プレイヤーがフリテン状態か判定（河に待ち牌あり / 同巡フリテン / リーチ後フリテン）
   * ※13枚状態・14枚（ツモ番）状態のどちらから呼ばれても正確に判定する
   */
  isSeatFuriten(seat) {
    const p = this.players[seat];
    if (p.tempFuriten || p.riichiFuriten) return true;
    const waitIds =
      p.hand.length % 3 === 2
        ? this.getWaitDetailsForSeat(seat).map((w) => w.id)
        : this.getWaitTileIds(seat);
    if (waitIds.length === 0) return false;
    const myDiscardIds = new Set(p.discards.map((d) => d.tile.id));
    return waitIds.some((w) => myDiscardIds.has(w));
  }

  /**
   * 座席 `seat` の現在の待ち牌と残り枚数を取得（13枚またはリーチ中の確認用）
   */
  getWaitDetailsForSeat(seat) {
    const p = this.players[seat];
    const vis = this.getVisibleCountsFor(seat);
    // ツモ番(14枚)の場合は直前の13枚ベースではなく、リーチ中ならツモ牌を除いた13枚で算出
    const baseTiles = p.hand.length % 3 === 2
      ? p.hand.filter((t) => t.uid !== p.lastDrawnUid)
      : p.hand;
    if (baseTiles.length % 3 !== 1) return [];
    const counts = tilesToCounts(baseTiles);
    if (calculateShanten(counts, p.openMelds.length).shanten !== 0) return [];
    const waits = [];
    for (let t = 0; t < 34; t++) {
      if (counts[t] >= 4) continue;
      counts[t]++;
      if (calculateShanten(counts, p.openMelds.length).shanten === -1) {
        waits.push({ id: t, remaining: Math.max(0, 4 - (vis[t] || 0)) });
      }
      counts[t]--;
    }
    return waits;
  }

  /**
   * 座席 `seat` に1枚ツモらせてターン開始
   */
  drawForSeat(seat) {
    if (this.wall.length === 0) {
      this.finishByDraw();
      return;
    }

    const p = this.players[seat];
    const drawn = this.wall.shift();
    p.hand.push(drawn);
    p.lastDrawnUid = drawn.uid;
    p.justCalled = false;
    p.forbiddenDiscardIds.clear();
    p.tempFuriten = false; // 自分のツモ番で同巡フリテン解消
    this.currentSeat = seat;
    if (seat === this.dealerSeat) {
      this.turnNumber = Math.max(1, p.discards.length + 1);
    }

    if (seat === 0) {
      this.phase = 'player_turn';
      this.riichiArmed = false;
      this.computePlayerCoachData();
    } else {
      this.phase = 'cpu_thinking';
    }
  }

  /**
   * あなた（seat 0）のツモ番（または鳴き後打牌番）の牌効率・安全度・押し引き・リーチ判断を算出
   */
  computePlayerCoachData() {
    const p = this.players[0];
    const counts = tilesToCounts(p.hand);
    const vis = this.getVisibleCountsFor(0);
    // externalVisible = vis - handCounts
    const extVis = vis.map((v, i) => Math.max(0, v - counts[i]));
    const redIds = p.hand.filter((t) => t.isRed).map((t) => t.id);

    const forbidden = p.justCalled && p.forbiddenDiscardIds.size > 0 ? p.forbiddenDiscardIds : null;

    const myDiscardIds = new Set(p.discards.map((d) => d.tile.id));
    this.playerAnalysis = analyzeHand14(counts, {
      externalVisible: extVis,
      doraIds: [this.doraId],
      redFiveIdsInHand: redIds,
      seatWind: p.seatWind,
      roundWind: this.roundWind,
      fixedMelds: p.openMelds.length,
      openMelds: p.openMelds,
      forbiddenDiscards: forbidden,
      myDiscardIds,
      computeLookahead: true,
    });

    const allUniqueIds = [...new Set(p.hand.map((t) => t.id))];
    const legalUniqueIds =
      forbidden && allUniqueIds.some((id) => !forbidden.has(id))
        ? allUniqueIds.filter((id) => !forbidden.has(id))
        : allUniqueIds;
    const threats = this.getThreatsFor(0);
    this.playerSafetyMap = evaluateHandSafety(legalUniqueIds, threats, vis, {
      doraId: this.doraId,
      roundWind: this.roundWind,
    });

    let doraCount = counts[this.doraId] || 0;
    doraCount += redIds.length;
    for (const m of p.openMelds) {
      for (const t of m.tiles) {
        if (t.id === this.doraId) doraCount++;
        if (t.isRed) doraCount++;
      }
    }

    // 切るとフリテンになるかを押し引き判定より先に計算（フリテンテンパイの押し引き・ワンポイント警告に使用）
    this.playerWillBeFuriten = false;
    if (this.playerAnalysis.minShantenAfterDiscard === 0 && this.playerAnalysis.bestCandidate) {
      const best = this.playerAnalysis.bestCandidate;
      const myDiscardIdsAfter = new Set(p.discards.map((d) => d.tile.id));
      myDiscardIdsAfter.add(best.discard);
      this.playerWillBeFuriten =
        p.tempFuriten || p.riichiFuriten || best.ukeireTiles.some((u) => myDiscardIdsAfter.has(u.id));
    }

    const isAllLast = this.roundIndex + 1 >= this.totalRounds;
    const rankings = this.getRankings();
    const myRankIdx = rankings.findIndex((r) => r.seat === 0);
    const myRank = myRankIdx >= 0 ? myRankIdx + 1 : 2;
    const topLead = myRank === 1 ? this.scores[0] - rankings[1].score : this.scores[0] - rankings[0].score;

    this.playerPushFold = evaluatePushFold(this.playerAnalysis, threats, this.playerSafetyMap, {
      isDealer: p.isDealer,
      doraCount,
      turn: this.turnNumber,
      isRiichi: p.isRiichi,
      isMenzen: p.openMelds.length === 0,
      isFuriten: this.playerWillBeFuriten,
      wallRemaining: this.wall.length,
      isAllLast,
      myRank,
      topLead,
      handCounts: counts,
      allOpponents: this.players.filter((pl) => pl.seat !== 0),
    });

    // すでにリーチ中の場合、推奨打牌は必ずツモ牌（ツモ切りのみ合法）に揃える
    if (p.isRiichi) {
      const drawnTile = p.hand.find((t) => t.uid === p.lastDrawnUid) || p.hand[p.hand.length - 1];
      if (drawnTile) {
        this.playerPushFold.recommendedDiscard = drawnTile.id;
      }
    }

    // リーチ可能チェック（門前・点棒1000以上・残り山4枚以上・テンパイ可能）
    if (
      !p.isRiichi &&
      p.openMelds.length === 0 &&
      this.scores[0] >= 1000 &&
      this.wall.length >= 4 &&
      this.playerAnalysis.minShantenAfterDiscard === 0
    ) {
      const best = this.playerAnalysis.bestCandidate;
      // 厳密に「ダマテン（非リーチ・ロン）で各待ち牌に役が成立するか」をスコアエンジンで検証
      const countsAfterBest = counts.slice();
      countsAfterBest[best.discard]--;
      const activeWaits = best.ukeireTiles.filter((u) => u.remaining > 0);
      let anyWaitHasYaku = false;
      let allWaitsHaveYaku = activeWaits.length > 0;
      const willBeFuriten = this.playerWillBeFuriten;

      for (const w of activeWaits) {
        countsAfterBest[w.id]++;
        const ev = evaluateWinningHand(countsAfterBest, {
          openMelds: [],
          winTile: w.id,
          isTsumo: false,
          isMenzen: true,
          isRiichi: false,
          isDealer: p.isDealer,
          seatWind: p.seatWind,
          roundWind: this.roundWind,
          doraCount,
        });
        countsAfterBest[w.id]--;
        if (ev.isValid) anyWaitHasYaku = true;
        else allWaitsHaveYaku = false;
      }

      if (this.playerPushFold && this.playerPushFold.stance === 'BETAORI') {
        this.playerRiichiAdvice = {
          recommend: 'FOLD',
          label: 'オリ推奨（リーチ非推奨・放銃回避）',
          reason:
            '相手リーチに対して愚形・安手や空テンで危険牌を切る必要があるため、リーチせず安全牌からベタオリするのが期待値的に有利です。',
        };
      } else {
        this.playerRiichiAdvice = evaluateRiichiDecision(best, {
          doraCount: best.doraCountAfter ?? doraCount,
          hasNaturalYaku: anyWaitHasYaku,
          allWaitsHaveYaku,
          opponentRiichiCount: threats.filter((t) => t.isRiichi).length,
          isDealer: p.isDealer,
          isFuriten: willBeFuriten,
          wallRemaining: this.wall.length,
          isAllLast,
          myRank,
          topLead,
        });
      }
    } else {
      this.playerRiichiAdvice = null;
    }

    // ツモ和了可能チェック
    this.playerCanTsumo = !p.justCalled ? this.checkWinForSeat(0, null, true) : null;
  }

  /**
   * プレイヤー：リーチ宣言ボタン押下（テンパイ打牌を選ぶ準備）
   */
  playerArmRiichi() {
    const p = this.players[0];
    if (
      this.phase !== 'player_turn' ||
      p.isRiichi ||
      p.openMelds.length > 0 ||
      this.scores[0] < 1000 ||
      this.wall.length < 4 ||
      !this.playerAnalysis ||
      this.playerAnalysis.minShantenAfterDiscard !== 0
    ) {
      return false;
    }
    this.riichiArmed = !this.riichiArmed;
    return true;
  }

  /**
   * プレイヤー：ツモ和了宣言
   */
  playerDeclareTsumo() {
    if (this.phase !== 'player_turn' || !this.playerCanTsumo) return false;
    this.finishByWin(0, null, this.playerCanTsumo, true);
    return true;
  }

  /**
   * プレイヤー：手牌からインデックス指定で打牌
   */
  playerDiscard(idx) {
    if (this.phase !== 'player_turn') return false;
    const p = this.players[0];
    if (idx < 0 || idx >= p.hand.length) return false;

    const tile = p.hand[idx];
    // リーチ中はツモ切りのみ
    if (p.isRiichi && tile.uid !== p.lastDrawnUid) {
      this.lastTurnFeedback = {
        type: 'warn',
        text: 'リーチ中はツモ切り（一番右の牌）のみ切れます！',
      };
      return false;
    }

    // 鳴き直後の食い替え禁止
    if (p.justCalled && p.forbiddenDiscardIds.has(tile.id)) {
      this.lastTurnFeedback = {
        type: 'warn',
        text: `鳴いた直後に ${tileToShortLabel(tile.id)} を切るのは「食い替え」にあたるため禁止です！別の牌を切ってください。`,
      };
      return false;
    }

    // リーチ宣言直後はテンパイ維持打牌のみ許可
    if (this.riichiArmed) {
      const cand = this.playerAnalysis.candidates.find((c) => c.discard === tile.id);
      if (!cand || cand.shanten !== 0) {
        this.lastTurnFeedback = {
          type: 'warn',
          text: 'リーチ宣言するには、テンパイを維持できる牌を切ってください！',
        };
        return false;
      }
    }

    // 押し引き・牌効率フィードバック生成
    const threats = this.getThreatsFor(0);
    const chosenCand = this.playerAnalysis.candidates.find((c) => c.discard === tile.id);
    const safety = this.playerSafetyMap.get(tile.id);
    // 通常5があるのに赤5を切ってしまった場合の誤切り検出
    const wastedRedFive =
      !p.isRiichi && tile.isRed && p.hand.some((t, i) => i !== idx && t.id === tile.id && !t.isRed);

    if (wastedRedFive) {
      this.lastTurnFeedback = {
        type: 'warn',
        text: `赤ドラ注意：手牌に通常の${tileToShortLabel(tile.id)}があるのに赤5を切ってしまいました。同じ5を切るなら通常5から切り、赤5を残すと打点が＋1翻アップします。`,
      };
    } else if (threats.length > 0 && !p.isRiichi) {
      this.matchStats.pushFoldChecks++;
      const pf = this.playerPushFold;
      if (pf.stance === 'BETAORI') {
        const recScore = this.playerSafetyMap.get(pf.recommendedDiscard)?.score ?? 0;
        if (safety && (safety.score >= 70 || tile.id === pf.recommendedDiscard || safety.score >= recScore)) {
          this.matchStats.pushFoldMatches++;
          this.lastTurnFeedback = {
            type: 'good',
            text: `ナイス守備：${tileToShortLabel(tile.id)}（${safety.label}）でリスクを回避しました。`,
          };
        } else {
          this.lastTurnFeedback = {
            type: 'miss',
            text: `危険牌（${tileToShortLabel(tile.id)}：${safety ? safety.label : '無筋'}）を切りました。ベタオリ推奨局面では ${tileToShortLabel(pf.recommendedDiscard)} が最安全でした。`,
          };
        }
      } else if (pf.stance === 'MAWASHI') {
        const recSafeScore = this.playerSafetyMap.get(pf.recommendedDiscard)?.score ?? 0;
        const isGoodMawashi =
          tile.id === pf.recommendedDiscard || (safety && safety.score >= 70 && (!chosenCand || !chosenCand.isShantenBack));
        if (isGoodMawashi) {
          this.matchStats.pushFoldMatches++;
          this.lastTurnFeedback = {
            type: 'good',
            text: `好回し打ち：${tileToShortLabel(tile.id)}（${safety ? safety.label : '-'} / 有効牌${chosenCand ? chosenCand.ukeireCount : 0}枚）でリスクを抑えつつ維持しました。`,
          };
        } else if (safety && safety.score < 45 && recSafeScore >= 70) {
          this.lastTurnFeedback = {
            type: 'warn',
            text: `危険牌押し注意：${tileToShortLabel(tile.id)}（${safety.label}）はリスクが高め。推奨は ${tileToShortLabel(pf.recommendedDiscard)}切りで安全な回し打ちでした。`,
          };
        } else {
          if (chosenCand && (chosenCand.grade === 'best' || chosenCand.grade === 'good')) {
            this.matchStats.pushFoldMatches++;
          }
          this.lastTurnFeedback = {
            type: chosenCand?.grade === 'best' ? 'good' : 'warn',
            text: `${pf.stanceLabel}：${tileToShortLabel(tile.id)}切り（安全度：${safety ? safety.label : '-'} / 有効牌${chosenCand ? chosenCand.ukeireCount : 0}枚）`,
          };
        }
      } else {
        if (chosenCand && (chosenCand.grade === 'best' || chosenCand.grade === 'good' || (safety && safety.score >= 70))) {
          this.matchStats.pushFoldMatches++;
        }
        this.lastTurnFeedback = {
          type: chosenCand?.grade === 'best' ? 'good' : 'warn',
          text: `${pf.stanceLabel}：${tileToShortLabel(tile.id)}切り（安全度：${safety ? safety.label : '-'} / 有効牌${chosenCand ? chosenCand.ukeireCount : 0}枚）`,
        };
      }
    } else if (!p.isRiichi && chosenCand) {
      const best = this.playerAnalysis.bestCandidate;
      this.lastTurnFeedback = {
        type: chosenCand.grade === 'best' ? 'good' : chosenCand.grade === 'good' ? 'warn' : 'miss',
        text:
          chosenCand.grade === 'best'
            ? `◎ ${tileToShortLabel(tile.id)}切りは最善手！（有効牌 ${chosenCand.ukeireCount}枚）`
            : `${chosenCand.gradeLabel}（${tileToShortLabel(tile.id)}切り：${chosenCand.ukeireCount}枚 ／ 推奨：${tileToShortLabel(best.discard)}切り ${best.ukeireCount}枚）`,
      };
    } else if (p.isRiichi) {
      // リーチ中にツモ和了を見逃してツモ切りした場合は永久フリテン
      if (this.playerCanTsumo) p.riichiFuriten = true;
      this.lastTurnFeedback = null;
    }

    const declaringRiichi = this.riichiArmed;
    this.riichiArmed = false;
    this.executeDiscard(0, idx, declaringRiichi);
    return true;
  }

  /**
   * 共通打牌実行＆他家のロン・ポン・チーチェック
   */
  executeDiscard(seat, handIdx, declareRiichi = false) {
    const p = this.players[seat];
    const [tile] = p.hand.splice(handIdx, 1);
    const isTsumogiri = tile.uid === p.lastDrawnUid;
    sortTiles(p.hand);

    if (declareRiichi) {
      p.isRiichi = true;
      p.riichiTurn = p.discards.length + 1;
      p.riichiTileId = tile.id;
      p.ippatsuAvailable = true;
      this.scores[seat] -= 1000;
      this.riichiSticks++;
      if (seat === 0) this.matchStats.playerRiichiCount++;
      this.actionLog.unshift(`${p.name} がリーチ宣言（${tileToShortLabel(tile.id, tile.isRed)}）`);
    } else {
      // 自分のツモ番を終えたら一発権消滅
      if (p.isRiichi) p.ippatsuAvailable = false;
    }

    p.justCalled = false;
    p.forbiddenDiscardIds.clear();
    p.discards.push({ tile, isRiichiTile: declareRiichi, isTsumogiri });
    // 本人の現物に追加＋すでにリーチしている全員の現物（リーチ後フリテン現物）にも追加
    p.genbutsuSet.add(tile.id);
    for (const other of this.players) {
      if (other.isRiichi) other.genbutsuSet.add(tile.id);
    }

    // 1. 他家のロン判定（ダブロン時は上家優先の頭ハネ）
    const order = [(seat + 1) % 4, (seat + 2) % 4, (seat + 3) % 4];
    for (const s of order) {
      const ronEval = this.checkWinForSeat(s, tile, false);
      if (ronEval) {
        if (s === 0) {
          this.pendingClaim = {
            discarder: seat,
            tile,
            declareRiichiOnDiscard: declareRiichi,
            canRon: true,
            ronEval,
            ponOption: this.wall.length > 0 ? this.getPonOption(0, tile, seat) : null,
            chiOptions: this.wall.length > 0 && seat === 3 ? this.getChiOptions(0, tile) : [],
            callAdvice: {
              recommend: 'RON',
              label: `ロン和了（${ronEval.points.text}）`,
              reason: `${ronEval.yaku.map((y) => y.name).join('・')}でアガれます。`,
            },
          };
          this.phase = 'call_prompt';
          return;
        } else {
          // リーチ宣言牌がロンされた場合はリーチ不成立（供託1,000点を取り消す）
          if (declareRiichi) {
            p.isRiichi = false;
            p.riichiTileId = null;
            p.ippatsuAvailable = false;
            this.scores[seat] += 1000;
            this.riichiSticks = Math.max(0, this.riichiSticks - 1);
            if (seat === 0) this.matchStats.playerRiichiCount = Math.max(0, this.matchStats.playerRiichiCount - 1);
          }
          this.finishByWin(s, seat, ronEval, false, tile);
          return;
        }
      }
    }

    // 2. あなたのポン・チー判定（ポン・複数チーの全候補を評価し最良の仕掛けを選択）
    if (seat !== 0 && !this.players[0].isRiichi && this.wall.length > 0) {
      const ponOpt = this.getPonOption(0, tile, seat);
      const chiOpts = seat === 3 ? this.getChiOptions(0, tile) : [];
      if (ponOpt || chiOpts.length > 0) {
        const bestEval = this.evaluateBestCallOption(0, ponOpt, chiOpts, tile);
        this.pendingClaim = {
          discarder: seat,
          tile,
          canRon: false,
          ronEval: null,
          ponOption: ponOpt,
          chiOptions: chiOpts,
          callAdvice: bestEval.advice,
          recommendedOption: bestEval.option,
        };
        this.phase = 'call_prompt';
        return;
      }
    }

    // 3. CPUのポン・チー判定
    if (this.wall.length > 0) {
      const called = this.tryCpuClaims(seat, tile);
      if (called) return;
    }

    // 4. 次の座席のツモへ
    this.drawForSeat((seat + 1) % 4);
  }

  computeForbiddenIdsForCall(callOpt) {
    const forbidden = new Set([callOpt.targetTileId]);
    if (callOpt.type === 'chi') {
      const nums = callOpt.meldTiles.map((id) => getNumber(id)).sort((a, b) => a - b);
      const suitBase = getSuit(callOpt.targetTileId) * 9;
      const calledNum = getNumber(callOpt.targetTileId);
      if (calledNum === nums[0] && nums[2] < 9) {
        forbidden.add(suitBase + nums[2]); // nums[2]+1 の牌ID
      } else if (calledNum === nums[2] && nums[0] > 1) {
        forbidden.add(suitBase + nums[0] - 2); // nums[0]-1 の牌ID
      }
    }
    return forbidden;
  }

  /**
   * 鳴いた直後に食い替え禁止以外の合法打牌が1枚以上残るかを判定（手詰まり鳴きを禁止）
   */
  hasLegalDiscardAfterCall(hand, callOpt) {
    const forbidden = this.computeForbiddenIdsForCall(callOpt);
    const remaining = hand.slice();
    for (const cid of callOpt.consumeIds) {
      const idx = remaining.findIndex((t) => t.id === cid);
      if (idx < 0) return false;
      remaining.splice(idx, 1);
    }
    return remaining.some((t) => !forbidden.has(t.id));
  }

  getPonOption(seat, tile, fromSeat) {
    const p = this.players[seat];
    if (p.isRiichi) return null;
    const matches = p.hand.filter((t) => t.id === tile.id);
    if (matches.length < 2) return null;
    const opt = {
      type: 'pon',
      targetTileId: tile.id,
      fromSeat,
      consumeIds: [tile.id, tile.id],
      meldTiles: [tile.id, tile.id, tile.id],
    };
    return this.hasLegalDiscardAfterCall(p.hand, opt) ? opt : null;
  }

  getChiOptions(seat, tile) {
    const p = this.players[seat];
    if (p.isRiichi || isHonor(tile.id)) return [];
    const base = getSuit(tile.id) * 9;
    const num = getNumber(tile.id);
    const has = (n) => p.hand.some((t) => t.id === base + (n - 1));
    const opts = [];

    // [num-2, num-1] + num
    if (num >= 3 && has(num - 2) && has(num - 1)) {
      opts.push({
        type: 'chi',
        targetTileId: tile.id,
        fromSeat: 3,
        consumeIds: [base + num - 3, base + num - 2],
        meldTiles: [base + num - 3, base + num - 2, tile.id],
        label: `${num - 2}-${num - 1}でチー`,
      });
    }
    // [num-1, num+1] + num
    if (num >= 2 && num <= 8 && has(num - 1) && has(num + 1)) {
      opts.push({
        type: 'chi',
        targetTileId: tile.id,
        fromSeat: 3,
        consumeIds: [base + num - 2, base + num],
        meldTiles: [base + num - 2, tile.id, base + num],
        label: `${num - 1}-${num + 1}でチー`,
      });
    }
    // [num+1, num+2] + num
    if (num <= 7 && has(num + 1) && has(num + 2)) {
      opts.push({
        type: 'chi',
        targetTileId: tile.id,
        fromSeat: 3,
        consumeIds: [base + num, base + num + 1],
        meldTiles: [tile.id, base + num, base + num + 1],
        label: `${num + 1}-${num + 2}でチー`,
      });
    }
    return opts.filter((opt) => this.hasLegalDiscardAfterCall(p.hand, opt));
  }

  executeCall(seat, callOpt, calledTile, fromSeat) {
    const p = this.players[seat];
    // 一発権全員消滅
    for (const pl of this.players) pl.ippatsuAvailable = false;

    const consumedTiles = [];
    for (const cid of callOpt.consumeIds) {
      const idx = p.hand.findIndex((t) => t.id === cid);
      if (idx >= 0) consumedTiles.push(p.hand.splice(idx, 1)[0]);
    }
    const meldTiles = [...consumedTiles, calledTile];
    sortTiles(meldTiles);

    // 鳴かれた河牌にフラグ付け
    const fromDiscards = this.players[fromSeat].discards;
    if (fromDiscards.length > 0) {
      fromDiscards[fromDiscards.length - 1].wasCalled = true;
    }

    p.openMelds.push({
      type: callOpt.type,
      tiles: meldTiles,
      fromSeat,
      calledTileId: calledTile.id,
    });
    p.justCalled = true;
    p.tempFuriten = false; // 鳴きによる自分の打牌番で同巡フリテン解消
    p.forbiddenDiscardIds = this.computeForbiddenIdsForCall(callOpt);
    p.lastDrawnUid = null;
    this.currentSeat = seat;

    this.actionLog.unshift(
      `${p.name} が ${tileToShortLabel(calledTile.id, calledTile.isRed)} を${callOpt.type === 'pon' ? 'ポン' : 'チー'}`
    );

    if (seat === 0) {
      this.phase = 'player_turn';
      this.computePlayerCoachData();
    } else {
      this.phase = 'cpu_thinking';
    }
  }

  /**
   * プレイヤー：鳴き・ロンプロンプトへの応答
   */
  playerRespondClaim(action, chiIndex = 0) {
    if (this.phase !== 'call_prompt' || !this.pendingClaim) return false;
    const claim = this.pendingClaim;
    this.pendingClaim = null;

    if (action === 'ron' && claim.canRon) {
      if (claim.declareRiichiOnDiscard) {
        const dp = this.players[claim.discarder];
        dp.isRiichi = false;
        dp.riichiTileId = null;
        dp.ippatsuAvailable = false;
        this.scores[claim.discarder] += 1000;
        this.riichiSticks = Math.max(0, this.riichiSticks - 1);
      }
      this.finishByWin(0, claim.discarder, claim.ronEval, false, claim.tile);
      return true;
    }
    // ロン可能だったのに見逃した場合はフリテン設定＋後続CPUのロン判定を確認（ロンはポン・チーより優先）
    if (claim.canRon) {
      this.players[0].tempFuriten = true;
      if (this.players[0].isRiichi) this.players[0].riichiFuriten = true;

      const fullOrder = [(claim.discarder + 1) % 4, (claim.discarder + 2) % 4, (claim.discarder + 3) % 4];
      const idx0 = fullOrder.indexOf(0);
      const laterSeats = idx0 >= 0 ? fullOrder.slice(idx0 + 1) : [];
      for (const s of laterSeats) {
        const ronEval = this.checkWinForSeat(s, claim.tile, false);
        if (ronEval) {
          if (claim.declareRiichiOnDiscard) {
            const dp = this.players[claim.discarder];
            dp.isRiichi = false;
            dp.riichiTileId = null;
            dp.ippatsuAvailable = false;
            this.scores[claim.discarder] += 1000;
            this.riichiSticks = Math.max(0, this.riichiSticks - 1);
          }
          this.finishByWin(s, claim.discarder, ronEval, false, claim.tile);
          return true;
        }
      }
    }
    if (action === 'pon' && claim.ponOption) {
      this.executeCall(0, claim.ponOption, claim.tile, claim.discarder);
      return true;
    }
    if (action === 'chi' && claim.chiOptions[chiIndex]) {
      this.executeCall(0, claim.chiOptions[chiIndex], claim.tile, claim.discarder);
      return true;
    }

    // スルーした場合、他のCPUが鳴くかチェックして次ツモへ
    if (this.wall.length > 0 && this.tryCpuClaims(claim.discarder, claim.tile)) {
      return true;
    }
    this.drawForSeat((claim.discarder + 1) % 4);
    return true;
  }

  /**
   * ポン・複数チーの全候補を厳密評価し、最善の仕掛け候補（CALL優先・待ち枚数/良形/役完全性/ドラ比較付き）を返す
   */
  evaluateBestCallOption(seat, ponOpt, chiOpts, calledTile = null) {
    const p = this.players[seat];
    const closedCounts = tilesToCounts(p.hand);
    const redFiveIdsInHand = p.hand.filter((t) => t.isRed).map((t) => t.id);
    let redFiveCount = redFiveIdsInHand.length;
    for (const m of p.openMelds) {
      for (const t of m.tiles) {
        if (t.isRed) redFiveCount++;
      }
    }
    const visibleCounts = this.getVisibleCountsFor(seat);
    const threats = this.getThreatsFor(seat);
    const myDiscardIds = new Set(p.discards.map((d) => d.tile.id));
    const evalOpts = {
      doraId: this.doraId,
      redFiveCount,
      redFiveIdsInHand,
      calledTileIsRed: Boolean(calledTile?.isRed),
      seatWind: p.seatWind,
      roundWind: this.roundWind,
      turn: this.turnNumber,
      opponentRiichiCount: this.players.filter((x) => x.seat !== seat && x.isRiichi).length,
      visibleCounts,
      myDiscardIds,
      threats,
      isDealer: p.isDealer,
    };
    const allOpts = [];
    if (ponOpt) allOpts.push(ponOpt);
    for (const c of chiOpts) allOpts.push(c);

    const evaluated = allOpts.map((opt) => {
      const forbiddenDiscards = this.computeForbiddenIdsForCall(opt);
      const advice = evaluateCallDecision(closedCounts, p.openMelds, opt, {
        ...evalOpts,
        forbiddenDiscards,
      });
      const metrics = advice.metrics || {
        minSh: 99,
        bestUkeire: 0,
        isGoodWait: false,
        allWaitsYaku: false,
        doraAfter: 0,
      };
      return { option: opt, advice, metrics };
    });

    evaluated.sort((a, b) => {
      const aCall = a.advice.recommend === 'CALL' ? 1 : 0;
      const bCall = b.advice.recommend === 'CALL' ? 1 : 0;
      if (bCall !== aCall) return bCall - aCall;
      if (a.metrics.minSh !== b.metrics.minSh) return a.metrics.minSh - b.metrics.minSh;
      const aFullYaku = a.metrics.allWaitsYaku ? 1 : 0;
      const bFullYaku = b.metrics.allWaitsYaku ? 1 : 0;
      if (bFullYaku !== aFullYaku) return bFullYaku - aFullYaku;
      if (b.metrics.bestUkeire !== a.metrics.bestUkeire) return b.metrics.bestUkeire - a.metrics.bestUkeire;
      const aGood = a.metrics.isGoodWait ? 1 : 0;
      const bGood = b.metrics.isGoodWait ? 1 : 0;
      if (bGood !== aGood) return bGood - aGood;
      if (b.metrics.doraAfter !== a.metrics.doraAfter) return b.metrics.doraAfter - a.metrics.doraAfter;
      const aPon = a.option.type === 'pon' ? 1 : 0;
      const bPon = b.option.type === 'pon' ? 1 : 0;
      return bPon - aPon;
    });

    const best = evaluated[0];
    // 複数チーやポン＋チー同時発生でチーを推奨する場合、どのチー組み合わせか明示する
    if (best.advice.recommend === 'CALL' && best.option.type === 'chi' && best.option.label && allOpts.length > 1) {
      return {
        option: best.option,
        advice: {
          ...best.advice,
          label: best.advice.label.replace(/^チー/, best.option.label),
        },
      };
    }
    return { option: best.option, advice: best.advice };
  }

  tryCpuClaims(discarderSeat, tile) {
    // ポン優先
    for (const s of [1, 2, 3]) {
      if (s === discarderSeat) continue;
      const p = this.players[s];
      if (p.isRiichi || p.openMelds.length >= 3) continue;
      const ponOpt = this.getPonOption(s, tile, discarderSeat);
      if (ponOpt) {
        const bestEval = this.evaluateBestCallOption(s, ponOpt, [], tile);
        if (bestEval.advice.recommend === 'CALL') {
          this.executeCall(s, bestEval.option, tile, discarderSeat);
          return true;
        }
      }
    }
    // チーは下家CPUのみ（複数チー候補から最善のものを選択）
    const nextSeat = (discarderSeat + 1) % 4;
    if (nextSeat !== 0) {
      const p = this.players[nextSeat];
      if (!p.isRiichi && p.openMelds.length < 3 && p.style !== 'defensive') {
        const chiOpts = this.getChiOptions(nextSeat, tile);
        if (chiOpts.length > 0) {
          const bestEval = this.evaluateBestCallOption(nextSeat, null, chiOpts, tile);
          if (bestEval.advice.recommend === 'CALL') {
            this.executeCall(nextSeat, bestEval.option, tile, discarderSeat);
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * CPUの1ターンを実行
   */
  stepCpu() {
    if (this.phase !== 'cpu_thinking') return false;
    const seat = this.currentSeat;
    const p = this.players[seat];

    // 1. ツモ和了チェック
    if (!p.justCalled) {
      const tsumoEval = this.checkWinForSeat(seat, null, true);
      if (tsumoEval) {
        this.finishByWin(seat, null, tsumoEval, true);
        return true;
      }
    }

    // 2. リーチ中ならツモ切り
    if (p.isRiichi) {
      const tsumoIdx = p.hand.findIndex((t) => t.uid === p.lastDrawnUid);
      this.executeDiscard(seat, tsumoIdx >= 0 ? tsumoIdx : p.hand.length - 1, false);
      return true;
    }

    // 3. 牌効率＋守備押し引き判断
    const counts = tilesToCounts(p.hand);
    const vis = this.getVisibleCountsFor(seat);
    const extVis = vis.map((v, i) => Math.max(0, v - counts[i]));
    const redIds = p.hand.filter((t) => t.isRed).map((t) => t.id);
    const forbidden = p.justCalled && p.forbiddenDiscardIds.size > 0 ? p.forbiddenDiscardIds : null;
    const cpuDiscardIds = new Set(p.discards.map((d) => d.tile.id));
    const analysis = analyzeHand14(counts, {
      externalVisible: extVis,
      doraIds: [this.doraId],
      redFiveIdsInHand: redIds,
      seatWind: p.seatWind,
      roundWind: this.roundWind,
      fixedMelds: p.openMelds.length,
      openMelds: p.openMelds,
      forbiddenDiscards: forbidden,
      myDiscardIds: cpuDiscardIds,
      computeLookahead: false,
    });

    const threats = this.getThreatsFor(seat);
    // CPUも食い替え禁止牌を避けて切る
    const validCandidates = p.justCalled
      ? analysis.candidates.filter((c) => !p.forbiddenDiscardIds.has(c.discard))
      : analysis.candidates;
    let chosenTileId = (validCandidates[0] || analysis.bestCandidate).discard;
    let shouldRiichi = false;

    if (threats.length > 0) {
      const allUniqueIds = [...new Set(p.hand.map((t) => t.id))];
      const legalUniqueIds =
        forbidden && allUniqueIds.some((id) => !forbidden.has(id))
          ? allUniqueIds.filter((id) => !forbidden.has(id))
          : allUniqueIds;
      const safetyMap = evaluateHandSafety(legalUniqueIds, threats, vis, {
        doraId: this.doraId,
        roundWind: this.roundWind,
      });
      let cpuDoraCount = (counts[this.doraId] || 0) + redIds.length;
      for (const m of p.openMelds) {
        for (const t of m.tiles) {
          if (t.id === this.doraId) cpuDoraCount++;
          if (t.isRed) cpuDoraCount++;
        }
      }
      const pf = evaluatePushFold(analysis, threats, safetyMap, {
        isDealer: p.isDealer,
        doraCount: cpuDoraCount,
        turn: this.turnNumber,
        isRiichi: false,
        isMenzen: p.openMelds.length === 0,
      });

      if (!p.justCalled || !p.forbiddenDiscardIds.has(pf.recommendedDiscard)) {
        chosenTileId = pf.recommendedDiscard;
      }
    }

    // リーチ判断（門前・点棒1000以上・残り山4枚以上・テンパイ・空テン除外）
    const chosenCand = analysis.candidates.find((c) => c.discard === chosenTileId);
    if (
      p.openMelds.length === 0 &&
      this.scores[seat] >= 1000 &&
      this.wall.length >= 4 &&
      chosenCand &&
      chosenCand.shanten === 0 &&
      chosenCand.ukeireCount > 0
    ) {
      shouldRiichi = true;
    }

    // 通常5があれば赤5より先に切る
    let discardIdx = p.hand.findIndex((t) => t.id === chosenTileId && !t.isRed);
    if (discardIdx < 0) discardIdx = p.hand.findIndex((t) => t.id === chosenTileId);
    if (discardIdx < 0) discardIdx = p.hand.length - 1;

    this.executeDiscard(seat, discardIdx, shouldRiichi);
    return true;
  }

  finishByWin(winnerSeat, loserSeat, winEval, isTsumo, ronTileObj = null) {
    this.matchStats.roundsPlayed++;
    if (this.players[0].openMelds.length > 0) this.matchStats.playerCallRounds++;
    if (winnerSeat === 0) this.matchStats.playerWins++;
    if (!isTsumo && loserSeat === 0) this.matchStats.playerDealIns++;

    const deltas = [0, 0, 0, 0];
    const riichiBonus = this.riichiSticks * 1000;
    const honbaBonus = this.honba * 300;

    if (isTsumo) {
      for (let s = 0; s < 4; s++) {
        if (s === winnerSeat) continue;
        const pay = this.players[winnerSeat].isDealer
          ? winEval.points.eachPay + this.honba * 100
          : this.players[s].isDealer
          ? winEval.points.dealerPay + this.honba * 100
          : winEval.points.childPay + this.honba * 100;
        deltas[s] -= pay;
        deltas[winnerSeat] += pay;
      }
      deltas[winnerSeat] += riichiBonus;
    } else {
      const pay = winEval.points.ronPay + honbaBonus;
      deltas[loserSeat] -= pay;
      deltas[winnerSeat] += pay + riichiBonus;
    }

    for (let s = 0; s < 4; s++) this.scores[s] += deltas[s];

    const winner = this.players[winnerSeat];
    this.actionLog.unshift(
      `${winner.name} が${isTsumo ? 'ツモ' : `${this.players[loserSeat].name}からロン`}和了（${winEval.points.text}）`
    );

    // ロン和了時はロン牌もアガリ手に含めて14枚完全表示にする
    const winnerHand = winner.hand.map((t) => ({ ...t }));
    if (!isTsumo && ronTileObj) {
      winnerHand.push({ ...ronTileObj, isWinTile: true });
    }

    const dealerContinues = winnerSeat === this.dealerSeat;
    this.roundResult = {
      type: isTsumo ? 'tsumo' : 'ron',
      winnerSeat,
      loserSeat,
      winEval,
      deltas,
      riichiBonus,
      honbaBonus,
      dealerContinues,
      winnerHand,
      winnerMelds: winner.openMelds.map((m) => ({ ...m })),
    };

    this.riichiSticks = 0;
    this.phase = 'round_over';
  }

  finishByDraw() {
    this.matchStats.roundsPlayed++;
    if (this.players[0].openMelds.length > 0) this.matchStats.playerCallRounds++;

    const tenpaiSeats = [];
    for (let s = 0; s < 4; s++) {
      // 自分の手牌で4枚使い切った純カラ単騎はノーテン扱い（getWaitTileIdsがcounts[t]>=4を除外）
      if (this.getWaitTileIds(s).length > 0) tenpaiSeats.push(s);
    }

    const deltas = [0, 0, 0, 0];
    if (tenpaiSeats.length > 0 && tenpaiSeats.length < 4) {
      const gain = 3000 / tenpaiSeats.length;
      const loss = 3000 / (4 - tenpaiSeats.length);
      for (let s = 0; s < 4; s++) {
        deltas[s] = tenpaiSeats.includes(s) ? gain : -loss;
        this.scores[s] += deltas[s];
      }
    }

    const dealerContinues = tenpaiSeats.includes(this.dealerSeat);
    this.actionLog.unshift(
      `流局（テンパイ：${tenpaiSeats.length > 0 ? tenpaiSeats.map((s) => this.players[s].name).join('・') : 'なし'}）`
    );

    this.roundResult = {
      type: 'draw',
      tenpaiSeats,
      deltas,
      dealerContinues,
    };
    this.phase = 'round_over';
  }

  /**
   * 次の局へ進む（または東風戦終了へ遷移）
   */
  advanceNextRound() {
    if (this.phase !== 'round_over' || !this.roundResult) return;

    const someoneBusted = this.scores.some((sc) => sc < 0);
    if (someoneBusted) {
      this.phase = 'match_over';
      return;
    }

    if (this.roundResult.dealerContinues) {
      this.honba++;
    } else {
      if (this.roundIndex + 1 >= this.totalRounds) {
        this.phase = 'match_over';
        return;
      }
      this.roundIndex++;
      this.dealerSeat = (this.dealerSeat + 1) % 4;
      this.honba = this.roundResult.type === 'draw' ? this.honba + 1 : 0;
    }

    this.startRound();
  }

  getRankings() {
    return [0, 1, 2, 3]
      .map((seat) => ({ seat, name: PLAYER_NAMES[seat], score: this.scores[seat] }))
      .sort((a, b) => b.score - a.score || a.seat - b.seat);
  }
}
