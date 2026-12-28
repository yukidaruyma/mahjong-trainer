/**
 * 高精細・視認性重視のカスタムSVG麻雀牌レンダラー
 * OSごとのUnicode絵文字崩れを避け、萬子・筒子・索子・字牌・赤ドラを鮮明に描画
 */

import { getNumber, getSuit, HONOR_LABELS, KANJI_NUMS, tileToShortLabel } from '../engine/tiles.js';

const PIN_POSITIONS = {
  1: [[24, 34, 13, '#c92a2a', true]],
  2: [
    [24, 21, 7.5, '#1971c2'],
    [24, 47, 7.5, '#2b8a3e'],
  ],
  3: [
    [14, 17, 6.5, '#1971c2'],
    [24, 34, 6.5, '#c92a2a'],
    [34, 51, 6.5, '#2b8a3e'],
  ],
  4: [
    [15, 20, 7, '#1971c2'],
    [33, 20, 7, '#2b8a3e'],
    [15, 48, 7, '#2b8a3e'],
    [33, 48, 7, '#1971c2'],
  ],
  5: [
    [14, 18, 6.3, '#1971c2'],
    [34, 18, 6.3, '#2b8a3e'],
    [24, 34, 6.3, '#c92a2a'],
    [14, 50, 6.3, '#2b8a3e'],
    [34, 50, 6.3, '#1971c2'],
  ],
  6: [
    [15, 17, 6.2, '#2b8a3e'],
    [33, 17, 6.2, '#2b8a3e'],
    [15, 36, 6.2, '#c92a2a'],
    [33, 36, 6.2, '#c92a2a'],
    [15, 51, 6.2, '#c92a2a'],
    [33, 51, 6.2, '#c92a2a'],
  ],
  7: [
    [13, 15, 5.6, '#2b8a3e'],
    [24, 20, 5.6, '#2b8a3e'],
    [35, 25, 5.6, '#2b8a3e'],
    [15, 39, 5.8, '#c92a2a'],
    [33, 39, 5.8, '#c92a2a'],
    [15, 53, 5.8, '#c92a2a'],
    [33, 53, 5.8, '#c92a2a'],
  ],
  8: [
    [15, 15, 5.7, '#1971c2'],
    [33, 15, 5.7, '#1971c2'],
    [15, 28, 5.7, '#1971c2'],
    [33, 28, 5.7, '#1971c2'],
    [15, 41, 5.7, '#1971c2'],
    [33, 41, 5.7, '#1971c2'],
    [15, 54, 5.7, '#1971c2'],
    [33, 54, 5.7, '#1971c2'],
  ],
  9: [
    [12, 17, 5.4, '#2b8a3e'],
    [24, 17, 5.4, '#2b8a3e'],
    [36, 17, 5.4, '#2b8a3e'],
    [12, 34, 5.4, '#c92a2a'],
    [24, 34, 5.4, '#c92a2a'],
    [36, 34, 5.4, '#c92a2a'],
    [12, 51, 5.4, '#1971c2'],
    [24, 51, 5.4, '#1971c2'],
    [36, 51, 5.4, '#1971c2'],
  ],
};

function renderStick(x, y, h, color) {
  return `
    <rect x="${x - 2.4}" y="${y}" width="4.8" height="${h}" rx="2.2" fill="${color}" />
    <line x1="${x}" y1="${y + 2}" x2="${x}" y2="${y + h - 2}" stroke="#fff" stroke-width="0.9" stroke-opacity="0.7" />
  `;
}

function renderSouzu(num, isRed) {
  const g = isRed ? '#d92626' : '#2b8a3e';
  const r = '#c92a2a';
  const b = isRed ? '#d92626' : '#1864ab';

  if (num === 1) {
    // 1索（鳥モチーフをシンプルに図案化）
    return `
      <circle cx="24" cy="24" r="7" fill="#2b8a3e" />
      <circle cx="22" cy="22" r="1.6" fill="#fff" />
      <path d="M17 31 Q24 25 31 31 L29 47 Q24 53 19 47 Z" fill="#2b8a3e" />
      <path d="M21 34 L24 44 L27 34" fill="none" stroke="#c92a2a" stroke-width="2.2" stroke-linecap="round" />
      <path d="M16 52 L24 46 L32 52" fill="none" stroke="#c92a2a" stroke-width="2.4" stroke-linecap="round" />
    `;
  }
  if (num === 2) {
    return renderStick(24, 13, 18, g) + renderStick(24, 37, 18, g);
  }
  if (num === 3) {
    return renderStick(24, 13, 18, g) + renderStick(14, 37, 18, g) + renderStick(34, 37, 18, g);
  }
  if (num === 4) {
    return (
      renderStick(15, 13, 18, g) +
      renderStick(33, 13, 18, g) +
      renderStick(15, 37, 18, g) +
      renderStick(33, 37, 18, g)
    );
  }
  if (num === 5) {
    return (
      renderStick(13, 13, 18, g) +
      renderStick(35, 13, 18, g) +
      renderStick(24, 25, 18, r) +
      renderStick(13, 37, 18, g) +
      renderStick(35, 37, 18, g)
    );
  }
  if (num === 6) {
    return (
      renderStick(13, 13, 18, g) +
      renderStick(24, 13, 18, g) +
      renderStick(35, 13, 18, g) +
      renderStick(13, 37, 18, g) +
      renderStick(24, 37, 18, g) +
      renderStick(35, 37, 18, g)
    );
  }
  if (num === 7) {
    return (
      renderStick(24, 10, 13, r) +
      renderStick(13, 27, 13, g) +
      renderStick(24, 27, 13, g) +
      renderStick(35, 27, 13, g) +
      renderStick(13, 44, 13, g) +
      renderStick(24, 44, 13, g) +
      renderStick(35, 44, 13, g)
    );
  }
  if (num === 8) {
    return (
      renderStick(13, 12, 19, g) +
      renderStick(35, 12, 19, g) +
      `<line x1="18" y1="15" x2="24" y2="27" stroke="${g}" stroke-width="4.2" stroke-linecap="round" />` +
      `<line x1="30" y1="15" x2="24" y2="27" stroke="${g}" stroke-width="4.2" stroke-linecap="round" />` +
      renderStick(13, 37, 19, g) +
      renderStick(35, 37, 19, g) +
      `<line x1="18" y1="53" x2="24" y2="41" stroke="${g}" stroke-width="4.2" stroke-linecap="round" />` +
      `<line x1="30" y1="53" x2="24" y2="41" stroke="${g}" stroke-width="4.2" stroke-linecap="round" />`
    );
  }
  // 9索
  return (
    renderStick(13, 10, 13, g) +
    renderStick(24, 10, 13, r) +
    renderStick(35, 10, 13, b) +
    renderStick(13, 27, 13, g) +
    renderStick(24, 27, 13, r) +
    renderStick(35, 27, 13, b) +
    renderStick(13, 44, 13, g) +
    renderStick(24, 44, 13, r) +
    renderStick(35, 44, 13, b)
  );
}

function renderFaceContent(id, isRed) {
  const suit = getSuit(id);
  const num = getNumber(id);

  // 萬子
  if (suit === 0) {
    const numColor = isRed ? '#e03131' : '#1a1f2e';
    return `
      <text x="24" y="29" text-anchor="middle" font-size="21" font-weight="800" fill="${numColor}" font-family="'Yu Mincho', 'Hiragino Mincho ProN', serif">${KANJI_NUMS[num - 1]}</text>
      <text x="24" y="54" text-anchor="middle" font-size="21" font-weight="900" fill="#c92a2a" font-family="'Yu Mincho', 'Hiragino Mincho ProN', serif">萬</text>
    `;
  }

  // 筒子
  if (suit === 1) {
    const circles = PIN_POSITIONS[num];
    return circles
      .map(([cx, cy, r, col, isBig]) => {
        const fill = isRed ? '#e03131' : col;
        if (isBig) {
          return `
            <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#1864ab" stroke-width="2" />
            <circle cx="${cx}" cy="${cy}" r="${r * 0.55}" fill="none" stroke="#fff" stroke-width="1.8" stroke-dasharray="3 2" />
            <circle cx="${cx}" cy="${cy}" r="3" fill="#fff" />
          `;
        }
        return `
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" />
          <circle cx="${cx}" cy="${cy}" r="${r * 0.48}" fill="none" stroke="#fff" stroke-width="1.2" />
          <circle cx="${cx}" cy="${cy}" r="${r * 0.16}" fill="#fff" />
        `;
      })
      .join('');
  }

  // 索子
  if (suit === 2) {
    return renderSouzu(num, isRed);
  }

  // 字牌
  const label = HONOR_LABELS[id - 27];
  if (id === 31) {
    // 白
    return `
      <rect x="10" y="13" width="28" height="42" rx="4" fill="none" stroke="#1864ab" stroke-width="2.4" />
      <rect x="14" y="17" width="20" height="34" rx="2" fill="none" stroke="#1864ab" stroke-width="1" stroke-dasharray="2 2" />
    `;
  }
  const color = id === 32 ? '#2b8a3e' : id === 33 ? '#c92a2a' : '#1a1f2e';
  return `
    <text x="24" y="45" text-anchor="middle" font-size="30" font-weight="900" fill="${color}" font-family="'Yu Mincho', 'Hiragino Mincho ProN', serif">${label}</text>
  `;
}

/**
 * 麻雀牌のSVG文字列を返す
 * @param {number} id 牌ID (0..33)
 * @param {object} opts { isRed, size: 'xs'|'sm'|'md'|'lg', isDora }
 */
export function renderTileSvg(id, opts = {}) {
  const { isRed = false, size = 'md', isDora = false } = opts;
  const label = tileToShortLabel(id, isRed);
  const redGlow = isRed
    ? `<circle cx="40" cy="11" r="3.2" fill="#ff3b30" />`
    : '';
  const doraOutline = isDora
    ? `<rect x="2" y="4" width="44" height="60" rx="5" fill="none" stroke="#f59f00" stroke-width="2.2" />`
    : '';

  return `
    <svg class="tile-svg tile-svg--${size}" viewBox="0 0 48 66" role="img" aria-label="${label}">
      <!-- 背面の緑 -->
      <rect x="1" y="1" width="46" height="64" rx="6" fill="#1b6b46" />
      <!-- 牌ボディ（象牙色） -->
      <rect x="1.5" y="4" width="45" height="60.5" rx="5.5" fill="#fdfaf2" stroke="#d4ccb8" stroke-width="1.2" />
      <rect x="2.5" y="5" width="43" height="58" rx="4.5" fill="url(#tileGrad)" opacity="0.2" />
      ${renderFaceContent(id, isRed)}
      ${redGlow}
      ${doraOutline}
    </svg>
  `;
}

/**
 * 牌ボタン要素のHTMLを生成
 */
export function renderTileButtonHtml(tile, opts = {}) {
  const id = typeof tile === 'number' ? tile : tile.id;
  const isRed = typeof tile === 'number' ? false : !!tile.isRed;
  const {
    size = 'md',
    index = -1,
    isTsumoGap = false,
    isDora = false,
    badge = '',
    badgeType = '',
    selected = false,
    clickable = true,
    dataAttr = '',
  } = opts;

  const classes = [
    'mj-tile-btn',
    `mj-tile-btn--${size}`,
    clickable ? 'is-clickable' : 'is-static',
    isTsumoGap ? 'is-tsumo-gap' : '',
    selected ? 'is-selected' : '',
    isDora ? 'is-dora' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const badgeHtml = badge
    ? `<span class="tile-badge ${badgeType ? `tile-badge--${badgeType}` : ''}">${badge}</span>`
    : '';

  const tag = clickable ? 'button' : 'span';
  const typeAttr = clickable ? 'type="button"' : '';
  const idxAttr = index >= 0 ? `data-index="${index}"` : '';

  return `
    <${tag} ${typeAttr} class="${classes}" data-tile-id="${id}" ${idxAttr} ${dataAttr} title="${tileToShortLabel(id, isRed)}">
      ${badgeHtml}
      ${renderTileSvg(id, { isRed, size, isDora })}
    </${tag}>
  `;
}
