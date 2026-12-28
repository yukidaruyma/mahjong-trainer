/**
 * 無料内蔵スマート会話コーチ ＋ Gemini API（無料枠・マルチターン会話）連携モジュール
 *
 * 特徴:
 * - 現在の手牌だけでなく「直前に切った1打（lastDiscard）」も記憶し、
 *   「何で西がだめなの？」「さっきのなんで？」にピンポイントで回答
 * - 2つの牌の直接比較（どの有効牌が消えるのかの具体的な差分まで算出）
 * - ひらがな・漢字・数字・麻雀読み（しゃー/はつ/うーぴん等）を幅広く認識
 * - Gemini API（無料枠）利用時は会話履歴を引き継ぐ自然なマルチターン対話に対応
 */

import {
  getDoraFromIndicator,
  getIsolatedTileStrength,
  handToJapaneseString,
  handToString,
  isDragon,
  isHonor,
  isTerminal,
  parseHandString,
  tileToCode,
  tileToShortLabel,
} from '../engine/tiles.js';

const SHANTEN_LABEL = (sh) => {
  if (sh === -1) return 'アガリ（和了）';
  if (sh === 0) return 'テンパイ（聴牌）';
  if (sh === 1) return 'イーシャンテン（1向聴）';
  return `${sh}シャンテン（${sh}向聴）`;
};

const BLOCK_TYPE_JA = {
  shuntsu: '順子',
  koutsu: '刻子',
  ryanmen: '両面ターツ',
  kanchan: 'カンチャン',
  penchan: 'ペンチャン',
  pair: '対子',
};

function formatTileList(ids) {
  return ids.map((id) => tileToShortLabel(id)).join('');
}

function formatUkeireSummary(ukeireTiles, limit = 10) {
  const active = ukeireTiles.filter((u) => u.remaining > 0);
  if (active.length === 0) return 'なし（残り0枚）';
  const shown = active.slice(0, limit).map((u) => `${tileToShortLabel(u.id)}(${u.remaining}枚)`);
  if (active.length > limit) {
    shown.push(`ほか${active.length - limit}種`);
  }
  return shown.join('、');
}

/**
 * 質問文に含まれる麻雀牌IDをすべて抽出（表記ゆれ・読み仮名対応）
 */
export function detectMentionedTiles(question) {
  const q = (question || '').trim();
  const found = [];
  const add = (id) => {
    if (id >= 0 && id < 34 && !found.includes(id)) found.push(id);
  };

  // 1. MPSZ表記 (例: 3p, 5m, 7s, 1z)
  const codeRe = /([1-9])([mps])|([1-7])z/gi;
  let m;
  while ((m = codeRe.exec(q)) !== null) {
    const parsed = parseHandString(m[0]);
    if (parsed.ids.length > 0) add(parsed.ids[0]);
  }

  // 2. 数字/漢数字＋スート表記 (例: 3筒, 五萬, 7そー, 4ピン, 2まん)
  const numMap = {
    '1': 1, '１': 1, '一': 1, 'イー': 1, 'いー': 1,
    '2': 2, '２': 2, '二': 2, 'リャン': 2, 'りゃん': 2,
    '3': 3, '３': 3, '三': 3, 'サン': 3, 'さん': 3,
    '4': 4, '４': 4, '四': 4, 'スー': 4, 'すー': 4,
    '5': 5, '５': 5, '五': 5, 'ウー': 5, 'うー': 5,
    '6': 6, '６': 6, '六': 6, 'ロー': 6, 'ろー': 6,
    '7': 7, '７': 7, '七': 7, 'チー': 7, 'ちー': 7,
    '8': 8, '８': 8, '八': 8, 'パー': 8, 'ぱー': 8,
    '9': 9, '９': 9, '九': 9, 'キュー': 9, 'きゅー': 9,
  };
  const suitMap = {
    萬: 0, 万: 0, マン: 0, まん: 0, ワン: 0, わん: 0,
    筒: 9, ピン: 9, ぴん: 9,
    索: 18, ソー: 18, そー: 18, ソウ: 18, そう: 18,
  };
  const numKeys = Object.keys(numMap).sort((a, b) => b.length - a.length).join('|');
  const suitKeys = Object.keys(suitMap).sort((a, b) => b.length - a.length).join('|');
  const jaTileRe = new RegExp(`(${numKeys})(${suitKeys})`, 'g');
  while ((m = jaTileRe.exec(q)) !== null) {
    const n = numMap[m[1]];
    const base = suitMap[m[2]];
    if (n && base !== undefined) add(base + (n - 1));
  }

  // 3. 字牌（漢字・読み仮名）
  const honorPatterns = [
    { id: 27, keys: ['東', 'トン', 'とん'] },
    { id: 28, keys: ['南', 'ナン', 'なん'] },
    { id: 29, keys: ['西', 'シャー', 'しゃー', 'シャア'] },
    { id: 30, keys: ['北', 'ペー', 'ぺー'] },
    { id: 31, keys: ['白', 'ハク', 'はく'] },
    { id: 32, keys: ['發', '発', 'ハツ', 'はつ'] },
    { id: 33, keys: ['中', 'チュン', 'ちゅん'] },
  ];
  for (const hp of honorPatterns) {
    for (const k of hp.keys) {
      // 「なんで」「なんか」の「なん」で南を誤爆しないようガード
      if (k === 'なん' && /なん(で|か|だ|の|て|と|も)/.test(q)) continue;
      if (k === 'はく' && /はく(し|りょく)/.test(q)) continue;
      if (k === '中' && /(途中|最中|集中|リーチ中|進行中|警戒中|振り返り中)/.test(q)) continue;
      if (q.includes(k)) {
        add(hp.id);
        break;
      }
    }
  }

  return found;
}

/**
 * 2つの打牌候補（targetCand と bestCand）の具体的な違いを会話口調で説明
 */
function explainTileDifference(targetCand, refCand, analysis, context = {}) {
  const tLabel = tileToShortLabel(targetCand.discard);
  const rLabel = tileToShortLabel(refCand.discard);
  const m4 = context.match4;
  const doraId = context.doraIndicator !== undefined ? getDoraFromIndicator(context.doraIndicator) : -1;

  // 同じ牌（＝質問された牌が実は最善手だった！）
  if (targetCand.discard === refCand.discard) {
    return [
      `いえ、**${tLabel}切りはダメどころか最善手（1位）**ですよ！`,
      `・${SHANTEN_LABEL(targetCand.shanten)}をキープでき、有効牌も **${targetCand.ukeireKinds}種 ${targetCand.ukeireCount}枚** と最も広いです。`,
      targetCand.goodWaitRate !== null
        ? `・さらに次のツモで良形テンパイになる確率も約 **${Math.round(targetCand.goodWaitRate * 100)}%** あります。`
        : '',
      `自信を持って **${tLabel}** を切って大丈夫です！`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  const lines = [];
  const ukeDiff = refCand.ukeireCount - targetCand.ukeireCount;

  // 結論ファースト（会話調）
  if (targetCand.isShantenBack) {
    lines.push(
      `**${tLabel}** を切るとシャンテン数が **${SHANTEN_LABEL(refCand.shanten)} → ${SHANTEN_LABEL(targetCand.shanten)}** に戻ってしまうのが一番の理由です！`
    );
  } else if (ukeDiff > 0) {
    lines.push(
      `**${tLabel}切り**は、おすすめの **${rLabel}切り** と比べて **有効牌が ${ukeDiff}枚 減ってしまう**（${refCand.ukeireCount}枚 → ${targetCand.ukeireCount}枚）のが損なポイントです。`
    );
  } else if (ukeDiff === 0) {
    lines.push(
      `実は **${tLabel}切り** も受け入れ枚数自体は **${targetCand.ukeireCount}枚** で、おすすめの **${rLabel}切り** と同じなんです！大きくダメな手ではありません。`
    );
  } else {
    lines.push(
      `**${tLabel}切り**（${targetCand.ukeireCount}枚）の方が目先の枚数は多いですが、形・良形率・打点の総合バランスで **${rLabel}切り**（${refCand.ukeireCount}枚）が上回っています。`
    );
  }

  // 具体的な差分理由を列挙
  const reasons = [];

  // 1. 具体的にどの有効牌が消えるか（差分計算！）
  if (!targetCand.isShantenBack) {
    const targetMap = new Map(targetCand.ukeireTiles.filter((u) => u.remaining > 0).map((u) => [u.id, u.remaining]));
    const refMap = new Map(refCand.ukeireTiles.filter((u) => u.remaining > 0).map((u) => [u.id, u.remaining]));

    const lostTiles = [];
    for (const [id, rem] of refMap.entries()) {
      if (!targetMap.has(id)) lostTiles.push(`${tileToShortLabel(id)}(${rem}枚)`);
    }
    const gainedTiles = [];
    for (const [id, rem] of targetMap.entries()) {
      if (!refMap.has(id)) gainedTiles.push(`${tileToShortLabel(id)}(${rem}枚)`);
    }

    if (lostTiles.length > 0) {
      const shown = lostTiles.slice(0, 6).join('・') + (lostTiles.length > 6 ? ` など計${lostTiles.length}種` : '');
      reasons.push(`**${tLabel}** を切ると、**${shown}** を引いたときの進みが消えてしまいます。`);
    }
    if (gainedTiles.length > 0 && gainedTiles.length <= 5) {
      reasons.push(`（逆に ${tLabel} 切りで増える受け入れは ${gainedTiles.join('・')} だけです）`);
    }
  } else {
    reasons.push(`手牌の大切なブロック（面子やターツ・対子）の一部である **${tLabel}** を崩してしまうため、アガリが1手遠のきます。`);
  }

  // 2. ドラ・赤5のチェック
  if (targetCand.isDoraDiscard && !refCand.isDoraDiscard) {
    reasons.push(`**${tLabel}** はドラ（または赤5）なので、切ってしまうと打点が1翻まるごと下がってしまいます！`);
  } else if (doraId === targetCand.discard) {
    reasons.push(`**${tLabel}** は現在のドラなので、できるだけ手牌に残して打点を活かしたい牌です。`);
  }

  // 3. 良形率の差
  if (targetCand.goodWaitRate !== null && refCand.goodWaitRate !== null) {
    const tPct = Math.round(targetCand.goodWaitRate * 100);
    const rPct = Math.round(refCand.goodWaitRate * 100);
    if (rPct - tPct >= 8) {
      reasons.push(`次のツモで良形テンパイになる確率も、${rLabel}切り（約${rPct}%）の方が ${tLabel}切り（約${tPct}%）より高いです。`);
    }
  }

  // 4. 孤立牌の強さ・役牌の差（受け入れが同数〜僅差のときに決定打！）
  if (Math.abs(ukeDiff) <= 2 && !targetCand.isShantenBack) {
    const tStr = getIsolatedTileStrength(targetCand.discard, doraId >= 0 ? [doraId] : []);
    const rStr = getIsolatedTileStrength(refCand.discard, doraId >= 0 ? [doraId] : []);
    if (tStr > rStr) {
      if (isHonor(refCand.discard) && !isHonor(targetCand.discard)) {
        reasons.push(`数牌の **${tLabel}** は隣の牌を引いて順子に育つ伸びしろがありますが、字牌の **${rLabel}** は重なるしか使い道がないため、先に **${rLabel}** を切る方が有利です。`);
      } else if (isDragon(targetCand.discard) && isHonor(refCand.discard) && !isDragon(refCand.discard)) {
        reasons.push(`**${tLabel}** は重なれば役がつく「役牌」ですが、**${rLabel}** は役がつかない字牌（オタ風）なので、**${rLabel}** から切るのがセオリーです。`);
      } else {
        reasons.push(`孤立牌としての価値（両面になりやすさ・変化の広さ）で **${tLabel}** を残して **${rLabel}** を切る方が将来的に強い形になりやすいです。`);
      }
    }
  }

  // 5. 4人対局の守備安全度の差
  if (m4 && m4.threats && m4.threats.length > 0 && m4.safetyMap) {
    const tSafe = m4.safetyMap.get(targetCand.discard);
    const rSafe = m4.safetyMap.get(refCand.discard);
    if (tSafe) {
      reasons.push(`なお4人対局の守備面では、**${tLabel}** の安全度は **「${tSafe.label}」（${tSafe.score}点）** です（${tSafe.reason}）。`);
      if (rSafe && tSafe.score > rSafe.score + 20) {
        reasons.push(`👉 ただし今は相手が攻めているので、**守備優先なら ${tLabel} を切るのも十分アリ**な選択です！`);
      }
    }
  }

  if (reasons.length > 0) {
    lines.push('');
    for (const r of reasons) lines.push(`・${r}`);
  }

  lines.push('');
  lines.push(`📊 まとめ：**${tLabel}切り**（${targetCand.gradeLabel}・${targetCand.ukeireCount}枚） vs **${rLabel}切り**（${refCand.gradeLabel}・${refCand.ukeireCount}枚）`);
  return lines.join('\n');
}

/**
 * 局面解析から構造化された分かりやすい自動解説を生成
 */
export function explainAnalysis(analysis, chosenDiscardId = null, context = {}) {
  const m4 = context.match4;
  if (m4 && m4.pendingClaim) {
    const cl = m4.pendingClaim;
    const tLabel = tileToShortLabel(cl.tile.id, cl.tile.isRed);
    return [
      `**【鳴き・ロン判断チャンス：${tLabel}】**`,
      `推奨：**${cl.callAdvice.label}**`,
      `理由：${cl.callAdvice.reason}`,
    ].join('\n');
  }

  if (m4 && m4.threats && m4.threats.length > 0 && m4.pushFold) {
    const pf = m4.pushFold;
    const threatNames = m4.threats
      .map((t) => `${t.name}(${t.isRiichi ? 'リーチ中' : `${t.openMelds.length}副露`})`)
      .join('、');
    const safeTop = (pf.safestDiscards || [])
      .slice(0, 3)
      .map((s, i) => `${i + 1}. **${tileToShortLabel(s.id)}**（${s.label}：${s.reason}）`)
      .join('\n');
    const best = analysis.bestCandidate;
    return [
      `**【押し引き判定】${pf.stanceLabel}**`,
      `警戒相手：${threatNames}`,
      `${pf.summary}`,
      '',
      `**【手牌の安全度トップ3】**`,
      safeTop || '安全牌の候補を計算中',
      '',
      `**【ちなみに牌効率最善は】** ${tileToShortLabel(best.discard)}切り（${SHANTEN_LABEL(best.shanten)}・有効牌${best.ukeireCount}枚）`,
    ].join('\n');
  }

  const best = analysis.bestCandidate;
  const chosen =
    chosenDiscardId !== null
      ? analysis.candidates.find((c) => c.discard === chosenDiscardId)
      : null;

  if (chosen && chosen.discard !== best.discard) {
    return explainTileDifference(chosen, best, analysis, context);
  }

  const lines = [];
  const bestLabel = tileToShortLabel(best.discard);
  lines.push(
    chosen
      ? `◎ **${bestLabel}切りは最善手です！**（${SHANTEN_LABEL(best.shanten)}・有効牌 ${best.ukeireKinds}種${best.ukeireCount}枚）`
      : `この局面のおすすめは **${bestLabel}切り** です（${SHANTEN_LABEL(best.shanten)}／有効牌 **${best.ukeireKinds}種 ${best.ukeireCount}枚**）。`
  );

  if (m4 && m4.riichiAdvice) {
    lines.push(`**【リーチ判断】${m4.riichiAdvice.label}**：${m4.riichiAdvice.reason}`);
  }

  const reasons = [];
  const blkBefore = analysis.currentBlocks;
  const blkAfter = best.blocksAfter;
  if (blkBefore.blockStatus === 'over') {
    reasons.push(
      `手牌が **${blkBefore.blockCount}ブロック（ターツオーバー）** なので、弱いブロックや余剰牌の **${bestLabel}** を整理して理想の5ブロックに近づけるのが基本です。`
    );
  } else if (blkBefore.blockStatus === 'under') {
    reasons.push(
      `現在 **${blkBefore.blockCount}ブロック（ブロック不足）** のため、くっつきやすい中央の数牌（3〜7）を残し、発展性の低い **${bestLabel}** から切るのが効率的です。`
    );
  } else if (blkAfter.blockStatus === 'ideal') {
    reasons.push(
      `手牌がきれいな **5ブロック** に整うため、余剰牌の **${bestLabel}** を払うことで受け入れを最大化できます。`
    );
  }

  if (best.shanten === 0 && best.waitQuality) {
    reasons.push(`テンパイ時の待ちは **${best.waitQuality}**（残り${best.ukeireCount}枚）になります。`);
  } else if (best.goodWaitRate !== null) {
    const pct = Math.round(best.goodWaitRate * 100);
    reasons.push(`次の有効牌を引いたときに**良形テンパイになる確率は約 ${pct}%** です。`);
  }

  if (best.yakuPotential.length > 0) {
    reasons.push(`狙える要素：**${best.yakuPotential.join('・')}**`);
  }

  if (isHonor(best.discard)) {
    reasons.push(`**${bestLabel}** は順子を作れない字牌のため、数牌より受け入れへの貢献が小さくなります。`);
  } else if (isTerminal(best.discard) && blkBefore.isolated.includes(best.discard)) {
    reasons.push(`**${bestLabel}** は端牌（1・9）の孤立牌で両面ターツを作りにくいため、先に処理するのがセオリーです。`);
  }

  if (reasons.length > 0) {
    lines.push('');
    lines.push('**【ポイント】**');
    for (const r of reasons) lines.push(`・${r}`);
  }

  lines.push('');
  lines.push(`**【${bestLabel}切り後の有効牌】** ${formatUkeireSummary(best.ukeireTiles, 12)}`);
  return lines.join('\n');
}

export function describeBlocks(blocks) {
  const parts = [];
  if (blocks.melds.length > 0) {
    parts.push(
      `・**完成面子 (${blocks.melds.length})**：${blocks.melds
        .map((m) => `${formatTileList(m.tiles)}[${BLOCK_TYPE_JA[m.type]}]`)
        .join(' / ')}`
    );
  }
  if (blocks.pairs.length > 0) {
    parts.push(
      `・**対子 (${blocks.pairs.length})**：${blocks.pairs
        .map((p) => formatTileList(p.tiles))
        .join(' / ')}`
    );
  }
  if (blocks.taatsu.length > 0) {
    parts.push(
      `・**ターツ (${blocks.taatsu.length})**：${blocks.taatsu
        .map((t) => `${formatTileList(t.tiles)}[${BLOCK_TYPE_JA[t.type]}]`)
        .join(' / ')}`
    );
  }
  if (blocks.isolated.length > 0) {
    parts.push(`・**孤立牌 (${blocks.isolated.length})**：${blocks.isolated.map((id) => tileToShortLabel(id)).join(' ')}`);
  }

  const statusText =
    blocks.blockStatus === 'ideal'
      ? 'ちょうど理想の **5ブロック** です。余剰牌を整理しながらスピードと良形を追求しましょう。'
      : blocks.blockStatus === 'over'
      ? `**${blocks.blockCount}ブロック（ターツオーバー）** です。最も弱いペンチャン・カンチャンや余分な対子を見極めて5ブロックに絞るのがセオリーです。`
      : `**${blocks.blockCount}ブロック（ブロック不足）** です。くっつきの強い3・7や4・5・6を残して5つ目のブロックを作りましょう。`;

  return `**現在の手牌分解（合計 ${blocks.blockCount}ブロック）**\n${parts.join('\n')}\n\n👉 ${statusText}`;
}

/**
 * 完全無料の内蔵会話コーチ（文脈・直前打牌・2牌比較・自然な日本語質問に対応）
 */
export function answerLocalQuestion(question, analysis, chosenDiscardId = null, context = {}) {
  const q = (question || '').trim();
  const lastDiscard = context.lastDiscard || null; // { turn, tileId, analysis, context }
  const m4 = context.match4;

  // 1. 鳴き・ロンプロンプト中の質問
  if (
    m4 &&
    m4.pendingClaim &&
    /(鳴|ポン|チー|スルー|ロン|どう|すべき|いい)/.test(q)
  ) {
    const cl = m4.pendingClaim;
    return `**【鳴き・ロン判断】${cl.callAdvice.label}**\n\n対象牌：**${tileToShortLabel(cl.tile.id, cl.tile.isRed)}**\n理由：${cl.callAdvice.reason}`;
  }

  // 2. 「さっきの打牌」「前の手」「なんでダメだったの？」（牌名なし）→ 直前打牌を自動参照！
  const mentionedTiles = detectMentionedTiles(q);
  const asksAboutPrevious =
    lastDiscard &&
    mentionedTiles.length === 0 &&
    /(さっき|前の|直前|切った|だめだっ|ダメだっ|悪かった|ミス|ロス)/.test(q);

  if (asksAboutPrevious) {
    const prevAna = lastDiscard.analysis;
    const prevCand = prevAna.candidates.find((c) => c.discard === lastDiscard.tileId);
    if (prevCand) {
      return `⏪ **さっきの ${lastDiscard.turn}巡目（${tileToShortLabel(lastDiscard.tileId)}切り）** についてですね！\n\n${explainTileDifference(
        prevCand,
        prevAna.bestCandidate,
        prevAna,
        lastDiscard.context || context
      )}`;
    }
  }

  // 3. 質問の中に「牌の名前」が含まれている場合（最優先でその牌について会話する！）
  if (mentionedTiles.length >= 1) {
    // まず現在の手牌にあるか、直前打牌（lastDiscard）の局面にあるかチェック
    let targetAnalysis = analysis;
    let targetContext = context;
    let prefix = '';

    const inCurrent = (id) => targetAnalysis && targetAnalysis.candidates.some((c) => c.discard === id);
    const inPrev = (id) =>
      lastDiscard && lastDiscard.analysis && lastDiscard.analysis.candidates.some((c) => c.discard === id);

    // 質問された牌が今の手牌になく、直前に切った局面にあるなら自動でそちらを参照！
    if (!inCurrent(mentionedTiles[0]) && inPrev(mentionedTiles[0])) {
      targetAnalysis = lastDiscard.analysis;
      targetContext = lastDiscard.context || context;
      prefix = `⏪ **さっきの ${lastDiscard.turn}巡目の局面** についてですね！\n\n`;
    }

    if (!targetAnalysis) {
      return '現在解析できる手牌がありません。手牌を開いた状態で聞いてみてください！';
    }

    // 2つの牌が挙げられている場合（「西と發の違いは？」「3pと7sどっちがいい？」）
    if (mentionedTiles.length >= 2) {
      const c1 = targetAnalysis.candidates.find((c) => c.discard === mentionedTiles[0]);
      const c2 = targetAnalysis.candidates.find((c) => c.discard === mentionedTiles[1]);
      if (c1 && c2) {
        const better = c1.compositeScore >= c2.compositeScore ? c1 : c2;
        const worse = better === c1 ? c2 : c1;
        return `${prefix}**${tileToShortLabel(c1.discard)}切り** と **${tileToShortLabel(c2.discard)}切り** を直接比べると、**${tileToShortLabel(better.discard)}切り** の方が有利です！\n\n${explainTileDifference(
          worse,
          better,
          targetAnalysis,
          targetContext
        )}`;
      }
    }

    // 1つの牌についての質問（「何で西がだめなの？」「西はどう？」「5mは危ない？」）
    const tid = mentionedTiles[0];
    const cand = targetAnalysis.candidates.find((c) => c.discard === tid);
    if (!cand) {
      // 河やドラにあるかもしれない／単純に手牌にないことを丁寧に伝える
      const curBest = targetAnalysis.bestCandidate ? tileToShortLabel(targetAnalysis.bestCandidate.discard) : '';
      return `今の14枚の手牌には **${tileToShortLabel(tid)}** は入っていませんでした（すでに切った牌や別の牌の見間違いでしょうか？）。\n\n今の手牌にある牌で「〇〇はどう？」「何で〇〇がだめなの？」と聞いていただければすぐお答えします！${curBest ? `（今のおすすめは **${curBest}切り** です）` : ''}`;
    }

    // 「安全？危ない？」と守備だけを聞いた場合
    if (/(危|安全|通る|当たる|ロン|放銃)/.test(q) && targetContext.match4?.safetyMap?.has(tid)) {
      const s = targetContext.match4.safetyMap.get(tid);
      return `${prefix}**${tileToShortLabel(tid)} の守備安全度：${s.label}（${s.score} / 100点）**\n\n・理由：${s.reason}\n・ちなみに牌効率面では **${cand.gradeLabel}**（有効牌 ${cand.ukeireCount}枚）です。`;
    }

    return prefix + explainTileDifference(cand, targetAnalysis.bestCandidate, targetAnalysis, targetContext);
  }

  if (!analysis || !analysis.bestCandidate) {
    return '現在解析できる手牌がありません。自分の手番（14枚）または何切る問題を開くと、その局面について何でもお答えできます！';
  }

  const best = analysis.bestCandidate;
  const bestLabel = tileToShortLabel(best.discard);

  // 4. 「もっと簡単に」「一言で」「つまり？」「要約」
  if (/(簡単|一言|つまり|要するに|わかりやすく|分かりやすく|初心者)/.test(q)) {
    const blk = analysis.currentBlocks;
    const pf = m4?.threats?.length > 0 ? m4.pushFold : null;
    if (pf && pf.stance === 'BETAORI') {
      return `一言でいうと **「今は相手がリーチ中で危険なので、一番安全な ${tileToShortLabel(pf.recommendedDiscard)} を切って守りましょう！」** という局面です。`;
    }
    return [
      `超シンプルに言うと、今は **「${bestLabel}を切る」** のが一番アガリに近いです！`,
      `① 今は **${blk.blockCount}ブロック**（理想は5ブロック）`,
      `② **${bestLabel}** を切ると、次に来たら嬉しい牌が **${best.ukeireCount}枚** と一番多くなります`,
      `③ 迷ったら「**孤立した字牌 → 1・9 → 弱いターツ**」の順に切っていくと一気に上達します！`,
    ].join('\n');
  }

  // 5. 押し引き・守備・安全牌
  if (/(押|引|オリ|おり|降|守|安全|危)/.test(q)) {
    if (!m4) {
      return '押し引きや安全牌の判定は「🏆 4人対局」タブで対戦しているときにリアルタイム解析できます！一人麻雀では純粋なスピードと牌効率を鍛えるのが目的です。';
    }
    if (!m4.threats || m4.threats.length === 0) {
      return `今は他家からリーチや強い仕掛けは来ていないので、**安心して攻め（牌効率重視）**でOKです！\n\n👉 おすすめは **${bestLabel}切り**（有効牌 ${best.ukeireKinds}種${best.ukeireCount}枚）です。`;
    }
    const pf = m4.pushFold;
    const safeLines = [...m4.safetyMap.entries()]
      .map(([id, info]) => ({ id, ...info }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((s, i) => `${i + 1}. **${tileToShortLabel(s.id)}**［${s.label} / ${s.score}点］— ${s.reason}`);
    return [
      `**【押し引き判定】${pf.stanceLabel}**`,
      pf.summary,
      '',
      '**【手牌の安全度ランキング上位5枚】**',
      ...safeLines,
    ].join('\n');
  }

  // 6. リーチ・鳴き判断
  if (/(リーチ|りーち|ダマ|だま|鳴|ポン|チー)/.test(q)) {
    if (m4 && m4.riichiAdvice) {
      return `**【リーチ vs ダマテン判断】${m4.riichiAdvice.label}**\n\n${m4.riichiAdvice.reason}`;
    }
    if (m4 && m4.pendingClaim) {
      return `**【鳴き判断】${m4.pendingClaim.callAdvice.label}**\n\n${m4.pendingClaim.callAdvice.reason}`;
    }
    return `現在はまだテンパイ（または鳴きチャンス）ではないので、まずは **${bestLabel}切り** で最速テンパイを目指しましょう！`;
  }

  // 7. 5ブロック分解
  if (/(ブロック|分解|構成|整理|形)/.test(q)) {
    return describeBlocks(analysis.currentBlocks);
  }

  // 8. 有効牌・嬉しいツモ
  if (/(有効牌|受け入れ|ツモ|つも|引|待ち|嬉しい)/.test(q)) {
    const top3 = analysis.candidates.slice(0, 3);
    const rows = top3.map((c, idx) => {
      const waitInfo = c.goodWaitRate !== null ? ` ／ 良形率${Math.round(c.goodWaitRate * 100)}%` : '';
      return `${idx + 1}. **${tileToShortLabel(c.discard)}切り**：${c.ukeireKinds}種 **${c.ukeireCount}枚**${waitInfo}\n   └ ${formatUkeireSummary(c.ukeireTiles, 12)}`;
    });
    return `**上位候補の有効牌（嬉しいツモ）比較**\n\n${rows.join('\n\n')}`;
  }

  // 9. 役・打点
  if (/(役|打点|点数|ドラ|狙)/.test(q)) {
    const yakuList = best.yakuPotential.length > 0 ? best.yakuPotential.join('、') : 'まずはリーチ・ツモ・平和を目指す門前手';
    const doraText = context.doraIndicator !== undefined
      ? `現在のドラは **${tileToShortLabel(getDoraFromIndicator(context.doraIndicator))}** です。`
      : '';
    return `**この手の狙える役・打点方針**\n\n${doraText}\n・最善の **${bestLabel}切り** 後に見込める要素：**${yakuList}**\n・手牌内のドラ数（赤含む）：**${best.doraCountAfter}枚**\n\n👉 現代麻雀の基本は「**最速で良形先制リーチ**」です。ドラやタンヤオ・平和が自然に絡むなら活かし、無理に遠い役を追って受け入れを減らしすぎないのがコツです。`;
  }

  // 10. 候補比較
  if (/(候補|比較|他|違い|ランキング|一覧)/.test(q)) {
    const top5 = analysis.candidates.slice(0, 5);
    const lines = top5.map((c, i) => {
      const gw = c.goodWaitRate !== null ? ` / 良形率${Math.round(c.goodWaitRate * 100)}%` : '';
      const safe = m4 && m4.safetyMap && m4.safetyMap.has(c.discard) && m4.threats.length > 0
        ? ` / 安全:${m4.safetyMap.get(c.discard).label}`
        : '';
      return `${i + 1}位 **${tileToShortLabel(c.discard)}切り**（${c.gradeLabel}）：${SHANTEN_LABEL(c.shanten)} / **${c.ukeireCount}枚**${gw}${safe}`;
    });
    return `**打牌候補トップ${top5.length}の比較**\n\n${lines.join('\n')}\n\n気になる牌があれば「何で西がだめなの？」「3pと7sどっちがいい？」みたいに聞いてみてください！`;
  }

  // 11. 挨拶・お礼などの軽い会話
  if (/^(ありがとう|なるほど|わかった|分かった|了解|おけ|ok|OK|すごい|たしかに)/.test(q)) {
    return `どういたしまして！その調子でどんどん打ってみましょう👍 迷った牌があればいつでも「何で〇〇がだめなの？」と聞いてくださいね！`;
  }

  // デフォルト：現在の局面（または選択済み打牌）を解説
  return explainAnalysis(analysis, chosenDiscardId, context);
}

/**
 * 局面データをシステムコンテキスト文字列に整形（Gemini API & ワンクリックコピー共通）
 */
export function buildSituationContextText(analysis, chosenDiscardId = null, context = {}) {
  const handTiles = context.handTiles || [];
  const handMpsz = handToString(handTiles);
  const handJa = handToJapaneseString(handTiles);
  const doraStr =
    context.doraIndicator !== undefined
      ? `ドラ表示牌: ${tileToShortLabel(context.doraIndicator)}（ドラ: ${tileToShortLabel(getDoraFromIndicator(context.doraIndicator))}）`
      : 'ドラ情報なし';
  const turnStr = context.turn ? `${context.turn}巡目` : '中盤';
  const m4 = context.match4;

  const topListText = analysis
    ? analysis.candidates
        .slice(0, 8)
        .map((c, idx) => {
          const gw = c.goodWaitRate !== null ? `, 良形率: ${Math.round(c.goodWaitRate * 100)}%` : '';
          const sf =
            m4 && m4.threats.length > 0 && m4.safetyMap.has(c.discard)
              ? `, 守備安全度: ${m4.safetyMap.get(c.discard).label}(${m4.safetyMap.get(c.discard).score}点)`
              : '';
          const ukeList = formatUkeireSummary(c.ukeireTiles, 8);
          return `${idx + 1}位: ${tileToShortLabel(c.discard)}切り (${tileToCode(c.discard)}) | ${SHANTEN_LABEL(c.shanten)} | 有効牌: ${c.ukeireKinds}種${c.ukeireCount}枚${gw}${sf} | 主な有効牌: ${ukeList}`;
        })
        .join('\n')
    : '（鳴き判断中のため牌効率候補なし）';

  let lastDiscardSection = '';
  if (context.lastDiscard) {
    const ld = context.lastDiscard;
    const ldCand = ld.analysis.candidates.find((c) => c.discard === ld.tileId);
    const ldBest = ld.analysis.bestCandidate;
    lastDiscardSection = `\n【直前の打牌（${ld.turn}巡目）】\n- 直前の手牌: ${handToJapaneseString(ld.context?.handTiles || [])}\n- ユーザーが切った牌: ${tileToShortLabel(ld.tileId)}切り (${ldCand?.gradeLabel ?? ''}, 有効牌${ldCand?.ukeireCount ?? '-'}枚)\n- 当時の最善手: ${tileToShortLabel(ldBest.discard)}切り (有効牌${ldBest.ukeireCount}枚)\n`;
  }

  let match4Section = '';
  if (m4) {
    const scoreText = m4.scores
      .map((sc, i) => `${m4.playerNames[i]}:${sc.toLocaleString()}点${m4.riichiFlags[i] ? '(リーチ中)' : ''}${m4.meldCounts[i] > 0 ? `(${m4.meldCounts[i]}副露)` : ''}`)
      .join(' / ');
    const pfText = m4.pushFold
      ? `\n- 押し引き数理判定: ${m4.pushFold.stanceLabel}（推奨打牌: ${tileToShortLabel(m4.pushFold.recommendedDiscard)}）\n- 安全牌上位: ${(m4.pushFold.safestDiscards || []).slice(0, 3).map((s) => `${tileToShortLabel(s.id)}[${s.label}]`).join('、') || '警戒相手なし'}`
      : '';
    const claimText = m4.pendingClaim
      ? `\n- 発生中の鳴き/ロン判断: ${tileToShortLabel(m4.pendingClaim.tile.id)} に対して ${m4.pendingClaim.callAdvice.label}`
      : '';
    match4Section = `\n【4人対局の場況】\n- 局: ${m4.roundTitle} / 残り山: ${m4.wallRemaining}枚\n- 点棒・状態: ${scoreText}${pfText}${claimText}\n`;
  }

  return `【現在の局面情報】
- 手牌: ${handJa}（${handMpsz}）
- 状況: ${turnStr} / ${doraStr}
- 現在のシャンテン数: ${analysis ? SHANTEN_LABEL(analysis.currentShanten) : '-'}
${match4Section}${lastDiscardSection}
【厳密計算による打牌候補】
${topListText}`;
}

export function buildGeminiPrompt(userQuestion, analysis, chosenDiscardId = null, context = {}) {
  const ctxText = buildSituationContextText(analysis, chosenDiscardId, context);
  const q =
    userQuestion && userQuestion.trim()
      ? userQuestion.trim()
      : context.match4?.threats?.length > 0
      ? '相手が攻めてきています。ここは押すべきですか？オリるべきですか？一番良い打牌と理由を教えてください。'
      : 'ここで何を切るのが一番良いですか？理由を初心者にも分かりやすく教えてください。';

  return `あなたは現代麻雀理論（期待値・牌効率・5ブロック理論・守備ベタオリ・押し引き）に精通した優しい麻雀コーチです。
以下の局面と、プログラムが厳密計算したデータをもとに、私と自然な会話でやり取りしてください。
※受け入れ枚数・シャンテン数・安全度は以下の厳密計算データを正として参照し、計算を変えずに「なぜそれが良いのか／ダメなのか」を会話口調で分かりやすく教えてください。

${ctxText}

【私からの質問】
${q}`;
}

/**
 * Google AI Studio の無料 Gemini API（マルチターン会話対応）
 */
export async function askGeminiApi({
  apiKey,
  model = 'gemini-2.5-flash',
  systemContext,
  history = [],
  userQuestion,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('APIキーが設定されていません');
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

  const systemInstruction = {
    parts: [
      {
        text: `あなたは現代麻雀理論（期待値・牌効率・5ブロック理論・守備ベタオリ・押し引き）に精通した親しみやすい麻雀コーチです。
ユーザーからの質問には、テンプレートを繰り返すのではなく、質問の意図に寄り添った自然な会話口調で簡潔かつ的確に答えてください。
以下の「厳密計算による局面データ」を必ず事実の根拠として参照し、枚数やシャンテン数を自分で暗算して間違えないようにしてください。

${systemContext}`,
      },
    ],
  };

  // 直近10ターンの会話履歴をGemini形式に変換
  const contents = history.slice(-10).map((msg) => ({
    role: msg.role === 'user' ? 'user' : 'model',
    parts: [{ text: msg.text }],
  }));
  contents.push({ role: 'user', parts: [{ text: userQuestion }] });

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction,
      contents,
      generationConfig: {
        temperature: 0.6,
        maxOutputTokens: 900,
      },
    }),
  });

  if (!res.ok) {
    let errDetail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error?.message) errDetail = data.error.message;
    } catch {
      // ignore
    }
    throw new Error(`Gemini APIエラー: ${errDetail}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('\n');
  if (!text) {
    throw new Error('Geminiからの応答が空でした');
  }
  return text;
}
