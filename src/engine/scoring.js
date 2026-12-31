/**
 * 麻雀アガリ役判定・符計算・点数計算エンジン（門前＆副露完全対応）
 * 標準ルール（喰いタンあり・後付けあり・赤ドラ対応・平和ツモ20符・七対子25符）
 */

import {
  GREEN_TILE_IDS,
  emptyCounts,
  getNumber,
  getSuit,
  isDragon,
  isHonor,
  isSimple,
  isTerminal,
  isTerminalOrHonor,
  isWind,
  tileToShortLabel,
} from './tiles.js';
import { calculateChiitoiShanten, calculateKokushiShanten } from './shanten.js';

/**
 * 門前部分の牌（14 - 3 * openMelds.length 枚）を (4 - openMelds.length) 面子＋1雀頭に全分解
 */
function decomposeClosedHand(counts, requiredMelds) {
  const results = [];
  const work = counts.slice();

  function extractMelds(idx, melds, pairTile) {
    while (idx < 34 && work[idx] === 0) idx++;
    if (idx === 34) {
      if (melds.length === requiredMelds) {
        results.push({ pair: pairTile, melds: melds.map((m) => ({ ...m })) });
      }
      return;
    }

    // 刻子
    if (work[idx] >= 3) {
      work[idx] -= 3;
      melds.push({ type: 'koutsu', tiles: [idx, idx, idx], tile: idx, isOpen: false });
      extractMelds(idx, melds, pairTile);
      melds.pop();
      work[idx] += 3;
    }

    // 順子（数牌のみ）
    if (idx < 27 && idx % 9 <= 6 && work[idx] >= 1 && work[idx + 1] >= 1 && work[idx + 2] >= 1) {
      work[idx]--;
      work[idx + 1]--;
      work[idx + 2]--;
      melds.push({ type: 'shuntsu', tiles: [idx, idx + 1, idx + 2], tile: idx, isOpen: false });
      extractMelds(idx, melds, pairTile);
      melds.pop();
      work[idx]++;
      work[idx + 1]++;
      work[idx + 2]++;
    }
  }

  for (let p = 0; p < 34; p++) {
    if (work[p] >= 2) {
      work[p] -= 2;
      extractMelds(0, [], p);
      work[p] += 2;
    }
  }

  const seen = new Set();
  return results.filter((r) => {
    const key =
      r.pair +
      '|' +
      r.melds
        .map((m) => `${m.type}:${m.tile}`)
        .sort()
        .join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 待ちの形（両面/ペンチャン/カンチャン/シャンポン/単騎）と符を判定
 */
function getWaitPatterns(closedMelds, pairTile, winTile) {
  const patterns = [];

  if (pairTile === winTile) {
    patterns.push({ waitType: 'tanki', waitFu: 2, completedMeldIdx: -1, isRyanmen: false });
  }

  closedMelds.forEach((m, idx) => {
    if (!m.tiles.includes(winTile)) return;
    if (m.type === 'koutsu') {
      patterns.push({ waitType: 'shanpon', waitFu: 0, completedMeldIdx: idx, isRyanmen: false });
    } else if (m.type === 'shuntsu') {
      const pos = m.tiles.indexOf(winTile);
      const firstNum = getNumber(m.tiles[0]);
      if (pos === 1) {
        patterns.push({ waitType: 'kanchan', waitFu: 2, completedMeldIdx: idx, isRyanmen: false });
      } else if ((pos === 2 && firstNum === 1) || (pos === 0 && firstNum === 7)) {
        patterns.push({ waitType: 'penchan', waitFu: 2, completedMeldIdx: idx, isRyanmen: false });
      } else {
        patterns.push({ waitType: 'ryanmen', waitFu: 0, completedMeldIdx: idx, isRyanmen: true });
      }
    }
  });

  if (patterns.length === 0) {
    patterns.push({ waitType: 'ryanmen', waitFu: 0, completedMeldIdx: -1, isRyanmen: true });
  }
  return patterns;
}

/**
 * 点数テーブル計算（符・翻・親子・ツモ/ロン）
 */
export function calculatePoints(han, fu, isDealer, isTsumo, isYakuman = false, yakumanMultiple = 1) {
  const ceil100 = (n) => Math.ceil(n / 100) * 100;

  let basePoints = 0;
  let limitName = '';

  if (isYakuman) {
    basePoints = 8000 * yakumanMultiple;
    limitName = yakumanMultiple > 1 ? `${yakumanMultiple}倍役満` : '役満';
  } else if (han >= 13) {
    basePoints = 8000;
    limitName = '数え役満';
  } else if (han >= 11) {
    basePoints = 6000;
    limitName = '三倍満';
  } else if (han >= 8) {
    basePoints = 4000;
    limitName = '倍満';
  } else if (han >= 6) {
    basePoints = 3000;
    limitName = '跳満';
  } else if (han >= 5) {
    basePoints = 2000;
    limitName = '満貫';
  } else {
    basePoints = fu * Math.pow(2, han + 2);
    if (basePoints >= 2000) {
      basePoints = 2000;
      limitName = '満貫';
    }
  }

  if (isTsumo) {
    if (isDealer) {
      const each = ceil100(basePoints * 2);
      return {
        total: each * 3,
        text: `${each.toLocaleString()}点オール`,
        eachPay: each,
        limitName,
        basePoints,
      };
    } else {
      const childPay = ceil100(basePoints);
      const dealerPay = ceil100(basePoints * 2);
      return {
        total: childPay * 2 + dealerPay,
        text: `${childPay.toLocaleString()} / ${dealerPay.toLocaleString()}点`,
        childPay,
        dealerPay,
        limitName,
        basePoints,
      };
    }
  } else {
    const ron = ceil100(basePoints * (isDealer ? 6 : 4));
    return {
      total: ron,
      text: `${ron.toLocaleString()}点`,
      ronPay: ron,
      limitName,
      basePoints,
    };
  }
}

/**
 * アガリ手を完全判定・採点（門前および副露の両方に対応）
 * @param {number[]} closedCounts 手牌（非副露部分）のカウント配列（アガリ牌を含む）
 * @param {object} options
 *   - openMelds: Array<{ type: 'shuntsu'|'koutsu', tiles: number[] }>
 */
export function evaluateWinningHand(closedCounts, options = {}) {
  const {
    openMelds = [],
    winTile = null,
    isTsumo = true,
    isMenzen = openMelds.length === 0,
    isRiichi = false,
    isDoubleRiichi = false,
    isIppatsu = false,
    isHaitei = false,
    isHoutei = false,
    isDealer = false,
    seatWind = 27,
    roundWind = 27,
    doraCount = 0,
    redDoraCount = 0,
    uraDoraCount = 0,
  } = options;

  const actualMenzen = openMelds.length === 0 && isMenzen;
  const normalizedOpenMelds = openMelds.map((m) => {
    const sorted = [...m.tiles].sort((a, b) => a - b);
    const type = m.type === 'pon' || m.type === 'koutsu' ? 'koutsu' : 'shuntsu';
    return { type, tiles: sorted, tile: sorted[0], isOpen: true };
  });

  // 全14枚カウント（副露含む）
  const allCounts = closedCounts.slice();
  for (const m of normalizedOpenMelds) {
    for (const id of m.tiles) allCounts[id]++;
  }

  const evaluations = [];

  // 1. 国士無双チェック（門前のみ）
  if (actualMenzen && calculateKokushiShanten(closedCounts) === -1) {
    const pts = calculatePoints(13, 0, isDealer, isTsumo, true, 1);
    evaluations.push({
      isValid: true,
      isYakuman: true,
      han: 13,
      fu: 0,
      yaku: [{ name: '国士無双', han: 13 }],
      doraTotal: 0,
      points: pts,
      fuDetails: ['役満のため符計算なし'],
    });
  }

  // 2. 七対子チェック（門前のみ）
  if (actualMenzen && calculateChiitoiShanten(closedCounts) === -1) {
    const yaku = [{ name: '七対子', han: 2 }];
    if (isDoubleRiichi) yaku.push({ name: 'ダブル立直', han: 2 });
    else if (isRiichi) yaku.push({ name: '立直', han: 1 });
    if (isIppatsu && (isRiichi || isDoubleRiichi)) yaku.push({ name: '一発', han: 1 });
    if (isTsumo) yaku.push({ name: '門前清自摸和', han: 1 });
    if (isTsumo && isHaitei) yaku.push({ name: '海底摸月', han: 1 });
    if (!isTsumo && isHoutei) yaku.push({ name: '河底撈魚', han: 1 });

    let allSimples = true;
    let allTermOrHonor = true;
    let allHonors = true;
    const suitsUsed = new Set();

    for (let i = 0; i < 34; i++) {
      if (allCounts[i] === 0) continue;
      if (!isSimple(i)) allSimples = false;
      if (!isTerminalOrHonor(i)) allTermOrHonor = false;
      if (!isHonor(i)) {
        allHonors = false;
        suitsUsed.add(getSuit(i));
      }
    }

    if (allHonors) {
      const pts = calculatePoints(13, 0, isDealer, isTsumo, true, 1);
      evaluations.push({
        isValid: true,
        isYakuman: true,
        han: 13,
        fu: 0,
        yaku: [{ name: '字一色', han: 13 }],
        doraTotal: 0,
        points: pts,
        fuDetails: ['役満'],
      });
    } else {
      if (allSimples) yaku.push({ name: '断么九(タンヤオ)', han: 1 });
      if (allTermOrHonor) yaku.push({ name: '混老頭', han: 2 });
      if (suitsUsed.size === 1) {
        const hasHonor = allCounts.slice(27).some((c) => c > 0);
        yaku.push(hasHonor ? { name: '混一色', han: 3 } : { name: '清一色', han: 6 });
      }
      const doraTotal = doraCount + redDoraCount + uraDoraCount;
      if (doraCount > 0) yaku.push({ name: 'ドラ', han: doraCount });
      if (redDoraCount > 0) yaku.push({ name: '赤ドラ', han: redDoraCount });
      if (uraDoraCount > 0) yaku.push({ name: '裏ドラ', han: uraDoraCount });

      const han = yaku.reduce((s, y) => s + y.han, 0);
      const pts = calculatePoints(han, 25, isDealer, isTsumo, false);
      evaluations.push({
        isValid: true,
        isYakuman: false,
        han,
        fu: 25,
        yaku,
        doraTotal,
        points: pts,
        fuDetails: ['七対子固定: 25符'],
      });
    }
  }

  // 3. 通常手（4面子1雀頭）チェック
  const requiredClosedMelds = 4 - normalizedOpenMelds.length;
  const decomps = decomposeClosedHand(closedCounts, requiredClosedMelds);

  for (const decomp of decomps) {
    const allMelds = [...decomp.melds, ...normalizedOpenMelds];
    const actualWinTile =
      winTile !== null ? winTile : decomp.melds[0]?.tiles[0] ?? decomp.pair;
    const waitPatterns = getWaitPatterns(decomp.melds, decomp.pair, actualWinTile);

    for (const wp of waitPatterns) {
      const yaku = [];
      const yakuman = [];

      // 暗刻数（副露刻子と、シャンポン待ちロンの完成刻子は明刻扱い）
      let ankoCount = 0;
      decomp.melds.forEach((m, idx) => {
        if (m.type === 'koutsu') {
          const isOpenByRon = !isTsumo && wp.completedMeldIdx === idx;
          if (!isOpenByRon) ankoCount++;
        }
      });

      // 役満判定
      if (ankoCount === 4) yakuman.push({ name: '四暗刻', han: 13 });
      const dragonKoutsu = allMelds.filter((m) => m.type === 'koutsu' && isDragon(m.tile)).length;
      if (dragonKoutsu === 3) yakuman.push({ name: '大三元', han: 13 });

      const windKoutsu = allMelds.filter((m) => m.type === 'koutsu' && isWind(m.tile)).length;
      if (windKoutsu === 4) yakuman.push({ name: '大四喜', han: 13 });
      else if (windKoutsu === 3 && isWind(decomp.pair)) yakuman.push({ name: '小四喜', han: 13 });

      let allHonors = true;
      let allTerminals = true;
      let allGreen = true;
      for (let i = 0; i < 34; i++) {
        if (allCounts[i] === 0) continue;
        if (!isHonor(i)) allHonors = false;
        if (!isTerminal(i)) allTerminals = false;
        if (!GREEN_TILE_IDS.includes(i)) allGreen = false;
      }
      if (allHonors) yakuman.push({ name: '字一色', han: 13 });
      if (allTerminals) yakuman.push({ name: '清老頭', han: 13 });
      if (allGreen) yakuman.push({ name: '緑一色', han: 13 });

      // 九蓮宝燈（門前・1スートのみ・1と9が3枚以上・2〜8が1枚以上）
      if (actualMenzen) {
        for (let s = 0; s < 3; s++) {
          const base = s * 9;
          let sumSuit = 0;
          for (let n = 0; n < 9; n++) sumSuit += allCounts[base + n];
          if (
            sumSuit === 14 &&
            allCounts[base] >= 3 &&
            allCounts[base + 8] >= 3 &&
            allCounts[base + 1] >= 1 &&
            allCounts[base + 2] >= 1 &&
            allCounts[base + 3] >= 1 &&
            allCounts[base + 4] >= 1 &&
            allCounts[base + 5] >= 1 &&
            allCounts[base + 6] >= 1 &&
            allCounts[base + 7] >= 1
          ) {
            yakuman.push({ name: '九蓮宝燈', han: 13 });
            break;
          }
        }
      }

      if (yakuman.length > 0) {
        const pts = calculatePoints(13 * yakuman.length, 0, isDealer, isTsumo, true, yakuman.length);
        evaluations.push({
          isValid: true,
          isYakuman: true,
          han: 13 * yakuman.length,
          fu: 0,
          yaku: yakuman,
          doraTotal: 0,
          points: pts,
          fuDetails: ['役満のため符計算なし'],
        });
        continue;
      }

      // 通常役判定
      if (isDoubleRiichi && actualMenzen) yaku.push({ name: 'ダブル立直', han: 2 });
      else if (isRiichi && actualMenzen) yaku.push({ name: '立直', han: 1 });
      if (isIppatsu && (isRiichi || isDoubleRiichi) && actualMenzen) yaku.push({ name: '一発', han: 1 });
      if (isTsumo && actualMenzen) yaku.push({ name: '門前清自摸和', han: 1 });
      if (isTsumo && isHaitei) yaku.push({ name: '海底摸月', han: 1 });
      if (!isTsumo && isHoutei) yaku.push({ name: '河底撈魚', han: 1 });

      // 平和（門前限定）
      const allShuntsu = allMelds.every((m) => m.type === 'shuntsu');
      const pairIsYakuhai =
        isDragon(decomp.pair) || decomp.pair === seatWind || decomp.pair === roundWind;
      const isPinfu = actualMenzen && allShuntsu && !pairIsYakuhai && wp.isRyanmen;
      if (isPinfu) yaku.push({ name: '平和(ピンフ)', han: 1 });

      // 断么九（喰いタンあり）
      let isTanyao = true;
      for (let i = 0; i < 34; i++) {
        if (allCounts[i] > 0 && isTerminalOrHonor(i)) {
          isTanyao = false;
          break;
        }
      }
      if (isTanyao) yaku.push({ name: '断么九(タンヤオ)', han: 1 });

      // 一盃口 / 二盃口（門前限定）
      if (actualMenzen) {
        const shuntsuMap = new Map();
        for (const m of allMelds) {
          if (m.type === 'shuntsu') {
            shuntsuMap.set(m.tile, (shuntsuMap.get(m.tile) || 0) + 1);
          }
        }
        let identicalPairs = 0;
        for (const cnt of shuntsuMap.values()) identicalPairs += Math.floor(cnt / 2);
        if (identicalPairs === 2) yaku.push({ name: '二盃口', han: 3 });
        else if (identicalPairs === 1) yaku.push({ name: '一盃口', han: 1 });
      }

      // 役牌
      for (const m of allMelds) {
        if (m.type !== 'koutsu') continue;
        if (isDragon(m.tile)) {
          yaku.push({ name: `役牌(${tileToShortLabel(m.tile)})`, han: 1 });
        } else {
          if (m.tile === seatWind && m.tile === roundWind) {
            yaku.push({ name: `連風牌(${tileToShortLabel(m.tile)})`, han: 2 });
          } else if (m.tile === seatWind) {
            yaku.push({ name: `自風(${tileToShortLabel(m.tile)})`, han: 1 });
          } else if (m.tile === roundWind) {
            yaku.push({ name: `場風(${tileToShortLabel(m.tile)})`, han: 1 });
          }
        }
      }

      // 三色同順
      const shuntsuNumsBySuit = [new Set(), new Set(), new Set()];
      for (const m of allMelds) {
        if (m.type === 'shuntsu') shuntsuNumsBySuit[getSuit(m.tile)].add(getNumber(m.tile));
      }
      for (let n = 1; n <= 7; n++) {
        if (shuntsuNumsBySuit[0].has(n) && shuntsuNumsBySuit[1].has(n) && shuntsuNumsBySuit[2].has(n)) {
          yaku.push({ name: '三色同順', han: actualMenzen ? 2 : 1 });
          break;
        }
      }

      // 一気通貫
      for (let s = 0; s < 3; s++) {
        if (shuntsuNumsBySuit[s].has(1) && shuntsuNumsBySuit[s].has(4) && shuntsuNumsBySuit[s].has(7)) {
          yaku.push({ name: '一気通貫', han: actualMenzen ? 2 : 1 });
          break;
        }
      }

      // 対々和・三暗刻・三色同刻・小三元
      const koutsuMelds = allMelds.filter((m) => m.type === 'koutsu');
      if (koutsuMelds.length === 4) yaku.push({ name: '対々和', han: 2 });
      if (ankoCount === 3) yaku.push({ name: '三暗刻', han: 2 });
      if (dragonKoutsu === 2 && isDragon(decomp.pair)) yaku.push({ name: '小三元', han: 2 });

      const koutsuNumsBySuit = [new Set(), new Set(), new Set()];
      for (const m of koutsuMelds) {
        if (!isHonor(m.tile)) koutsuNumsBySuit[getSuit(m.tile)].add(getNumber(m.tile));
      }
      for (let n = 1; n <= 9; n++) {
        if (koutsuNumsBySuit[0].has(n) && koutsuNumsBySuit[1].has(n) && koutsuNumsBySuit[2].has(n)) {
          yaku.push({ name: '三色同刻', han: 2 });
          break;
        }
      }

      // チャンタ・ジュンチャン・混老頭
      const allBlocksHaveTermOrHonor =
        isTerminalOrHonor(decomp.pair) &&
        allMelds.every((m) => m.tiles.some((t) => isTerminalOrHonor(t)));
      const allBlocksHaveTerminal =
        isTerminal(decomp.pair) && allMelds.every((m) => m.tiles.some((t) => isTerminal(t)));
      const allTilesTermOrHonor = allCounts.every((c, id) => c === 0 || isTerminalOrHonor(id));

      if (allTilesTermOrHonor) {
        yaku.push({ name: '混老頭', han: 2 });
      } else if (allBlocksHaveTerminal) {
        yaku.push({ name: '純全帯么九(ジュンチャン)', han: actualMenzen ? 3 : 2 });
      } else if (allBlocksHaveTermOrHonor) {
        yaku.push({ name: '混全帯么九(チャンタ)', han: actualMenzen ? 2 : 1 });
      }

      // 混一色・清一色
      const numSuits = new Set();
      let hasAnyHonor = false;
      for (let i = 0; i < 34; i++) {
        if (allCounts[i] === 0) continue;
        if (isHonor(i)) hasAnyHonor = true;
        else numSuits.add(getSuit(i));
      }
      if (numSuits.size === 1) {
        if (!hasAnyHonor) yaku.push({ name: '清一色', han: actualMenzen ? 6 : 5 });
        else yaku.push({ name: '混一色', han: actualMenzen ? 3 : 2 });
      }

      if (yaku.length === 0) {
        evaluations.push({
          isValid: false,
          reason: '役がありません',
          han: 0,
          fu: 0,
          yaku: [],
          points: { total: 0, text: '0点（役なし）', limitName: '' },
          fuDetails: [],
        });
        continue;
      }

      // ドラ追加
      const doraTotal = doraCount + redDoraCount + uraDoraCount;
      if (doraCount > 0) yaku.push({ name: 'ドラ', han: doraCount });
      if (redDoraCount > 0) yaku.push({ name: '赤ドラ', han: redDoraCount });
      if (uraDoraCount > 0) yaku.push({ name: '裏ドラ', han: uraDoraCount });

      // 符計算
      let fu = 20;
      const fuDetails = ['副底: 20符'];

      if (isPinfu && isTsumo) {
        fu = 20;
        fuDetails.push('平和ツモ例外: 20符固定');
      } else {
        if (actualMenzen && !isTsumo) {
          fu += 10;
          fuDetails.push('門前ロン: +10符');
        } else if (isTsumo) {
          fu += 2;
          fuDetails.push('ツモ: +2符');
        }

        if (wp.waitFu > 0) {
          fu += wp.waitFu;
          const wName = wp.waitType === 'kanchan' ? 'カンチャン' : wp.waitType === 'penchan' ? 'ペンチャン' : '単騎';
          fuDetails.push(`${wName}待ち: +2符`);
        }

        if (isDragon(decomp.pair)) {
          fu += 2;
          fuDetails.push(`役牌雀頭(${tileToShortLabel(decomp.pair)}): +2符`);
        } else {
          if (decomp.pair === seatWind) {
            fu += 2;
            fuDetails.push(`自風雀頭(${tileToShortLabel(decomp.pair)}): +2符`);
          }
          if (decomp.pair === roundWind) {
            fu += 2;
            fuDetails.push(`場風雀頭(${tileToShortLabel(decomp.pair)}): +2符`);
          }
        }

        // 刻子符（門前部分＋副露部分）
        decomp.melds.forEach((m, idx) => {
          if (m.type !== 'koutsu') return;
          const isOpen = !isTsumo && wp.completedMeldIdx === idx;
          const isTermHonor = isTerminalOrHonor(m.tile);
          const add = (isTermHonor ? 4 : 2) * (isOpen ? 1 : 2);
          fu += add;
          fuDetails.push(
            `${isTermHonor ? '么九' : '中張'}${isOpen ? '明刻' : '暗刻'}(${tileToShortLabel(m.tile)}): +${add}符`
          );
        });

        normalizedOpenMelds.forEach((m) => {
          if (m.type !== 'koutsu') return;
          const isTermHonor = isTerminalOrHonor(m.tile);
          const add = isTermHonor ? 4 : 2;
          fu += add;
          fuDetails.push(`${isTermHonor ? '么九' : '中張'}明刻(${tileToShortLabel(m.tile)}): +${add}符`);
        });

        // 喰い平和形（副露あり20符）は30符に
        const roundedFu = fu === 20 ? 30 : Math.ceil(fu / 10) * 10;
        if (roundedFu !== fu) fuDetails.push(`切り上げ: ${fu}符 → ${roundedFu}符`);
        fu = roundedFu;
      }

      const han = yaku.reduce((s, y) => s + y.han, 0);
      const pts = calculatePoints(han, fu, isDealer, isTsumo, false);
      evaluations.push({
        isValid: true,
        isYakuman: false,
        han,
        fu,
        yaku,
        doraTotal,
        points: pts,
        fuDetails,
      });
    }
  }

  if (evaluations.length === 0) {
    return {
      isValid: false,
      reason: 'アガリ形ではありません',
      han: 0,
      fu: 0,
      yaku: [],
      points: { total: 0, text: '0点', limitName: '' },
      fuDetails: [],
    };
  }

  evaluations.sort(
    (a, b) => (b.isValid ? 1 : 0) - (a.isValid ? 1 : 0) || b.points.total - a.points.total || b.han - a.han
  );
  return evaluations[0];
}
