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
import { calculateShanten } from './shanten.js';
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
      score = 48;
      label = '無筋端';
      reason = '無筋だが端牌（1・9）のため中央牌よりは当たりにくい';
    } else if (num === 2 || num === 8) {
      score = 34;
      label = '無筋28';
      reason = '無筋の2・8（両面・ペンチャン・カンチャンすべてに当たる危険あり）';
    } else if (num === 3 || num === 7) {
      score = 24;
      label = '危険37';
      reason = '無筋の3・7（両面待ちの急所になりやすく放銃リスクが高い）';
    } else {
      score = 16;
      label = '超危険';
      reason = '無筋の中張牌（4・5・6）は最も両面待ちに当たりやすい超危険牌！';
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
      // リーチ者より非リーチ仕掛け者（2副露）は脅威度を少し緩め、tierもスコアに合わせて同期
      const adjustedScore = opp.isRiichi ? ev.score : Math.min(100, ev.score + 18);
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
    wallRemaining = 40,
    isAllLast = false,
    myRank = 2,
    topLead = 0,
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
  const best = analysis.bestCandidate;

  // 安全度順ランキング（同安全度ならシャンテン・有効牌を維持できる「形を壊さない完全上位互換の安全牌」を優先！）
  const candByDiscard = new Map((analysis.candidates || []).map((c) => [c.discard, c]));
  const safestDiscards = [...safetyMap.entries()]
    .map(([id, info]) => {
      const c = candByDiscard.get(id);
      return {
        id,
        ...info,
        _shanten: c ? c.shanten : 99,
        _ukeire: c ? c.ukeireCount : -1,
      };
    })
    .sort((a, b) => b.score - a.score || a._shanten - b._shanten || b._ukeire - a._ukeire);

  const safest = safestDiscards[0];
  const bestSafety = safetyMap.get(best.discard) || { score: 50, label: '' };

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
  const highValue = doraCount >= 2 || isDealer || (doraCount >= 1 && best.yakuPotential.length >= 2);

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
      stance = 'PUSH';
      stanceLabel = '押し有利（対仕掛け）';
      summary = isMenzen
        ? '相手は仕掛け中ですが、こちらも戦える形です。ドラや明らかな危険牌以外は基本押して先制リーチを目指しましょう。'
        : '相手は仕掛け中ですが、こちらも戦える形です。ドラや明らかな危険牌以外は基本押して先制アガリを目指しましょう。';
      recommendedDiscard = best.discard;
    } else {
      stance = 'MAWASHI';
      stanceLabel = 'バランス進行';
      summary = '相手が仕掛けを進めています。こちらはまだ2シャンテン以上のため、受け入れを保ちつつ安全度の高い牌から切る意識が大切です。';
      recommendedDiscard = best.discard;
    }
  } else if (sh === 0) {
    // 自分がテンパイ！（ただし空テン・副露役なしテンパイで危険牌を押すのは損！）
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
        summary = `相手リーチに対してこちらは${reasonTag}のため、危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押す見返りがありません。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** からベタオリしましょう。`;
        recommendedDiscard = safest.id;
      }
    } else if (riichiThreats.length >= 2 && !isGoodWait && doraCount < 2 && bestSafety.score < 70) {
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
        summary = `2人からリーチがかかっており放銃リスクが倍増しています。愚形・安手テンパイから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押すのは期待値マイナスのため、${safeWord}（${tileToShortLabel(safest.id)}：${safest.label}）からオリるのが賢明です。`;
        recommendedDiscard = safest.id;
      }
    } else if (isGoodWait || highValue || bestSafety.score >= 70) {
      stance = 'PUSH';
      stanceLabel = '押し推奨（テンパイ勝負）';
      summary = isGoodWait
        ? `こちらは良形テンパイ（残り${best.ukeireCount}枚）！現代麻雀の期待値では、良形テンパイなら相手リーチに対しても押し有利です。`
        : `高打点（または親番・安全牌切り）のテンパイのため、期待値的に押して勝負する価値が高い局面です。`;
      recommendedDiscard = best.discard;
    } else if (hasDealerRiichi && doraCount === 0 && bestSafety.score < 35) {
      const safeWord = safest.score >= 52 ? '安全牌' : '手牌の中で最もマシな牌';
      stance = 'BETAORI';
      stanceLabel = 'ベタオリ推奨（親リーチ対愚形安手）';
      summary = `親リーチに対してこちらは愚形・安手テンパイで無筋の危険牌を切る必要があります。ここは${safeWord}（${tileToShortLabel(safest.id)}：${safest.label}）でオリるのが無難です。`;
      recommendedDiscard = safest.id;
    } else {
      stance = 'MAWASHI';
      stanceLabel = '押し引き境界（テンパイ）';
      summary = `愚形テンパイ対リーチの微妙な境界です。押すなら ${tileToShortLabel(best.discard)}切り、安全に引くなら ${tileToShortLabel(safest.id)}（${safest.label}）です。`;
      recommendedDiscard = bestSafety.score >= 45 ? best.discard : safest.id;
    }
  } else if (sh === 1) {
    // イーシャンテン
    const safeMawashi1 = findSafeKeepCandidate(1, 70, 8);
    if (isAllLast && myRank === 1 && topLead >= 4000 && bestSafety.score < 70 && (!safeMawashi1 || safeMawashi1.safety.score < 95)) {
      stance = 'BETAORI';
      stanceLabel = 'ベタオリ推奨（オーラス・トップ逃げ切り）';
      summary = `オーラスでトップ目のため、1シャンテンから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を押して放銃逆転されるリスクを避けるのが最優先です。最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** から徹底してベタオリしましょう。`;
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
    } else if (highValue && isGoodWait && turn <= 12 && wallRemaining > 12 && riichiThreats.length === 1) {
      const safeWord = safest.score >= 52 ? '安全牌' : '比較的安全な牌';
      stance = 'MAWASHI';
      stanceLabel = '回し打ち・勝負検討';
      summary = `こちらは高打点の良形イーシャンテン。完全無筋で勝負する手もありますが、${safeWord}（${tileToShortLabel(safest.id)}：${safest.label}）で形を崩さず回せるか確認しましょう。`;
      recommendedDiscard = bestSafety.score >= 35 ? best.discard : safest.id;
    } else {
      stance = 'BETAORI';
      stanceLabel = 'ベタオリ推奨（1シャンテン対リーチ）';
      summary = `相手のリーチに対し、イーシャンテンから危険牌（${tileToShortLabel(best.discard)}：${bestSafety.label}）を切るのは期待値マイナスになりやすいです。最も安全な **${tileToShortLabel(safest.id)}（${safest.label}）** からベタオリしましょう。`;
      recommendedDiscard = safest.id;
    }
  } else {
    // 2シャンテン以下 → ほぼ100%ベタオリ！
    stance = 'BETAORI';
    stanceLabel = '完全ベタオリ推奨';
    summary = `相手がリーチしているのにこちらはまだ${sh}シャンテンです。無筋を押すのは大幅なマイナスになるため、最安全牌 **${tileToShortLabel(safest.id)}（${safest.label}）** から徹底してベタオリしましょう。`;
    recommendedDiscard = safest.id;
  }

  return {
    stance,
    stanceLabel,
    summary,
    recommendedDiscard,
    safestDiscards: safestDiscards.slice(0, 4),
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
 * 鳴き（ポン・チー）の推奨判断（門前時／すでに副露済み時を明確に区別）
 */
export function evaluateCallDecision(closedCounts, openMelds, callOption, opts = {}) {
  const {
    doraId = -1,
    redFiveCount = 0,
    calledTileIsRed = false,
    seatWind = 27,
    roundWind = 27,
    turn = 6,
    opponentRiichiCount = 0,
  } = opts;
  const alreadyOpen = openMelds.length > 0;
  const currentSh = calculateShanten(closedCounts, openMelds.length).shanten;
  const callName = callOption.type === 'pon' ? 'ポン' : 'チー';

  // 鳴いた後の手牌（1枚切る前提）での最小シャンテン数を計算
  const afterCounts = closedCounts.slice();
  for (const id of callOption.consumeIds) afterCounts[id]--;
  let minShAfter = 99;
  for (let d = 0; d < 34; d++) {
    if (afterCounts[d] === 0) continue;
    afterCounts[d]--;
    const sh = calculateShanten(afterCounts, openMelds.length + 1).shanten;
    if (sh < minShAfter) minShAfter = sh;
    afterCounts[d]++;
  }

  const improvesShanten = minShAfter < currentSh;
  const tileId = callOption.targetTileId;
  const isYakuhaiTile = (id) => isDragon(id) || id === seatWind || id === roundWind;
  const isYakuhaiPon = callOption.type === 'pon' && isYakuhaiTile(tileId);

  // すでに副露で役牌（白・發・中・自風・場風）のポンが確定しているか
  const hasConfirmedYakuhai = openMelds.some((m) => {
    const firstId = typeof m.tiles[0] === 'number' ? m.tiles[0] : m.tiles[0]?.id;
    return (m.type === 'pon' || m.type === 'koutsu') && isYakuhaiTile(firstId);
  });

  // 喰いタン可能性（鳴き面子＋既存副露がすべて中張牌であり、かつ残りの門前手牌も現実的にタンヤオへ移行可能であること）
  let closedYaochuAfter = 0;
  for (let i = 0; i < 34; i++) {
    if (afterCounts[i] > 0 && isTerminalOrHonor(i)) closedYaochuAfter += afterCounts[i];
  }
  const meldsAllSimple =
    callOption.meldTiles.every((t) => isSimple(t)) &&
    openMelds.every((m) =>
      m.tiles.every((t) => isSimple(typeof t === 'number' ? t : t.id))
    );
  const allTanyaoPossible =
    meldsAllSimple && (minShAfter === 0 ? closedYaochuAfter <= 1 : closedYaochuAfter <= 2);

  // 混一色・清一色可能性（副露＋鳴き面子がすべて同一数牌スート＋字牌で、残りの門前手牌も別スートが1枚以下）
  let isHonitsuPossible = false;
  for (let s = 0; s < 3; s++) {
    const meldsFit =
      callOption.meldTiles.every((t) => isHonor(t) || getSuit(t) === s) &&
      openMelds.every((m) =>
        m.tiles.every((t) => {
          const id = typeof t === 'number' ? t : t.id;
          return isHonor(id) || getSuit(id) === s;
        })
      );
    if (!meldsFit) continue;
    let offSuitClosed = 0;
    for (let i = 0; i < 27; i++) {
      if (afterCounts[i] > 0 && getSuit(i) !== s) offSuitClosed += afterCounts[i];
    }
    if (offSuitClosed <= (minShAfter === 0 ? 1 : 2)) {
      isHonitsuPossible = true;
      break;
    }
  }

  // ドラ枚数（表ドラ＋赤ドラ＋鳴く牌が赤5の場合も合算）
  let doraTotal = redFiveCount + (calledTileIsRed ? 1 : 0);
  if (doraId >= 0) {
    doraTotal += closedCounts[doraId] || 0;
    if (tileId === doraId) doraTotal++;
    for (const m of openMelds) {
      for (const t of m.tiles) {
        if ((typeof t === 'number' ? t : t.id) === doraId) doraTotal++;
      }
    }
  }
  const hasYakuhaiPairOrKoutsu =
    hasConfirmedYakuhai ||
    isYakuhaiPon ||
    [27, 28, 29, 30, 31, 32, 33].some((id) => isYakuhaiTile(id) && afterCounts[id] >= 2);

  // 0. すでにテンパイ済み（currentSh === 0）の場合：無駄鳴き・良形崩しを防止！
  if (currentSh === 0) {
    if (!alreadyOpen) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（すでに門前テンパイ）',
        reason: 'すでに門前でテンパイしているため、ここで鳴くとリーチ・ツモ・平和・裏ドラの権利を失ってしまいます。スルーして門前テンパイを維持しましょう。',
      };
    }
    // すでに副露テンパイ中の場合、待ち枚数が明確に増える場合のみ検討
    const countWaits = (cnts, meldsN) => {
      let total = 0;
      for (let t = 0; t < 34; t++) {
        if (cnts[t] >= 4) continue;
        cnts[t]++;
        if (calculateShanten(cnts, meldsN).shanten === -1) total += 4 - (cnts[t] - 1);
        cnts[t]--;
      }
      return total;
    };
    const beforeWaits = countWaits(closedCounts.slice(), openMelds.length);
    let bestAfterWaits = 0;
    if (minShAfter === 0) {
      for (let d = 0; d < 34; d++) {
        if (afterCounts[d] === 0) continue;
        afterCounts[d]--;
        if (calculateShanten(afterCounts, openMelds.length + 1).shanten === 0) {
          const w = countWaits(afterCounts.slice(), openMelds.length + 1);
          if (w > bestAfterWaits) bestAfterWaits = w;
        }
        afterCounts[d]++;
      }
    }
    if (bestAfterWaits >= beforeWaits + 3 && (isYakuhaiPon || hasConfirmedYakuhai || allTanyaoPossible)) {
      return {
        recommend: 'CALL',
        label: `${callName}検討（待ち拡大）`,
        reason: `すでにテンパイしていますが、${callName}することで待ち枚数が大きく広がるため、よりアガリやすい形へ変化させる価値があります。`,
      };
    }
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（すでにテンパイ済み）',
      reason: 'すでにテンパイしているため、ここで鳴いても待ちが広がらず手牌が短くなって守備力が下がります。そのままアガリ牌を待つのが基本です。',
    };
  }

  // 1. 相手リーチ中でテンパイしない仕掛けは守備力が落ちるためスルー
  if (opponentRiichiCount > 0 && minShAfter > 0) {
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（相手リーチ中）',
      reason: '相手がリーチ中で鳴いてもテンパイしないため、手牌を短くするとベタオリできなくなります。ここはスルーが安全です。',
    };
  }

  // 2. 役牌ポン（門前でも副露済みでも超強力）
  if (isYakuhaiPon && (improvesShanten || turn >= 5 || alreadyOpen)) {
    return {
      recommend: 'CALL',
      label: `ポン推奨（役牌 ${tileToShortLabel(tileId)}）`,
      reason: `役牌（${tileToShortLabel(tileId)}）が確定し、アガリ速度が大きく上がります。先手を取るうえで非常に強力な仕掛けです。`,
    };
  }

  // 3. 鳴いて即テンパイ（1シャンテン以上から0シャンテンへ進む場合：実際にアガリ役が成立するかを厳密検証！）
  if (currentSh > 0 && minShAfter === 0) {
    const nextOpenMelds = [
      ...openMelds.map((m) => ({
        type: m.type === 'pon' || m.type === 'koutsu' ? 'koutsu' : 'shuntsu',
        tiles: m.tiles.map((t) => (typeof t === 'number' ? t : t.id)),
      })),
      {
        type: callOption.type === 'pon' ? 'koutsu' : 'shuntsu',
        tiles: callOption.meldTiles.slice(),
      },
    ];
    let tenpaiHasAnyYaku = false;
    let tenpaiHasFullYaku = false;
    let bestFullYakuWaitTiles = 0;
    for (let d = 0; d < 34; d++) {
      if (afterCounts[d] === 0) continue;
      afterCounts[d]--;
      if (calculateShanten(afterCounts, nextOpenMelds.length).shanten === 0) {
        let waitCnt = 0;
        let validCnt = 0;
        let validTileSum = 0;
        for (let w = 0; w < 34; w++) {
          if (afterCounts[w] >= 4) continue;
          afterCounts[w]++;
          if (calculateShanten(afterCounts, nextOpenMelds.length).shanten === -1) {
            waitCnt++;
            const ev = evaluateWinningHand(afterCounts, {
              openMelds: nextOpenMelds,
              winTile: w,
              isTsumo: false,
              isMenzen: false,
              isRiichi: false,
              seatWind,
              roundWind,
            });
            if (ev.isValid) {
              validCnt++;
              validTileSum += 4 - (afterCounts[w] - 1);
            }
          }
          afterCounts[w]--;
        }
        if (validCnt > 0) tenpaiHasAnyYaku = true;
        if (waitCnt > 0 && validCnt === waitCnt) {
          tenpaiHasFullYaku = true;
          if (validTileSum > bestFullYakuWaitTiles) bestFullYakuWaitTiles = validTileSum;
        }
      }
      afterCounts[d]++;
    }

    if (!tenpaiHasAnyYaku) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（鳴くと役なしテンパイ）',
        reason: '鳴くと形はテンパイになりますが、アガリ役が付かず和了できません。スルーして役が付く形を目指しましょう。',
      };
    }
    if (tenpaiHasFullYaku || alreadyOpen || isYakuhaiPon) {
      // 門前から序盤に「ドラ0・愚形4枚以下」の1,000点テンパイへ鳴くのはリーチ・平和・ツモを失う損になりやすい
      if (
        !alreadyOpen &&
        !isYakuhaiPon &&
        opponentRiichiCount === 0 &&
        doraTotal === 0 &&
        turn <= 7 &&
        bestFullYakuWaitTiles > 0 &&
        bestFullYakuWaitTiles <= 4
      ) {
        return {
          recommend: 'SKIP',
          label: 'スルー推奨（門前重視・安手愚形）',
          reason: '鳴いて即テンパイにはなりますが、序盤でドラなし・愚形待ち（最大4枚以下）の1,000点手になってしまうため、門前リーチで打点と良形変化を狙う方が期待値が高いです。',
        };
      }
      // 相手リーチ中に門前からドラなし（2人リーチならドラ1以下）の愚形テンパイへ鳴くと守備力が激減する
      if (
        !alreadyOpen &&
        !isYakuhaiPon &&
        opponentRiichiCount > 0 &&
        bestFullYakuWaitTiles <= 4 &&
        (doraTotal === 0 || (opponentRiichiCount >= 2 && doraTotal < 2))
      ) {
        return {
          recommend: 'SKIP',
          label: 'スルー推奨（相手リーチ対安手愚形）',
          reason: '相手がリーチ中に門前からドラなしの愚形テンパイへ鳴くと、手牌が短くなり放銃リスクに見合いません。ここはスルーが安全です。',
        };
      }
      return {
        recommend: 'CALL',
        label: `${callName}推奨（即テンパイ）`,
        reason: '鳴けば役ありの即テンパイになります。スピード優先で仕掛けてアガリを取りに行きましょう。',
      };
    }
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（片アガリ・門前重視）',
      reason: '鳴いてテンパイしても一部の待ちでしか役が付かない（片アガリ）ため、門前を崩すよりリーチや役牌ポンを待つ方が期待値が高いです。',
    };
  }

  // 4. すでに副露済み（非門前）のときの判断 — 絶対に「門前リーチ」とは言わない！
  if (alreadyOpen) {
    if (!improvesShanten) {
      return {
        recommend: 'SKIP',
        label: 'スルー推奨（シャンテン進まず）',
        reason: '鳴いてもシャンテン数が進まないため、手牌を短くして守備力を下げるメリットがありません。スルーが基本です。',
      };
    }
    if (hasConfirmedYakuhai || allTanyaoPossible || isHonitsuPossible) {
      return {
        recommend: 'CALL',
        label: `${callName}推奨（仕掛け進行・${minShAfter}シャンテンへ）`,
        reason: hasConfirmedYakuhai
          ? `すでに役牌が確定して副露しているため、門前には戻れません。ここで${callName}して${minShAfter}シャンテンへ進め、先制アガリを狙うのがセオリーです。`
          : isHonitsuPossible
          ? `すでに副露して混一色（ホンイツ）方向で仕掛けているため、ここで${callName}して${minShAfter}シャンテンへ進めるのが有力です。`
          : `すでに副露して仕掛けているため、ここで${callName}してスピードを上げ、${minShAfter}シャンテンへ進めるのが有力です。`,
      };
    }
    return {
      recommend: 'SKIP',
      label: 'スルー推奨（役の見込み確認）',
      reason: 'すでに副露していますが、役がまだ確定していないため安易に鳴くとアガれなくなるリスクがあります。役牌やタンヤオの形が見えてから進めましょう。',
    };
  }

  // 5. 門前からの高打点仕掛け（ドラ2以上＋喰いタン可能、または混一色1シャンテン仕掛け）
  if (improvesShanten && doraTotal >= 2 && allTanyaoPossible) {
    return {
      recommend: 'CALL',
      label: `${callName}有力（ドラ${doraTotal}・速度重視）`,
      reason: `ドラ（赤含む）が${doraTotal}枚あり鳴いても高打点が見込めます。喰いタンでスピードを上げて先制アガリを狙う価値が高いです。`,
    };
  }
  if (improvesShanten && isHonitsuPossible && minShAfter <= 1 && (hasYakuhaiPairOrKoutsu || doraTotal >= 1)) {
    return {
      recommend: 'CALL',
      label: `${callName}有力（混一色1シャンテン）`,
      reason: '混一色（ホンイツ）で高打点が見込める形から1シャンテンへ進みます。現代麻雀ではスピードと打点を両立できる強力な仕掛けです。',
    };
  }

  // 6. 門前状態での基本スルー
  return {
    recommend: 'SKIP',
    label: 'スルー推奨（門前重視）',
    reason: improvesShanten
      ? '鳴くとリーチ・平和などの門前役が消え、守備力も下がります。ここはスルーして門前リーチを目指す方が期待値が高いです。'
      : '鳴いてもシャンテン数が進まないため、わざわざ門前を崩すメリットがありません。スルーがセオリーです。',
  };
}
