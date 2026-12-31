/**
 * 麻雀牌の基本定義・ユーティリティ
 * 牌ID:
 *   0..8   : 萬子 1m..9m
 *   9..17  : 筒子 1p..9p
 *   18..26 : 索子 1s..9s
 *   27..33 : 字牌 東(27), 南(28), 西(29), 北(30), 白(31), 發(32), 中(33)
 */

export const SUIT_NAMES = ['m', 'p', 's', 'z'];
export const SUIT_LABELS_JA = ['萬', '筒', '索', '字'];
export const KANJI_NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
export const HONOR_LABELS = ['東', '南', '西', '北', '白', '發', '中'];

export const TERMINAL_AND_HONOR_IDS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
export const TERMINAL_IDS = [0, 8, 9, 17, 18, 26];
export const GREEN_TILE_IDS = [19, 20, 21, 23, 25, 32]; // 2s,3s,4s,6s,8s,發

export function isHonor(id) {
  return id >= 27 && id <= 33;
}

export function isNumberTile(id) {
  return id >= 0 && id <= 26;
}

export function getSuit(id) {
  if (id < 9) return 0; // m
  if (id < 18) return 1; // p
  if (id < 27) return 2; // s
  return 3; // z
}

/** 1..9 (数牌) または 1..7 (字牌) */
export function getNumber(id) {
  if (id < 27) return (id % 9) + 1;
  return id - 27 + 1;
}

export function isTerminal(id) {
  if (isHonor(id)) return false;
  const n = getNumber(id);
  return n === 1 || n === 9;
}

export function isTerminalOrHonor(id) {
  return isHonor(id) || isTerminal(id);
}

export function isSimple(id) {
  return isNumberTile(id) && !isTerminal(id);
}

export function isDragon(id) {
  return id >= 31 && id <= 33;
}

export function isWind(id) {
  return id >= 27 && id <= 30;
}

/** '1m', '5p', '1z' 形式 */
export function tileToCode(id, isRed = false) {
  const suit = SUIT_NAMES[getSuit(id)];
  const num = getNumber(id);
  if (isRed && num === 5 && suit !== 'z') {
    return `0${suit}`;
  }
  return `${num}${suit}`;
}

/** '一萬', '五筒', '東' 形式 */
export function tileToLabel(id, isRed = false) {
  if (isHonor(id)) return HONOR_LABELS[id - 27];
  const n = getNumber(id);
  const prefix = isRed && n === 5 ? '赤' : '';
  return `${prefix}${KANJI_NUMS[n - 1]}${SUIT_LABELS_JA[getSuit(id)]}`;
}

/** '1m'より読みやすい日本語短縮形 '1萬', '5筒', '東' */
export function tileToShortLabel(id, isRed = false) {
  if (isHonor(id)) return HONOR_LABELS[id - 27];
  const n = getNumber(id);
  const prefix = isRed && n === 5 ? '赤' : '';
  return `${prefix}${n}${SUIT_LABELS_JA[getSuit(id)]}`;
}

/**
 * ドラ表示牌から実際のドラ牌IDを取得
 */
export function getDoraFromIndicator(indicatorId) {
  if (indicatorId < 27) {
    const suitBase = Math.floor(indicatorId / 9) * 9;
    return suitBase + ((indicatorId - suitBase + 1) % 9);
  }
  if (indicatorId <= 30) {
    // 東(27)→南(28)→西(29)→北(30)→東(27)
    return 27 + ((indicatorId - 27 + 1) % 4);
  }
  // 白(31)→發(32)→中(33)→白(31)
  return 31 + ((indicatorId - 31 + 1) % 3);
}

/**
 * 孤立牌の基本強さスコア（高いほど強い・残すべき）
 * 現代麻雀のセオリー: 3・7 ＞ 4・5・6 ＞ 2・8 ＞ 1・9 ＞ 字牌
 */
export function getIsolatedTileStrength(id, doraIds = [], seatWind = 27, roundWind = 27) {
  let score = 0;
  if (isHonor(id)) {
    // 連風牌（ダブ東等） ＞ 単役牌（白發中・自風・場風） ＞ 1・9 ＞ オタ風
    if (id === seatWind && id === roundWind) {
      score = 2.8;
    } else if (isDragon(id) || id === seatWind || id === roundWind) {
      score = 2.3;
    } else {
      score = 1.0;
    }
  } else {
    const n = getNumber(id);
    if (n === 3 || n === 7) score = 5.5;
    else if (n === 4 || n === 5 || n === 6) score = 5.2;
    else if (n === 2 || n === 8) score = 3.6;
    else score = 2.0; // 1, 9
  }
  if (doraIds.includes(id)) {
    score += 3.5;
  }
  return score;
}

/** 空の34要素カウント配列を作成 */
export function emptyCounts() {
  return new Array(34).fill(0);
}

/** 牌ID配列または牌オブジェクト配列を34要素カウント配列へ変換 */
export function tilesToCounts(tiles) {
  const counts = emptyCounts();
  for (const t of tiles) {
    const id = typeof t === 'number' ? t : t.id;
    if (id >= 0 && id < 34) counts[id]++;
  }
  return counts;
}

/** 34要素カウント配列をソート済み牌ID配列へ変換 */
export function countsToTiles(counts) {
  const tiles = [];
  for (let id = 0; id < 34; id++) {
    for (let c = 0; c < counts[id]; c++) {
      tiles.push(id);
    }
  }
  return tiles;
}

/**
 * 天鳳/MPSZ形式の文字列（例: "123m456p789s1122z", "0m"は赤5m）をパース
 * @returns {{ tiles: Array<{id: number, isRed: boolean}>, ids: number[], counts: number[], redFives: number[] }}
 */
export function parseHandString(str) {
  const cleaned = (str || '').replace(/\s+/g, '').toLowerCase();
  const tiles = [];
  const counts = emptyCounts();
  const redFives = [];
  let buffer = [];

  const suitOffset = { m: 0, p: 9, s: 18, z: 27 };

  for (const ch of cleaned) {
    if (ch >= '0' && ch <= '9') {
      buffer.push(Number(ch));
    } else if (ch in suitOffset) {
      const base = suitOffset[ch];
      for (const n of buffer) {
        if (ch === 'z') {
          if (n >= 1 && n <= 7) {
            const id = base + (n - 1);
            tiles.push({ id, isRed: false });
            counts[id]++;
          }
        } else {
          const isRed = n === 0;
          const actualNum = isRed ? 5 : n;
          if (actualNum >= 1 && actualNum <= 9) {
            const id = base + (actualNum - 1);
            tiles.push({ id, isRed });
            counts[id]++;
            if (isRed) redFives.push(id);
          }
        }
      }
      buffer = [];
    }
  }

  tiles.sort((a, b) => a.id - b.id || (b.isRed ? 1 : 0) - (a.isRed ? 1 : 0));
  return {
    tiles,
    ids: tiles.map((t) => t.id),
    counts,
    redFives,
  };
}

/**
 * 牌配列をMPSZ形式の文字列に変換（例: "123m456p789s11z"）
 */
export function handToString(tiles) {
  const normalized = tiles.map((t) => (typeof t === 'number' ? { id: t, isRed: false } : t));
  const sorted = [...normalized].sort((a, b) => a.id - b.id);
  const groups = [[], [], [], []];
  for (const t of sorted) {
    const suit = getSuit(t.id);
    const num = getNumber(t.id);
    groups[suit].push(t.isRed && num === 5 && suit !== 3 ? '0' : String(num));
  }
  return groups
    .map((nums, idx) => (nums.length > 0 ? nums.join('') + SUIT_NAMES[idx] : ''))
    .join('');
}

/**
 * 牌配列を日本語の見やすい表記に変換（例: "123萬 456筒 789索 東東"）
 */
export function handToJapaneseString(tiles) {
  const normalized = tiles.map((t) => (typeof t === 'number' ? { id: t, isRed: false } : t));
  const sorted = [...normalized].sort((a, b) => a.id - b.id);
  const parts = [];
  for (let s = 0; s < 3; s++) {
    const items = sorted.filter((t) => getSuit(t.id) === s);
    if (items.length > 0) {
      const nums = items.map((t) => (t.isRed ? '赤5' : String(getNumber(t.id)))).join('');
      parts.push(`${nums}${SUIT_LABELS_JA[s]}`);
    }
  }
  const honors = sorted.filter((t) => isHonor(t.id));
  if (honors.length > 0) {
    parts.push(honors.map((t) => HONOR_LABELS[t.id - 27]).join(''));
  }
  return parts.join(' ');
}

/**
 * 136枚の山を作成してシャッフル（赤ドラ3枚あり/なし選択可）
 */
export function createShuffledWall(useRedFives = true, rng = Math.random) {
  const wall = [];
  let uid = 0;
  for (let id = 0; id < 34; id++) {
    for (let copy = 0; copy < 4; copy++) {
      const isRed =
        useRedFives && copy === 0 && (id === 4 || id === 13 || id === 22); // 5m, 5p, 5s
      wall.push({ id, isRed, uid: uid++ });
    }
  }
  // Fisher-Yates shuffle
  for (let i = wall.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}
