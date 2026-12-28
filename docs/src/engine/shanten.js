/**
 * 高速・厳密シャンテン数計算エンジン
 * - 通常手（4面子1雀頭）: スート別メモ化探索による厳密解
 * - 七対子（チートイツ）
 * - 国士無双（コクシムソウ）
 *
 * 返り値の定義:
 *   -1 : アガリ形（14枚で完成）
 *    0 : テンパイ
 *    1 : イーシャンテン
 *    ...
 */

import { TERMINAL_AND_HONOR_IDS } from './tiles.js';

// スート別 (9マス) の (面子数 -> 最大ターツ数) テーブルをメモ化
const suitMemo = new Map();

function encodeSuit(arr, offset) {
  // 各マス0..4なので5進数エンコード（最大 5^9 - 1 = 1,953,124）
  let key = 0;
  for (let i = 0; i < 9; i++) {
    key = key * 5 + arr[offset + i];
  }
  return key;
}

/**
 * 単一数牌スート(長さ9)から取り出せる (面子数 m -> 最大ターツ数 t) の配列(長さ5)を返す
 * 存在しない面子数は -1
 */
function solveSuit(counts, offset) {
  const key = encodeSuit(counts, offset);
  const cached = suitMemo.get(key);
  if (cached) return cached;

  const s = counts.slice(offset, offset + 9);
  const bestTaatsuForMentsu = [-1, -1, -1, -1, -1];

  function dfsMentsu(idx, mentsu) {
    while (idx < 9 && s[idx] === 0) idx++;
    if (idx === 9) {
      // 残りの牌から最大ターツ数を計算
      const t = maxTaatsu(s, 0);
      if (t > bestTaatsuForMentsu[mentsu]) {
        bestTaatsuForMentsu[mentsu] = t;
      }
      return;
    }

    // 1. 刻子を取る
    if (s[idx] >= 3) {
      s[idx] -= 3;
      dfsMentsu(idx, mentsu + 1);
      s[idx] += 3;
    }

    // 2. 順子を取る
    if (idx <= 6 && s[idx] >= 1 && s[idx + 1] >= 1 && s[idx + 2] >= 1) {
      s[idx]--;
      s[idx + 1]--;
      s[idx + 2]--;
      dfsMentsu(idx, mentsu + 1);
      s[idx]++;
      s[idx + 1]++;
      s[idx + 2]++;
    }

    // 3. この牌で面子を作らず先へ進む
    dfsMentsu(idx + 1, mentsu);
  }

  function maxTaatsu(arr, idx) {
    while (idx < 9 && arr[idx] === 0) idx++;
    if (idx === 9) return 0;

    let best = 0;

    // 対子ターツ
    if (arr[idx] >= 2) {
      arr[idx] -= 2;
      const val = 1 + maxTaatsu(arr, idx);
      arr[idx] += 2;
      if (val > best) best = val;
    }

    // 両面・ペンチャン (idx, idx+1)
    if (idx <= 7 && arr[idx] >= 1 && arr[idx + 1] >= 1) {
      arr[idx]--;
      arr[idx + 1]--;
      const val = 1 + maxTaatsu(arr, idx);
      arr[idx]++;
      arr[idx + 1]++;
      if (val > best) best = val;
    }

    // カンチャン (idx, idx+2)
    if (idx <= 6 && arr[idx] >= 1 && arr[idx + 2] >= 1) {
      arr[idx]--;
      arr[idx + 2]--;
      const val = 1 + maxTaatsu(arr, idx);
      arr[idx]++;
      arr[idx + 2]++;
      if (val > best) best = val;
    }

    // この牌を使わない
    const skip = maxTaatsu(arr, idx + 1);
    if (skip > best) best = skip;

    return best;
  }

  dfsMentsu(0, 0);
  suitMemo.set(key, bestTaatsuForMentsu);
  return bestTaatsuForMentsu;
}

/**
 * 3つの数牌スート＋字牌の結果を合成し、通常手の最小シャンテン数を返す
 */
function calcStandardWithFixedPair(counts, hasPair, fixedMelds) {
  const maxGroups = 4 - fixedMelds;

  // 字牌の面子・ターツは一意
  let honorMentsu = 0;
  let honorTaatsu = 0;
  for (let i = 27; i < 34; i++) {
    const c = counts[i];
    if (c >= 3) {
      honorMentsu++;
      if (c === 4) {
        // 4枚目は孤立
      }
    } else if (c === 2) {
      honorTaatsu++;
    }
  }

  const mArr = solveSuit(counts, 0);
  const pArr = solveSuit(counts, 9);
  const sArr = solveSuit(counts, 18);

  let bestScore = -1; // 2 * mentsu + min(taatsu, maxGroups - mentsu)

  for (let mm = 0; mm <= 4; mm++) {
    const mt = mArr[mm];
    if (mt < 0) continue;
    for (let pm = 0; pm <= 4 - mm; pm++) {
      const pt = pArr[pm];
      if (pt < 0) continue;
      for (let sm = 0; sm <= 4 - mm - pm; sm++) {
        const st = sArr[sm];
        if (st < 0) continue;
        const totalMentsu = mm + pm + sm + honorMentsu;
        if (totalMentsu > maxGroups) continue;
        const totalTaatsu = mt + pt + st + honorTaatsu;
        const usedTaatsu = Math.min(totalTaatsu, maxGroups - totalMentsu);
        const score = 2 * totalMentsu + usedTaatsu;
        if (score > bestScore) {
          bestScore = score;
        }
      }
    }
  }

  const pairBonus = hasPair ? 1 : 0;
  return 8 - 2 * fixedMelds - bestScore - pairBonus;
}

/**
 * 通常手（4面子1雀頭）のシャンテン数
 */
export function calculateStandardShanten(counts, fixedMelds = 0) {
  const work = counts.slice();
  let minShanten = calcStandardWithFixedPair(work, false, fixedMelds);

  // 雀頭候補を1つずつ試す
  for (let i = 0; i < 34; i++) {
    if (work[i] >= 2) {
      work[i] -= 2;
      const sh = calcStandardWithFixedPair(work, true, fixedMelds);
      work[i] += 2;
      if (sh < minShanten) {
        minShanten = sh;
        if (minShanten === -1) return -1;
      }
    }
  }
  return minShanten;
}

/**
 * 七対子（チートイツ）のシャンテン数
 * ※同じ牌4枚は1対子として扱う標準ルール
 */
export function calculateChiitoiShanten(counts) {
  let pairs = 0;
  let kinds = 0;
  for (let i = 0; i < 34; i++) {
    if (counts[i] >= 2) pairs++;
    if (counts[i] >= 1) kinds++;
  }
  return 6 - pairs + Math.max(0, 7 - kinds);
}

/**
 * 国士無双のシャンテン数
 */
export function calculateKokushiShanten(counts) {
  let unique = 0;
  let hasPair = 0;
  for (const id of TERMINAL_AND_HONOR_IDS) {
    if (counts[id] >= 1) unique++;
    if (counts[id] >= 2) hasPair = 1;
  }
  return 13 - unique - hasPair;
}

/**
 * 総合シャンテン数を計算
 * @param {number[]} counts 長さ34の牌枚数配列
 * @param {number} fixedMelds 鳴き（副露）済み面子数（デフォルト0）
 * @returns {{ shanten: number, standard: number, chiitoi: number, kokushi: number, type: 'standard'|'chiitoi'|'kokushi' }}
 */
export function calculateShanten(counts, fixedMelds = 0) {
  const standard = calculateStandardShanten(counts, fixedMelds);
  const chiitoi = fixedMelds === 0 ? calculateChiitoiShanten(counts) : 99;
  const kokushi = fixedMelds === 0 ? calculateKokushiShanten(counts) : 99;

  let shanten = standard;
  let type = 'standard';

  if (chiitoi < shanten) {
    shanten = chiitoi;
    type = 'chiitoi';
  }
  if (kokushi < shanten) {
    shanten = kokushi;
    type = 'kokushi';
  }

  return { shanten, standard, chiitoi, kokushi, type };
}
