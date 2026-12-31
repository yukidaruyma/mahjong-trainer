/**
 * 厳密な牌効率・ブロック構造・良形率・役ポテンシャル解析エンジン
 */

import {
  emptyCounts,
  getIsolatedTileStrength,
  getNumber,
  getSuit,
  isDragon,
  isHonor,
  isSimple,
  isTerminalOrHonor,
  tileToShortLabel,
} from './tiles.js';
import { calculateShanten } from './shanten.js';
import { evaluateWinningHand } from './scoring.js';

/**
 * 13枚の手牌に対する有効牌と残り枚数を厳密計算
 * @param {number[]} counts13 13枚のカウント配列
 * @param {number[]} totalVisible 自分の手牌(14枚または13枚)＋河＋ドラ表示牌を含む全見え枚数
 * @param {number} fixedMelds
 */
export function calculateUkeire(counts13, totalVisible, fixedMelds = 0) {
  const base = calculateShanten(counts13, fixedMelds);
  const ukeireTiles = [];
  let totalCount = 0;

  for (let t = 0; t < 34; t++) {
    if (counts13[t] >= 4) continue;
    const rem = Math.max(0, 4 - (totalVisible[t] || 0));

    counts13[t]++;
    const next = calculateShanten(counts13, fixedMelds);
    counts13[t]--;

    if (next.shanten < base.shanten) {
      ukeireTiles.push({
        id: t,
        remaining: rem,
        nextShanten: next.shanten,
        nextType: next.type,
      });
      totalCount += rem;
    }
  }

  return {
    shanten: base.shanten,
    shantenDetail: base,
    ukeireCount: totalCount,
    ukeireKinds: ukeireTiles.filter((u) => u.remaining > 0).length,
    ukeireTiles,
  };
}

/**
 * 手牌の5ブロック構造を解析（人間が理解しやすい面子・ターツ・孤立牌への分解）
 * @param {number[]} counts 非副露部分の34要素カウント配列
 * @param {number} fixedMelds 副露済み面子数（デフォルト0）
 */
export function analyzeBlocks(counts, fixedMelds = 0) {
  const work = counts.slice();
  const melds = [];
  const taatsu = [];
  const pairs = [];
  const isolated = [];

  // 1. まず確定しやすい刻子・順子を抽出（単純貪欲＋数牌は順子優先しつつ最適近似）
  // 字牌
  for (let i = 27; i < 34; i++) {
    if (work[i] >= 3) {
      melds.push({ type: 'koutsu', tiles: [i, i, i] });
      work[i] -= 3;
    }
    if (work[i] === 2) {
      pairs.push({ type: 'pair', tiles: [i, i] });
      work[i] -= 2;
    }
    if (work[i] === 1) {
      isolated.push(i);
      work[i] = 0;
    }
  }

  // 数牌スートごとに最適な面子・ターツ分解を探索
  for (let s = 0; s < 3; s++) {
    const base = s * 9;
    const sub = work.slice(base, base + 9);
    let best = null;

    function dfs(idx, curMelds, curTaatsu, curPairs) {
      while (idx < 9 && sub[idx] === 0) idx++;
      if (idx === 9) {
        const curIso = [];
        for (let k = 0; k < 9; k++) {
          for (let c = 0; c < sub[k]; c++) curIso.push(base + k);
        }
        // スコア: 面子最優先 > 両面ターツ > 対子 > カンチャン/ペンチャン
        const ryanmenCount = curTaatsu.filter((t) => t.type === 'ryanmen').length;
        const score =
          curMelds.length * 100 +
          ryanmenCount * 18 +
          curPairs.length * 15 +
          (curTaatsu.length - ryanmenCount) * 11;
        if (!best || score > best.score) {
          best = {
            score,
            melds: curMelds.map((x) => ({ ...x })),
            taatsu: curTaatsu.map((x) => ({ ...x })),
            pairs: curPairs.map((x) => ({ ...x })),
            isolated: curIso,
          };
        }
        return;
      }

      let branched = false;

      // 順子
      if (idx <= 6 && sub[idx] >= 1 && sub[idx + 1] >= 1 && sub[idx + 2] >= 1) {
        sub[idx]--;
        sub[idx + 1]--;
        sub[idx + 2]--;
        curMelds.push({ type: 'shuntsu', tiles: [base + idx, base + idx + 1, base + idx + 2] });
        dfs(idx, curMelds, curTaatsu, curPairs);
        curMelds.pop();
        sub[idx]++;
        sub[idx + 1]++;
        sub[idx + 2]++;
        branched = true;
      }

      // 刻子
      if (sub[idx] >= 3) {
        sub[idx] -= 3;
        curMelds.push({ type: 'koutsu', tiles: [base + idx, base + idx, base + idx] });
        dfs(idx, curMelds, curTaatsu, curPairs);
        curMelds.pop();
        sub[idx] += 3;
        branched = true;
      }

      // 対子
      if (sub[idx] >= 2) {
        sub[idx] -= 2;
        curPairs.push({ type: 'pair', tiles: [base + idx, base + idx] });
        dfs(idx, curMelds, curTaatsu, curPairs);
        curPairs.pop();
        sub[idx] += 2;
        branched = true;
      }

      // 両面 / ペンチャン
      if (idx <= 7 && sub[idx] >= 1 && sub[idx + 1] >= 1) {
        sub[idx]--;
        sub[idx + 1]--;
        const tType = idx === 0 || idx === 7 ? 'penchan' : 'ryanmen';
        curTaatsu.push({ type: tType, tiles: [base + idx, base + idx + 1] });
        dfs(idx, curMelds, curTaatsu, curPairs);
        curTaatsu.pop();
        sub[idx]++;
        sub[idx + 1]++;
        branched = true;
      }

      // カンチャン
      if (idx <= 6 && sub[idx] >= 1 && sub[idx + 2] >= 1) {
        sub[idx]--;
        sub[idx + 2]--;
        curTaatsu.push({ type: 'kanchan', tiles: [base + idx, base + idx + 2] });
        dfs(idx, curMelds, curTaatsu, curPairs);
        curTaatsu.pop();
        sub[idx]++;
        sub[idx + 2]++;
        branched = true;
      }

      // 孤立牌としてスキップ（枝刈り: もし何も組めなかったか、複合形探索のため）
      if (!branched || sub[idx] === 1) {
        const saved = sub[idx];
        // 一時的に残したまま次へ進むとcurIsoで拾われる
        dfs(idx + 1, curMelds, curTaatsu, curPairs);
        sub[idx] = saved;
      }
    }

    dfs(0, [], [], []);
    if (best) {
      melds.push(...best.melds);
      taatsu.push(...best.taatsu);
      pairs.push(...best.pairs);
      isolated.push(...best.isolated);
    }
  }

  const blockCount = fixedMelds + melds.length + taatsu.length + pairs.length;
  const ryanmenCount = taatsu.filter((t) => t.type === 'ryanmen').length;
  const badTaatsuCount = taatsu.filter((t) => t.type !== 'ryanmen').length;

  let blockStatus = 'ideal'; // ちょうど5ブロック
  if (blockCount > 5) blockStatus = 'over'; // 6ブロック以上（ターツオーバー）
  else if (blockCount < 5) blockStatus = 'under'; // ブロック不足

  return {
    fixedMelds,
    melds,
    taatsu,
    pairs,
    isolated,
    blockCount,
    ryanmenCount,
    badTaatsuCount,
    pairCount: pairs.length,
    blockStatus,
  };
}

/**
 * 13枚相当の手牌（副露含む）から狙えそうな役・打点ポテンシャルを評価
 */
export function evaluateYakuPotential(counts13, options = {}) {
  const {
    doraIds = [],
    redFiveCount = 0,
    seatWind = 27,
    roundWind = 27,
    fixedMelds = 0,
    openMelds = [],
    shanten = null,
  } = options;
  const actualFixedMelds = Math.max(fixedMelds, openMelds.length);
  const isMenzen = actualFixedMelds === 0;
  const potential = [];
  let bonusScore = 0;

  // 非副露＋副露の全牌カウント（タンヤオ・混一色・ドラ等を正確に判定するため）
  const allCounts = counts13.slice();
  let openRedFives = 0;
  for (const m of openMelds) {
    for (const t of m.tiles || []) {
      const id = typeof t === 'number' ? t : t.id;
      if (id >= 0 && id < 34) allCounts[id]++;
      if (typeof t === 'object' && t.isRed) openRedFives++;
    }
  }

  // ドラ数
  let doraCount = redFiveCount + openRedFives;
  for (const d of doraIds) {
    doraCount += allCounts[d] || 0;
  }
  if (doraCount > 0) {
    potential.push(`ドラ${doraCount}`);
    bonusScore += doraCount * 1.4;
  }

  // タンヤオ適性（副露牌も含め、么九牌が0〜1枚）
  let openHasYaochu = false;
  for (const m of openMelds) {
    for (const t of m.tiles || []) {
      const id = typeof t === 'number' ? t : t.id;
      if (isTerminalOrHonor(id)) openHasYaochu = true;
    }
  }
  let yaochuCount = 0;
  for (let i = 0; i < 34; i++) {
    if (allCounts[i] > 0 && isTerminalOrHonor(i)) {
      yaochuCount += allCounts[i];
    }
  }
  if (!openHasYaochu) {
    if (yaochuCount === 0) {
      potential.push('タンヤオ');
      bonusScore += 1.2;
    } else if (yaochuCount === 1 && (shanten === null || shanten >= 1)) {
      potential.push('タンヤオ狙い');
      bonusScore += 0.4;
    }
  }

  // 副露で確定済みの役牌
  const confirmedYakuhaiIds = new Set();
  for (const m of openMelds) {
    const isKoutsu = m.type === 'pon' || m.type === 'koutsu';
    if (!isKoutsu || !m.tiles || m.tiles.length === 0) continue;
    const id = typeof m.tiles[0] === 'number' ? m.tiles[0] : m.tiles[0].id;
    const isYakuhai = isDragon(id) || id === seatWind || id === roundWind;
    if (isYakuhai && !confirmedYakuhaiIds.has(id)) {
      confirmedYakuhaiIds.add(id);
      potential.push(`役牌(${tileToShortLabel(id)})確定`);
      bonusScore += 1.8;
    }
  }

  // 手牌内の役牌対子/刻子
  for (let i = 27; i < 34; i++) {
    if (confirmedYakuhaiIds.has(i)) continue;
    const isYakuhai = isDragon(i) || i === seatWind || i === roundWind;
    if (isYakuhai && counts13[i] >= 2) {
      potential.push(counts13[i] >= 3 ? `役牌(${tileToShortLabel(i)})暗刻` : `役牌(${tileToShortLabel(i)})対子`);
      bonusScore += counts13[i] >= 3 ? 1.5 : 0.7;
    }
  }

  // 平和（ピンフ）適性：門前限定・字牌だらけの手を除外（0シャンテンは孤立字牌0枚、1シャンテンは最大1枚まで）
  if (isMenzen && (shanten === null || shanten <= 1)) {
    const blocks = analyzeBlocks(counts13, 0);
    const koutsuCount = blocks.melds.filter((m) => m.type === 'koutsu').length;
    const hasYakuhaiPair = blocks.pairs.some((p) => {
      const id = p.tiles[0];
      return isDragon(id) || id === seatWind || id === roundWind;
    });
    const isolatedHonorCount = blocks.isolated.filter((id) => isHonor(id)).length;
    let totalHonorCount = 0;
    for (let i = 27; i < 34; i++) totalHonorCount += counts13[i];
    const maxIsoHonors = shanten === 0 ? 0 : 1;
    if (
      koutsuCount === 0 &&
      !hasYakuhaiPair &&
      isolatedHonorCount <= maxIsoHonors &&
      totalHonorCount <= 2 &&
      blocks.badTaatsuCount === 0 &&
      blocks.ryanmenCount >= 1 &&
      (shanten !== 0 || blocks.pairs.length === 1)
    ) {
      potential.push('平和(ピンフ)');
      bonusScore += 1.1;
    }

    // 一盃口（門前限定：完成順子に同一順子ペアがある）
    const shuntsuCounts = new Map();
    for (const m of blocks.melds) {
      if (m.type === 'shuntsu') {
        const k = m.tiles[0];
        shuntsuCounts.set(k, (shuntsuCounts.get(k) || 0) + 1);
      }
    }
    let iipeikoPairs = 0;
    for (const cnt of shuntsuCounts.values()) iipeikoPairs += Math.floor(cnt / 2);
    if (iipeikoPairs >= 2) {
      potential.push('二盃口');
      bonusScore += 2.2;
    } else if (iipeikoPairs === 1) {
      potential.push('一盃口');
      bonusScore += 0.9;
    }

    // 七対子適性：門前限定！
    let pairCount = 0;
    for (let i = 0; i < 34; i++) {
      if (counts13[i] >= 2) pairCount++;
    }
    if (pairCount >= 5) {
      potential.push('七対子');
      bonusScore += 0.8;
    }
  }

  // ホンイツ・チンイツ適性（副露に他スートや字牌がある場合は成立不可なので除外！）
  const openSuitFlags = [false, false, false, false];
  for (const m of openMelds) {
    for (const t of m.tiles || []) {
      const id = typeof t === 'number' ? t : t.id;
      if (id >= 0 && id < 34) openSuitFlags[getSuit(id)] = true;
    }
  }
  const suitCounts = [0, 0, 0, 0];
  for (let i = 0; i < 34; i++) {
    suitCounts[getSuit(i)] += allCounts[i];
  }
  const totalAllTiles = suitCounts[0] + suitCounts[1] + suitCounts[2] + suitCounts[3];
  for (let s = 0; s < 3; s++) {
    const openHasOtherNumSuit = [0, 1, 2].some((os) => os !== s && openSuitFlags[os]);
    if (openHasOtherNumSuit) continue;
    const otherNumSuitTiles = totalAllTiles - suitCounts[s] - suitCounts[3];
    if (shanten === 0) {
      // テンパイ時は他スートの牌が1枚でも混ざっていたら清一色・混一色にはならない
      if (otherNumSuitTiles === 0 && suitCounts[3] === 0 && !openSuitFlags[3]) {
        potential.push('清一色');
        bonusScore += 2.5;
      } else if (otherNumSuitTiles === 0 && suitCounts[3] > 0) {
        potential.push('混一色');
        bonusScore += 1.8;
      }
    } else if (suitCounts[s] >= 10 && suitCounts[3] === 0 && !openSuitFlags[3]) {
      potential.push('清一色狙い');
      bonusScore += 2.0;
    } else if (suitCounts[s] + suitCounts[3] >= 11 && suitCounts[s] >= 7) {
      potential.push('混一色狙い');
      bonusScore += 1.5;
    }
  }

  // 一気通貫の種（副露で123/456/789以外の面子が2つ以上確定していたら成立不可！）
  for (let s = 0; s < 3; s++) {
    let nonIttsuOpenMelds = 0;
    for (const m of openMelds) {
      const ids = (m.tiles || []).map((t) => (typeof t === 'number' ? t : t.id)).sort((a, b) => a - b);
      const isShuntsu = (m.type === 'chi' || m.type === 'shuntsu') && ids.length === 3;
      const isIttsuMeld =
        isShuntsu &&
        getSuit(ids[0]) === s &&
        ((ids[0] % 9 === 0 && ids[1] % 9 === 1 && ids[2] % 9 === 2) ||
          (ids[0] % 9 === 3 && ids[1] % 9 === 4 && ids[2] % 9 === 5) ||
          (ids[0] % 9 === 6 && ids[1] % 9 === 7 && ids[2] % 9 === 8));
      if (!isIttsuMeld) nonIttsuOpenMelds++;
    }
    if (nonIttsuOpenMelds > 1) continue;
    let uniq = 0;
    for (let n = 0; n < 9; n++) {
      if (allCounts[s * 9 + n] > 0) uniq++;
    }
    if (uniq >= 7) {
      potential.push('一気通貫の種');
      bonusScore += 0.7;
    }
  }

  // 三色同順 / 三色狙い（3スートすべてに同じ開始数字の順子・ターツが揃っているか）
  const blocksForSpecial = analyzeBlocks(counts13, actualFixedMelds);
  const openShuntsuNums = [new Set(), new Set(), new Set()];
  let openHasNonShuntsu = false;
  for (const m of openMelds) {
    const ids = (m.tiles || []).map((t) => (typeof t === 'number' ? t : t.id)).sort((a, b) => a - b);
    if ((m.type === 'chi' || m.type === 'shuntsu') && ids.length === 3) {
      openShuntsuNums[getSuit(ids[0])].add(getNumber(ids[0]));
    } else {
      openHasNonShuntsu = true;
    }
  }
  const hasSuitSeq = (s, startNum) => {
    if (openShuntsuNums[s].has(startNum)) return 2; // 副露で確定
    const base = s * 9 + (startNum - 1);
    const c0 = counts13[base] > 0 ? 1 : 0;
    const c1 = counts13[base + 1] > 0 ? 1 : 0;
    const c2 = counts13[base + 2] > 0 ? 1 : 0;
    if (c0 + c1 + c2 === 3) return 2; // 門前で完成
    if (c0 + c1 + c2 === 2) return 1; // ターツあり
    return 0;
  };
  for (let startNum = 1; startNum <= 7; startNum++) {
    const st0 = hasSuitSeq(0, startNum);
    const st1 = hasSuitSeq(1, startNum);
    const st2 = hasSuitSeq(2, startNum);
    if (st0 === 2 && st1 === 2 && st2 === 2) {
      potential.push('三色同順');
      bonusScore += isMenzen ? 1.8 : 1.0;
      break;
    } else if ((shanten === null || shanten >= 1) && st0 >= 1 && st1 >= 1 && st2 >= 1 && st0 + st1 + st2 >= 5) {
      potential.push('三色狙い');
      bonusScore += isMenzen ? 0.8 : 0.4;
      break;
    }
  }

  // 対々和・三暗刻（副露に順子がなく、刻子主体であること。七対子テンパイを誤認しない）
  const openHasShuntsu = openMelds.some((m) => m.type === 'chi' || m.type === 'shuntsu');
  const closedKoutsuCnt = blocksForSpecial.melds.filter((m) => m.type === 'koutsu').length;
  const openKoutsuCnt = openMelds.filter((m) => m.type === 'pon' || m.type === 'koutsu').length;
  const totalKoutsuCnt = openKoutsuCnt + closedKoutsuCnt;
  if (closedKoutsuCnt >= 3) {
    potential.push('三暗刻');
    bonusScore += 1.5;
  }
  if (!openHasShuntsu && blocksForSpecial.taatsu.length === 0) {
    if (totalKoutsuCnt >= 3 && blocksForSpecial.pairs.length >= 1) {
      potential.push('対々和');
      bonusScore += 1.4;
    } else if (
      (shanten === null || shanten >= 1) &&
      totalKoutsuCnt >= 1 &&
      totalKoutsuCnt + blocksForSpecial.pairs.length >= 4 &&
      blocksForSpecial.pairs.length <= 4
    ) {
      potential.push('対々和狙い');
      bonusScore += 0.7;
    }
  }

  return {
    doraCount,
    potential,
    bonusScore,
  };
}

/**
 * 2手先評価（良形率・次巡の平均受け入れ枚数）を計算
 */
function evaluateLookahead(counts13, ukeireTiles, totalVisible, shantenAfter, fixedMelds) {
  if (shantenAfter === 0) {
    // すでにテンパイ：待ち枚数と良形かどうかを厳密判定（シャンポン4枚や残り4枚以下の枯れ待ちは良形扱いしない）
    const waitCount = ukeireTiles.reduce((sum, u) => sum + u.remaining, 0);
    const waitKinds = ukeireTiles.filter((u) => u.remaining > 0).length;
    const isGoodWait = (waitKinds >= 2 && waitCount >= 5) || waitCount >= 6;
    const waitQuality =
      waitCount === 0
        ? '空テン'
        : waitKinds >= 3 && waitCount >= 6
        ? '多面張'
        : waitKinds >= 2 && waitCount >= 5
        ? '良形(両面等)'
        : waitKinds >= 2
        ? 'シャンポン/薄め待ち'
        : '愚形(単騎/カン/ペン等)';
    return {
      goodWaitRate: isGoodWait ? 1 : 0,
      avgNextUkeire: waitCount,
      waitQuality,
    };
  }

  if (shantenAfter > 2 || ukeireTiles.length === 0) {
    return { goodWaitRate: null, avgNextUkeire: null, waitQuality: null };
  }

  let weightedGood = 0;
  let weightedNextUkeire = 0;
  let totalWeight = 0;

  for (const u of ukeireTiles) {
    if (u.remaining <= 0 || counts13[u.id] >= 4) continue;
    counts13[u.id]++;
    totalVisible[u.id]++;

    // ツモった14枚からベストな打牌を選んだときの次受け入れ枚数
    let bestNextWait = -1;
    let bestIsGood = false;

    for (let d = 0; d < 34; d++) {
      if (counts13[d] === 0) continue;
      counts13[d]--;
      const nextSh = calculateShanten(counts13, fixedMelds).shanten;
      if (nextSh === shantenAfter - 1) {
        // この打牌で1手進んだ場合の受け入れ枚数
        let nextCnt = 0;
        let nextKinds = 0;
        for (let t = 0; t < 34; t++) {
          if (counts13[t] >= 4) continue;
          const rem = Math.max(0, 4 - (totalVisible[t] || 0));
          if (rem === 0) continue;
          counts13[t]++;
          if (calculateShanten(counts13, fixedMelds).shanten < nextSh) {
            nextCnt += rem;
            nextKinds++;
          }
          counts13[t]--;
        }
        if (nextCnt > bestNextWait) {
          bestNextWait = nextCnt;
          bestIsGood = (nextKinds >= 2 && nextCnt >= 5) || nextCnt >= 6;
        }
      }
      counts13[d]++;
    }

    counts13[u.id]--;
    totalVisible[u.id]--;

    if (bestNextWait >= 0) {
      weightedNextUkeire += bestNextWait * u.remaining;
      if (bestIsGood) weightedGood += u.remaining;
      totalWeight += u.remaining;
    }
  }

  if (totalWeight === 0) {
    return { goodWaitRate: null, avgNextUkeire: null, waitQuality: null };
  }

  return {
    goodWaitRate: shantenAfter === 1 ? weightedGood / totalWeight : null,
    avgNextUkeire: weightedNextUkeire / totalWeight,
    waitQuality: null,
  };
}

function getTileDangerScore(id) {
  if (isHonor(id)) return 0;
  const n = getNumber(id);
  if (n === 1 || n === 9) return 10;
  if (n === 2 || n === 8) return 25;
  if (n === 3 || n === 7) return 40;
  return 55; // 4, 5, 6
}

/**
 * 七対子ルートでの「切りやすさ（高いほど先に切るべき中張牌／低いほど単騎・守備で残すべき字牌・端牌）」
 */
function getChiitoiDiscardPriority(id, seatWind = 27, roundWind = 27) {
  if (isHonor(id)) {
    const isYakuhai = isDragon(id) || id === seatWind || id === roundWind;
    return isYakuhai ? 0.5 : 0.3; // オタ風や字牌は出やすく安全で単騎候補に最適
  }
  const n = getNumber(id);
  if (n === 1 || n === 9) return 1.5; // 端牌も出やすく安全
  if (n === 2 || n === 8) return 3.2;
  if (n === 3 || n === 7) return 4.6;
  return 5.5; // 4・5・6は危険で出にくいため七対子では最優先で切る
}

/**
 * 14枚の手牌に対する全打牌候補の完全解析
 *
 * @param {number[]} counts14 現在の14枚の手牌カウント
 * @param {object} options
 *   - externalVisible: 河・ドラ表示牌など手牌外で見えている34要素カウント
 *   - doraIds: ドラ牌ID配列
 *   - redFiveIdsInHand: 手牌にある赤5のID配列（例: [4] は赤5mあり）
 *   - seatWind: 自風 (27..30)
 *   - roundWind: 場風 (27..30)
 *   - fixedMelds: 副露数
 *   - computeLookahead: 2手先（良形率・発展性）も計算するか（デフォルトtrue）
 */
export function analyzeHand14(counts14, options = {}) {
  const {
    externalVisible = emptyCounts(),
    doraIds = [],
    redFiveIdsInHand = [],
    seatWind = 27,
    roundWind = 27,
    fixedMelds = 0,
    openMelds = [],
    forbiddenDiscards = null,
    myDiscardIds = null,
    computeLookahead = true,
  } = options;

  const actualFixedMelds = Math.max(fixedMelds, openMelds.length);
  const myDiscardSet = myDiscardIds ? new Set(myDiscardIds) : null;
  const forbiddenSet = forbiddenDiscards ? new Set(forbiddenDiscards) : new Set();
  const hasLegalOutsideForbidden =
    forbiddenSet.size > 0 && counts14.some((c, id) => c > 0 && !forbiddenSet.has(id));

  // 全見え枚数（自分の手牌14枚 + 外部見え枚数。externalVisible未指定時は副露牌も自動合算）
  // ※どの牌を切ってもその牌は河に行くので「山に残っている枚数」の基準は変わらない
  const totalVisible = emptyCounts();
  const autoOpenCounts = emptyCounts();
  if (!options.externalVisible && openMelds.length > 0) {
    for (const m of openMelds) {
      for (const t of m.tiles || []) {
        const id = typeof t === 'number' ? t : t.id;
        if (id >= 0 && id < 34) autoOpenCounts[id]++;
      }
    }
  }
  for (let i = 0; i < 34; i++) {
    totalVisible[i] = Math.min(4, counts14[i] + (externalVisible[i] || 0) + autoOpenCounts[i]);
  }

  const currentShantenInfo = calculateShanten(counts14, actualFixedMelds);
  const currentBlocks = analyzeBlocks(counts14, actualFixedMelds);
  const candidates = [];

  for (let d = 0; d < 34; d++) {
    if (counts14[d] === 0) continue;
    if (hasLegalOutsideForbidden && forbiddenSet.has(d)) continue;

    counts14[d]--;
    const ukeire = calculateUkeire(counts14, totalVisible, actualFixedMelds);
    const blocksAfter = analyzeBlocks(counts14, actualFixedMelds);

    // 切った牌が赤5かどうか（通常の5があれば通常5を切る前提）
    const lostRedFive = redFiveIdsInHand.includes(d) && counts14[d] === 0 ? 1 : 0;
    const redFiveAfter = Math.max(0, redFiveIdsInHand.length - lostRedFive);

    const yaku = evaluateYakuPotential(counts14, {
      doraIds,
      redFiveCount: redFiveAfter,
      seatWind,
      roundWind,
      fixedMelds: actualFixedMelds,
      openMelds,
      shanten: ukeire.shanten,
    });

    // 副露済みテンパイ時に「役なし（全待ち不可）」または「片アガリ（一部待ちのみ役あり）」かを厳密判定
    let isOpenNoYaku = false;
    let isOpenKataAgari = false;
    let validWaitCount = null;
    let validWaitKinds = null;
    if (actualFixedMelds > 0 && ukeire.shanten === 0 && openMelds.length > 0 && ukeire.ukeireTiles.length > 0) {
      const simpleOpen = openMelds.map((m) => ({
        type: m.type === 'pon' || m.type === 'koutsu' ? 'koutsu' : 'shuntsu',
        tiles: (m.tiles || []).map((t) => (typeof t === 'number' ? t : t.id)),
      }));
      const activeWaits = ukeire.ukeireTiles.filter((u) => u.remaining > 0);
      const checkWaits = activeWaits.length > 0 ? activeWaits : ukeire.ukeireTiles;
      let vKinds = 0;
      let vTiles = 0;
      for (const w of checkWaits) {
        counts14[w.id]++;
        const ev = evaluateWinningHand(counts14, {
          openMelds: simpleOpen,
          winTile: w.id,
          isTsumo: false,
          isMenzen: false,
          isRiichi: false,
          seatWind,
          roundWind,
        });
        counts14[w.id]--;
        if (ev.isValid) {
          vKinds++;
          vTiles += w.remaining;
        }
      }
      isOpenNoYaku = vKinds === 0;
      isOpenKataAgari = vKinds > 0 && vKinds < checkWaits.length;
      validWaitCount = vTiles;
      validWaitKinds = vKinds;
    }

    const lookahead = computeLookahead
      ? evaluateLookahead(counts14, ukeire.ukeireTiles, totalVisible, ukeire.shanten, actualFixedMelds)
      : { goodWaitRate: null, avgNextUkeire: null, waitQuality: null };
    if (isOpenKataAgari && ukeire.shanten === 0) {
      lookahead.waitQuality = `片アガリ(役あり残${validWaitCount}枚)`;
      lookahead.goodWaitRate = (validWaitKinds >= 2 && validWaitCount >= 5) || validWaitCount >= 6 ? 1 : 0;
    }

    const discardRemaining = Math.max(0, 4 - (totalVisible[d] || 0));
    let discardedStrength = getIsolatedTileStrength(d, doraIds, seatWind, roundWind);
    // 1枚切れ・2枚切れの字牌/役牌は重なり＆ポン成就率が大きく下がるため価値を減衰させる
    // （特に2枚切れ＝残1枚はポン不可、1枚切れ＝残2枚は重なっても残1枚でダブ東でも生牌役牌に劣りやすい）
    if (isHonor(d) && !doraIds.includes(d)) {
      if (discardRemaining === 0) discardedStrength *= 0.15;
      else if (discardRemaining === 1) discardedStrength *= 0.3;
      else if (discardRemaining === 2) discardedStrength *= 0.65;
    }
    const lostNormalDora = doraIds.includes(d) ? 1 : 0;
    const doraLossCount = lostNormalDora + lostRedFive;
    const isDoraDiscard = doraLossCount > 0;
    // テンパイ打牌時に「自分の河に待ち牌がある」または「今切った牌自身が待ちに含まれる」フリテン待ちかを検出
    const isFuritenDiscard =
      ukeire.shanten === 0 &&
      ukeire.ukeireTiles.length > 0 &&
      ukeire.ukeireTiles.some((u) => u.id === d || (myDiscardSet !== null && myDiscardSet.has(u.id)));

    counts14[d]++;

    candidates.push({
      discard: d,
      shanten: ukeire.shanten,
      shantenType: ukeire.shantenDetail.type,
      ukeireCount: ukeire.ukeireCount,
      ukeireKinds: ukeire.ukeireKinds,
      ukeireTiles: ukeire.ukeireTiles,
      goodWaitRate: lookahead.goodWaitRate,
      avgNextUkeire: lookahead.avgNextUkeire,
      waitQuality: lookahead.waitQuality,
      blocksAfter,
      yakuPotential: yaku.potential,
      doraCountAfter: yaku.doraCount,
      yakuBonus: yaku.bonusScore,
      isDoraDiscard,
      doraLossCount,
      isOpenNoYaku,
      isOpenKataAgari,
      validWaitCount,
      isFuritenDiscard,
      discardRemaining,
      discardedStrength,
    });
  }

  // 最小シャンテン数を特定
  const minShanten = Math.min(...candidates.map((c) => c.shanten));
  const bestMinShantenUkeire = Math.max(
    ...candidates.filter((c) => c.shanten === minShanten).map((c) => c.ukeireCount)
  );

  // 各候補に総合評価スコアとグレードを付与
  for (const c of candidates) {
    const shantenPenalty = (c.shanten - minShanten) * 1000;
    const ukeireScore = c.ukeireCount * 10;
    const goodWaitScore = c.goodWaitRate !== null ? c.goodWaitRate * 18 : 0;
    const lookaheadScore = c.avgNextUkeire !== null ? c.avgNextUkeire * 0.45 : 0;
    const doraPenalty = -14 * (c.doraLossCount || 0);
    const openNoYakuPenalty = c.isOpenNoYaku ? -350 : c.isOpenKataAgari ? -28 : 0;
    const furitenPenalty = c.isFuritenDiscard ? -35 : 0;
    const blockBonus =
      c.blocksAfter.blockStatus === 'ideal'
        ? 2.5
        : currentBlocks.blockCount < 5
        ? // ブロック不足（3〜4ブロック）の局面で数牌ターツを自ら壊してブロック数を減らす打牌を抑制
          c.blocksAfter.blockCount < currentBlocks.blockCount
          ? -1.8
          : 0.4
        : 0;
    // すでに両面等が揃った6ブロック1シャンテンから不要な愚形ターツ（12/89ペンチャン・24/68カンチャン等）を払う場合、
    // 受け入れ・役が同条件なら「危険度の高い内側の牌を先切りして端寄りの安全牌を手元に残す（危険牌の先切り）」を優先する
    const isSafeKeepTaatsuDrop =
      currentBlocks.blockStatus === 'over' &&
      c.shanten === 1 &&
      c.blocksAfter.blockStatus === 'ideal' &&
      c.blocksAfter.badTaatsuCount === 0 &&
      !c.isDoraDiscard &&
      currentBlocks.taatsu.some((t) => t.type !== 'ryanmen' && t.tiles.includes(c.discard));
    c.isSafeKeepTaatsuDrop = isSafeKeepTaatsuDrop;
    // 七対子ルートでは通常手と逆に「危険で出にくい中張牌(4・5・6)から先に切り、出やすく安全な字牌・端牌(1・9)を残す」
    const isChiitoiCut =
      c.shantenType === 'chiitoi' &&
      actualFixedMelds === 0 &&
      (currentShantenInfo.type === 'chiitoi' || c.shanten <= 1);
    c.isChiitoiCut = isChiitoiCut;
    // 同じ受け入れ枚数なら、七対子は中張牌先切り／不要ターツ落としは危険牌先切り／通常時は弱い孤立牌切り優先
    const tieBreak = isChiitoiCut
      ? getChiitoiDiscardPriority(c.discard, seatWind, roundWind) * 0.35
      : isSafeKeepTaatsuDrop
      ? getTileDangerScore(c.discard) * 0.05
      : -c.discardedStrength * 0.35;

    c.compositeScore =
      -shantenPenalty +
      ukeireScore +
      goodWaitScore +
      lookaheadScore +
      c.yakuBonus * 3.5 +
      doraPenalty +
      openNoYakuPenalty +
      furitenPenalty +
      blockBonus +
      tieBreak;

    c.ukeireLoss = c.shanten === minShanten ? bestMinShantenUkeire - c.ukeireCount : null;
    c.isShantenBack = c.shanten > minShanten;
  }

  // 総合スコア降順ソート
  candidates.sort((a, b) => b.compositeScore - a.compositeScore);

  const best = candidates[0];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    c.rank = i + 1;
    if (c.isShantenBack) {
      c.grade = 'back'; // シャンテン戻し
      c.gradeLabel = 'シャンテン戻し';
    } else if (c.isOpenNoYaku && !best.isOpenNoYaku) {
      c.grade = 'miss';
      c.gradeLabel = '役なし ✕';
    } else if (i === 0 || (c.ukeireCount === best.ukeireCount && best.compositeScore - c.compositeScore < 2.5)) {
      c.grade = 'best';
      c.gradeLabel = '最善手 ◎';
    } else if (c.ukeireLoss <= 2 && best.compositeScore - c.compositeScore < 22) {
      c.grade = 'good';
      c.gradeLabel = '良手 ○';
    } else if (c.ukeireLoss <= 6) {
      c.grade = 'ok';
      c.gradeLabel = 'ロスあり △';
    } else {
      c.grade = 'miss';
      c.gradeLabel = '大きなロス ✕';
    }
  }

  return {
    currentShanten: currentShantenInfo.shanten,
    currentShantenDetail: currentShantenInfo,
    isAgari: currentShantenInfo.shanten === -1,
    minShantenAfterDiscard: minShanten,
    bestUkeireCount: bestMinShantenUkeire,
    currentBlocks,
    bestCandidate: best,
    candidates,
  };
}
