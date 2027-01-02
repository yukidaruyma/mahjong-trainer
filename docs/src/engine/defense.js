/**
 * 守備（ベタオリ安全度）・押し引き・リーチ判断・鳴き（副露）判断エンジン
 * 現代麻雀理論（現物→字牌→壁/ノーチャンス→筋→ワンチャンス→無筋）を厳密実装
 */

import {
  getNumber,
  getSuit,
  isDragon,
  isHonor,
  isSimple,
  isTerminal,
  isTerminalOrHonor,
  tileToShortLabel,
} from './tiles.js';
import { calculateShanten, calculateStandardShanten } from './shanten.js';
import { analyzeBlocks } from './efficiency.js';
import { evaluateWinningHand } from './scoring.js';

/**
 * 特定の相手（主にリーチ者・仕掛け者）に対する牌1枚の安全度を厳密評価
 *
 * @param {number} tileId 評価対象の牌ID (0..33)
 * @param {object} opponent { genbutsuSet: Set<number>, discards: number[], isRiichi: boolean, seatWind: number }
 * @param {number[]} visibleCounts 自分から見えている全牌の枚数（自分の手牌＋全員の河＋副露＋ドラ表示牌）
 * @param {object} opts { doraId, roundWind }
 * @returns {{ score: number, tier: 'safe'|'high'|'mid'|'warn'|'danger', label: string, reason: string }}
 */
/**
 * 非リーチ2副露以上の相手が明確な染め手（混一色・清一色）気配か判定（該当スート 0..2、なければ -1）
 */
function detectOpponentHonitsuSuit(opponent) {
  if (!opponent || opponent.isRiichi) return -1;
  const melds = opponent.openMelds || [];
  if (melds.length < 2) return -1;
  const discards = opponent.discards || [];

  for (let s = 0; s < 3; s++) {
    let hasTargetSuitMeld = false;
    let allMeldsFit = true;
    for (const m of melds) {
      for (const t of m.tiles || []) {
        const id = typeof t === 'number' ? t : t.id;
        if (isHonor(id)) continue;
        if (getSuit(id) === s) hasTargetSuitMeld = true;
        else {
          allMeldsFit = false;
          break;
        }
      }
      if (!allMeldsFit) break;
    }
    if (!allMeldsFit || !hasTargetSuitMeld) continue;

    let sameSuitDiscards = 0;
    let otherNumDiscards = 0;
    for (const d of discards) {
      const id = typeof d === 'number' ? d : d.tile?.id ?? d.id;
      if (id === undefined || isHonor(id)) continue;
      if (getSuit(id) === s) sameSuitDiscards++;
      else otherNumDiscards++;
    }
    if (sameSuitDiscards === 0 && otherNumDiscards >= 3) {
      return s;
    }
  }
  return -1;
}

export function evaluateTileSafetyAgainst(tileId, opponent, visibleCounts, opts = {}) {
  const { doraId = -1, roundWind = 27 } = opts;

  // 1. 現物（相手の河にある牌＋リーチ宣言後に通った牌）→ 安全度100%
  if (opponent.genbutsuSet.has(tileId)) {
    return {
      score: 100,
      tier: 'safe',
      label: '現物',
      reason: '相手の現物（フリテンにより絶対ロンされない安全度100%の牌）',
    };
  }

  const vis = visibleCounts[tileId] || 0;
  const honitsuSuit = detectOpponentHonitsuSuit(opponent);

  // 2. 字牌（現代麻雀の統計放銃率＋ドラペナルティ対応）
  if (isHonor(tileId)) {
    const isYakuhaiForOpp =
      isDragon(tileId) || tileId === opponent.seatWind || tileId === roundWind;
    let hScore = 56;
    let hLabel = '生オタ風';
    let hReason = '生牌のオタ風（両面には当たらないがシャンポン・単騎に注意）';

    if (vis >= 4) {
      return {
        score: 96,
        tier: 'safe',
        label: '4枚見字',
        reason: '4枚すべて見えている字牌（国士無双以外に絶対当たらない）',
      };
    } else if (vis === 3) {
      hScore = 90;
      hLabel = '3枚見字';
      hReason = '3枚見えの字牌（シャンポンにならず単騎にしか当たらない極めて安全な牌）';
    } else if (vis === 2) {
      hScore = isYakuhaiForOpp ? 66 : 76;
      hLabel = isYakuhaiForOpp ? '2枚役牌' : '2枚見字';
      hReason = isYakuhaiForOpp
        ? '2枚見えの役牌（残り2枚でシャンポン高打点リスクがわずかに残るため筋1･9・筋2･8より慎重に）'
        : '2枚見えのオタ風（比較的通りやすい安全候補）';
    } else if (isYakuhaiForOpp) {
      hScore = 40;
      hLabel = '生役牌';
      hReason = '1枚も見えていない役牌（シャンポン・単騎で放銃すると高打点リスクあり）';
    }

    if (honitsuSuit >= 0 && vis <= 2) {
      hScore = Math.max(10, hScore - 8);
      hReason += '（相手の混一色気配に警戒）';
    }

    if (tileId === doraId) {
      hScore = Math.max(5, hScore - 14);
      if (hScore < 40) hLabel = 'ドラ危';
      hReason += '（ドラのため当たると高打点リスク大）';
    }

    const hTier =
      hScore >= 95 ? 'safe' : hScore >= 70 ? 'high' : hScore >= 52 ? 'mid' : hScore >= 32 ? 'warn' : 'danger';
    return { score: hScore, tier: hTier, label: hLabel, reason: hReason };
  }

  // 3. 数牌：筋（スジ）と壁（ノーチャンス / ワンチャンス）をチェック
  const suitBase = getSuit(tileId) * 9;
  const num = getNumber(tileId);
  const g = opponent.genbutsuSet;
  const vAt = (n) => (n >= 1 && n <= 9 ? visibleCounts[suitBase + (n - 1)] || 0 : 0);

  // 筋判定（4・5・6は隣接牌4枚見えの壁による両面否定も合算）
  let isFullSuji = false;
  let isHalfSuji = false;
  if (num <= 3) {
    isFullSuji = g.has(suitBase + (num + 3 - 1)); // 1->4, 2->5, 3->6
  } else if (num >= 7) {
    isFullSuji = g.has(suitBase + (num - 3 - 1)); // 7->4, 8->5, 9->6
  } else {
    // 4, 5, 6 は両側の両面否定が必要（筋または4枚見え壁）
    const low = g.has(suitBase + (num - 3 - 1)) || vAt(num - 1) >= 4 || vAt(num - 2) >= 4;
    const high = g.has(suitBase + (num + 3 - 1)) || vAt(num + 1) >= 4 || vAt(num + 2) >= 4;
    isFullSuji = low && high;
    isHalfSuji = (low || high) && !isFullSuji;
  }

  // 壁（ノーチャンス / 3･7壁 / ワンチャンス）判定
  let isNoChance = false;
  let isWall37 = false;
  let isOneChance = false;
  let wallDesc = '';

  if (num === 1) {
    if (vAt(2) >= 4) {
      isNoChance = true;
      wallDesc = '2が4枚見え（ノーチャンス）';
    } else if (vAt(3) >= 4) {
      isNoChance = true;
      wallDesc = '3が4枚見え（2-3の両面待ちなし）';
    } else if (vAt(2) === 3 || vAt(3) === 3) {
      isOneChance = true;
      wallDesc = 'ワンチャンス';
    }
  } else if (num === 2) {
    if (vAt(3) >= 4) {
      isNoChance = true;
      wallDesc = '3が4枚見え（両面・カンチャンなし）';
    } else if (vAt(4) >= 4) {
      isWall37 = true;
      wallDesc = '4が4枚見え（3-4の両面待ち否定、カンチャン微警戒のみ）';
    } else if (vAt(3) === 3) {
      isOneChance = true;
      wallDesc = '3が3枚見え（ワンチャンス）';
    }
  } else if (num === 3) {
    if (vAt(2) >= 4 && vAt(4) >= 4) {
      isNoChance = true;
      wallDesc = '2と4が4枚見え（順子待ち完全否定）';
    } else if (vAt(4) >= 4) {
      isWall37 = true;
      wallDesc = '4が4枚見え（両面・カンチャンなし、ペンチャン微警戒のみ）';
    }
  } else if (num === 7) {
    if (vAt(6) >= 4 && vAt(8) >= 4) {
      isNoChance = true;
      wallDesc = '6と8が4枚見え（順子待ち完全否定）';
    } else if (vAt(6) >= 4) {
      isWall37 = true;
      wallDesc = '6が4枚見え（両面・カンチャンなし、ペンチャン微警戒のみ）';
    }
  } else if (num >= 4 && num <= 6) {
    if (vAt(num - 1) >= 4 && vAt(num + 1) >= 4) {
      isNoChance = true;
      wallDesc = `${num - 1}と${num + 1}が4枚見え（順子待ち完全否定）`;
    }
  } else if (num === 9) {
    if (vAt(8) >= 4) {
      isNoChance = true;
      wallDesc = '8が4枚見え（ノーチャンス）';
    } else if (vAt(7) >= 4) {
      isNoChance = true;
      wallDesc = '7が4枚見え（7-8の両面待ちなし）';
    } else if (vAt(8) === 3 || vAt(7) === 3) {
      isOneChance = true;
      wallDesc = 'ワンチャンス';
    }
  } else if (num === 8) {
    if (vAt(7) >= 4) {
      isNoChance = true;
      wallDesc = '7が4枚見え（両面・カンチャンなし）';
    } else if (vAt(6) >= 4) {
      isWall37 = true;
      wallDesc = '6が4枚見え（6-7の両面待ち否定、カンチャン微警戒のみ）';
    } else if (vAt(7) === 3) {
      isOneChance = true;
      wallDesc = '7が3枚見え（ワンチャンス）';
    }
  }

  // 序盤（1〜4巡目）の早切り外側牌判定（3切り→1･2、7切り→8･9、2切り→1、8切り→9 は通常無筋より安全寄り）
  const earlyDiscards = (opponent.discards || []).slice(0, 4).map((d) => (typeof d === 'number' ? d : d.tile?.id ?? d.id));
  const earlySuitNums = new Set(
    earlyDiscards
      .filter((id) => id !== undefined && !isHonor(id) && getSuit(id) === getSuit(tileId))
      .map((id) => getNumber(id))
  );
  const isEarlyOutside =
    (num === 1 && (earlySuitNums.has(2) || earlySuitNums.has(3))) ||
    (num === 2 && earlySuitNums.has(3)) ||
    (num === 9 && (earlySuitNums.has(8) || earlySuitNums.has(7))) ||
    (num === 8 && earlySuitNums.has(7));

  // リーチ宣言牌のまたぎ無筋判定（宣言牌と同スートで距離1〜2の無筋は放銃率がわずかに高い）
  const isRiichiMatagi =
    opponent.isRiichi &&
    opponent.riichiTileId !== null &&
    opponent.riichiTileId !== undefined &&
    !isHonor(opponent.riichiTileId) &&
    getSuit(opponent.riichiTileId) === getSuit(tileId) &&
    Math.abs(getNumber(opponent.riichiTileId) - num) >= 1 &&
    Math.abs(getNumber(opponent.riichiTileId) - num) <= 2;

  let score = 20;
  let label = '無筋';
  let reason = '';

  if (isNoChance) {
    if (vis >= 4) {
      score = 96;
      label = '完全壁';
      reason = `${wallDesc}かつ自身も4枚見えのため、順子・シャンポン・単騎すべて否定の超安全牌`;
    } else {
      score = isTerminal(tileId) ? 88 : 82;
      label = '壁(安)';
      reason = `${wallDesc}により順子待ちが否定された高安全牌`;
    }
  } else if (isWall37) {
    score = num === 2 || num === 8 ? 72 : 74;
    label = num === 2 || num === 8 ? '壁2･8' : '壁3･7';
    reason = `${wallDesc}で両面待ちが否定された安全寄りの牌`;
  } else if (isFullSuji) {
    if (num === 1 || num === 9) {
      score = 80;
      label = '筋1･9';
      reason = '端牌の筋（両面待ち否定＋カンチャンなし）で安全度が高い';
    } else if (num === 2 || num === 8) {
      score = 70;
      label = '筋2･8';
      reason = '2・8の筋（両面待ち否定）。カンチャン・シャンポンには微警戒';
    } else if (num === 3 || num === 7) {
      score = 64;
      label = '筋3･7';
      reason = '3・7の筋（両面待ち否定）。ペンチャン・カンチャンに微警戒';
    } else {
      score = 72;
      label = '両筋';
      reason = '両側の筋が通っており両面待ちが完全に否定された牌';
    }
    if (vis >= 4) {
      score = Math.min(92, score + 6);
      reason += '（自身も4枚見えでシャンポン・単騎なし）';
    }
    // リーチ宣言牌の筋（モロ引っ掛け微警戒）：宣言牌と同スートで距離3の筋は通常スジより放銃率がやや上がる
    if (
      opponent.isRiichi &&
      opponent.riichiTileId !== null &&
      opponent.riichiTileId !== undefined &&
      !isHonor(opponent.riichiTileId) &&
      getSuit(opponent.riichiTileId) === getSuit(tileId) &&
      Math.abs(getNumber(opponent.riichiTileId) - num) === 3
    ) {
      const mhPenalty = num === 1 || num === 9 ? 5 : 8;
      score = Math.max(40, score - mhPenalty);
      reason += '（宣言牌の筋・モロ引っ掛け微警戒）';
    }
  } else if (isOneChance) {
    score = isTerminal(tileId) ? 66 : 58;
    label = '壁弱';
    reason = `${wallDesc}で相手の組み合わせ確率が下がっている牌`;
  } else if (isHalfSuji) {
    score = 44;
    label = '片筋';
    reason = '片側のみ筋（もう片側の両面待ちが残るため注意が必要）';
  } else {
    // 完全無筋
    if (num === 1 || num === 9) {
      score = isEarlyOutside ? 56 : 48;
      label = isEarlyOutside ? '外側端' : '無筋端';
      reason = isEarlyOutside
        ? '序盤の早い切り出しの外側にある端牌（順子待ちになりにくく無筋の中では比較的安全）'
        : '無筋だが端牌（1・9）のため中央牌よりは当たりにくい';
    } else if (num === 2 || num === 8) {
      score = isEarlyOutside ? 44 : 34;
      label = isEarlyOutside ? '外側28' : '無筋28';
      reason = isEarlyOutside
        ? '序盤の早い3・7切りの外側にある2・8（通常の無筋2・8より通りやすい）'
        : '無筋の2・8（両面・ペンチャン・カンチャンすべてに当たる危険あり）';
    } else if (num === 3 || num === 7) {
      score = 24;
      label = '危険37';
      reason = '無筋の3・7（両面待ちの急所になりやすく放銃リスクが高い）';
    } else {
      score = 16;
      label = '超危険';
      reason = '無筋の中張牌（4・5・6）は最も両面待ちに当たりやすい超危険牌！';
    }
    if (isRiichiMatagi && !isEarlyOutside) {
      score = Math.max(8, score - 4);
      reason += '（宣言牌のまたぎ筋のため微警戒）';
    }
  }

  // 相手の染め手（混一色・清一色2副露）気配による色別安全度補正
  if (honitsuSuit >= 0) {
    if (getSuit(tileId) === honitsuSuit) {
      score = Math.max(6, score - 12);
      if (score < 40) label = '染め危';
      reason += '（相手の染め手色のため警戒）';
    } else if (score < 78) {
      score = Math.min(78, Math.max(score + 26, 68));
      if (!isNoChance && !isFullSuji) label = '染め外';
      reason += '（相手は他スートの染め手気配のため通りやすい）';
    }
  }

  // ドラ・ドラ周辺ペナルティ（現物以外）
  if (tileId === doraId) {
    score = Math.max(5, score - 14);
    if (score < 40) label = 'ドラ危';
    reason += '（ドラのため当たると高打点リスク大）';
  } else if (doraId >= 0 && !isHonor(doraId) && getSuit(tileId) === getSuit(doraId)) {
    if (Math.abs(getNumber(tileId) - getNumber(doraId)) <= 1 && score < 75) {
      score = Math.max(8, score - 6);
    }
  }

  const tier =
    score >= 95 ? 'safe' : score >= 70 ? 'high' : score >= 52 ? 'mid' : score >= 32 ? 'warn' : 'danger';

  return { score, tier, label, reason };
}

/**
 * 複数の脅威（リーチ者・2副露以上の仕掛け者）に対する各手牌の総合安全度マップを作成
 */
export function evaluateHandSafety(uniqueTileIds, threats, visibleCounts, opts = {}) {
  const safetyMap = new Map();
  if (!threats || threats.length === 0) {
    for (const id of uniqueTileIds) {
      safetyMap.set(id, { score: 100, tier: 'safe', label: '', reason: '現在、強い警戒相手はいません' });
    }
    return safetyMap;
  }

  for (const id of uniqueTileIds) {
    let worst = null;
    for (const opp of threats) {
      const ev = evaluateTileSafetyAgainst(id, opp, visibleCounts, opts);
      // リーチ者 ＞ 3副露以上（ほぼテンパイ確定） ＞ 2副露（やや緩め）
      const meldCount = opp.openMelds?.length || 0;
      const nonRiichiBonus = opp.isRiichi ? 0 : meldCount >= 3 ? 6 : 18;
      const adjustedScore = Math.min(100, ev.score + nonRiichiBonus);
      const adjustedTier =
        adjustedScore >= 95
          ? 'safe'
          : adjustedScore >= 70
          ? 'high'
          : adjustedScore >= 52
          ? 'mid'
          : adjustedScore >= 32
          ? 'warn'
          : 'danger';
      const item = { ...ev, score: adjustedScore, tier: adjustedTier, targetName: opp.name };
      if (!worst || item.score < worst.score) {
        worst = item;
      }
    }
    safetyMap.set(id, worst);
  }
  return safetyMap;
}

/**
 * 押し引き（PUSH / MAWASHI / BETAORI）を現代麻雀の期待値基準で総合判定
 */
export function evaluatePushFold(analysis, threats, safetyMap, opts = {}) {
  const {
    isDealer = false,
    doraCount = 0,
    turn = 8,
    isRiichi = false,
    isMenzen = true,
    isFuriten = false,
    wallRemaining = 40,
    isAllLast = false,
    myRank = 2,
    topLead = 0,
    handCounts = null,
    allOpponents = null,
  } = opts;

  if (!threats || threats.length === 0) {
    return {
      stance: 'NORMAL',
      stanceLabel: '通常進行（牌効率重視）',
      summary: '他家からリーチ等の強い攻撃は来ていません。牌効率と打点バランスを最大化して先制を目指しましょう。',
      recommendedDiscard: analysis.bestCandidate.discard,
      safestDiscards: [],
    };
  }

  const riichiThreats = threats.filter((t) => t.isRiichi);
  const hasDealerRiichi = riichiThreats.some((t) => t.isDealer);
  const hasIppatsuThreat = riichiThreats.some((t) => t.ippatsuAvailable);
  const hasThreeMeldThreat = threats.some((t) => !t.isRiichi && (t.openMelds?.length || 0) >= 3);
  const best = analysis.bestCandidate;

  // 他家全体に対する「複数家共通現物数」と「温存価値（字牌・1/9端牌）」
  const getMultiGenbutsuCount = (id) => {
    if (!Array.isArray(allOpponents) || allOpponents.length === 0) return 0;
    let cnt = 0;
    for (const opp of allOpponents) {
      if (opp.genbutsuSet?.has(id)) cnt++;
    }
    return cnt;
  };

  const getCommonSafeReserveScore = (id) => {
    let reserve = getMultiGenbutsuCount(id) * 10;
    if (isHonor(id)) reserve += 6;
    else if (isTerminal(id)) reserve += 4;
    else {
      const n = getNumber(id);
      if (n === 2 || n === 8) reserve += 2;
    }
    return reserve;
  };

  // 安全度順ランキング（基礎）
  const candByDiscard = new Map((analysis.candidates || []).map((c) => [c.discard, c]));
  const safestDiscards = [...safetyMap.entries()]
    .map(([id, info]) => {
      const c = candByDiscard.get(id);
      const copies = handCounts ? handCounts[id] || 1 : 1;
      const multiGenbutsuCount = getMultiGenbutsuCount(id);
      const reserveScore = getCommonSafeReserveScore(id);
      return {
        id,
        ...info,
        copies,
        multiGenbutsuCount,
        reserveScore,
        _shanten: c ? c.shanten : 99,
        _ukeire: c ? c.ukeireCount : -1,
      };
    })
    .sort((a, b) => b.score - a.score || a._shanten - b._shanten || b._ukeire - a._ukeire);

  // ベタオリ確定時の最適切り順（現代麻雀セオリー）：
  // 1. 現物(100点)があるとき：複数家に通る共通現物は最優先で温存。同じ共通現物数なら形（シャンテン）を壊さない牌を優先し、
  //    さらに同シャンテンなら字牌・端牌を温存してリーチ者専用の中張牌現物から先に切る！
  // 2. 現物がなく非現物（score 55〜96）でしのぐとき：手牌に2枚(対子)・3枚(暗刻)ある牌は1回通せば次巡以降も完全安牌（2〜3巡しのぎ＝トイツ/アンコ落とし）になるため、安全度が同等〜僅差なら複数枚持ちを優先！
  const pickBetaoriDiscard = () => {
    if (safestDiscards.length === 0) return { pick: null, note: '' };
    const top = safestDiscards[0];
    // 現物同士の比較
    if (top.score >= 100) {
      const genbutsuList = safestDiscards.filter((s) => s.score >= 100);
      if (genbutsuList.length >= 2) {
        const sortedGenbutsu = [...genbutsuList].sort(
          (a, b) =>
            a.multiGenbutsuCount - b.multiGenbutsuCount ||
            a._shanten - b._shanten ||
            a.reserveScore - b.reserveScore ||
            b._ukeire - a._ukeire
        );
        const chosen = sortedGenbutsu[0];
        const kept = sortedGenbutsu[sortedGenbutsu.length - 1];
        const note =
          kept.multiGenbutsuCount > chosen.multiGenbutsuCount ||
          (kept._shanten === chosen._shanten && kept.reserveScore > chosen.reserveScore)
            ? `（他家にも通りやすい共通安牌候補の${tileToShortLabel(kept.id)}を温存し、先に${tileToShortLabel(chosen.id)}から処理）`
            : '';
        return { pick: chosen, note };
      }
      return { pick: top, note: '' };
    }
    // 非現物のみ（現物0枚）：トイツ落とし／アンコ落とし（手牌に2〜3枚ある安全寄り牌）で複数巡しのぎを優先
    const multiCandidates = safestDiscards.filter(
      (s) => s.copies >= 2 && s.score >= 56 && top.score - s.score <= 8
    );
    if (multiCandidates.length > 0) {
      multiCandidates.sort((a, b) => b.score + b.copies * 5 - (a.score + a.copies * 5));
      const chosen = multiCandidates[0];
      const dropWord = chosen.copies >= 3 ? 'アンコ落とし（3巡しのぎ）' : 'トイツ落とし（2巡しのぎ）';
      return {
        pick: chosen,
        note: `（現物がないため、1回通せば次巡以降も安全にしのげる${tileToShortLabel(chosen.id)}の${dropWord}が最有力）`,
      };
    }
    return { pick: top, note: '' };
  };

  const betaoriChoice = pickBetaoriDiscard();
  const safest = betaoriChoice.pick || safestDiscards[0];
  const betaoriNote = betaoriChoice.note || '';
  const bestSafety = safetyMap.get(best.discard) || { score: 50, label: '' };

  // 手牌内の完全現物枚数（オリ切れるかの目安）
  const genbutsuTileCount = safestDiscards
    .filter((s) => s.score >= 100)
    .reduce((sum, s) => sum + (s.copies || 1), 0);

  // 安全牌（score >= 70）で現在のシャンテンを維持できる「回し打ち」候補を探索
  const findSafeKeepCandidate = (targetSh, minSafety = 70, minUkeire = 1) => {
    let pick = null;
    for (const c of analysis.candidates || []) {
      if (c.shanten !== targetSh || c.isOpenNoYaku || c.ukeireCount < minUkeire) continue;
      const sf = safetyMap.get(c.discard);
      if (!sf || sf.score < minSafety) continue;
      if (
        !pick ||
        sf.score > pick.safety.score ||
        (sf.score === pick.safety.score && c.ukeireCount > pick.cand.ukeireCount)
      ) {
        pick = { cand: c, safety: sf };
      }
    }
    return pick;
  };

  if (isRiichi) {
    return {
      stance: 'PUSH',
      stanceLabel: 'リーチ中（全ツッパ）',
      summary: 'すでにリーチ宣言済みのため、ツモ切りで勝負を続けます。',
      recommendedDiscard: best.discard,
      safestDiscards: safestDiscards.slice(0, 3),
    };
  }

  // 押し引きスコア計算（プラスなら押し寄り、マイナスならオリ寄り）
  const sh = best.shanten;
  const isGoodWait =
    best.shanten === 0
      ? (best.ukeireKinds >= 2 && best.ukeireCount >= 5) || best.ukeireCount >= 6
      : (best.goodWaitRate ?? 0) >= 0.55;
  const isTenpaiFuriten = Boolean(sh === 0 && (isFuriten || best.isFuritenDiscard));
  const highValue =
    (isMenzen && (doraCount >= 2 || isDealer || (doraCount >= 1 && best.yakuPotential.length >= 2))) ||
    (!isMenzen && (doraCount >= 3 || (doraCount >= 2 && isDealer)));
  const isAllLastTopGuard = isAllLast && myRank === 1 && topLead >= 4000;
  const isAllLastLastPush = isAllLast && myRank === 4;
  const isLateEndgame = wallRemaining <= 12;

  let stance = 'BETAORI';
  let stanceLabel = 'ベタオリ推奨';
  let summary = '';
  let recommendedDiscard = safest ? safest.id : best.discard;

  if (riichiThreats.length === 0) {
    // 副露警戒のみ（リーチなし）
    if (sh === 0 && (best.ukeireCount === 0 || best.isOpenNoYaku)) {
      const reasonTag = best.ukeireCount === 0 ? '空テン（残り待ち0枚）' : '役なしテンパイ';
      stance = bestSafety.score >= 52 ? 'MAWASHI' : 'BETAORI';
      stanceLabel = bestSafety.score >= 52 ? `安全に待ち変え（${reasonTag}）` : `守備重視（${reasonTag}）`;
      summary = `相手が仕掛けを進めており、こちらは${reasonTag}のため無理に危険牌を押す価値がありません。${
        bestSafety.score >= 52
          ? `${tileToShortLabel(best.discard)}切りで安全に手変わりを待ちましょう。`
          : `安全度の高い ${tileToShortLabel(safest.id)}（${safest.label}）からリスクを抑えましょう。`
      }`;
      recommendedDiscard = bestSafety.score >= 52 ? best.discard : safest.id;
    } else if (sh <= 1) {
      if (hasThreeMeldThreat && sh === 1 && bestSafety.score < 32 && doraCount < 2 && !isAllLastLastPush) {
        stance = 'BETAORI';
        stanceLabel = '守備重視（対3副露・危険牌回避）';
        summary = `相手が3副露（ほぼテンパイ確定）しているのに対し、こちらは1シャンテンで危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を切る必要があります。安全度の高い **${tileToShortLabel(safest.id)}（${safest.label}）** からリスクを抑えましょう。`;
        recommendedDiscard = safest.id;
      } else {
        stance = 'PUSH';
        stanceLabel = '押し有利（対仕掛け）';
        summary = isMenzen
          ? '相手は仕掛け中ですが、こちらも戦える形です。ドラや明らかな危険牌以外は基本押して先制リーチを目指しましょう。'
          : '相手は仕掛け中ですが、こちらも戦える形です。ドラや明らかな危険牌以外は基本押して先制アガリを目指しましょう。';
        recommendedDiscard = best.discard;
      }
    } else if ((hasThreeMeldThreat || bestSafety.score < 35) && bestSafety.score < 48) {
      const safeKeep2 = findSafeKeepCandidate(sh, 48, 1);
      if (safeKeep2) {
        stance = 'MAWASHI';
        stanceLabel = 'バランス進行（危険牌回避）';
        summary = `相手が${hasThreeMeldThreat ? '3副露（テンパイ濃厚）' : '強い仕掛け'}を進めているため、危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を避け、安全寄りの **${tileToShortLabel(safeKeep2.cand.discard)}（${safeKeep2.safety.label}）** で${sh}シャンテンを維持しましょう。`;
        recommendedDiscard = safeKeep2.cand.discard;
      } else {
        stance = 'BETAORI';
        stanceLabel = '守備重視（対仕掛け・2シャンテン以下）';
        summary = `相手が${hasThreeMeldThreat ? '3副露（テンパイ濃厚）' : '強い仕掛け'}を進めているのにこちらはまだ${sh}シャンテンです。危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押す価値がないため、安全度の高い **${tileToShortLabel(safest.id)}（${safest.label}）** から守備的に構えましょう。`;
        recommendedDiscard = safest.id;
      }
    } else {
      stance = 'MAWASHI';
      stanceLabel = 'バランス進行';
      summary = '相手が仕掛けを進めています。こちらはまだ2シャンテン以上のため、受け入れを保ちつつ安全度の高い牌から切る意識が大切です。';
      recommendedDiscard = best.discard;
    }
  } else if (sh === 0) {
    // 自分がテンパイ！
    if (best.ukeireCount === 0 || best.isOpenNoYaku) {
      const reasonTag = best.ukeireCount === 0 ? '空テン（残り待ち0枚）' : '役なしテンパイ';
      if (bestSafety.score >= 70) {
        stance = 'MAWASHI';
        stanceLabel = `安全にテンパイ維持（${reasonTag}）`;
        summary = `${reasonTag}ですが、${tileToShortLabel(best.discard)}は安全度が高め（${bestSafety.label}）なので、リスクを抑えつつテンパイ維持・待ち変えを狙えます。`;
        recommendedDiscard = best.discard;
      } else {
        stance = 'BETAORI';
        stanceLabel = `ベタオリ推奨（${reasonTag}対リーチ）`;
        summary = `相手リーチに対してこちらは${reasonTag}のため、危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押す見返りがありません。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** からベタオリしましょう${betaoriNote}。`;
        recommendedDiscard = safest.id;
      }
    } else if (isTenpaiFuriten && !isGoodWait && bestSafety.score < 70 && !isAllLastLastPush) {
      // 愚形フリテンテンパイ（ロン不可）で無筋押しは明確な期待値マイナス！
      const safeTenpai = findSafeKeepCandidate(0, 70, 1);
      if (safeTenpai) {
        stance = 'MAWASHI';
        stanceLabel = '安全に待ち変え（フリテンテンパイ）';
        summary = `フリテン状態（ロン不可）のため危険牌は押せませんが、**${tileToShortLabel(safeTenpai.cand.discard)}（${safeTenpai.safety.label}）** なら安全にテンパイを維持できます。`;
        recommendedDiscard = safeTenpai.cand.discard;
      } else {
        stance = 'BETAORI';
        stanceLabel = 'ベタオリ推奨（愚形フリテン対リーチ）';
        summary = `愚形のフリテンテンパイ（ロン不可・ツモ和了のみ）から相手リーチに危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押すのは期待値大幅マイナスです。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** からオリましょう${betaoriNote}。`;
        recommendedDiscard = safest.id;
      }
    } else if (isAllLastTopGuard && !isGoodWait && bestSafety.score < 52) {
      // オーラス・トップ目の愚形テンパイから無筋押しは放銃逆転リスク大 → オリ推奨！
      stance = 'BETAORI';
      stanceLabel = 'ベタオリ推奨（オーラス・トップ逃げ切り）';
      summary = `オーラスでトップ目のため、愚形テンパイから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押して放銃逆転されるリスクを避けるのが最優先です。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** からオリましょう${betaoriNote}。`;
      recommendedDiscard = safest.id;
    } else if (!isMenzen && !isGoodWait && doraCount <= 1 && bestSafety.score < 40 && !isAllLastLastPush) {
      // 副露（非門前）の安手・愚形（または片アガリ）テンパイはリーチ・裏ドラがなく、無筋押しは期待値マイナス！
      const safeTenpai = findSafeKeepCandidate(0, 70, 1);
      if (safeTenpai) {
        stance = 'MAWASHI';
        stanceLabel = '安全にテンパイ維持（副露愚形）';
        summary = `副露済みの愚形安手テンパイから無筋は押せませんが、**${tileToShortLabel(safeTenpai.cand.discard)}（${safeTenpai.safety.label}）** なら安全にテンパイを維持できます。`;
        recommendedDiscard = safeTenpai.cand.discard;
      } else {
        const reasonKind = best.isOpenKataAgari ? '副露・片アガリ' : '副露・安手愚形';
        stance = 'BETAORI';
        stanceLabel = `ベタオリ推奨（${reasonKind}対リーチ）`;
        summary = `副露済みの愚形安手（ドラ${doraCount}）はリーチや裏ドラによる打点上昇がないため、相手リーチに危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押すのは期待値マイナスです。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** からオリましょう${betaoriNote}。`;
        recommendedDiscard = safest.id;
      }
    } else if (riichiThreats.length >= 2 && !isGoodWait && doraCount < 2 && bestSafety.score < 70 && !isAllLastLastPush) {
      const safeTenpai = findSafeKeepCandidate(0, 80, 1);
      if (safeTenpai) {
        stance = 'MAWASHI';
        stanceLabel = '安全にテンパイ維持（対2人リーチ）';
        summary = `2人リーチ相手ですが、**${tileToShortLabel(safeTenpai.cand.discard)}（${safeTenpai.safety.label}）** なら安全にテンパイ（残り${safeTenpai.cand.ukeireCount}枚）を維持できます。危険牌を押さず安全に構えましょう。`;
        recommendedDiscard = safeTenpai.cand.discard;
      } else {
        const safeWord = safest.score >= 52 ? '安全牌' : '手牌の中で最もマシな牌';
        stance = 'BETAORI';
        stanceLabel = 'ベタオリ推奨（2人リーチ対愚形）';
        summary = `2人からリーチがかかっており放銃リスクが倍増しています。愚形・安手テンパイから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押すのは期待値マイナスのため、${safeWord}（${tileToShortLabel(safest.id)}：${safest.label}）からオリるのが賢明です${betaoriNote}。`;
        recommendedDiscard = safest.id;
      }
    } else if (isGoodWait || highValue || bestSafety.score >= 70 || (isAllLastLastPush && doraCount >= 1)) {
      stance = 'PUSH';
      stanceLabel = isAllLastLastPush && !isGoodWait ? '押し勝負（オーラス・ラス回避）' : '押し推奨（テンパイ勝負）';
      summary = isGoodWait
        ? `こちらは良形テンパイ（残り${best.ukeireCount}枚）！現代麻雀の期待値では、良形テンパイなら相手リーチに対しても押し有利です${hasIppatsuThreat && bestSafety.score < 40 ? '（※一発巡のため打点警戒しつつ勝負）' : ''}。`
        : `高打点（または親番・安全牌切り）のテンパイのため、期待値的に押して勝負する価値が高い局面です。`;
      recommendedDiscard = best.discard;
    } else if (
      (hasDealerRiichi && doraCount <= 1 && bestSafety.score < 40 && !isAllLastLastPush) ||
      (hasIppatsuThreat && doraCount === 0 && bestSafety.score < 28 && genbutsuTileCount >= 2 && !isAllLastLastPush) ||
      (isLateEndgame && doraCount === 0 && bestSafety.score < 28 && genbutsuTileCount >= 1 && !isAllLastLastPush)
    ) {
      const safeWord = safest.score >= 52 ? '安全牌' : '手牌の中で最もマシな牌';
      const causeLabel = hasDealerRiichi
        ? '親リーチ対愚形安手'
        : hasIppatsuThreat
        ? '一発巡・超危険牌回避'
        : '終盤・超危険牌回避';
      stance = 'BETAORI';
      stanceLabel = `ベタオリ推奨（${causeLabel}）`;
      summary = `${
        hasDealerRiichi
          ? '親リーチは放銃時の平均失点が子の約1.5倍と極めて重く'
          : hasIppatsuThreat
          ? '一発巡の放銃は＋1翻で失点が跳ね上がるため'
          : '残りツモが極めて少ない終盤のため'
      }、愚形・安手テンパイから無筋の危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押すのは期待値マイナスです。ここは${safeWord}（${tileToShortLabel(safest.id)}：${safest.label}）でオリましょう${betaoriNote}。`;
      recommendedDiscard = safest.id;
    } else {
      stance = 'MAWASHI';
      stanceLabel = '押し引き境界（テンパイ）';
      const genHint = genbutsuTileCount === 0 ? '（現物が0枚でオリ切りにくいため押し寄りも有力）' : '';
      summary = `愚形テンパイ対リーチの微妙な境界です。押すなら ${tileToShortLabel(best.discard)}切り、安全に引くなら ${tileToShortLabel(safest.id)}（${safest.label}）です${genHint}。`;
      recommendedDiscard = bestSafety.score >= 45 || (genbutsuTileCount === 0 && bestSafety.score >= 30) ? best.discard : safest.id;
    }
  } else if (sh === 1) {
    // イーシャンテン
    const safeMawashi1 = findSafeKeepCandidate(1, 70, 8);
    if (isAllLastTopGuard && bestSafety.score < 70 && (!safeMawashi1 || safeMawashi1.safety.score < 95)) {
      stance = 'BETAORI';
      stanceLabel = 'ベタオリ推奨（オーラス・トップ逃げ切り）';
      summary = `オーラスでトップ目のため、1シャンテンから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押して放銃逆転されるリスクを避けるのが最優先です。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** から徹底してベタオリしましょう${betaoriNote}。`;
      recommendedDiscard = safest.id;
    } else if (bestSafety.score >= 70) {
      stance = 'MAWASHI';
      stanceLabel = isGoodWait ? '安全に押し（好形1シャンテン）' : '安全牌切り（1シャンテン維持）';
      summary = `最善の ${tileToShortLabel(best.discard)} は安全度が高め（${bestSafety.label}）なので、リスクを抑えながらテンパイを目指せます。`;
      recommendedDiscard = best.discard;
    } else if (safeMawashi1) {
      stance = 'MAWASHI';
      stanceLabel = '安全牌で回し打ち（1シャンテン維持）';
      summary = `牌効率最善の ${tileToShortLabel(best.discard)}（${bestSafety.label}）は危険ですが、**${tileToShortLabel(safeMawashi1.cand.discard)}（${safeMawashi1.safety.label}）** ならリスクを抑えつつ1シャンテン（有効牌${safeMawashi1.cand.ukeireCount}枚）を維持できます。`;
      recommendedDiscard = safeMawashi1.cand.discard;
    } else if (
      highValue &&
      isGoodWait &&
      turn <= 12 &&
      !isLateEndgame &&
      riichiThreats.length === 1 &&
      !hasDealerRiichi &&
      !(hasIppatsuThreat && bestSafety.score < 32)
    ) {
      const safeWord = safest.score >= 52 ? '安全牌' : '比較的安全な牌';
      stance = 'MAWASHI';
      stanceLabel = '回し打ち・勝負検討';
      summary = `こちらは高打点の良形イーシャンテン。子リーチに対して勝負する手もありますが、${safeWord}（${tileToShortLabel(safest.id)}：${safest.label}）で形を崩さず回せるか確認しましょう。`;
      recommendedDiscard = bestSafety.score >= 35 ? best.discard : safest.id;
    } else {
      const extraReason = hasDealerRiichi
        ? '親リーチに対して'
        : hasIppatsuThreat
        ? '一発巡の相手リーチに対して'
        : isLateEndgame
        ? '残りツモの少ない終盤に'
        : '相手のリーチに対し、';
      stance = 'BETAORI';
      stanceLabel = 'ベタオリ推奨（1シャンテン対リーチ）';
      summary = `${extraReason}イーシャンテンから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を切るのは期待値マイナスになりやすいです。最も安全な **${tileToShortLabel(safest.id)}（${safest.label}）** からベタオリしましょう${betaoriNote}。`;
      recommendedDiscard = safest.id;
    }
  } else {
    // 2シャンテン以下 → ほぼ100%ベタオリ！
    stance = 'BETAORI';
    stanceLabel = '完全ベタオリ推奨';
    summary = `相手がリーチしているのにこちらはまだ${sh}シャンテンです。無筋を押すのは大幅なマイナスになるため、最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** から徹底してベタオリしましょう${betaoriNote}。`;
    recommendedDiscard = safest.id;
  }

  return {
    stance,
    stanceLabel,
    summary,
    recommendedDiscard,
    safestDiscards: safestDiscards.slice(0, 4),
    betaoriNote,
    genbutsuTileCount,
  };
}

/**
 * テンパイ時のリーチ vs ダマテン判断（空テン・フリテン・片アガリも厳密考慮）
 */
export function evaluateRiichiDecision(bestCandidate, opts = {}) {
  const {
    doraCount = 0,
    hasNaturalYaku = false,
    allWaitsHaveYaku = hasNaturalYaku,
    opponentRiichiCount = 0,
    isDealer = false,
    isFuriten = false,
    wallRemaining = 40,
    isAllLast = false,
    myRank = 2,
    topLead = 0,
  } = opts;
  const isGoodWait =
    (bestCandidate.ukeireKinds >= 2 && bestCandidate.ukeireCount >= 5) || bestCandidate.ukeireCount >= 6;

  // 0. 空テン（残り待ち牌0枚）は絶対リーチ非推奨
  if (bestCandidate.ukeireCount === 0) {
    return {
      recommend: 'DAMA',
      label: 'リーチ非推奨（空テン・残り0枚）',
      reason: '待ち牌がすでに4枚すべて見えている「空テン」のため、このままリーチしてもアガれません。ダマで待ち変えや流局テンパイ維持を狙いましょう。',
    };
  }

  // 1. フリテン時の判断
  if (isFuriten) {
    if (isGoodWait && bestCandidate.ukeireCount >= 4) {
      return {
        recommend: 'RIICHI',
        label: 'フリテンリーチ有力（良形・ツモ勝負）',
        reason: `フリテン中（ロン不可・ツモ和了のみ）ですが、残り${bestCandidate.ukeireCount}枚の良形待ちなのでリーチして高打点ツモと他家への抑止力を狙う価値が高いです。`,
      };
    }
    return {
      recommend: 'DAMA',
      label: 'ダマテン推奨（フリテン・待ち変え優先）',
      reason: 'フリテン状態（ロン不可）かつ待ち枚数が少ないため、リーチで手牌を固定せずダマで手変わり（フリテン解消・良形変化）を待つのが有利です。',
    };
  }

  // 2. 役なし / 片アガリ（一部の待ちで役がない）
  if (!hasNaturalYaku) {
    return {
      recommend: 'RIICHI',
      label: '即リーチ推奨（役なし）',
      reason: 'ダマテンでは役がなくロンできません。即リーチでアガリと裏ドラ・一発を狙いましょう。',
    };
  }
  if (!allWaitsHaveYaku && opponentRiichiCount === 0) {
    return {
      recommend: 'RIICHI',
      label: '即リーチ推奨（片アガリ解消）',
      reason: 'ダマテンだと一部の待ち牌で役が成立しない（片アガリ）ため、リーチしてどの待ちでも確実にアガれるようにするのが有利です。',
    };
  }

  if (isAllLast && myRank === 1 && topLead >= 2000 && hasNaturalYaku && allWaitsHaveYaku && opponentRiichiCount === 0) {
    return {
      recommend: 'DAMA',
      label: 'ダマテン有力（オーラス・トップ逃げ切り）',
      reason: 'オーラスでトップ目のため、リーチ棒1,000点を供託して他家を警戒させるより、役ありダマテンで確実にアガリ切ってトップを確定させるのがセオリーです。',
    };
  }

  if (wallRemaining <= 7 && hasNaturalYaku && allWaitsHaveYaku && opponentRiichiCount === 0) {
    return {
      recommend: 'DAMA',
      label: 'ダマテン有力（終盤・残りツモ僅か）',
      reason: '残り山が極めて少なくリーチ棒1,000点を回収できるツモ回数が限られるため、すでに役があるならダマテンで出アガリと流局テンパイ維持を狙う方が期待値が高いです。',
    };
  }

  if (doraCount >= 3 && hasNaturalYaku && opponentRiichiCount === 0) {
    return {
      recommend: 'DAMA',
      label: 'ダマテン有力（満貫確定級）',
      reason: 'すでに役あり＋ドラ3枚以上の満貫クラスのため、他家に警戒されず出アガリ率を高めるダマテンも有力です。',
    };
  }

  if (opponentRiichiCount === 0) {
    return {
      recommend: 'RIICHI',
      label: '先制即リーチ推奨',
      reason: isGoodWait
        ? '良形先制テンパイです。現代麻雀では先制リーチで打点アップと他家への抑止力を得る期待値が非常に高いです。'
        : '先制テンパイなら愚形でも基本は即リーチがセオリーです。相手の手を止めて主導権を取りましょう。',
    };
  }

  if (opponentRiichiCount >= 2) {
    if (isGoodWait || doraCount >= 2) {
      return {
        recommend: 'RIICHI',
        label: '追いかけリーチ有力（対2人リーチ・勝負手）',
        reason: '2人リーチ相手でも良形または高打点（ドラ2以上）の勝負手なら、リーチで打点を引き上げてめくり合う価値があります。',
      };
    }
    return {
      recommend: 'DAMA',
      label: 'ダマテン／オリ検討（対2人リーチ）',
      reason: '2人リーチに対して愚形・安手で追いかけリーチすると放銃リスクが非常に高くなります。危険牌を引いたらオリられるダマテンが安全です。',
    };
  }

  if (isGoodWait || isDealer || doraCount >= 1) {
    return {
      recommend: 'RIICHI',
      label: '追いかけリーチ推奨',
      reason: '先制リーチ相手でも良形・打点ありなら追いかけリーチでめくり合うのが期待値プラスです。',
    };
  }

  return {
    recommend: 'DAMA',
    label: 'ダマテン検討（対先制リーチ）',
    reason: '相手が先制リーチ中でこちらは愚形・安手のため、危険牌を引いたらオリられるダマテンも有力な選択です。',
  };
}

/**
 * 鳴き直後の食い替え禁止牌ID集合を算出
 */
function computeKuikaeForbiddenIds(callOption) {
  const forbidden = new Set([callOption.targetTileId]);
  if (callOption.type === 'chi' && Array.isArray(callOption.meldTiles) && callOption.meldTiles.length === 3) {
    const nums = callOption.meldTiles.map((id) => getNumber(id)).sort((a, b) => a - b);
    const suitBase = getSuit(callOption.targetTileId) * 9;
    const calledNum = getNumber(callOption.targetTileId);
    if (calledNum === nums[0] && nums[2] < 9) {
      forbidden.add(suitBase + nums[2]);
    } else if (calledNum === nums[2] && nums[0] > 1) {
      forbidden.add(suitBase + nums[0] - 2);
    }
  }
  return forbidden;
}

/**
 * 対々和（トイトイ）の厳密シャンテン数を算出
 */
function calcToitoiShanten(counts, openPonCount) {
  const need = Math.max(0, 4 - openPonCount);
  let koutsu = 0;
  let pairs = 0;
  for (let i = 0; i < 34; i++) {
    if (counts[i] >= 3) koutsu++;
    else if (counts[i] === 2) pairs++;
  }
  const remMelds = Math.max(0, need - koutsu);
  const usedPairs = Math.min(pairs, remMelds);
  const hasHead = pairs > usedPairs || (remMelds === 0 && pairs >= 1) ? 1 : 0;
  return 2 * remMelds - usedPairs - hasHead;
}

/**
 * 一気通貫（123+456+789）が副露＋手牌で確定しているか判定
 */
function hasConfirmedIttsu(counts, openMeldsList) {
  const hasShuntsu = (base) => {
    if (
      openMeldsList.some(
        (m) => m.type === 'shuntsu' && m.tiles[0] === base && m.tiles[1] === base + 1 && m.tiles[2] === base + 2
      )
    ) {
      return true;
    }
    return counts[base] >= 1 && counts[base + 1] >= 1 && counts[base + 2] >= 1;
  };
  for (let s = 0; s < 3; s++) {
    const b = s * 9;
    if (hasShuntsu(b) && hasShuntsu(b + 3) && hasShuntsu(b + 6)) return true;
  }
  return false;
}

/**
 * 三色同順が副露＋手牌で確定しているか判定
 */
function hasConfirmedSanshoku(counts, openMeldsList) {
  const hasShuntsu = (base) => {
    if (
      openMeldsList.some(
        (m) => m.type === 'shuntsu' && m.tiles[0] === base && m.tiles[1] === base + 1 && m.tiles[2] === base + 2
      )
    ) {
      return true;
    }
    return counts[base] >= 1 && counts[base + 1] >= 1 && counts[base + 2] >= 1;
  };
  for (let n = 0; n <= 6; n++) {
    if (hasShuntsu(n) && hasShuntsu(9 + n) && hasShuntsu(18 + n)) return true;
  }
  return false;
}

/**
 * 鳴き（ポン・チー）の推奨判断（門前時／副露済み・食い替え禁止・場見え残枚数・フリテン・対リーチ安全度・役シャンテンを厳密考慮）
 */
export function evaluateCallDecision(closedCounts, openMelds, callOption, opts = {}) {
  const {
    doraId = -1,
    redFiveCount = 0,
    redFiveIdsInHand = null,
    calledTileIsRed = false,
    seatWind = 27,
    roundWind = 27,
    turn = 6,
    opponentRiichiCount = 0,
    visibleCounts = null,
    myDiscardIds = null,
    threats = null,
    isDealer = false,
    forbiddenDiscards = null,
  } = opts;

  const alreadyOpen = openMelds.length > 0;
  const currentShDetail = calculateShanten(closedCounts, openMelds.length);
  const currentSh = currentShDetail.shanten;
  const callName = callOption.type === 'pon' ? 'ポン' : 'チー';
  const tileId = callOption.targetTileId;

  // 0a. すでに手牌に暗刻（3枚）として揃っている牌の4枚目ポンは絶対に悪手
  if (callOption.type === 'pon' && (closedCounts[tileId] || 0) >= 3) {
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（すでに暗刻あり）',
      reason: `手牌にすでに${tileToShortLabel(tileId)}が暗刻（3枚）として揃っています。4枚目をポンすると門前と暗刻を崩すうえ、残った1枚が食い替え禁止になって損するためスルーが正解です。`,
      metrics: { minSh: currentSh + 1, bestUkeire: 0, isGoodWait: false, allWaitsYaku: false, doraAfter: 0 },
    };
  }

  const normalizedOpenMelds = openMelds.map((m) => ({
    type: m.type === 'pon' || m.type === 'koutsu' ? 'koutsu' : 'shuntsu',
    tiles: m.tiles.map((t) => (typeof t === 'number' ? t : t.id)).sort((a, b) => a - b),
  }));
  const nextOpenMelds = [
    ...normalizedOpenMelds,
    {
      type: callOption.type === 'pon' ? 'koutsu' : 'shuntsu',
      tiles: callOption.meldTiles.slice().sort((a, b) => a - b),
    },
  ];

  // 鳴き後の残り枚数参照テーブル（visibleCounts未指定時は手牌＋副露＋鳴き牌から算出）
  const visCounts = visibleCounts
    ? visibleCounts.slice()
    : (() => {
        const v = closedCounts.slice();
        for (const m of normalizedOpenMelds) {
          for (const id of m.tiles) v[id]++;
        }
        v[tileId]++;
        return v;
      })();

  // 食い替え禁止牌を除外した合法打牌一覧
  const forbidden = forbiddenDiscards || computeKuikaeForbiddenIds(callOption);
  const afterCounts = closedCounts.slice();
  for (const id of callOption.consumeIds) afterCounts[id]--;

  const legalDiscards = [];
  for (let d = 0; d < 34; d++) {
    if (afterCounts[d] > 0 && !forbidden.has(d)) legalDiscards.push(d);
  }
  if (legalDiscards.length === 0) {
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（食い替え手詰まり）',
      reason: '鳴いた直後に食い替え禁止以外の合法打牌が残らないため鳴けません。',
      metrics: { minSh: 99, bestUkeire: 0, isGoodWait: false, allWaitsYaku: false, doraAfter: 0 },
    };
  }

  // ドラ総数（鳴き後・打牌前）と「特定牌dを切った後の実質ドラ枚数」
  let doraTotalBeforeDiscard = redFiveCount + (calledTileIsRed ? 1 : 0);
  if (doraId >= 0) {
    doraTotalBeforeDiscard += closedCounts[doraId] || 0;
    if (tileId === doraId) doraTotalBeforeDiscard++;
    for (const m of normalizedOpenMelds) {
      for (const id of m.tiles) {
        if (id === doraId) doraTotalBeforeDiscard++;
      }
    }
  }
  const redFiveSet = Array.isArray(redFiveIdsInHand) ? new Set(redFiveIdsInHand) : null;
  const doraAfterDiscard = (d) => {
    let dt = doraTotalBeforeDiscard;
    if (d === doraId) dt--;
    if (redFiveSet && redFiveSet.has(d) && afterCounts[d] === 1) dt--;
    return Math.max(0, dt);
  };

  // 合法打牌ごとのシャンテン数と受け入れ枚数（残枚数ベース）を算出
  let minShAfter = 99;
  const discardShMap = new Map();
  for (const d of legalDiscards) {
    afterCounts[d]--;
    const sh = calculateShanten(afterCounts, nextOpenMelds.length).shanten;
    discardShMap.set(d, sh);
    if (sh < minShAfter) minShAfter = sh;
    afterCounts[d]++;
  }

  const calcUkeireAfterDiscard = (d, sh) => {
    afterCounts[d]--;
    let uke = 0;
    for (let w = 0; w < 34; w++) {
      if (afterCounts[w] >= 4) continue;
      const rem = Math.max(0, 4 - (visCounts[w] || 0));
      if (rem === 0) continue;
      afterCounts[w]++;
      if (calculateShanten(afterCounts, nextOpenMelds.length).shanten < sh) uke += rem;
      afterCounts[w]--;
    }
    afterCounts[d]++;
    return uke;
  };

  let bestLegalUkeire = 0;
  let bestLegalDoraAfter = doraTotalBeforeDiscard;
  for (const d of legalDiscards) {
    if (discardShMap.get(d) !== minShAfter) continue;
    const uke = calcUkeireAfterDiscard(d, minShAfter);
    const da = doraAfterDiscard(d);
    if (uke > bestLegalUkeire || (uke === bestLegalUkeire && da > bestLegalDoraAfter)) {
      bestLegalUkeire = uke;
      bestLegalDoraAfter = da;
    }
  }

  // テンパイ形の厳密検証ヘルパー（待ち残枚数・役成立・片アガリ・フリテン）
  const inspectTenpai = (counts13, meldsList, extraRiverTileId = -1) => {
    let totalWaitKinds = 0;
    let totalWaitTiles = 0;
    let validWaitKinds = 0;
    let validWaitTiles = 0;
    let liveWaitKinds = 0;
    let liveValidWaitKinds = 0;
    let isFuriten = false;
    const isMenzenCheck = meldsList.length === 0;

    for (let w = 0; w < 34; w++) {
      if (counts13[w] >= 4) continue;
      counts13[w]++;
      if (calculateShanten(counts13, meldsList.length).shanten === -1) {
        totalWaitKinds++;
        const rem = Math.max(0, 4 - (visCounts[w] || 0));
        totalWaitTiles += rem;
        if (rem > 0) liveWaitKinds++;
        if ((myDiscardIds && myDiscardIds.has(w)) || extraRiverTileId === w) {
          isFuriten = true;
        }
        const ev = evaluateWinningHand(counts13, {
          openMelds: meldsList,
          winTile: w,
          isTsumo: false,
          isMenzen: isMenzenCheck,
          isRiichi: false,
          seatWind,
          roundWind,
        });
        if (ev.isValid) {
          validWaitKinds++;
          validWaitTiles += rem;
          if (rem > 0) liveValidWaitKinds++;
        }
      }
      counts13[w]--;
    }

    const isGoodWait = (liveValidWaitKinds >= 2 && validWaitTiles >= 5) || validWaitTiles >= 6;
    return {
      totalWaitKinds,
      totalWaitTiles,
      validWaitKinds,
      validWaitTiles,
      hasAnyYakuWait: validWaitKinds > 0,
      hasLiveYakuWait: validWaitTiles > 0,
      allWaitsHaveYaku: totalWaitKinds > 0 && validWaitKinds === totalWaitKinds,
      allLiveWaitsHaveYaku: liveWaitKinds > 0 && liveValidWaitKinds === liveWaitKinds,
      isFuriten,
      isGoodWait,
    };
  };

  // 相手リーチ警戒時の打牌安全度マップ（evaluatePushFoldと完全整合させる）
  const activeThreats = Array.isArray(threats) ? threats : [];
  const riichiThreats = activeThreats.filter((t) => t.isRiichi);
  const actualRiichiCount = Math.max(opponentRiichiCount, riichiThreats.length);
  const hasDealerRiichi = riichiThreats.some((t) => t.isDealer);
  const hasIppatsuThreat = riichiThreats.some((t) => t.ippatsuAvailable);
  const safetyMapAfter =
    activeThreats.length > 0
      ? evaluateHandSafety(legalDiscards, activeThreats, visCounts, { doraId, roundWind })
      : null;

  const wouldBetaoriOnTenpaiDiscard = (tpInfo, doraAfter, dSafety) => {
    if (actualRiichiCount === 0) return false;
    if (!tpInfo.hasLiveYakuWait) return dSafety < 70;
    // 鳴いた後は必ず非門前（副露済み）：相手リーチ対して安手愚形（ドラ0〜1）やフリテン愚形へ鳴くのは
    // 安全牌（現物・壁・筋など安全度70以上）を切れる場合のみとし、evaluatePushFold と数学的に完全整合させる
    if (tpInfo.isFuriten && !tpInfo.isGoodWait && dSafety < 70) return true;
    if (!tpInfo.isGoodWait && doraAfter <= 1 && dSafety < 70) return true;
    if (actualRiichiCount >= 2 && !tpInfo.isGoodWait && doraAfter < 2 && dSafety < 70) return true;
    if (hasDealerRiichi && !tpInfo.isGoodWait && doraAfter <= 1 && dSafety < 70) return true;
    if (hasIppatsuThreat && !tpInfo.isGoodWait && doraAfter === 0 && dSafety < 70) return true;
    return false;
  };

  const improvesShanten = minShAfter < currentSh;
  const isYakuhaiTile = (id) => isDragon(id) || id === seatWind || id === roundWind;
  const isYakuhaiPon = callOption.type === 'pon' && isYakuhaiTile(tileId);
  const isDoubleWindPon = isYakuhaiPon && tileId === seatWind && tileId === roundWind;

  // すでに副露で役牌のポンが確定しているか
  const hasConfirmedYakuhai = normalizedOpenMelds.some(
    (m) => m.type === 'koutsu' && isYakuhaiTile(m.tiles[0])
  );

  // 役別の厳密シャンテン計算（喰いタン・混一色・対々和・一通・三色）
  const meldsAllSimple = nextOpenMelds.every((m) => m.tiles.every((id) => isSimple(id)));
  let tanyaoMinShAfter = 99;
  if (meldsAllSimple) {
    for (const d of legalDiscards) {
      const simpleOnly = afterCounts.slice();
      simpleOnly[d]--;
      for (let i = 0; i < 34; i++) {
        if (isTerminalOrHonor(i)) simpleOnly[i] = 0;
      }
      const sh = calculateStandardShanten(simpleOnly, nextOpenMelds.length);
      if (sh < tanyaoMinShAfter) tanyaoMinShAfter = sh;
    }
  }
  const tanyaoShBefore = (() => {
    if (!normalizedOpenMelds.every((m) => m.tiles.every((id) => isSimple(id)))) return 99;
    const simpleBefore = closedCounts.slice();
    for (let i = 0; i < 34; i++) {
      if (isTerminalOrHonor(i)) simpleBefore[i] = 0;
    }
    return calculateStandardShanten(simpleBefore, normalizedOpenMelds.length);
  })();
  const tanyaoAdvances = meldsAllSimple && tanyaoMinShAfter < Math.min(currentSh, tanyaoShBefore);

  let honitsuMinShAfter = 99;
  let honitsuShBefore = 99;
  for (let s = 0; s < 3; s++) {
    if (!nextOpenMelds.every((m) => m.tiles.every((id) => isHonor(id) || getSuit(id) === s))) continue;
    const beforeSuit = closedCounts.slice();
    for (let i = 0; i < 27; i++) {
      if (getSuit(i) !== s) beforeSuit[i] = 0;
    }
    const shB = calculateStandardShanten(beforeSuit, normalizedOpenMelds.length);
    if (shB < honitsuShBefore) honitsuShBefore = shB;
    for (const d of legalDiscards) {
      const suitOnly = afterCounts.slice();
      suitOnly[d]--;
      for (let i = 0; i < 27; i++) {
        if (getSuit(i) !== s) suitOnly[i] = 0;
      }
      const sh = calculateStandardShanten(suitOnly, nextOpenMelds.length);
      if (sh < honitsuMinShAfter) honitsuMinShAfter = sh;
    }
  }
  const honitsuAdvances = honitsuMinShAfter < Math.min(currentSh, honitsuShBefore);

  const allMeldsAreKoutsu = nextOpenMelds.every((m) => m.type === 'koutsu');
  let toitoiMinShAfter = 99;
  let toitoiShBefore = 99;
  if (allMeldsAreKoutsu) {
    toitoiShBefore = calcToitoiShanten(closedCounts, normalizedOpenMelds.length);
    for (const d of legalDiscards) {
      afterCounts[d]--;
      const sh = calcToitoiShanten(afterCounts, nextOpenMelds.length);
      if (sh < toitoiMinShAfter) toitoiMinShAfter = sh;
      afterCounts[d]++;
    }
  }
  const toitoiAdvances = allMeldsAreKoutsu && toitoiMinShAfter < toitoiShBefore;

  let confirmedIttsuAfter = false;
  let confirmedSanshokuAfter = false;
  for (const d of legalDiscards) {
    if (discardShMap.get(d) !== minShAfter) continue;
    afterCounts[d]--;
    if (hasConfirmedIttsu(afterCounts, nextOpenMelds)) confirmedIttsuAfter = true;
    if (hasConfirmedSanshoku(afterCounts, nextOpenMelds)) confirmedSanshokuAfter = true;
    afterCounts[d]++;
  }

  const hasYakuhaiPairOrKoutsu =
    hasConfirmedYakuhai ||
    isYakuhaiPon ||
    [27, 28, 29, 30, 31, 32, 33].some((id) => isYakuhaiTile(id) && afterCounts[id] >= 2);

  const baseMetrics = {
    minSh: minShAfter,
    bestUkeire: bestLegalUkeire,
    isGoodWait: false,
    allWaitsYaku: hasConfirmedYakuhai || isYakuhaiPon || confirmedIttsuAfter || confirmedSanshokuAfter,
    doraAfter: bestLegalDoraAfter,
  };

  // 0. すでにテンパイ済み（currentSh === 0）の場合：無駄鳴き・良形崩しを防止しつつ、役なし/空テン解消・大幅待ち拡大のみ検討
  if (currentSh === 0) {
    if (!alreadyOpen) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（すでに門前テンパイ）',
        reason: 'すでに門前でテンパイしているため、ここで鳴くとリーチ・ツモ・平和・裏ドラの権利を失ってしまいます。スルーして門前テンパイを維持しましょう。',
        metrics: baseMetrics,
      };
    }

    const beforeTenpai = inspectTenpai(closedCounts.slice(), normalizedOpenMelds);
    let bestAfter = null;
    if (minShAfter === 0) {
      for (const d of legalDiscards) {
        if (discardShMap.get(d) !== 0) continue;
        afterCounts[d]--;
        const tp = inspectTenpai(afterCounts, nextOpenMelds, d);
        afterCounts[d]++;
        const da = doraAfterDiscard(d);
        const sf = safetyMapAfter ? safetyMapAfter.get(d)?.score ?? 50 : 60;
        const betaori = wouldBetaoriOnTenpaiDiscard(tp, da, sf);
        const item = { d, tp, da, sf, betaori };
        if (
          !bestAfter ||
          (item.tp.hasLiveYakuWait ? 1 : 0) !== (bestAfter.tp.hasLiveYakuWait ? 1 : 0)
            ? item.tp.hasLiveYakuWait
            : (item.betaori ? 0 : 1) !== (bestAfter.betaori ? 0 : 1)
            ? !item.betaori
            : (item.tp.allLiveWaitsHaveYaku ? 1 : 0) !== (bestAfter.tp.allLiveWaitsHaveYaku ? 1 : 0)
            ? item.tp.allLiveWaitsHaveYaku
            : (item.tp.isFuriten ? 0 : 1) !== (bestAfter.tp.isFuriten ? 0 : 1)
            ? !item.tp.isFuriten
            : item.tp.validWaitTiles !== bestAfter.tp.validWaitTiles
            ? item.tp.validWaitTiles > bestAfter.tp.validWaitTiles
            : item.sf > bestAfter.sf
        ) {
          bestAfter = item;
        }
      }
    }

    if (bestAfter && bestAfter.tp.hasLiveYakuWait && !bestAfter.betaori) {
      const m = {
        minSh: 0,
        bestUkeire: bestAfter.tp.validWaitTiles,
        isGoodWait: bestAfter.tp.isGoodWait,
        allWaitsYaku: bestAfter.tp.allWaitsHaveYaku,
        doraAfter: bestAfter.da,
      };
      // 鳴く前が役なしテンパイ・空テン（役あり待ち残0枚）だった場合 → 役ありテンパイへ転換！
      if (!beforeTenpai.hasLiveYakuWait) {
        return {
          recommend: 'CALL',
          label: `${callName}推奨（役ありテンパイへ転換）`,
          reason: !beforeTenpai.hasAnyYakuWait
            ? `現在は副露済みの役なしテンパイでアガれない状態ですが、${callName}することでアガリ役が成立するテンパイ（残り${bestAfter.tp.validWaitTiles}枚）へ転換できます。`
            : `現在の待ちはすでに場に見え切っている（残り0枚）ため、${callName}してアガリ可能な待ち（残り${bestAfter.tp.validWaitTiles}枚）へ変えるのが有利です。`,
          metrics: m,
        };
      }
      // 片アガリ解消（役あり待ちが減らない場合）
      if (
        !beforeTenpai.allLiveWaitsHaveYaku &&
        bestAfter.tp.allLiveWaitsHaveYaku &&
        bestAfter.tp.validWaitTiles >= beforeTenpai.validWaitTiles
      ) {
        return {
          recommend: 'CALL',
          label: `${callName}推奨（片アガリ解消）`,
          reason: `現在の片アガリ状態から、${callName}することでどの待ちでも確実に役が付くテンパイ（残り${bestAfter.tp.validWaitTiles}枚）へ改善できます。`,
          metrics: m,
        };
      }
      // 待ち枚数の明確な拡大（フリテン悪化なし）
      if (
        bestAfter.tp.validWaitTiles >= beforeTenpai.validWaitTiles + 3 &&
        (!bestAfter.tp.isFuriten || beforeTenpai.isFuriten)
      ) {
        return {
          recommend: 'CALL',
          label: `${callName}検討（待ち拡大）`,
          reason: `すでにテンパイしていますが、${callName}することで役あり待ちが ${beforeTenpai.validWaitTiles}枚 → ${bestAfter.tp.validWaitTiles}枚 へ大きく広がるため、よりアガリやすい形へ変化させる価値があります。`,
          metrics: m,
        };
      }
    }

    return {
      recommend: 'SKIP',
      label: 'スルー推奨（すでにテンパイ済み）',
      reason: 'すでにテンパイしているため、ここで鳴いても待ちが広がらず手牌が短くなって守備力が下がります。そのままアガリ牌を待つのが基本です。',
      metrics: baseMetrics,
    };
  }

  // 1. 相手リーチ中でテンパイしない仕掛けは守備力が落ちるためスルー
  if (actualRiichiCount > 0 && minShAfter > 0) {
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（相手リーチ中）',
      reason: '相手がリーチ中で鳴いてもテンパイしないため、手牌を短くするとベタオリできなくなります。ここはスルーが安全です。',
      metrics: baseMetrics,
    };
  }

  // 1b. 非リーチでも3副露（テンパイ濃厚）や強い仕掛け相手に対し、鳴いても2シャンテン以下で安全打牌がないならスルー
  const hasThreeMeldThreat = activeThreats.some((t) => !t.isRiichi && (t.openMelds?.length || 0) >= 3);
  if (activeThreats.length > 0 && actualRiichiCount === 0 && minShAfter >= 2 && safetyMapAfter) {
    const minShDiscards = legalDiscards.filter((d) => discardShMap.get(d) === minShAfter);
    const hasSafeAfter = minShDiscards.some((d) => (safetyMapAfter.get(d)?.score ?? 50) >= 48);
    if (!hasSafeAfter && (hasThreeMeldThreat || minShDiscards.every((d) => (safetyMapAfter.get(d)?.score ?? 50) < 35))) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（対強い仕掛け・遠い手）',
        reason: `相手が${hasThreeMeldThreat ? '3副露（テンパイ濃厚）' : '強い仕掛け'}を進めており、鳴いてもまだ${minShAfter}シャンテンで危険牌を切る必要があるため、手牌を短くせず守備重視でスルーするのが有利です。`,
        metrics: baseMetrics,
      };
    }
  }

  // 2. 鳴いて即テンパイ（1シャンテン以上から0シャンテンへ進む場合：役・残枚数・フリテン・対リーチ安全度を厳密検証！）
  if (currentSh > 0 && minShAfter === 0) {
    let bestTenpai = null;
    for (const d of legalDiscards) {
      if (discardShMap.get(d) !== 0) continue;
      afterCounts[d]--;
      const tp = inspectTenpai(afterCounts, nextOpenMelds, d);
      afterCounts[d]++;
      const da = doraAfterDiscard(d);
      const sf = safetyMapAfter ? safetyMapAfter.get(d)?.score ?? 50 : 60;
      const betaori = wouldBetaoriOnTenpaiDiscard(tp, da, sf);
      const item = { d, tp, da, sf, betaori };

      const isBetter = (a, b) => {
        if (!b) return true;
        if (a.tp.hasLiveYakuWait !== b.tp.hasLiveYakuWait) return a.tp.hasLiveYakuWait;
        if (a.tp.hasAnyYakuWait !== b.tp.hasAnyYakuWait) return a.tp.hasAnyYakuWait;
        if (a.betaori !== b.betaori) return !a.betaori;
        if (a.tp.allLiveWaitsHaveYaku !== b.tp.allLiveWaitsHaveYaku) return a.tp.allLiveWaitsHaveYaku;
        if (a.tp.isFuriten !== b.tp.isFuriten) return !a.tp.isFuriten;
        if (a.tp.validWaitTiles !== b.tp.validWaitTiles) return a.tp.validWaitTiles > b.tp.validWaitTiles;
        if (a.da !== b.da) return a.da > b.da;
        return a.sf > b.sf;
      };
      if (isBetter(item, bestTenpai)) bestTenpai = item;
    }

    const tpMetrics = bestTenpai
      ? {
          minSh: 0,
          bestUkeire: bestTenpai.tp.validWaitTiles,
          isGoodWait: bestTenpai.tp.isGoodWait,
          allWaitsYaku: bestTenpai.tp.allWaitsHaveYaku,
          doraAfter: bestTenpai.da,
        }
      : baseMetrics;

    if (!bestTenpai || !bestTenpai.tp.hasAnyYakuWait) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（鳴くと役なしテンパイ）',
        reason: '鳴くと形はテンパイになりますが、アガリ役が付かず和了できません。スルーして役が付く形を目指しましょう。',
        metrics: tpMetrics,
      };
    }

    if (!bestTenpai.tp.hasLiveYakuWait) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（鳴くと空テン・残り0枚）',
        reason: '鳴いてテンパイしても役が成立する待ち牌がすでに場に見え切っている（残り0枚）ためアガれません。スルーして別の形を目指しましょう。',
        metrics: tpMetrics,
      };
    }

    if (actualRiichiCount > 0 && bestTenpai.betaori) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（相手リーチ対安手愚形）',
        reason: '相手がリーチ中に危険牌を切って愚形・安手テンパイへ鳴くと、手牌が短くなり放銃リスクに見合いません。ここはスルーして守備を優先しましょう。',
        metrics: tpMetrics,
      };
    }

    if (bestTenpai.tp.allLiveWaitsHaveYaku || alreadyOpen || isYakuhaiPon) {
      // 門前からフリテンかつ愚形（良形でない）の即テンパイ鳴きはスルー寄り
      if (!alreadyOpen && !isYakuhaiPon && bestTenpai.tp.isFuriten && !bestTenpai.tp.isGoodWait) {
        return {
          recommend: 'SKIP',
          label: 'スルー推奨（鳴くとフリテン愚形）',
          reason: '鳴いてテンパイしても自分の河に待ち牌があるフリテン状態（ロン不可）かつ待ち枚数も少ないため、門前を崩さず手変わりを待つ方が有利です。',
          metrics: tpMetrics,
        };
      }
      // 門前から序盤に「実質ドラ0・愚形4枚以下」の1,000点テンパイへ鳴くのはリーチ・平和・ツモを失う損になりやすい
      if (
        !alreadyOpen &&
        !isYakuhaiPon &&
        actualRiichiCount === 0 &&
        bestTenpai.da === 0 &&
        turn <= 7 &&
        bestTenpai.tp.validWaitTiles <= 4
      ) {
        return {
          recommend: 'SKIP',
          label: 'スルー推奨（門前重視・安手愚形）',
          reason: '鳴いて即テンパイにはなりますが、序盤でドラなし・愚形待ち（残り4枚以下）の1,000点手になってしまうため、門前リーチで打点と良形変化を狙う方が期待値が高いです。',
          metrics: tpMetrics,
        };
      }
      // 相手リーチ中に門前からドラなし（2人リーチならドラ1以下）の愚形テンパイへ鳴くと守備力が激減する
      if (
        !alreadyOpen &&
        !isYakuhaiPon &&
        actualRiichiCount > 0 &&
        bestTenpai.tp.validWaitTiles <= 4 &&
        (bestTenpai.da === 0 || (actualRiichiCount >= 2 && bestTenpai.da < 2))
      ) {
        return {
          recommend: 'SKIP',
          label: 'スルー推奨（相手リーチ対安手愚形）',
          reason: '相手がリーチ中に門前からドラなしの愚形テンパイへ鳴くと、手牌が短くなり放銃リスクに見合いません。ここはスルーが安全です。',
          metrics: tpMetrics,
        };
      }

      const furiNote = bestTenpai.tp.isFuriten ? '（※フリテン待ちになるためツモ和了狙い）' : '';
      const kataNote =
        alreadyOpen && !bestTenpai.tp.allLiveWaitsHaveYaku
          ? `（※片アガリのため役あり側・残り${bestTenpai.tp.validWaitTiles}枚でのアガリを意識）`
          : '';
      return {
        recommend: 'CALL',
        label: isYakuhaiPon
          ? `ポン推奨（役牌 ${tileToShortLabel(tileId)}・即テンパイ）`
          : `${callName}推奨（即テンパイ）`,
        reason: isYakuhaiPon
          ? `役牌（${tileToShortLabel(tileId)}）が確定して即テンパイ（残り${bestTenpai.tp.validWaitTiles}枚）になります。先手を取るうえで非常に強力な仕掛けです。${furiNote}`
          : `鳴けば役ありの即テンパイ（残り${bestTenpai.tp.validWaitTiles}枚）になります。スピード優先で仕掛けてアガリを取りに行きましょう。${furiNote}${kataNote}`,
        metrics: tpMetrics,
      };
    }

    return {
      recommend: 'SKIP',
      label: 'スルー推奨（片アガリ・門前重視）',
      reason: '鳴いてテンパイしても一部の待ちでしか役が付かない（片アガリ）ため、門前を崩すよりリーチや役牌ポンを待つ方が期待値が高いです。',
      metrics: tpMetrics,
    };
  }

  // 3. 非テンパイ時の役牌ポン（シャンテン悪化禁止・七対子/国士/門前好形・ダブ東を厳密考慮）
  if (isYakuhaiPon) {
    // 七対子・国士無双ルート等でシャンテンが悪化するポンは絶対に推奨しない
    if (minShAfter > currentSh) {
      const isRealChiitoi = currentShDetail.type === 'chiitoi' && currentSh <= 2;
      const isRealKokushi = currentShDetail.type === 'kokushi' && currentSh <= 3;
      const routeLabel = isRealChiitoi
        ? '七対子ルート維持'
        : isRealKokushi
        ? '国士無双ルート維持'
        : 'シャンテン悪化';
      const routeReason = isRealChiitoi
        ? `現在は七対子（チートイツ）の方が速い${currentSh}シャンテンですが、ここでポンすると七対子が消えて${minShAfter}シャンテンへ後退してしまいます。スルーして七対子を進めましょう。`
        : isRealKokushi
        ? `現在は国士無双（役満）の${currentSh}シャンテンです。ポンすると国士無双が消えて${minShAfter}シャンテンへ大幅に後退するためスルーが正解です。`
        : `ここでポンすると${currentSh}シャンテンから${minShAfter}シャンテンへ後退してしまうため、手牌を短くする損の方が大きいです。スルーが基本です。`;
      return {
        recommend: 'SKIP',
        label: `スルー推奨（${routeLabel}）`,
        reason: routeReason,
        metrics: baseMetrics,
      };
    }

    if (alreadyOpen) {
      if (improvesShanten || !hasConfirmedYakuhai) {
        return {
          recommend: 'CALL',
          label: `ポン推奨（役牌 ${tileToShortLabel(tileId)}）`,
          reason: !hasConfirmedYakuhai
            ? `すでに副露しているため、役牌（${tileToShortLabel(tileId)}）をポンしてアガリ役を確定させる価値が非常に高いです。`
            : `役牌（${tileToShortLabel(tileId)}）をポンして${minShAfter}シャンテンへ進み、先制アガリに大きく近づきます。`,
          metrics: baseMetrics,
        };
      }
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（シャンテン進まず）',
        reason: 'すでに役牌が確定しており、ここでポンしてもシャンテン数が進まないため手牌を短くするメリットが薄いです。',
        metrics: baseMetrics,
      };
    }

    // 門前からの役牌ポン
    if (improvesShanten) {
      // 3シャンテン以上残るドラ0の序盤バラバラ手は1枚目スルー寄り
      if (minShAfter >= 3 && !isDoubleWindPon && bestLegalDoraAfter === 0 && turn <= 4) {
        return {
          recommend: 'SKIP',
          label: 'スルー推奨（手が遠い・守備重視）',
          reason: `ポンしてもまだ${minShAfter}シャンテンと遠くドラもないため、序盤から手牌を短くして守備力を下げるリスクに見合いません。1枚目はスルーして手牌の伸びを見ましょう。`,
          metrics: baseMetrics,
        };
      }
      return {
        recommend: 'CALL',
        label: isDoubleWindPon
          ? `ポン推奨（連風牌 ${tileToShortLabel(tileId)}・2翻）`
          : `ポン推奨（役牌 ${tileToShortLabel(tileId)}）`,
        reason: isDoubleWindPon
          ? `連風牌（${tileToShortLabel(tileId)}）の2翻が確定しつつ${minShAfter}シャンテンへ進みます。現代麻雀では最優先で仕掛けたい強力なポンです。`
          : `役牌（${tileToShortLabel(tileId)}）が確定し、${minShAfter}シャンテンへ進んでアガリ速度が大きく上がります。先手を取るうえで非常に強力な仕掛けです。`,
        metrics: baseMetrics,
      };
    }

    // シャンテン数が変わらない場合（minShAfter === currentSh）
    if (isDoubleWindPon && minShAfter <= 2) {
      return {
        recommend: 'CALL',
        label: `ポン推奨（連風牌 ${tileToShortLabel(tileId)}・2翻確定）`,
        reason: `シャンテン数は変わりませんが、場風＋自風の連風牌（${tileToShortLabel(tileId)}）で2翻が確定するため、スピードと打点の両面で1枚目からポンする価値が非常に高いです。`,
        metrics: baseMetrics,
      };
    }

    // 3シャンテン以上の遠いバラバラ手＋ドラ0はシャンテン進まないポンをしない
    if (minShAfter >= 3 && bestLegalDoraAfter === 0) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（手が遠くシャンテン進まず）',
        reason: `ポンしても${minShAfter}シャンテンのままでアガリが遠くドラもないため、手牌を短くして守備力を落とす損の方が大きいです。`,
        metrics: baseMetrics,
      };
    }

    // 門前で良形ターツが揃った好形1シャンテン（平和＋リーチ狙い）は序〜中盤のシャンテン進まないポンをスルー
    const blocksBefore = analyzeBlocks(closedCounts, 0);
    if (
      currentSh === 1 &&
      blocksBefore.ryanmenCount >= 2 &&
      blocksBefore.badTaatsuCount === 0 &&
      bestLegalDoraAfter <= 1 &&
      turn <= 8
    ) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（門前好形・シャンテン進まず）',
        reason: 'すでに両面が揃った好形イーシャンテンのため、シャンテン数が進まないポンでリーチ・平和・ツモ・裏ドラを消すより門前で仕上げる方が期待値が高いです。',
        metrics: baseMetrics,
      };
    }

    if (minShAfter <= 2 && (turn >= 5 || bestLegalDoraAfter >= 1)) {
      return {
        recommend: 'CALL',
        label: `ポン推奨（役牌 ${tileToShortLabel(tileId)}）`,
        reason: `役牌（${tileToShortLabel(tileId)}）が確定し、ヘッドレス形など広い受け入れでアガリ速度が上がります。先手を取るうえで有力な仕掛けです。`,
        metrics: baseMetrics,
      };
    }
  }

  // 4. すでに副露済み（非門前）のときの判断 — 絶対に「門前リーチ」とは言わない！
  if (alreadyOpen) {
    if (!improvesShanten) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（シャンテン進まず）',
        reason: '鳴いてもシャンテン数が進まないため、手牌を短くして守備力を下げるメリットがありません。スルーが基本です。',
        metrics: baseMetrics,
      };
    }
    if (hasConfirmedYakuhai) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（仕掛け進行・${minShAfter}シャンテンへ）`,
        reason: `すでに役牌が確定して副露しているため、門前には戻れません。ここで${callName}して${minShAfter}シャンテンへ進め、先制アガリを狙うのがセオリーです。`,
        metrics: baseMetrics,
      };
    }
    if (confirmedIttsuAfter) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（一気通貫確定・${minShAfter}シャンテンへ）`,
        reason: `ここで${callName}すると一気通貫が確定しつつ${minShAfter}シャンテンへ進みます。アガリ役が保証されるため迷わず進めましょう。`,
        metrics: baseMetrics,
      };
    }
    if (confirmedSanshokuAfter) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（三色同順確定・${minShAfter}シャンテンへ）`,
        reason: `ここで${callName}すると三色同順が確定しつつ${minShAfter}シャンテンへ進みます。アガリ役が保証されるため積極的に進めましょう。`,
        metrics: baseMetrics,
      };
    }
    if (toitoiAdvances && toitoiMinShAfter <= 1) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（対々和・${toitoiMinShAfter}シャンテンへ）`,
        reason: `すでに副露しており、ここで${callName}すると対々和（2翻）の${toitoiMinShAfter}シャンテンへ進みます。打点・速度ともに有力な仕掛けです。`,
        metrics: { ...baseMetrics, minSh: toitoiMinShAfter },
      };
    }
    if (honitsuAdvances && honitsuMinShAfter <= 2) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（混一色進行・${honitsuMinShAfter}シャンテンへ）`,
        reason: `すでに副露して混一色（ホンイツ）方向で仕掛けているため、ここで${callName}して${honitsuMinShAfter}シャンテンへ進めるのが有力です。`,
        metrics: { ...baseMetrics, minSh: honitsuMinShAfter },
      };
    }
    if (tanyaoAdvances && tanyaoMinShAfter <= 2) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（喰いタン進行・${tanyaoMinShAfter}シャンテンへ）`,
        reason: `すでに副露して喰いタン方向で仕掛けているため、ここで${callName}してスピードを上げ、${tanyaoMinShAfter}シャンテンへ進めるのが有力です。`,
        metrics: { ...baseMetrics, minSh: tanyaoMinShAfter },
      };
    }
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（役の見込み確認）',
      reason: 'すでに副露していますが、この鳴きではアガリ役（役牌・タンヤオ・混一色・対々和等）のシャンテンが進まないため、安易に鳴くと役なしになるリスクがあります。',
      metrics: baseMetrics,
    };
  }

  // 5. 門前からの高打点仕掛け（厳密な役別シャンテンが進む場合のみ推奨！）
  if (tanyaoAdvances && tanyaoMinShAfter <= 1 && bestLegalDoraAfter >= 2) {
    return {
      recommend: 'CALL',
      label: `${callName}有力（ドラ${bestLegalDoraAfter}・喰いタン1シャンテン）`,
      reason: `ドラ（赤含む）が${bestLegalDoraAfter}枚あり鳴いても高打点が見込めます。喰いタンで1シャンテンへ進めてスピード優先で先制アガリを狙う価値が高いです。`,
      metrics: { ...baseMetrics, minSh: tanyaoMinShAfter },
    };
  }
  if (
    honitsuAdvances &&
    honitsuMinShAfter <= 1 &&
    (hasYakuhaiPairOrKoutsu || bestLegalDoraAfter >= 1)
  ) {
    return {
      recommend: 'CALL',
      label: `${callName}有力（混一色1シャンテン）`,
      reason: '混一色（ホンイツ）で高打点が見込める形から正真正銘の1シャンテンへ進みます。現代麻雀ではスピードと打点を両立できる強力な仕掛けです。',
      metrics: { ...baseMetrics, minSh: honitsuMinShAfter },
    };
  }
  if (
    callOption.type === 'pon' &&
    toitoiAdvances &&
    toitoiMinShAfter <= 1 &&
    (bestLegalDoraAfter >= 1 || hasYakuhaiPairOrKoutsu)
  ) {
    return {
      recommend: 'CALL',
      label: 'ポン有力（対々和1シャンテン）',
      reason: '対々和（2翻）＋ドラ／役牌で高打点が見込める1シャンテンへ進みます。積極的に仕掛けてアガリを取りに行く価値が高いです。',
      metrics: { ...baseMetrics, minSh: toitoiMinShAfter },
    };
  }

  // 6. 門前状態での基本スルー
  return {
    recommend: 'SKIP',
    label: 'スルー推奨（門前重視）',
    reason: improvesShanten
      ? '鳴くとリーチ・平和などの門前役が消え、守備力も下がります。ここはスルーして門前リーチを目指す方が期待値が高いです。'
      : '鳴いてもシャンテン数が進まないため、わざわざ門前を崩すメリットがありません。スルーがセオリーです。',
    metrics: baseMetrics,
  };
}
