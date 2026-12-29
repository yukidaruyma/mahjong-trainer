/**
 * 実物の日本麻雀牌（全自動卓標準牌）に忠実な高精細SVGレンダラー
 * - 縦横比 60:82（実物に近いバランス）、象牙色ボディ＋深緑背
 * - 萬子: 伝統的な明朝/楷書バランス（漆黒漢数字＋朱赤の「萬」）
 * - 筒子: 1筒は菊花紋、2〜9筒は二重輪＋内花模様の実物配色
 * - 索子: 1索は伝統の孔雀シルエット、2〜9索は竹の節付き（8索の斜め竹も正確配置）
 * - 字牌: 重厚な楷書/明朝体、「白」は実物通りの気品ある無地
 */

import { getNumber, getSuit, HONOR_LABELS, KANJI_NUMS, tileToShortLabel } from '../engine/tiles.js';

const COLOR_NAVY = '#19355e';
const COLOR_RED = '#be2227';
const COLOR_GREEN = '#186a3b';
const COLOR_INK = '#171c22';

// 実物準拠の筒子配置 [cx, cy, r, color]
const PIN_LAYOUTS = {
  2: [
    [30, 25, 10.5, COLOR_NAVY],
    [30, 57, 10.5, COLOR_NAVY],
  ],
  3: [
    [18, 21, 9.2, COLOR_NAVY],
    [30, 41, 9.2, COLOR_RED],
    [42, 61, 9.2, COLOR_GREEN],
  ],
  4: [
    [19, 25, 9.5, COLOR_NAVY],
    [41, 25, 9.5, COLOR_NAVY],
    [19, 57, 9.5, COLOR_NAVY],
    [41, 57, 9.5, COLOR_NAVY],
  ],
  5: [
    [18, 22, 8.8, COLOR_NAVY],
    [42, 22, 8.8, COLOR_NAVY],
    [30, 41, 8.8, COLOR_RED],
    [18, 60, 8.8, COLOR_NAVY],
    [42, 60, 8.8, COLOR_NAVY],
  ],
  6: [
    [19, 21, 8.5, COLOR_GREEN],
    [41, 21, 8.5, COLOR_GREEN],
    [19, 44, 8.5, COLOR_RED],
    [41, 44, 8.5, COLOR_RED],
    [19, 63, 8.5, COLOR_RED],
    [41, 63, 8.5, COLOR_RED],
  ],
  7: [
    [16, 19, 7.3, COLOR_GREEN],
    [30, 24.5, 7.3, COLOR_GREEN],
    [44, 30, 7.3, COLOR_GREEN],
    [19, 48, 7.8, COLOR_RED],
    [41, 48, 7.8, COLOR_RED],
    [19, 65, 7.8, COLOR_RED],
    [41, 65, 7.8, COLOR_RED],
  ],
  8: [
    [19.5, 18.5, 7.4, COLOR_NAVY],
    [40.5, 18.5, 7.4, COLOR_NAVY],
    [19.5, 33.5, 7.4, COLOR_NAVY],
    [40.5, 33.5, 7.4, COLOR_NAVY],
    [19.5, 48.5, 7.4, COLOR_NAVY],
    [40.5, 48.5, 7.4, COLOR_NAVY],
    [19.5, 63.5, 7.4, COLOR_NAVY],
    [40.5, 63.5, 7.4, COLOR_NAVY],
  ],
  9: [
    [16, 21, 7.2, COLOR_NAVY],
    [30, 21, 7.2, COLOR_NAVY],
    [44, 21, 7.2, COLOR_NAVY],
    [16, 41, 7.2, COLOR_RED],
    [30, 41, 7.2, COLOR_RED],
    [44, 41, 7.2, COLOR_RED],
    [16, 61, 7.2, COLOR_NAVY],
    [30, 61, 7.2, COLOR_NAVY],
    [44, 61, 7.2, COLOR_NAVY],
  ],
};

/**
 * 実物筒子の二重輪＋内花模様を描画
 */
function renderPinCircle(cx, cy, r, color) {
  const rInner = r * 0.62;
  const rDot = r * 0.24;
  // 内側の6弁花ドット
  let petals = '';
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const px = (cx + Math.cos(a) * r * 0.41).toFixed(2);
    const py = (cy + Math.sin(a) * r * 0.41).toFixed(2);
    petals += `<circle cx="${px}" cy="${py}" r="${(r * 0.11).toFixed(2)}" fill="#f7f4ea" />`;
  }
  return `
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" />
    <circle cx="${cx}" cy="${cy}" r="${(r * 0.82).toFixed(2)}" fill="none" stroke="#f7f4ea" stroke-width="${Math.max(0.8, r * 0.11).toFixed(2)}" />
    <circle cx="${cx}" cy="${cy}" r="${rInner.toFixed(2)}" fill="${color}" />
    ${petals}
    <circle cx="${cx}" cy="${cy}" r="${rDot.toFixed(2)}" fill="#f7f4ea" />
    <circle cx="${cx}" cy="${cy}" r="${(rDot * 0.52).toFixed(2)}" fill="${color}" />
  `;
}

/**
 * 1筒（実物の菊花紋デザイン）
 */
function renderOnePin() {
  let outerPetals = '';
  for (let i = 0; i < 12; i++) {
    const deg = i * 30;
    outerPetals += `<ellipse cx="30" cy="24.5" rx="2.5" ry="5.5" fill="#f7f4ea" transform="rotate(${deg} 30 41)" />`;
  }
  let innerPetals = '';
  for (let i = 0; i < 8; i++) {
    const deg = i * 45;
    innerPetals += `<ellipse cx="30" cy="34.5" rx="1.6" ry="3.2" fill="#f7f4ea" transform="rotate(${deg} 30 41)" />`;
  }
  return `
    <circle cx="30" cy="41" r="21.5" fill="${COLOR_NAVY}" />
    <circle cx="30" cy="41" r="19.5" fill="none" stroke="#f7f4ea" stroke-width="1.2" />
    <circle cx="30" cy="41" r="17.8" fill="${COLOR_GREEN}" />
    ${outerPetals}
    <circle cx="30" cy="41" r="11.2" fill="${COLOR_RED}" stroke="#f7f4ea" stroke-width="1.3" />
    ${innerPetals}
    <circle cx="30" cy="41" r="3.4" fill="#f7f4ea" />
    <circle cx="30" cy="41" r="1.8" fill="${COLOR_RED}" />
  `;
}

/**
 * 竹の節（ふし）を持つリアルな索子1本を描画
 */
function renderBambooStick(cx, topY, height, color, rotateDeg = 0) {
  const midY = topY + height / 2;
  const botY = topY + height;
  const w = height > 20 ? 3.5 : 3.0;
  const wMid = w * 0.78;
  const transform = rotateDeg ? ` transform="rotate(${rotateDeg} ${cx} ${midY})"` : '';

  return `
    <g${transform}>
      <!-- 竹の幹（上下が太く中央にくびれ） -->
      <path d="
        M ${cx - w} ${topY + 2}
        Q ${cx} ${topY - 0.8} ${cx + w} ${topY + 2}
        L ${cx + wMid} ${midY - 1.5}
        L ${cx + w + 0.5} ${midY}
        L ${cx + wMid} ${midY + 1.5}
        L ${cx + w} ${botY - 2}
        Q ${cx} ${botY + 0.8} ${cx - w} ${botY - 2}
        L ${cx - wMid} ${midY + 1.5}
        L ${cx - w - 0.5} ${midY}
        L ${cx - wMid} ${midY - 1.5}
        Z
      " fill="${color}" />
      <!-- 節の白ライン＆縦ハイライト -->
      <line x1="${cx - wMid}" y1="${midY}" x2="${cx + wMid}" y2="${midY}" stroke="#f7f4ea" stroke-width="1.15" />
      <line x1="${cx}" y1="${topY + 2.6}" x2="${cx}" y2="${midY - 1.7}" stroke="#f7f4ea" stroke-width="1.1" stroke-linecap="round" />
      <line x1="${cx}" y1="${midY + 1.7}" x2="${cx}" y2="${botY - 2.6}" stroke="#f7f4ea" stroke-width="1.1" stroke-linecap="round" />
    </g>
  `;
}

/**
 * 1索（実物牌の伝統的な孔雀シルエット）
 */
function renderOneSou() {
  return `
    <g>
      <!-- 尾羽（放射状の緑と赤） -->
      <path d="M30 43 L16 64 Q22 68 27 65 L30 53 L33 65 Q38 68 44 64 Z" fill="${COLOR_GREEN}" />
      <path d="M21 63 L30 50 L39 63" fill="none" stroke="${COLOR_RED}" stroke-width="2" stroke-linecap="round" />
      <circle cx="20.5" cy="61" r="2.2" fill="${COLOR_RED}" stroke="#f7f4ea" stroke-width="0.7" />
      <circle cx="30" cy="64.5" r="2.3" fill="${COLOR_RED}" stroke="#f7f4ea" stroke-width="0.7" />
      <circle cx="39.5" cy="61" r="2.2" fill="${COLOR_RED}" stroke="#f7f4ea" stroke-width="0.7" />
      <!-- 左翼・右翼 -->
      <path d="M29 36 C17 32 12 40 16 49 C20 51 25 48 29 45 Z" fill="${COLOR_GREEN}" />
      <path d="M31 36 C43 32 48 40 44 49 C40 51 35 48 31 45 Z" fill="${COLOR_GREEN}" />
      <path d="M17 41 Q22 40 27 42 M18 45 Q22 44 26 45" stroke="#f7f4ea" stroke-width="1.1" fill="none" />
      <path d="M43 41 Q38 40 33 42 M42 45 Q38 44 34 45" stroke="#f7f4ea" stroke-width="1.1" fill="none" />
      <!-- 胴体と赤い胸 -->
      <ellipse cx="30" cy="40" rx="6.2" ry="9.5" fill="${COLOR_RED}" />
      <path d="M26 37 Q30 34 34 37 M26 42 Q30 39 34 42" stroke="#f7f4ea" stroke-width="1" fill="none" />
      <!-- 首・頭・冠羽 -->
      <path d="M28 32 C26 26 27 21 30 20 C33 20 35 23 33 27 L32 32 Z" fill="${COLOR_GREEN}" />
      <circle cx="30.2" cy="22.8" r="4.3" fill="${COLOR_GREEN}" />
      <!-- 冠羽 -->
      <path d="M29 19 L25 14 M31 18.5 L30 13 M32.5 19 L35 14.5" stroke="${COLOR_RED}" stroke-width="1.4" stroke-linecap="round" />
      <!-- 目とくちばし -->
      <circle cx="29" cy="22.3" r="1.1" fill="#f7f4ea" />
      <path d="M26 23 L21.5 24.5 L26.5 25.5 Z" fill="${COLOR_RED}" />
      <!-- 足 -->
      <path d="M27 50 L25 57 M33 50 L35 57" stroke="${COLOR_RED}" stroke-width="1.6" stroke-linecap="round" />
    </g>
  `;
}

function renderSouzu(num, isRed) {
  const g = isRed ? COLOR_RED : COLOR_GREEN;
  const r = COLOR_RED;
  const b = isRed ? COLOR_RED : COLOR_NAVY;

  if (num === 1) return renderOneSou();
  if (num === 2) {
    return renderBambooStick(30, 14, 24, b) + renderBambooStick(30, 44, 24, g);
  }
  if (num === 3) {
    return (
      renderBambooStick(30, 14, 24, g) +
      renderBambooStick(18, 44, 24, g) +
      renderBambooStick(42, 44, 24, g)
    );
  }
  if (num === 4) {
    return (
      renderBambooStick(19, 14, 24, g) +
      renderBambooStick(41, 14, 24, g) +
      renderBambooStick(19, 44, 24, g) +
      renderBambooStick(41, 44, 24, g)
    );
  }
  if (num === 5) {
    return (
      renderBambooStick(16.5, 14, 24, g) +
      renderBambooStick(43.5, 14, 24, g) +
      renderBambooStick(30, 29, 24, r) +
      renderBambooStick(16.5, 44, 24, g) +
      renderBambooStick(43.5, 44, 24, g)
    );
  }
  if (num === 6) {
    return (
      renderBambooStick(16.5, 14, 24, g) +
      renderBambooStick(30, 14, 24, g) +
      renderBambooStick(43.5, 14, 24, g) +
      renderBambooStick(16.5, 44, 24, g) +
      renderBambooStick(30, 44, 24, g) +
      renderBambooStick(43.5, 44, 24, g)
    );
  }
  if (num === 7) {
    return (
      renderBambooStick(30, 11, 17, r) +
      renderBambooStick(16.5, 32, 17, g) +
      renderBambooStick(30, 32, 17, g) +
      renderBambooStick(43.5, 32, 17, g) +
      renderBambooStick(16.5, 53, 17, g) +
      renderBambooStick(30, 53, 17, g) +
      renderBambooStick(43.5, 53, 17, g)
    );
  }
  if (num === 8) {
    // 実物8索：外側4本＋内側がV字/逆V字に交わる伝統配置
    return (
      renderBambooStick(15, 13, 24, g) +
      renderBambooStick(45, 13, 24, g) +
      renderBambooStick(24.5, 14, 22, g, -24) +
      renderBambooStick(35.5, 14, 22, g, 24) +
      renderBambooStick(15, 45, 24, g) +
      renderBambooStick(45, 45, 24, g) +
      renderBambooStick(24.5, 46, 22, g, 24) +
      renderBambooStick(35.5, 46, 22, g, -24)
    );
  }
  // 9索（実物配色：中央列3本が赤、両脇6本が緑）
  return (
    renderBambooStick(16, 11, 17, g) +
    renderBambooStick(30, 11, 17, r) +
    renderBambooStick(44, 11, 17, g) +
    renderBambooStick(16, 32.5, 17, g) +
    renderBambooStick(30, 32.5, 17, r) +
    renderBambooStick(44, 32.5, 17, g) +
    renderBambooStick(16, 54, 17, g) +
    renderBambooStick(30, 54, 17, r) +
    renderBambooStick(44, 54, 17, g)
  );
}

function renderFaceContent(id, isRed) {
  const suit = getSuit(id);
  const num = getNumber(id);
  const serifFont = `'BIZ UDPMincho', 'Yu Mincho', 'Hiragino Mincho ProN', 'MS PMincho', serif`;

  // 萬子
  if (suit === 0) {
    const numColor = isRed ? COLOR_RED : COLOR_INK;
    return `
      <text x="30" y="34" text-anchor="middle" font-size="27" font-weight="800" fill="${numColor}" font-family="${serifFont}">${KANJI_NUMS[num - 1]}</text>
      <text x="30" y="66" text-anchor="middle" font-size="28" font-weight="900" fill="${COLOR_RED}" font-family="${serifFont}" transform="scale(1, 0.94) translate(0, 3)">萬</text>
    `;
  }

  // 筒子
  if (suit === 1) {
    if (num === 1) return renderOnePin();
    return PIN_LAYOUTS[num]
      .map(([cx, cy, r, col]) => renderPinCircle(cx, cy, r, isRed ? COLOR_RED : col))
      .join('');
  }

  // 索子
  if (suit === 2) {
    return renderSouzu(num, isRed);
  }

  // 字牌
  // 白：実物の日本麻雀牌と同じく品格のある無地（わずかな面取り陰影のみ）
  if (id === 31) {
    return `
      <rect x="8.5" y="10.5" width="43" height="61" rx="4" fill="none" stroke="#e4decb" stroke-width="1" />
    `;
  }

  const label = HONOR_LABELS[id - 27];
  const color = id === 32 ? COLOR_GREEN : id === 33 ? COLOR_RED : COLOR_INK;
  return `
    <text x="30" y="55" text-anchor="middle" font-size="39" font-weight="900" fill="${color}" font-family="${serifFont}">${label}</text>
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

  // 赤ドラのさりげない識別印（実物同様に牌柄自体が赤いが、右下に極小ドットで明示）
  const redDot = isRed
    ? `<circle cx="51" cy="72" r="2.6" fill="${COLOR_RED}" />`
    : '';
  // ドラは主張しすぎない上品な金色の内線のみ
  const doraMark = isDora
    ? `<rect x="3.2" y="6.2" width="53.6" height="72.6" rx="5.2" fill="none" stroke="#c88a1e" stroke-width="2" />`
    : '';

  return `
    <svg class="tile-svg tile-svg--${size}" viewBox="0 0 60 82" role="img" aria-label="${label}">
      <!-- 背面（深緑の竹背）と厚み -->
      <rect x="1" y="1" width="58" height="80" rx="7" fill="#1b5e3c" />
      <!-- 側面ハイライト（象牙の縁） -->
      <rect x="1.5" y="4.5" width="57" height="76" rx="6.5" fill="#dcd4be" />
      <!-- 牌の正面（自然な象牙色） -->
      <rect x="2" y="5" width="56" height="74" rx="6" fill="#f7f4ea" stroke="#cfc6ae" stroke-width="1" />
      <!-- わずかな彫り面の光沢 -->
      <rect x="4" y="7" width="52" height="70" rx="4.5" fill="url(#tileGrad)" opacity="0.28" />
      ${renderFaceContent(id, isRed)}
      ${redDot}
      ${doraMark}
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
