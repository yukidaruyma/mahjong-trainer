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
  tilesToCounts,
} from '../engine/tiles.js';
import { calculateShanten } from '../engine/shanten.js';
import { analyzeBlocks } from '../engine/efficiency.js';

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

  // 1. MPSZ表記 (例: 3p, 5m, 0p赤5筒, 7s, 1z)
  const codeRe = /([0-9])([mps])|([1-7])z/gi;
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
  // 複合語中の誤爆（東風・東1局・中張牌・中盤・中級・中心・発展・白紙・面白い・ほとんど等）を除外した文字列で判定
  const qForHonors = q
    .replace(
      /(途中|最中|集中|リーチ中|進行中|警戒中|振り返り中|鳴き中|仕掛け中|対局中|練習中|対戦中|中張|中央|中盤|中級|中心|中間|中止|中国|一発|発声|発生|発展|発見|発想|発表|面白|白紙|空白|明白|ほとんど|とんとん|しゃーない)/g,
      ''
    )
    .replace(/(東風|東場|東[1-4１-４]局?|東家|南場|南[1-4１-４]局?|南家|南入|西家|西入|北家|北入)/g, '');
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
      // 「なんで」「なんか」の「なん」やカタカナ複合語（ページ・ペースト・ナンセンス等）での誤爆を防止
      if (k === 'なん' && /なん(で|か|だ|の|て|と|も|じ|ば|い)/.test(qForHonors)) continue;
      if (k === 'はく' && /はく(し|りょく)/.test(qForHonors)) continue;
      if (/^[ァ-ヶー]+$/.test(k)) {
        const re = new RegExp(`(?<![ァ-ヶー])${k}(?![ァ-ヶー])`);
        if (re.test(qForHonors)) {
          add(hp.id);
          break;
        }
        continue;
      }
      if (qForHonors.includes(k)) {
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

  // 同じ牌、または最善手タイ（◎）だった場合
  if (targetCand.discard === refCand.discard || targetCand.grade === 'best') {
    const isTie = targetCand.discard !== refCand.discard;
    const isChiitoiTie =
      isTie &&
      targetCand.isChiitoiCut &&
      refCand.isChiitoiCut &&
      targetCand.ukeireCount === refCand.ukeireCount &&
      refCand.compositeScore > targetCand.compositeScore;
    if (isChiitoiTie) {
      return [
        `**${tLabel}切り** も **${rLabel}切り** も七対子の受け入れは **${targetCand.ukeireKinds}種 ${targetCand.ukeireCount}枚** で同数ですが、七対子では **${rLabel}から先に切って ${tLabel} を残す** のが現代麻雀のセオリーです！`,
        '',
        `・**単騎・重なりの出やすさ**：中張牌（4・5・6等）より端牌（1・9）や字牌の方が他家から切られやすく、七対子の単騎待ちとして圧倒的にアガリやすいです。`,
        `・**守備面**：危険な **${rLabel}** を先に処理し、安全度の高い **${tLabel}** を手元に残せるため守備力も上がります。`,
      ].join('\n');
    }
    const isSafeKeepPair =
      isTie &&
      !(m4 && m4.threats?.length > 0) &&
      targetCand.isSafeKeepTaatsuDrop &&
      refCand.isSafeKeepTaatsuDrop &&
      targetCand.ukeireCount === refCand.ukeireCount &&
      refCand.compositeScore > targetCand.compositeScore;
    if (isSafeKeepPair) {
      return [
        `**${tLabel}切り** も **${rLabel}切り** も受け入れは **${targetCand.ukeireKinds}種 ${targetCand.ukeireCount}枚**（良形率も同率）で牌効率は完全互角ですが、実戦（対局）では **${rLabel}から先に切る** のが現代麻雀のセオリーです！`,
        '',
        `・**危険牌の先切り**：${tLabel}より内側の **${rLabel}** の方が他家にロン・鳴きされやすいため、巡目が浅いうちに **${rLabel}** を先に処理し、より安全な **${tLabel}** を1巡でも長く手元に残す方が守備面で有利です。`,
        `・**裏目ケア不要**：すでに良形ターツが揃った好形イーシャンテンのため、無理にこのブロックを活かす変化を追う必要がありません。`,
        `・（※迷彩重視で ${tLabel}→${rLabel} と切るケースもありますが、基本は安全度優先の **${rLabel}先切り** が期待値高めです）`,
      ].join('\n');
    }
    return [
      isTie
        ? `**${tLabel}切りは最善手タイ（◎）の好打牌**ですよ！（${rLabel}切りとほぼ互角の最有力候補です）`
        : `いえ、**${tLabel}切りはダメどころか最善手（1位）**ですよ！`,
      `・${SHANTEN_LABEL(targetCand.shanten)}をキープでき、有効牌も **${targetCand.ukeireKinds}種 ${targetCand.ukeireCount}枚** と最も広いです。`,
      `・${tLabel}切り後の有効牌：${formatUkeireSummary(targetCand.ukeireTiles, 10)}`,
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
  const isWorseShanten = targetCand.shanten > refCand.shanten;

  // 結論ファースト（会話調）
  if (targetCand.isOpenNoYaku && !refCand.isOpenNoYaku) {
    lines.push(
      `**${tLabel}** を切ると副露済みの状態で **アガリ役が一切なくなる（役なしテンパイ）** ため、アガれなくなってしまうのが最大の理由です！（**${rLabel}切り** ならアガリ役が成立します）`
    );
  } else if (targetCand.isFuritenDiscard && !refCand.isFuritenDiscard) {
    lines.push(
      `**${tLabel}** を切ると待ち牌が自分の河にある（または今切った牌自身と被る）**フリテン待ち（ロン不可・ツモ和了のみ）** になってしまうため、非フリテンで他家からもロンできる **${rLabel}切り** の方が圧倒的に有利です！`
    );
  } else if (isWorseShanten) {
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
  if (!isWorseShanten) {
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
    if (targetCand.isChiitoiCut && refCand.isChiitoiCut) {
      reasons.push(
        `七対子ルートでは通常手と逆に、放銃リスクが高く出にくい中張牌（**${rLabel}**）を先に切り、出やすく安全な字牌・端牌（**${tLabel}**）を単騎・重なり候補として残すのがセオリーです。`
      );
    } else if (
      isHonor(targetCand.discard) &&
      isHonor(refCand.discard) &&
      refCand.discardRemaining !== undefined &&
      targetCand.discardRemaining !== undefined &&
      refCand.discardRemaining < targetCand.discardRemaining
    ) {
      const refCutStr =
        refCand.discardRemaining === 0
          ? 'すでに4枚見え（枯れ）'
          : refCand.discardRemaining === 1
          ? 'すでに2枚切れ（残り1枚・ポン不可）'
          : 'すでに1枚切れ（山残り2枚）';
      const targetCutStr =
        targetCand.discardRemaining >= 3
          ? '生牌（山残り3枚）'
          : `山残り${targetCand.discardRemaining}枚`;
      reasons.push(
        `**${rLabel}** は${refCutStr}で重なり・ポン成就率が大きく下がっている一方、**${tLabel}** は${targetCutStr}で重なりやすく鳴いてスピードアップしやすいため、**${rLabel}切り（${tLabel}残し）**の方が実戦期待値が高くなります。`
      );
    } else {
      const seatWind = context.seatWind ?? m4?.seatWind ?? 27;
      const roundWind = context.roundWind ?? m4?.roundWind ?? 27;
      const isYakuHonor = (id) => isDragon(id) || id === seatWind || id === roundWind;
      const tStr = getIsolatedTileStrength(targetCand.discard, doraId >= 0 ? [doraId] : [], seatWind, roundWind);
      const rStr = getIsolatedTileStrength(refCand.discard, doraId >= 0 ? [doraId] : [], seatWind, roundWind);
      if (tStr > rStr) {
        if (isHonor(refCand.discard) && !isHonor(targetCand.discard)) {
          reasons.push(`数牌の **${tLabel}** は隣の牌を引いて順子に育つ伸びしろがありますが、字牌の **${rLabel}** は重なるしか使い道がないため、先に **${rLabel}** を切る方が有利です。`);
        } else if (isYakuHonor(targetCand.discard) && isHonor(refCand.discard) && !isYakuHonor(refCand.discard)) {
          reasons.push(`**${tLabel}** は重なれば役がつく「役牌」ですが、**${rLabel}** は役がつかない字牌（オタ風）なので、**${rLabel}** から切るのがセオリーです。`);
        } else {
          reasons.push(`孤立牌としての価値（両面になりやすさ・変化の広さ）で **${tLabel}** を残して **${rLabel}** を切る方が将来的に強い形になりやすいです。`);
        }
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
        reasons.push(`ただし今は相手が攻めているので、**守備優先なら ${tLabel} を切るのも十分アリ**な選択です。`);
      }
    }
  }

  if (reasons.length > 0) {
    lines.push('');
    for (const r of reasons) lines.push(`・${r}`);
  }

  lines.push('');
  lines.push(`まとめ：**${tLabel}切り**（${targetCand.gradeLabel}・${targetCand.ukeireCount}枚） vs **${rLabel}切り**（${refCand.gradeLabel}・${refCand.ukeireCount}枚）`);
  return lines.join('\n');
}

/**
 * 局面解析から構造化された分かりやすい自動解説を生成
 */
export function explainAnalysis(analysis, chosenDiscardId = null, context = {}) {
  if (context.study) {
    return answerStudyLocalQuestion('このページのポイントを教えて', context.study, context);
  }
  const m4 = context.match4;
  if (m4 && (m4.phase === 'round_over' || m4.phase === 'match_over')) {
    const title = m4.phase === 'match_over' ? '東風戦が終了しました' : `${m4.roundTitle || 'この局'}は終了しました`;
    const r = m4.roundResult;
    const summaryLine =
      r?.type === 'draw'
        ? `流局で終局しています（テンパイ者：${r.tenpaiSeats?.length > 0 ? r.tenpaiSeats.map((s) => m4.playerNames?.[s] || '').join('・') : 'なし'}）。`
        : r?.winEval
        ? `${m4.playerNames?.[r.winnerSeat] || ''}の${r.type === 'tsumo' ? 'ツモ' : 'ロン'}和了（${r.winEval.points?.text || ''}）で終局しています。`
        : '';
    return [
      `**【${title}】**`,
      summaryLine,
      '直前の打牌を振り返りたい場合は「**1つ前の打牌を評価**」を押すか、「次の局へ」／「新しい東風戦」へ進んでください。',
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (m4 && m4.pendingClaim) {
    const cl = m4.pendingClaim;
    const tLabel = tileToShortLabel(cl.tile.id, cl.tile.isRed);
    return [
      `**【鳴き・ロン判断チャンス：${tLabel}】**`,
      `推奨：**${cl.callAdvice.label}**`,
      `理由：${cl.callAdvice.reason}`,
    ].join('\n');
  }

  // アガリ形完成時（ツモ和了可能 vs 副露済み役なし）
  if (analysis && analysis.isAgari) {
    if (!m4 || m4.canTsumo) {
      return 'すでに **ツモアガリ形が完成** しています！「ツモ和了」ボタンからアガリを宣言できます。';
    }
    const best = analysis.bestCandidate;
    return [
      '**【注意：役なしアガリ形】**',
      '4面子1雀頭の形は完成していますが、**副露済みで役がないためツモ和了できません**。',
      best
        ? `ここは **${tileToShortLabel(best.discard)}切り** などから、役牌・タンヤオ・混一色などアガリ役が付く形への組み替えを目指しましょう。`
        : '役牌・タンヤオ・混一色などアガリ役が付く形へ組み替えましょう。',
    ].join('\n');
  }

  // すでにリーチ宣言済み（ツモ切り固定：現在局面でも過去の振り返りでも強制打牌として正確に説明）
  const isRiichiLocked = Boolean(context.isRiichi || m4?.riichiFlags?.[0]);
  if (isRiichiLocked) {
    const tsumoId = context.tsumoTileId ?? m4?.tsumoTileId ?? chosenDiscardId ?? null;
    const waits = m4?.waits || [];
    const waitText =
      waits.length > 0
        ? `\n・現在の待ち牌：${waits.map((w) => `${tileToShortLabel(w.id)}(残${w.remaining}枚)`).join('、')}`
        : '';
    const furitenNote = m4?.isFuriten
      ? '\n・※現在フリテン状態のため他家からはロンできません（ツモ和了のみ可能）。'
      : '';
    return chosenDiscardId !== null
      ? `**【リーチ中の強制ツモ切り】**\nこの巡目はすでにリーチ宣言済みだったため、手牌は変更できず **ツモ切り${tsumoId !== null ? `（${tileToShortLabel(tsumoId)}）` : ''}** のみ可能でした（打牌評価の対象外です）。${waitText}${furitenNote}`
      : `**【リーチ中：ツモ切りのみ】**\nすでにリーチ宣言済みのため手牌は変えられず、**ツモ切り${tsumoId !== null ? `（${tileToShortLabel(tsumoId)}）` : '（一番右の牌）'}** のみ可能です。アガリ牌のツモ・出アガリを待ちましょう。${waitText}${furitenNote}`;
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
  if (best.isOpenNoYaku && best.shanten === 0) {
    lines.push('**【役なしテンパイ注意】** 副露済みで現在の待ち牌にアガリ役がありません。タンヤオ・役牌・混一色など役が付く形への組み替えを検討してください。');
  } else if (best.isOpenKataAgari && best.shanten === 0) {
    lines.push(`**【片アガリ注意】** 副露済みのため一部の待ち牌では役が付かずアガれません（役あり待ち：残り${best.validWaitCount}枚）。アガリ役が成立する方の待ちを意識しましょう。`);
  }
  if (m4 && (m4.isFuriten || m4.willBeFuriten) && best.shanten === 0) {
    lines.push('**【フリテン注意】** 待ち牌が自分の河にある（または見逃し済み）ため、他家からロンできません（ツモ和了のみ）。');
  }
  if (best.isDoraDiscard) {
    lines.push(`※ **${bestLabel}** はドラですが、受け入れ・テンパイ速度の差が大きいため切る価値が高い局面です。`);
  }

  const reasons = [];
  const blkBefore = analysis.currentBlocks;
  const blkAfter = best.blocksAfter;
  const isSpecialChiitoi =
    best.shantenType === 'chiitoi' ||
    (analysis.currentShantenDetail?.type === 'chiitoi' &&
      analysis.currentShantenDetail.chiitoi < analysis.currentShantenDetail.standard);
  const isSpecialKokushi =
    best.shantenType === 'kokushi' ||
    (analysis.currentShantenDetail?.type === 'kokushi' &&
      analysis.currentShantenDetail.kokushi < analysis.currentShantenDetail.standard);

  if (isSpecialChiitoi) {
    const isBestTermOrHonor = isHonor(best.discard) || isTerminal(best.discard);
    reasons.push(
      isBestTermOrHonor
        ? `対子が非常に多い **七対子（チートイツ）ルート** の手牌です。通常の5ブロックではなく「異なる7つの対子」を目指し、残り枚数・待ちの質・タンヤオ等の条件を踏まえて **${bestLabel}** を切るのが効率的です。`
        : `対子が非常に多い **七対子（チートイツ）ルート** の手牌です。通常手とは逆に、危険で出にくい中張牌（**${bestLabel}**）から先に切り、出やすく安全な字牌・端牌（1・9）を単騎・重なり候補として残すのが現代麻雀のセオリーです。`
    );
  } else if (isSpecialKokushi) {
    reasons.push(
      `么九牌（1・9・字牌）が多く集まった **国士無双ルート** です。不要な中張牌や3枚目以降の牌から整理して13種を集めましょう。`
    );
  } else if (blkBefore.blockStatus === 'over') {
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

  if (!isSpecialChiitoi && !isSpecialKokushi) {
    if (isHonor(best.discard)) {
      if (best.discardRemaining === 1) {
        reasons.push(`**${bestLabel}** はすでに2枚切れ（山残り1枚・ポン不可）の字牌のため、数牌や生牌の役牌を残して先に切るのが有利です。`);
      } else if (best.discardRemaining === 2) {
        reasons.push(`**${bestLabel}** はすでに1枚切れ（山残り2枚・重なっても残り1枚でポン難）の字牌のため、数牌や生牌の役牌を残して先に切る方が実戦期待値が高くなります。`);
      } else {
        reasons.push(`**${bestLabel}** は順子を作れない字牌のため、数牌より受け入れへの貢献が小さくなります。`);
      }
    } else if (isTerminal(best.discard) && blkBefore.isolated.includes(best.discard)) {
      reasons.push(`**${bestLabel}** は端牌（1・9）の孤立牌で両面ターツを作りにくいため、先に処理するのがセオリーです。`);
    }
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

export function describeBlocks(blocks, analysis = null) {
  const isSpecialChiitoi =
    analysis?.currentShantenDetail?.type === 'chiitoi' &&
    analysis.currentShantenDetail.chiitoi < analysis.currentShantenDetail.standard;
  const isSpecialKokushi =
    analysis?.currentShantenDetail?.type === 'kokushi' &&
    analysis.currentShantenDetail.kokushi < analysis.currentShantenDetail.standard;

  if (isSpecialChiitoi) {
    return [
      `**現在の手牌構成（七対子ルート・${SHANTEN_LABEL(analysis.currentShanten)}）**`,
      `・対子（2枚組）が多く集まっており、通常の4面子1雀頭（5ブロック）よりも **七対子（7対子）** の方が速い手牌です。`,
      `・孤立牌の中から重なりやすい牌（字牌・1・9・ドラ周辺）を残し、単騎待ちにしたときに出やすい牌を選ぶのがコツです。`,
    ].join('\n');
  }
  if (isSpecialKokushi) {
    return [
      `**現在の手牌構成（国士無双ルート・${SHANTEN_LABEL(analysis.currentShanten)}）**`,
      `・1・9・字牌（么九牌）が多数集まっているため、通常の5ブロックではなく **国士無双（13種コンプリート）** を狙うのが最短です。`,
    ].join('\n');
  }

  const parts = [];
  if (blocks.fixedMelds > 0) {
    parts.push(`・**副露済み面子 (${blocks.fixedMelds})**：すでに鳴いて確定しているブロック`);
  }
  if (blocks.melds.length > 0) {
    parts.push(
      `・**手牌の完成面子 (${blocks.melds.length})**：${blocks.melds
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

  return `**現在の手牌分解（合計 ${blocks.blockCount}ブロック）**\n${parts.join('\n')}\n\n${statusText}`;
}

/**
 * 麻雀用語・戦術辞典（内蔵解説モードで「〇〇とは？」「〇〇って何？」に即答）
 * keys: 長い語から優先マッチさせる
 */
const MAHJONG_GLOSSARY = [
  {
    keys: ['両筋', 'りょうすじ'],
    title: '両筋（リョウスジ）',
    body: '「4・5・6」に対して、両側の筋がどちらも相手の河に切られている状態です（例：1と7が切られているときの「4」、2と8が切られているときの「5」、3と9が切られているときの「6」）。\n片側だけ切られている「片筋」とは違い、両面待ちに当たる可能性が完全にゼロになるため、安全度が高くなります（ただしカンチャン・シャンポン・単騎には当たる可能性があります）。',
    matchSafetyLabel: '両筋',
  },
  {
    keys: ['片筋', 'かたすじ'],
    title: '片筋（カタスジ）',
    body: '「4・5・6」に対して片側だけ筋が通っている状態です（例：1は切られているが7は切られていないときの「4」）。\nもう片側（5-6の4-7待ちなど）の両面待ちがまだ残っているため、過信は禁物です。',
    matchSafetyLabel: '片筋',
  },
  {
    keys: ['無筋', 'むすじ'],
    title: '無筋（ムスジ）',
    body: '相手の河に筋となる牌が切られておらず、両面待ちでロンされる危険がそのまま残っている数牌のことです。\n特に中央の「4・5・6」の無筋は最も放銃率が高く、ベタオリ中は絶対に切りたくない超危険牌です。',
    matchSafetyLabel: '無筋',
  },
  {
    keys: ['筋', 'すじ', 'スジ'],
    title: '筋（スジ）',
    body: '相手の「両面待ち」を否定して安全度を推測する守備の基本理論です。\n組み合わせは **「1-4-7」「2-5-8」「3-6-9」** の3グループ。\n\n例えば相手の河に「4」が捨てられていれば、相手は「2-3（1-4待ち）」や「5-6（4-7待ち）」を持っていません（持っていればフリテンになるため）。そのため同じ色の **「1」と「7」は両面待ちでは当たらない** と判断できます。\n\n※注意点：筋はあくまで「両面待ち否定」なので、カンチャン・ペンチャン・シャンポン・単騎待ちには当たる可能性があります（100%安全なのは現物だけ）。特に「1・9の筋」は他の待ちも少なく安全度が高めです。',
    matchSafetyLabel: '筋',
  },
  {
    keys: ['ノーチャンス', 'のーちゃんす', '壁', 'カベ', 'かべ'],
    title: '壁（カベ）／ノーチャンス',
    body: '同じ数牌が「自分の手牌＋全員の河＋副露＋ドラ表示牌」で **4枚すべて見えている状態** を「壁（ノーチャンス）」と呼びます。\n\n例えば「3」が4枚すべて見えていれば、相手は「1-2」「2-3」の順子を作れないため、その外側にある **「1」「2」は両面・ペンチャン・カンチャンで絶対に当たりません**（単騎・シャンポンだけ微警戒）。現物や字牌の次に頼れる強力な安全牌です。',
    matchSafetyLabel: '壁',
  },
  {
    keys: ['ワンチャンス', 'わんちゃんす'],
    title: 'ワンチャンス',
    body: '同じ数牌が場と手牌を合わせて **3枚見えている状態** です（山や相手の手にあと1枚しか残っていない）。\n4枚見えのノーチャンス（壁）ほど絶対ではありませんが、相手がその牌を使った順子待ちを持っている確率が大きく下がるため、安全牌が足りないときの有力候補になります。',
    matchSafetyLabel: '壁弱',
  },
  {
    keys: ['現物', 'げんぶつ', '安牌', 'あんぱい', '安全牌'],
    title: '現物（げんぶつ）／安牌',
    body: '相手がすでに自分の河に捨てている牌（および相手がリーチ宣言した後に他の人が切って通った牌）のことです。\n麻雀のフリテンルールにより、**現物でロンされることは絶対にない（安全度100%）** ため、ベタオリするときは最優先で現物から切ります。',
    matchSafetyLabel: '現物',
  },
  {
    keys: ['ベタオリ', 'べたおり', 'ベタ降り', 'オリ', '降り'],
    title: 'ベタオリ（完全降車）',
    body: '相手からリーチなどの強い攻撃を受けたとき、自分のアガリを完全に諦めて **「放銃をゼロにすることだけ」** に徹する守備戦術です。\n安全度の高い順：**現物(100%) → 3〜4枚見えの字牌 → 壁(ノーチャンス) → 筋の1・9 → 筋の2・8** の順で切り続けます。自分が2シャンテン以下ならほぼ100%ベタオリが正解です。',
  },
  {
    keys: ['回し打ち', 'まわしうち'],
    title: '回し打ち',
    body: '相手のリーチに対し、危険な無筋を切らずに **安全度の高い牌（現物・字牌・筋など）だけを切りながら、あわよくば自分のテンパイや復活も狙う** 中間的な打ち方です。',
  },
  {
    keys: ['共通安牌', 'きょうつうあんぱい'],
    title: '共通安牌（キョウツウアンパイ）の温存',
    body: 'リーチ者だけでなく、他の相手にも通りやすい安全牌（複数家の現物・字牌・1/9端牌）のことです。\nベタオリ中に現物が2枚以上あるときは、**共通安牌（字牌・端牌・複数家の現物）は温存し、リーチ者だけにしか通らない中張牌（4・5・6等）の現物から先に切る**のが現代麻雀の基本テクニックです（後から他家の追いかけリーチが来たときに詰まないため）。',
  },
  {
    keys: ['トイツ落とし', '対子落とし', 'アンコ落とし', '暗刻落とし', '中抜き', 'なかぬき'],
    title: 'トイツ落とし・アンコ落とし（中抜き）',
    body: 'ベタオリ時に現物が切れてしまったとき、**手牌に2枚（対子）または3枚（暗刻）ある安全寄りの牌（筋・壁・字牌等）を連続で切る**守備技術です。\n1枚目さえ通れば、2枚目・3枚目は完全にノーリスクで次巡以降をしのげるため（2〜3巡しのぎ）、1枚だけの牌を毎巡危険覚悟で切るより局全体の放銃率を大きく下げられます。',
  },
  {
    keys: ['親リーチ', 'おやりーち', '親リー'],
    title: '親リーチへの降り基準',
    body: '親（東家）のリーチは子の1.5倍の打点（平均放銃失点7,700〜9,000点級）があるため、子リーチより一段階厳しくオリる必要があります。\n・自分の **1シャンテン** は安全牌で回せる場合を除き基本ベタオリ\n・**子の愚形安手テンパイ（ドラ0〜1）** から危険な無筋を押すのも期待値マイナスになりやすいです。',
  },
  {
    keys: ['外側牌', '早切り', 'はやぎり'],
    title: '序盤早切りの外側牌',
    body: '相手が序盤（1〜4巡目以内）に「3」を切っていれば1-2ペンチャン等を持っていない可能性が高く、その外側の「1・2」は通常の無筋より通りやすくなります（7切りに対する8・9も同様）。※終盤や宣言牌の3・7切りには適用しません。',
  },
  {
    keys: ['押し引き', 'おしひき'],
    title: '押し引き（押す基準・降りる基準）',
    body: '相手の攻撃に対して「自分の手を進める（押す）」か「守りに徹する（オリる）」かの判断です。\n現代麻雀の明確な基準：\n・**良形テンパイ／高打点テンパイ** → 基本は押し有利\n・**2シャンテン以下** → 対リーチはほぼ100%ベタオリ\n・**1シャンテン** → 安全牌で回せる場合を除き基本ベタオリ（親リーチ・一発巡・終盤・オーラストップ目は徹底オリ）\n・**愚形安手の副露テンパイ・愚形フリテン・空テン・役なし** → 危険牌を押さずオリ推奨',
  },
  {
    keys: ['フリテン', 'ふりてん'],
    title: 'フリテン',
    body: '自分のアガリ牌のうち **1種類でも自分の河に捨てている（またはロンを見逃した）状態** です。\nフリテン中は他家から **ロン和了が一切できなくなります**（ツモ和了だけは可能です）。\n・現物フリテン：河に待ち牌がある\n・同巡フリテン：ロンを見逃したあと、自分の次のツモ番までロン不可\n・リーチ後フリテン：リーチ後にアガリ牌を見逃すと、局終了までずっとロン不可',
  },
  {
    keys: ['食い替え', 'くいかえ', '喰い替え'],
    title: '食い替え（禁止ルール）',
    body: 'チーやポンをした直後に、**鳴いた牌と同じ牌、またはその筋にあたる牌** をそのまま切ることです（例：4-5で3をチーして、直後に手牌の3や6を切る）。\n一般的な麻雀ルールでは禁止されており、このアプリの4人対局でも「禁」マークでブロックされます。',
  },
  {
    keys: ['5ブロック', '５ブロック', '五ブロック', 'ブロック理論', '6ブロック', '６ブロック', 'ターツオーバー'],
    title: '5ブロック理論（vs 6ブロック）',
    body: 'アガリ形は「4面子＋1雀頭＝ちょうど5つの塊（ブロック）」でできています。\n・**5ブロック（適正）**：余剰の孤立牌を早く切り、受け入れと守備を両立する基本形\n・**6ブロック（過多／ターツオーバー）**：最も弱いペンチャンやカンチャンを落として5ブロックに絞るのがセオリー\n・**4ブロック以下（不足）**：くっつきやすい中央の数牌（3・7や4・5・6）を残して5つ目のブロックを作る',
  },
  {
    keys: ['シャンテン', 'しゃんてん', '向聴', 'イーシャンテン', 'リャンシャンテン'],
    title: 'シャンテン数（向聴数）',
    body: 'テンパイ（あと1枚でアガリ）までに、あと何枚有効牌が必要かを表す数です。\n・**0シャンテン ＝ テンパイ**（あとはアガリ牌を待つだけ）\n・**1シャンテン（イーシャンテン）** ＝ あと1枚でテンパイ\n・**2シャンテン（リャンシャンテン）** ＝ あと2枚でテンパイ\n牌効率の基本は「シャンテン数を最短で減らし、受け入れ枚数を最大化すること」です。',
  },
  {
    keys: ['完全イーシャンテン', '完全1シャンテン'],
    title: '完全イーシャンテン',
    body: '「2面子＋両面2つ＋対子2つ（または亜両面複合）」で構成される最強の1シャンテン形です。両面の横引きだけでなく対子の縦重なりでもテンパイするため、受け入れが約20枚と非常に広く、しかも最終待ちが高確率で両面になります。',
  },
  {
    keys: ['ヘッドレス', 'へっどれす'],
    title: 'ヘッドレス（雀頭なし）',
    body: '完成面子が3つと両面ターツが2つあるのに「対子（雀頭）」がない1シャンテン形です。両面が埋まるだけでなく、両面を構成するどの牌が重なっても即両面テンパイになるため、最大28枚受けという超強力な攻撃形になります。',
  },
  {
    keys: ['くっつき'],
    title: 'くっつき（くっつきイーシャンテン）',
    body: '3面子＋1雀頭がすでに完成し、残りの強い孤立牌（3・7や4・5・6など）の周りに牌を引いて即テンパイを狙う形です。孤立牌の強さ順（**3・7 ＞ 4・5・6 ＞ 2・8 ＞ 1・9 ＞ 字牌**）を意識すると勝率が上がります。',
  },
  {
    keys: ['リャンカン', 'りゃんかん', '両嵌'],
    title: 'リャンカン（例：3-5-7）',
    body: '1つ飛びで3枚並んだ形（例：3・5・7）のことです。4でも6でも面子が完成するため **両面と同じ8枚受け** があり、さらに2や8を引けば両面ターツへ進化する非常に優秀な形です。',
  },
  {
    keys: ['中ぶくれ', 'なかぶくれ'],
    title: '中ぶくれ形（例：4-5-5-6）',
    body: '順子の真ん中が対子になっている4枚形（例：4556）です。3・4・5・6・7の5種16枚どれを引いても両面や雀頭ができる最強クラスの複合形なので、安易に5を切らないのがコツです。',
  },
  {
    keys: ['4連形', '四連形', 'よんれんけい'],
    title: '4連形（例：3-4-5-6）',
    body: '4つ連続で並んだ数牌（例：3456）です。2〜7の6種20枚で両面や雀頭に進化する超優秀形で、特に雀頭がないときに大活躍します。',
  },
  {
    keys: ['亜両面', 'ありゃんめん'],
    title: '亜両面（例：4-5-6-6）',
    body: '両面＋対子が合体した4枚形（例：4566）です。雀頭が別にあれば「456完成＋6浮き」、雀頭がなければ「45両面＋66雀頭」として機能する万能パーツです。',
  },
  {
    keys: ['二度受け', 'にどうけ'],
    title: '二度受け（重複受け）',
    body: '「2-3」と「5-6」のように、2つのターツが同じ牌（この例では4）を必要としている状態です。一見16枚受けに見えて実際は12枚しかなく効率が落ちるため、6ブロック時は二度受け解消を意識します。',
  },
  {
    keys: ['両面', 'リャンメン', 'りゃんめん'],
    title: '両面（リャンメン）ターツ',
    body: '「4-5」のように両側（3と6）で面子が完成する2枚組です。有効牌が2種8枚と最も広く、平和（ピンフ）も付くため最優先で残すべき良形です。',
  },
  {
    keys: ['カンチャン', 'かんちゃん', '嵌張'],
    title: 'カンチャン（嵌張）',
    body: '「3-5」のように真ん中の1種（4）だけを待つ形です。有効牌が4枚しかない愚形なので、6ブロック時は両面より先に払うのが基本です。',
  },
  {
    keys: ['ペンチャン', 'ぺんちゃん', '辺張'],
    title: 'ペンチャン（辺張）',
    body: '「1-2（3待ち）」や「8-9（7待ち）」のように端に偏った1種4枚だけの待ちです。タンヤオにもならず両面変化も乏しいため、ターツの中で最も弱い形です。',
  },
  {
    keys: ['シャンポン', 'しゃんぽん', '双碰'],
    title: 'シャンポン待ち',
    body: '対子が2つ残っていて、どちらかが3枚（刻子）になればアガリになる待ち（最大4枚）です。字牌や端牌のシャンポンは他家から出やすい利点があります。',
  },
  {
    keys: ['単騎', 'たんき'],
    title: '単騎（タンキ）待ち',
    body: '4面子がすでに完成し、残りの1枚（雀頭）を待つ形（最大3枚）です。待ちの牌を柔軟に変えられるのが特徴です。',
  },
  {
    keys: ['ターツ', 'たーつ', '搭子'],
    title: 'ターツ（搭子）',
    body: 'あと1枚引けば面子（順子や刻子）が完成する2枚組の候補のことです（両面・カンチャン・ペンチャン・対子）。',
  },
  {
    keys: ['孤立牌', 'こりつはい', '浮き牌'],
    title: '孤立牌（浮き牌）',
    body: '周りの牌とくっついておらず単独で浮いている牌のことです。\n残すべき強さ順は **「3・7 ＞ 4・5・6 ＞ 2・8 ＞ 1・9 ≧ オタ風」**（ただし役牌・ドラは別格）。',
  },
  {
    keys: ['オタ風', 'おたかぜ', '客風'],
    title: 'オタ風（客風牌）',
    body: '場風でも自分の自風でもない風牌のことです（例：東場・東家のときの南・西・北）。3枚揃えても役がつかないため、序盤に最も先に切るのが基本です。',
  },
  {
    keys: ['役牌', 'やくはい'],
    title: '役牌（ヤクハイ）',
    body: '白・發・中（三元牌）、場風（東場の東）、自風（自分の席の風）のことです。3枚揃えるだけで1翻の役が確定し、ポンしてもアガれるため非常に実戦価値が高い牌です。',
  },
  {
    keys: ['生牌', 'しょんぱい', 'ションパイ'],
    title: '生牌（ションパイ）',
    body: '場（河や副露）にまだ **1枚も出ていない牌** のことです。特に生牌の役牌は相手のリーチに対してシャンポンや単騎で放銃すると高打点になりやすいため注意が必要です。',
  },
  {
    keys: ['ダマテン', 'だまてん', 'ダマ', '闇聴'],
    title: 'ダマテン（闇聴）',
    body: '門前でテンパイしているのにあえてリーチをかけずに待つことです。すでに役あり＋満貫以上あるときや、他家に警戒されずに出アガリを狙いたいときに使います（基本は先制リーチが有利）。',
  },
  {
    keys: ['ドラ', 'どら', '赤ドラ', '裏ドラ'],
    title: 'ドラ（表ドラ・赤ドラ・裏ドラ）',
    body: 'アガったときに1枚につき＋1翻のボーナスがつく牌です（ドラ表示牌の「次の牌」がドラ）。※ドラだけでは「役」にならないため、必ずリーチやタンヤオなどの役が1つ以上必要です。',
  },
  {
    keys: ['符', 'ふ', '翻', 'はん'],
    title: '翻（ハン）と符（フ）',
    body: '麻雀の点数は「翻（役の合計）」と「符（手牌の形や待ちの細かい加点）」の組み合わせで決まります。\nよく出る符は **20符（ピンフツモ）・25符（七対子）・30符（標準）・40符（門前ロン＋暗刻や愚形待ち）** の4つだけ覚えれば実戦の9割をカバーできます（5翻以上は満貫となり符計算不要）。',
  },
  {
    keys: ['期待値', 'きたいち', '牌効率', 'はいこうりつ'],
    title: '牌効率と期待値',
    body: '**牌効率** は「最も速く、かつ良い形でテンパイ・アガリに近づける技術」、**期待値** は「長期的に最も点数・順位が得になる選択を選ぶ考え方」です。1局の結果論に惑わされず、期待値の高い選択を積み上げることが麻雀の強さの本質です。',
  },
  {
    keys: ['門前', 'めんぜん', 'メンゼン'],
    title: '門前（メンゼン）',
    body: '他家から **一度も鳴かずに（チー・ポン・明槓をせずに）** 自分のツモだけで手牌を進めている状態のことです。\n\n【門前のメリット】\n・**立直（リーチ）** や **平和（ピンフ）**、**門前清自摸和（ツモ）**、**一盃口**、**七対子** など強力な門前限定役が使える\n・手牌が13枚フルで残るため、相手のリーチに対して**ベタオリ（守備）しやすい**\n・暗槓（アンカン）だけは門前が維持されます。',
  },
  {
    keys: ['副露', 'ふーろ', 'フーロ', '鳴き', 'なき', '仕掛け', 'しかけ'],
    title: '副露（フーロ）／鳴き・仕掛け',
    body: '他家が捨てた牌をもらって面子（チー・ポン・明槓）を公開することです。\nアガリまでのスピードが劇的に上がる一方、**リーチや平和などの門前役が使えなくなり、手牌が短くなって守備力が下がる**デメリットがあります。「役牌ポン」「ドラが多い喰いタン」「ホンイツ」など、メリットが上回るときに仕掛けるのがセオリーです。',
  },
  {
    keys: ['チー', 'ちー'],
    title: 'チー（吃）',
    body: '**上家（左隣の相手）** が捨てた数牌をもらって、順子（連番3枚）を完成させる鳴きです。ポンやロンがある場合はそちらが優先されます。',
  },
  {
    keys: ['ポン', 'ぽん'],
    title: 'ポン（碰）',
    body: '同じ牌を2枚（対子）持っているときに、**誰が捨てた牌でも** もらって刻子（3枚組）を完成させる鳴きです。特に役牌（白・發・中・自風・場風）のポンは、役が確定しつつスピードが上がる強力な仕掛けです。',
  },
  {
    keys: ['カン', 'かん', '槓', '暗槓', '明槓', '加槓'],
    title: 'カン（槓）',
    body: '同じ牌を4枚揃えて宣言する行為です（暗槓・大明槓・加槓の3種類）。嶺上牌を1枚ツモれて**新ドラ（槓ドラ）が1枚増える**一方、相手にもドラが増えるリスクがあるため、基本は「自分がテンパイ・高打点のとき」に使うのがセオリーです。',
  },
  {
    keys: ['立直', 'リーチ', 'りーち'],
    title: '立直（リーチ）',
    body: '門前（鳴きなし）でテンパイしたときに1,000点棒を供託して宣言する1翻役です。一発・裏ドラのボーナスがあり、さらに他家にプレッシャーをかけてオリさせられるため、現代麻雀において**最強の攻撃手段**とされています。宣言後はツモ切りのみになります。',
  },
  {
    keys: ['ツモ', 'つも', '自摸'],
    title: 'ツモ（自摸）／門前清自摸和',
    body: '山から自分で牌を引くこと、または自分でアガリ牌を引いてアガること（ツモ和了）です。門前でツモ和了すると **「門前清自摸和（1翻）」** が自動的に付き、点数は他家3人全員で分担して支払います。',
  },
  {
    keys: ['ロン', 'ろん', '栄和'],
    title: 'ロン（栄和）',
    body: '他家が捨てた牌でアガることです。放銃（ロンされた）した相手1人が点数を全額支払います。※フリテン中はロンできません。',
  },
  {
    keys: ['放銃', 'ほうじゅう', '振り込み', 'ふりこみ'],
    title: '放銃（ほうじゅう）／振り込み',
    body: '自分が捨てた牌で相手にロンされてしまうことです。ネット麻雀の強者は **放銃率を 11%〜13%台** に抑えることでラスを回避しています。',
  },
  {
    keys: ['テンパイ', 'てんぱい', '聴牌'],
    title: 'テンパイ（聴牌）',
    body: 'あと1枚アガリ牌が来れば和了（アガリ）になる状態（0シャンテン）のことです。流局したときにテンパイしていれば、ノーテンの人から罰符（計3,000点）をもらえます。',
  },
  {
    keys: ['ノーテン', 'のーてん', '不聴'],
    title: 'ノーテン（不聴）',
    body: 'テンパイしていない状態のことです。流局時にノーテンだと、テンパイしている人へ合計3,000点のノーテン罰符を支払います。',
  },
  {
    keys: ['流局', 'りゅうきょく'],
    title: '流局（りゅうきょく）',
    body: '誰もアガれずに山の牌（王牌14枚を除く）をすべて引ききって局が終わることです。テンパイ者とノーテン者の間で計3,000点の点棒移動があり、親がテンパイしていれば連荘になります。',
  },
  {
    keys: ['連荘', 'れんちゃん', 'レンチャン', '本場', 'ほんば'],
    title: '連荘（レンチャン）と本場',
    body: '親がアガるか、流局時に親がテンパイしていると、親が交代せずにもう1回同じ局を続けます（連荘）。連荘や流局のたびに **本場** が1ずつ増え、アガリ時に **1本場につき＋300点**（ツモは1人100点ずつ）が上乗せされます。',
  },
  {
    keys: ['順子', 'しゅんつ', 'シュンツ'],
    title: '順子（シュンツ）',
    body: '同じ種類で数字が3つ連続した面子（例：4・5・6萬）のことです。字牌では作れません。',
  },
  {
    keys: ['四暗刻', 'すーあんこう', 'スーアンコウ'],
    title: '四暗刻（スーアンコウ・役満・門前限定）',
    body: '鳴かずに暗刻（自力で揃えた3枚組）を4つ作る役満です。ツモ和了または単騎待ちロンで成立します（※シャンポン待ちロンは最後の刻子が明刻扱いになるため三暗刻＋対々和になります）。',
  },
  {
    keys: ['三暗刻', 'さんあんこう', 'サンアンコウ'],
    title: '三暗刻（サンアンコウ・2翻・鳴きOK）',
    body: 'ポンせずに自力で揃えた暗刻を3つ作る2翻役です。残り1面子は鳴いても成立します。',
  },
  {
    keys: ['大三元', 'だいさんげん', 'ダイサンゲン'],
    title: '大三元（ダイサンゲン・役満・鳴きOK）',
    body: '白・發・中の三元牌すべてを刻子（3枚組）にする役満です。鳴いても成立します。',
  },
  {
    keys: ['小三元', 'しょうさんげん', 'ショウサンゲン'],
    title: '小三元（ショウサンゲン・2翻＋役牌2翻＝実質4翻）',
    body: '白・發・中のうち2つを刻子、残り1つを雀頭にする役です。役牌2翻が必ず複合するため実質4翻（満貫級）になります。',
  },
  {
    keys: ['国士無双', 'こくしむそう', 'コクシムソウ'],
    title: '国士無双（コクシムソウ・役満・門前限定）',
    body: '么九牌（1・9・字牌の13種）をすべて1枚ずつ集め、そのうち1種を対子（雀頭）にする特殊役満です。',
  },
  {
    keys: ['二盃口', 'りゃんぺーこー', 'リャンペーコー'],
    title: '二盃口（リャンペーコー・3翻・門前限定）',
    body: '一盃口（同じ順子2組）を2セット揃える3翻役です。形は七対子と似ていますが、高点法により点数の高い二盃口が優先されます。',
  },
  {
    keys: ['一盃口', 'いーぺーこー', 'イーペーコー'],
    title: '一盃口（イーペーコー・1翻・門前限定）',
    body: '同じ種類・同じ数字の順子を2組揃える門前限定の1翻役です（例：234萬×2組）。平和やタンヤオと複合しやすい優秀な役です。',
  },
  {
    keys: ['三色同順', 'さんしょく', 'サンショク'],
    title: '三色同順（サンショク・門前2翻／鳴き1翻）',
    body: '萬子・筒子・索子の3種類すべてで同じ数字の順子（例：456萬・456筒・456索）を揃える役です。',
  },
  {
    keys: ['一気通貫', 'いっきつうかん', 'いっつー', 'イッツー'],
    title: '一気通貫（イッツー・門前2翻／鳴き1翻）',
    body: '同じ数牌1種類で「123・456・789」の3順子をすべて揃える役です。鳴くと1翻に食い下がります。',
  },
  {
    keys: ['対々和', 'といとい', 'トイトイ'],
    title: '対々和（トイトイ・2翻・鳴きOK）',
    body: '4つの面子をすべて刻子（同じ牌3枚組）で揃える2翻役です。ポンを活かして役牌やホンイツと合わせると高打点になります。',
  },
  {
    keys: ['ジュンチャン', 'じゅんちゃん', '純全帯么九', 'チャンタ', 'ちゃんた', '混全帯么九'],
    title: 'チャンタ（混全帯么九）／ジュンチャン（純全帯么九）',
    body: '・**チャンタ（門前2翻／鳴き1翻）**：すべての面子と雀頭に1・9・字牌が含まれる役。\n・**ジュンチャン（門前3翻／鳴き2翻）**：字牌を使わず、すべての面子と雀頭に1・9牌が含まれる上位役。',
  },
  {
    keys: ['一発', 'いっぱつ', 'イッパツ', '一発巡', '一発消し'],
    title: '一発（イッパツ・1翻）と一発巡の守備警戒',
    body: 'リーチ宣言後、誰の鳴き（ポン・チー・カン）も入らないまま1巡以内（自分の次のツモ番まで）にアガると付く1翻のボーナス役です。\n【守備の鉄則】相手のリーチ直後1巡に放銃すると一発で失点が約1.5倍以上に跳ね上がるため、押し引き境界の局面ではまず現物や安全牌で一発巡をやり過ごすのが期待値的に有利です。',
  },
  {
    keys: ['海底', 'はいてい', 'ハイテイ', '河底', 'ほうてい', 'ホウテイ'],
    title: '海底摸月（ハイテイ）／河底撈魚（ホウテイ）・各1翻',
    body: '・**海底摸月**：その局の最後のツモ牌でツモ和了すると付く1翻役。\n・**河底撈魚**：その局の最後の捨て牌でロン和了すると付く1翻役（※河底牌はポン・チー不可）。',
  },
  {
    keys: ['満貫', 'まんがん', '跳満', 'はねまん', '倍満', 'ばいまん', '三倍満', 'さんばいまん', '役満', 'やくまん'],
    title: '満貫・跳満・倍満・三倍満・役満（点数上限）',
    body: '5翻以上になると符計算が不要になり、翻数に応じた固定の高得点になります（子／親）：\n・**満貫**（5翻・4翻40符〜）：8,000 ／ 12,000\n・**跳満**（6〜7翻）：12,000 ／ 18,000\n・**倍満**（8〜10翻）：16,000 ／ 24,000\n・**三倍満**（11〜12翻）：24,000 ／ 36,000\n・**役満**（13翻〜・特殊役満）：32,000 ／ 48,000',
  },
  {
    keys: ['頭ハネ', 'あたまはね', 'ダブロン'],
    title: '頭ハネ（あたまはね）',
    body: '同じ捨て牌に対して複数人が同時にロン宣言できるとき、捨てた人から反時計回り（下家→対面→上家）で一番近い1人だけがアガリになるルールです（このアプリの4人対局も頭ハネを採用しています）。',
  },
  {
    keys: ['愚形', 'ぐけい', '良形', 'りょうけい'],
    title: '良形（リョウケイ）と愚形（グケイ）',
    body: '・**良形**：両面待ちや多面張など、待ちの種類が2種以上かつ残り枚数が広い（目安5枚以上）アガリやすい待ち。\n・**愚形**：カンチャン・ペンチャン・単騎・シャンポンなど、最大3〜4枚しかなくアガリにくい待ち。',
  },
  {
    keys: ['手出し', 'てだし', 'ツモ切り', 'つもぎり'],
    title: '手出し（てだし）とツモ切り（つもぎり）',
    body: '・**ツモ切り**：山から引いた牌をそのまま捨てること。\n・**手出し**：もともと手牌にあった牌を捨てること（引いた牌と入れ替えたサイン）。相手の河で手出しが多いほど手が進行・変化している目安になります。',
  },
  {
    keys: ['暗刻', 'あんこ', 'アンコ', '明刻', 'みんこ', '刻子', 'こーつ', 'コーツ'],
    title: '刻子（コーツ：暗刻・明刻）',
    body: '同じ牌を3枚揃えた面子（例：白・白・白）のことです。\n・**暗刻（アンコ）**：ポンせずに自力で3枚揃えた刻子（符が明刻の2倍！）\n・**明刻（ミンコ）**：ポンして作った刻子',
  },
  {
    keys: ['対子', 'といつ', 'トイツ', '雀頭', 'じゃんとう', 'アタマ'],
    title: '対子（トイツ）と雀頭（ジャントウ）',
    body: '同じ牌2枚の組を **対子（トイツ）** と呼びます。アガリ形（4面子＋1雀頭）のうち、最後の2枚組の役割になる対子を **雀頭（アタマ）** と呼びます。',
  },
  {
    keys: ['面子', 'めんつ', 'メンツ'],
    title: '面子（メンツ）',
    body: '3枚1組で完成した塊のことで、順子（連番3枚）と刻子（同じ牌3枚）の2種類があります。通常の麻雀では「4面子＋1雀頭」でアガリになります。',
  },
  {
    keys: ['么九牌', 'やおちゅう', 'ヤオチュウ', '中張牌', 'ちゅんちゃん', 'チュンチャン', '端牌'],
    title: '么九牌（ヤオチュウハイ）と中張牌（チュンチャンパイ）',
    body: '・**么九牌（1・9・字牌）**：1・9の端の数牌と、東南西北白發中の計13種類。タンヤオでは使えません。\n・**中張牌（2〜8の数牌）**：真ん中寄りの数牌。順子を作りやすくタンヤオの材料になります。',
  },
  {
    keys: ['平和', 'ぴんふ', 'ピンフ'],
    title: '平和（ピンフ・1翻・門前限定）',
    body: '「①門前」「②4面子がすべて順子」「③雀頭が役牌以外」「④最後が両面待ち」の4条件を満たす1翻役です。牌効率どおりに手を進めると最も自然に狙える王道役で、平和ツモは20符固定になります。',
  },
  {
    keys: ['タンヤオ', 'たんやお', '断么九'],
    title: '断么九（タンヤオ・1翻・鳴きOK）',
    body: '1・9・字牌を一切使わず、**2〜8の数牌だけ** でアガる1翻役です。鳴いても成立（喰いタンあり）するため、実戦で最も出現頻度が高い超重要役です。',
  },
  {
    keys: ['七対子', 'ちーといつ', 'チートイツ', 'チートイ'],
    title: '七対子（チートイツ・2翻・門前限定）',
    body: '異なる7種類の対子（2枚組×7）を揃える特殊役です。必ず25符固定（子ロン：2翻1,600／3翻3,200／4翻6,400）になります。※同じ牌4枚を2対子として使うことはできません。',
  },
  {
    keys: ['混一色', 'ほんいつ', 'ホンイツ', '清一色', 'ちんいつ', 'チンイツ'],
    title: '混一色（ホンイツ）と清一色（チンイツ）',
    body: '・**混一色**：数牌1種類＋字牌だけで揃える（門前3翻／鳴き2翻）。役牌と合わせて鳴いても満貫を狙いやすい超強力な高打点役です。\n・**清一色**：数牌1種類だけで14枚すべて揃える（門前6翻／鳴き5翻）。',
  },
  {
    keys: ['オーラス', 'おーらす'],
    title: 'オーラス（All Last）の打ち方',
    body: 'その試合の最終局（東風戦なら東4局、半荘戦なら南4局）のことです。\n・**トップ目**：無理に高打点を追わず、スピード重視（役牌ポン・喰いタン等）で局を終わらせるか、放銃回避で逃げ切る。\n・**ラス目・逆転狙い**：着順アップに必要な翻数（例：3,900／満貫）を逆算し、足りない安手仕掛けは避けてリーチ・ドラ・手役で条件を満たす。',
  },
  {
    keys: ['危険牌の先切り', '先切り', 'さきぎり', '安全牌キープ'],
    title: '危険牌の先切り（安全牌キープ）',
    body: '他家の攻撃が来る前の早い巡目のうちに **危険度の高い内側の中張牌（2〜8）を先に切り、安全度の高い端牌（1・9）や字牌を手元に残す** 現代麻雀の基本守備テクニックです。\n※「安全だから先に切る」は逆！安全牌は最後まで手元に残してこそ守備に活きます。',
  },
  {
    keys: ['ターツ落とし', 'ペンチャン落とし', 'カンチャン落とし', '外側から', '内側から'],
    title: '不要ターツ落としの切り順（内側先切り vs 外側切り）',
    body: '6ブロックから不要なペンチャン（12/89）やカンチャン（24/68）を払うときの切り順：\n・**基本（好形1シャンテン等・裏目ケア不要）**：危険度の高い **内側（2・8・4・6）から先切り** し、安全な端寄りの牌（1・9・2・8）を1巡でも長く手元に残すのが現代麻雀のセオリー。\n・**例外（タンヤオ移行・他に愚形があり変化が欲しいとき）**：1・9を外側から切って2・8の変化やタンヤオを残す。',
  },
  {
    keys: ['形式テンパイ', 'ケイテン', 'けいてん'],
    title: '形式テンパイ（ケイテン）',
    body: 'アガリ役がなくても、流局時に「あと1枚で4面子1雀頭が完成する形」を作ってノーテン罰符（1,000〜3,000点）をもらう戦術です。\n※ただし待ち牌4枚すべてを自分の手牌に持っている「純カラ」はノーテン扱いになります。',
  },
  {
    keys: ['空テン', 'カラテン', 'からてん', '純カラ', 'じゅんから'],
    title: '空テン（カラテン）と純カラ',
    body: '・**空テン**：テンパイしているが待ち牌が場に4枚すべて見えており、実際にはアガれない状態。リーチは非推奨で、ダマで手変わりや流局テンパイ維持を狙います。\n・**純カラ**：待ち牌4枚をすべて自分の手牌だけで使い切っている状態（流局時もノーテン扱い）。',
  },
  {
    keys: ['片アガリ', 'かたあがり', 'カタアガリ'],
    title: '片アガリ（片和了）',
    body: '2種類以上の待ちがあるのに、**片方の待ち牌でしかアガリ役が成立しない状態**（例：1-4萬待ちで4萬ならタンヤオ成立だが1萬だと役なし）。門前なら即リーチで解消するのが基本です。',
  },
  {
    keys: ['喰いタン', 'くいたん', 'クイタン'],
    title: '喰いタン（鳴きタンヤオ・1翻）',
    body: 'ポン・チーをして2〜8の中張牌だけでタンヤオ（1翻）を成立させる戦術です。特にドラ（赤含む）が2枚以上あるときは、門前リーチよりスピード重視で仕掛ける方が期待値が高い場面が多くなります。',
  },
  {
    keys: ['食い下がり', 'くいさがり', 'クイサガリ'],
    title: '食い下がり（鳴くと1翻下がる役）',
    body: 'ポン・チーをすると門前より1翻下がる役のことです：\n・混一色（3→2翻）／清一色（6→5翻）／純チャン（3→2翻）／三色同順・一気通貫・チャンタ（2→1翻）\n※対々和・三暗刻・小三元・役牌・タンヤオは鳴いても翻数が下がりません。',
  },
  {
    keys: ['モロ引っ掛け', 'モロひっかけ', '筋引っ掛け', '裏スジ', 'うらすじ', 'またぎ筋', '跨ぎ筋'],
    title: 'モロ引っ掛け・裏スジ・またぎ筋',
    body: '・**モロ引っ掛け**：リーチ宣言牌の筋（例：4萬切りリーチに対する1・7萬）で、通常スジよりカンチャン・ペンチャン等の放銃率がやや高め。\n・**またぎ筋**：宣言牌をまたぐ両面（例：4萬切りに対する2-5萬・3-6萬）。\n※ただし統計上は「通常の無筋4・5・6」の方が依然として危険なため、現物→字牌→壁→通常スジの優先順位を崩さないことが大切です。',
  },
  {
    keys: ['1枚目', '一枚目', '2枚目', '二枚目'],
    title: '役牌の1枚目ポン vs 2枚目ポン',
    body: '現代麻雀（統計・AI研究）では、**役牌は急所やシャンテンが進むなら1枚目から積極的にポン** するのが基本セオリーです（特にダブ東や愚形が残る手）。2枚目までスルーしてよいのは「すでに門前ピンフ・ドラありで好形が揃っている好配牌」など限られたケースです。',
  },
  {
    keys: ['二軒リーチ', '2人リーチ', '二人リーチ', '追っかけリーチ', '追いかけリーチ'],
    title: '追いかけリーチと2人リーチ（二軒リーチ）の押し引き',
    body: '・**対1人リーチ**：自分が良形テンパイ、または親・高打点なら追いかけリーチが基本有利。\n・**対2人リーチ（二軒リーチ）**：放銃リスクがほぼ倍増するため、愚形・安手テンパイはベタオリ寄りに傾きます。2人両方の共通現物・字牌・壁から徹底して守備しましょう。',
  },
];

/**
 * 質問文から麻雀用語辞典にヒットする項目を検索し、現在局面の具体例も添えて回答
 */
function answerGlossaryQuestion(question, context = {}) {
  const q = (question || '').trim();
  // 現在局面の解析を求める質問（「5ブロックで見ると？」「有効牌を教えて」「あと何枚でテンパイ？」等）は用語辞典に吸わせない
  if (
    /(で見ると|どうなる|今の|この手|分解|構成|切|有効牌|受け入れ|嬉しいツモ|候補|比較|おすすめ|一番安全|一番危険|あと何|何枚で|何手で|自風|場風|現物はある|フリテン？|アガれる)/.test(q) &&
    !/(とは|ってなに|って何|の意味|1枚目|一枚目|2枚目|二枚目|先切り|ターツ落とし)/.test(q)
  ) {
    return null;
  }
  if (/(すべき)/.test(q) && !/(1枚目|一枚目|2枚目|二枚目|とは|ってなに|って何|の意味)/.test(q)) {
    return null;
  }
  const isDefinitionQuery = /(とは|って|意味|なに|何\??$|何ですか|教えて|解説|わからな|分からな|知らない|1枚目|一枚目|2枚目|二枚目|どう対応|どうすれば|どう降り|コツ|基準|手順)/.test(q);
  const isShortTermOnly = q.length <= 10;

  if (!isDefinitionQuery && !isShortTermOnly) return null;

  // 最長一致（longest-key match）で部分一致衝突（「形式テンパイ」vs「テンパイ」、「モロ引っ掛け」vs「筋」等）を完全に防止
  let bestEntry = null;
  let bestKeyLen = 0;
  for (const entry of MAHJONG_GLOSSARY) {
    for (const k of entry.keys) {
      if (q.includes(k) && k.length > bestKeyLen) {
        bestEntry = entry;
        bestKeyLen = k.length;
      }
    }
  }
  if (bestEntry) {
    const entry = bestEntry;
    let extra = '';
    const m4 = context.match4;
    if (entry.matchSafetyLabel && m4 && m4.safetyMap && m4.threats && m4.threats.length > 0) {
      const matched = [...m4.safetyMap.entries()]
        .filter(([, info]) => info.label && info.label.includes(entry.matchSafetyLabel))
        .map(([id, info]) => `${tileToShortLabel(id)}（${info.label}）`);
      if (matched.length > 0) {
        extra = `\n\n**今のあなたの手牌での該当牌**：${matched.join('、')}`;
      }
    }
    if (entry.title.startsWith('ドラ') && context.doraIndicator !== undefined) {
      const indLbl = tileToShortLabel(context.doraIndicator);
      const doraLbl = tileToShortLabel(getDoraFromIndicator(context.doraIndicator));
      extra += `\n\n**現在の局のドラ**：ドラ表示牌が **${indLbl}** のため、ドラは **${doraLbl}** です。`;
    }
    if (entry.title.startsWith('フリテン') && m4) {
      const furiNow = Boolean(m4.isFuriten || m4.willBeFuriten);
      extra += `\n\n**現在のあなたの状態**：${
        furiNow ? '**フリテン状態（ロン不可・ツモ和了のみ）** です。' : '現在はフリテンではありません。'
      }`;
    }
    return `**【用語解説】${entry.title}**\n\n${entry.body}${extra}`;
  }
  return null;
}

/**
 * よくある麻雀ルールの自然言語質問（例：「白をポンしていたらメンゼンにはならない？」）
 */
function answerRuleQuestion(question) {
  const q = (question || '').trim();
  if (/(赤5|赤五|赤ドラ)/.test(q) && /(普通|通常|黒|どっち|比べ|切る|残す|違)/.test(q) && detectMentionedTiles(q).length === 0) {
    return [
      '**必ず「通常の5」から先に切り、「赤5（赤ドラ）」を手牌に残すのが鉄則です！**',
      '',
      '・通常5と赤5は形（受け入れ枚数・待ち・役）はまったく同じですが、**赤5を手牌に含めてアガるだけで無条件に＋1翻（赤ドラ）**が付きます',
      '・同じ5を2枚持っているときに赤5を切ってしまうのは純粋な打点損になるため、常に通常5から切る癖をつけましょう。',
    ].join('\n');
  }
  if (/(ポン|チー|鳴い|鳴く|副露)/.test(q) && /(門前|メンゼン|めんぜん|リーチ|立直|平和|ピンフ|七対子)/.test(q)) {
    return [
      '**はい、1回でもポン・チー（または大明槓）をすると「門前（メンゼン）」ではなくなります。**',
      '',
      '・一度鳴いた局は、その局が終わるまで門前には戻りません',
      '・**立直（リーチ）・平和（ピンフ）・門前清自摸和（ツモ）・一盃口・七対子** などの門前限定役は使えなくなります',
      '・代わりに **役牌・タンヤオ・混一色・対々和・一気通貫（食い下がり1翻）** などを活かしてスピード重視でアガリを目指します',
      '※例外として「暗槓（アンカン）」だけは門前が維持されます。',
    ].join('\n');
  }
  return null;
}

/**
 * 講座1ステップ（EFFICIENCY_LESSONS）をわかりやすく整形
 */
function formatEfficiencyLesson(lesson) {
  const pts = (lesson.points || []).map((p) => `・${p}`).join('\n');
  const handJa = lesson.exampleHand ? handToJapaneseString(parseHandString(lesson.exampleHand).tiles) : '';
  return [
    `**【牌効率マスター道場 ${lesson.step}】${lesson.title}**`,
    '',
    `鉄則：**${lesson.keyRule}**`,
    '',
    pts,
    handJa ? `\n例牌：${handJa}（${lesson.exampleHand}）` : '',
    lesson.exampleCaption ? `解説：${lesson.exampleCaption}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 複合形ラボの1アイテム（SHAPE_LAB_ITEMS）をわかりやすく整形
 */
function formatShapeLabItem(shape) {
  const handJa = shape.tiles ? handToJapaneseString(parseHandString(shape.tiles).tiles) : '';
  const draws = (shape.goodDraws || [])
    .map((gd) => {
      const parsed = parseHandString(gd.tile);
      const lbl = parsed.ids.length > 0 ? tileToShortLabel(parsed.ids[0]) : gd.tile;
      return `・**${lbl}** を引くと：${gd.result}`;
    })
    .join('\n');
  return [
    `**【複合形＆変化ラボ】${shape.name}**（${shape.category}）`,
    handJa ? `形：${handJa}（${shape.tiles}）` : '',
    '',
    shape.summary,
    '',
    '**有効なツモと変化パターン**',
    draws,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 座学・役・点数タブ専用の無料内蔵回答エンジン
 */
function answerStudyLocalQuestion(question, study, context = {}) {
  const q = (question || '').trim();

  // 挨拶・お礼
  if (/^(ありがとう|なるほど|わかった|分かった|了解|おけ|ok|OK|すごい|たしかに)/.test(q)) {
    return `どういたしまして！現在開いている「**${study.subLabel || study.chapterTitle}**」について、気になる用語やステップがあれば何でも聞いてください。`;
  }

  // 0. 牌効率マスター道場（または道場に関する質問全般）
  const lessons = study.lessons || [];
  const allShapes = study.allShapes || [];

  // 0-1. 「STEP 1」〜「STEP 7」の明示指定
  const stepMatch = q.match(/(?:STEP|step|ステップ|第)\s*([1-7１-７])|([1-7１-７])(?:番目|つ目|ステップ)/);
  if (stepMatch && lessons.length > 0) {
    const rawNum = stepMatch[1] || stepMatch[2];
    const idx = Number(rawNum.replace(/[１-７]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))) - 1;
    if (lessons[idx]) {
      return formatEfficiencyLesson(lessons[idx]);
    }
  }

  // 0-2. 特定の複合形名に対する詳細解説（ラボ表示中や複合形への質問）
  const shapeMatchers = [
    { id: 'nakabukure', re: /中ぶくれ|なかぶくれ|4556/ },
    { id: 'yonren', re: /4連形|四連形|よんれん|3456/ },
    { id: 'aryanmen', re: /亜両面|ありゃんめん|4566/ },
    { id: 'ryankan', re: /リャンカン|りゃんかん|両嵌|357/ },
    { id: 'sanmenchan', re: /5枚連続|五枚連続|3面張|三面張|34567/ },
    { id: 'ankoryanmen', re: /暗刻.*両面|アンコ両面|あんこりゃんめん|45666/ },
    { id: 'nidouke', re: /二度受け|にどうけ|2356/ },
  ];
  if (study.chapterId === 'efficiency' && allShapes.length > 0) {
    // 複合形ラボ表示中で「この形」「今の形」「どの牌」「変化」「コツ」など現在選択中の形への質問
    if (study.dojoTab === 'shapelab' && study.activeShape) {
      const explicitShape = shapeMatchers.find((sm) => sm.re.test(q));
      if (explicitShape) {
        const hit = allShapes.find((s) => s.id === explicitShape.id);
        if (hit) return formatShapeLabItem(hit);
      }
      if (/(一覧|全部|まとめ|7つ|6パターン|他の|違い|比較)/.test(q)) {
        const list = allShapes
          .map((s, i) => `${i + 1}. **${s.name}**［${s.category}］：${s.summary}`)
          .join('\n');
        return `**【複合形＆変化ラボ：全${allShapes.length}パターンまとめ】**\n\n${list}\n\n気になる形があれば「中ぶくれ形を詳しく」「4連形とは？」のように聞いてみてください！`;
      }
      if (/(この形|今の|ポイント|変化|どの牌|引く|ツモ|コツ|壊さない|実戦|解説|教えて|わかりやすく|簡単に)/.test(q)) {
        return formatShapeLabItem(study.activeShape);
      }
    }

    // 有効牌カウントドリル表示中の質問
    if (study.dojoTab === 'drill' && study.activeDrill) {
      const ad = study.activeDrill;
      const d = ad.drill;
      const uke = ad.ukeire;
      const ukeList = uke ? formatUkeireSummary(uke.ukeireTiles, 14) : '';

      // 答えを見ずにヒントを求める質問（未回答のとき）
      if (/(ヒント|答え.*見ず|ネタバレ|考え方|コツ)/.test(q) && ad.selected === null) {
        const handJa = ad.handJa || handToJapaneseString(parseHandString(d.hand13).tiles);
        return [
          `**【有効牌カウントドリル 第${ad.index + 1}問のヒント】${d.title}**`,
          `手牌（13枚）：${handJa}`,
          '',
          '数える手順のコツ：',
          '① まず **すでに完成している面子（3枚組）** と **雀頭（対子）** を脇に避けて残りのパーツだけを見ます',
          '② 残ったターツごとに「何が入ればシャンテンが進むか」を書き出します（両面は2種8枚、カンチャンは1種4枚）',
          '③ **同じ牌が2つのターツで重複（二度受け）していないか**、また **自分の手牌ですでに使っている枚数** を引き忘れていないかチェックしましょう！',
          '',
          '※答えと全有効牌一覧を知りたいときは「答えを教えて」「有効牌を解説して」と聞いてください。',
        ].join('\n');
      }

      if (/(数え方|有効牌|受け入れ|答え|正解|解説|何枚|ブロック|分解|この問題|今の問題|教えて|わかりやすく|簡単に|どう)/.test(q)) {
        const handJa = ad.handJa || handToJapaneseString(parseHandString(d.hand13).tiles);
        const answerText = d.options[d.answerIdx];
        return [
          `**【有効牌カウントドリル 第${ad.index + 1}問 解説】${d.title}**`,
          `手牌（13枚）：${handJa}（${d.hand13}）`,
          '',
          `正解：**${answerText}**（数理検算：${uke ? `${uke.ukeireKinds}種 ${uke.ukeireCount}枚` : answerText}）`,
          `解説：${d.explanation}`,
          ukeList ? `\n有効牌の内訳：${ukeList}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
    }
  }

  // 0-3. 牌効率マスター道場（7ステップ講座のトピック自動マッチ）
  if (lessons.length > 0) {
    const lessonMatchers = [
      { idx: 0, re: /5ブロック|５ブロック|五ブロック|6ブロック|６ブロック|ターツオーバー|ブロック不足|ブロック理論|ブロック数/ },
      { idx: 1, re: /孤立牌|浮き牌|3・7|3と7|３・７|３と７|なぜ3|なんで3|1・9|端牌|オタ風|切る順番/ },
      { idx: 2, re: /二度受け|にどうけ|ターツの強さ|ターツ比較|カンチャン.*ペンチャン|両面.*カンチャン/ },
      { idx: 3, re: /複合形|6パターン|中ぶくれ|4連形|四連形|亜両面|リャンカン|アンコ両面|5枚連続|3面張/ },
      { idx: 4, re: /完全イーシャンテン|完全1シャンテン|ヘッドレス|くっつき|3大最強|イーシャンテン.*最強/ },
      { idx: 5, re: /良形率|受け入れ枚数|待ちの質|どっちが大事|枚数.*良形|良形.*枚数/ },
      { idx: 6, re: /ドラ.*バランス|手役.*牌効率|黄金比|ドラ.*残す|遠い役|三色.*受け入れ/ },
    ];

    // 明確に複合形単体の名前を聞いた場合は、7ステップより詳しい複合形ラボの詳細を返す
    if (allShapes.length > 0 && !/(6パターン|まとめ|一覧|ステップ|STEP)/.test(q)) {
      const explicitShape = shapeMatchers.find((sm) => sm.re.test(q));
      if (explicitShape && !/(とは|ってなに|って何)$/.test(q)) {
        const hit = allShapes.find((s) => s.id === explicitShape.id);
        if (hit) return formatShapeLabItem(hit);
      }
    }

    for (const lm of lessonMatchers) {
      if (lm.re.test(q) && lessons[lm.idx]) {
        return formatEfficiencyLesson(lessons[lm.idx]);
      }
    }

    if (
      study.chapterId === 'efficiency' &&
      /(牌効率マスター道場|道場|全体|まとめ|一覧|概要|何から|進め方|おすすめ|勉強法|このページ|教えて|わかりやすく|簡単に|要点|ポイント|解説|内容|今見て|ここ)/.test(q)
    ) {
      const roadmap = lessons.map((ls) => `・**${ls.step}**：${ls.title}（${ls.keyRule}）`).join('\n');
      return [
        '**【牌効率マスター道場 全体ガイド】**',
        '',
        'この道場は **① 7ステップ講座 → ② 複合形＆変化ラボ → ③ 有効牌カウントドリル（6問）** の順で進めると効率よく定着します。',
        '',
        '**7ステップ講座の要点一覧**',
        roadmap,
        '',
        '気になる項目があれば「STEP 2を詳しく」「二度受けの罠を教えて」「中ぶくれ形とは？」のように聞いてください！',
      ].join('\n');
    }
  }

  // 1. 「2. 麻雀が『強い』とは？」章
  if (study.chapterId === 'essence' && study.sections?.length > 0) {
    if (/(スタッツ|和了率|放銃率|目安|何%|数値)/.test(q)) {
      return '**【強者のスタッツ目安（4人麻雀）】**\n\n・**和了率**：21〜24%\n・**放銃率**：11〜13%\n・**健康診断ライン**：「和了率 − 放銃率 ≧ 10%」\n\nアガリを増やすだけでなく、放銃を11〜13%台に抑える守備力との両立が強者の共通点です。';
    }
    if (/(5大能力|五大能力|必要な力|スキル|何が大事|まとめ|ポイント|教えて|わかりやすく|簡単に|このページ|強い|本質|期待値|解説|内容|今見て|ここ)/.test(q)) {
      const secLines = study.sections
        .map((s) => {
          const body = (s.body || []).join('\n');
          const bullets = (s.bullets || []).map((b) => `・${b}`).join('\n');
          const callout = s.callout ? `\n**${s.callout.title}**：${s.callout.text}` : '';
          return `**${s.heading}**\n${[body, bullets, callout].filter(Boolean).join('\n')}`;
        })
        .join('\n\n');
      return `**【座学：${study.chapterTitle}】**\n\n${secLines}`;
    }
  }

  // 2. 「3. 役一覧」章
  if (study.chapterId === 'yaku' && study.allYaku?.length > 0) {
    // 特定の役名が質問に含まれていれば詳細を返す
    for (const y of study.allYaku) {
      const baseName = y.name.replace(/（.*?）/g, '');
      const kanaMatch = y.name.match(/（(.+?)）/);
      const kana = kanaMatch ? kanaMatch[1] : '';
      if ((baseName && q.includes(baseName)) || (kana && q.includes(kana))) {
        const handJa = y.example ? handToJapaneseString(parseHandString(y.example).tiles) : '';
        return [
          `**【役解説】${y.name}**（${y.han}／${y.naki}）`,
          `実戦頻度：${y.freq} ／ 分類：${y.tier}`,
          '',
          y.desc,
          handJa ? `\n完成例：${handJa}（${y.example}）` : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
    }
    if (/(必須4役|まず覚え|最初|おすすめ|初心者|よく出る|頻出|まとめ|一覧|ポイント|教えて|わかりやすく|簡単に|解説|内容|今見て|ここ)/.test(q)) {
      const must4 = study.allYaku.filter((y) => y.tier === '必須4役');
      const list = must4.map((y) => `・**${y.name}**（${y.han}・${y.naki}）：${y.desc}`).join('\n');
      return [
        '**【まず覚えるべき必須4役】**',
        '実戦の8割以上はこの4役（＋ツモ・七対子・混一色）で決まります。',
        '',
        list,
        '',
        '特定の役について詳しく知りたいときは「平和とは？」「混一色の条件は？」のように聞いてください！',
      ].join('\n');
    }
    if (/(鳴き|副露|鳴いて)/.test(q)) {
      const openOk = study.allYaku.filter((y) => !y.naki.includes('門前限定'));
      const list = openOk.slice(0, 10).map((y) => `・**${y.name}**（${y.han}・${y.naki}）`).join('\n');
      return `**【鳴いても成立する主な役】**\n\n${list}\n\n※「食い下がり」がある役（三色・一通・混一色・チャンタ等）は、鳴くと門前より1翻下がります。`;
    }
  }

  // 3. 「4. 点数計算＆早見表・クイズ」章
  if (study.chapterId === 'scoring' && study.scoring) {
    const sc = study.scoring;
    if (/(クイズ|この問題|今の問題|答え|正解|ヒント)/.test(q) && sc.activeQuiz) {
      const qz = sc.activeQuiz;
      const handJa = handToJapaneseString(parseHandString(qz.hand).tiles);
      if (/(ヒント|答え.*見ず)/.test(q) && sc.quizSelected === null) {
        return [
          `**【点数計算クイズ 第${sc.quizIndex + 1}問のヒント】**`,
          `問題：${qz.question}`,
          `手牌：${handJa}`,
          '',
          'ヒント：① まず役とドラを数えて「翻数」を確定させましょう（5翻以上なら符計算不要で満貫〜）。',
          '② 4翻以下なら「20符（平和ツモ）・25符（七対子）・30符（標準）・40符（門前ロン＋暗刻/愚形）」のどれに当てはまるか確認しましょう！',
        ].join('\n');
      }
      return [
        `**【点数計算クイズ 第${sc.quizIndex + 1}問 解説】**`,
        `問題：${qz.question}`,
        `手牌：${handJa}`,
        `正解：**${qz.options[qz.answerIdx]}**`,
        `解説：${qz.explanation}`,
      ].join('\n');
    }
    if (/(符|20符|25符|30符|40符|覚え方|コツ|計算機|今の設定|早見表|ポイント|教えて|わかりやすく|簡単に|解説|内容|今見て|ここ)/.test(q)) {
      const calcLine = sc.invalidComboReason
        ? `現在の計算機設定（${sc.calcDealer ? '親' : '子'}・${sc.calcTsumo ? 'ツモ' : 'ロン'}・${sc.calcHan}翻${sc.calcFu}符）：ルール上存在しない組み合わせ（${sc.invalidComboReason}）`
        : `現在の計算機設定（${sc.calcDealer ? '親' : '子'}・${sc.calcTsumo ? 'ツモ' : 'ロン'}・${sc.calcHan}翻${sc.calcHan >= 5 ? '' : `${sc.calcFu}符`}）：**${sc.calcResult?.text || '-'}**（合計 ${sc.calcResult?.total?.toLocaleString() || '-'}点）`;
      return [
        '**【点数計算の最短マスター法：よく出る4つの符】**',
        '・**20符**：平和ツモ専用（例：子3翻20符＝700/1,300）',
        '・**25符**：七対子専用（子ロン：1,600 → 3,200 → 6,400）',
        '・**30符**：最も標準的（子ロン：1,000 → 2,000 → 3,900 → 7,700）',
        '・**40符**：門前ロンで暗刻やカンチャン/単騎が1つでもある形（子ロン：1,300 → 2,600 → 5,200 → 満貫8,000）',
        '※5翻以上は符計算不要（満貫8,000 / 跳満12,000 / 倍満16,000 / 三倍満24,000 / 役満32,000、親は1.5倍）',
        '',
        calcLine,
      ].join('\n');
    }
  }

  // 4. 「5. 守備（ベタオリ）＆押し引き入門」章
  if (study.chapterId === 'defense' && study.sections?.length > 0) {
    if (/(安全度|ランキング|順位|ベタオリ|押し引き|3原則|三原則|基本|基準|ポイント|教えて|わかりやすく|簡単に|このページ|解説|内容|今見て|ここ)/.test(q)) {
      const secLines = study.sections
        .map((s) => {
          const bullets = (s.bullets || []).map((b) => `・${b}`).join('\n');
          const callout = s.callout ? `**${s.callout.title}**\n${s.callout.text}` : '';
          return `**${s.heading}**\n${[bullets, callout].filter(Boolean).join('\n')}`;
        })
        .join('\n\n');
      return `**【座学：${study.chapterTitle}】**\n\n${secLines}`;
    }
  }

  // 5. 麻雀用語辞典へフォールバック
  const glossaryAnswer = answerGlossaryQuestion(q, context);
  if (glossaryAnswer) {
    return glossaryAnswer;
  }

  // 6. 座学コーナー用の誠実な案内（一人麻雀の話は一切出さない）
  const examples =
    study.chapterId === 'efficiency'
      ? [
          '・「**牌効率マスター道場のまとめを教えて**」「**STEP 2を詳しく**」',
          '・「**なぜ3・7の孤立牌が最強なの？**」「**二度受けの罠とは？**」',
          '・「**中ぶくれ形の変化は？**」「**このドリルの数え方を教えて**」',
        ]
      : [
          '・「**このページのポイントを教えて**」',
          '・「**必須4役を教えて**」「**30符と40符の違いは？**」「**筋とは？**」',
        ];

  return [
    `現在「**${study.subLabel || study.chapterTitle}**」を表示中ですが、**内蔵解説モード（APIキーなし）**では「${q}」にうまく答えられませんでした。`,
    '',
    '内蔵モードでは以下のような聞き方に対応しています：',
    ...examples,
    '',
    '※どんな言葉でも自由に質問したい場合は、右上の **「設定」** から Google AI Studio の **無料APIキー（課金不要）** を入れるか、右上の **「内容コピー」** を押して普段の Gemini に貼り付けて質問できます。',
  ].join('\n');
}

/**
 * 完全無料の内蔵会話コーチ（座学・用語辞典・文脈・直前打牌・2牌比較・自然な日本語質問に対応）
 */
export function answerLocalQuestion(question, analysis, chosenDiscardId = null, context = {}) {
  const q = (question || '').trim();
  const lastDiscard = context.lastDiscard || null; // { turn, tileId, analysis, context }
  const m4 = context.match4;

  // 0. よくあるルール質問を最優先で回答
  const ruleAnswer = answerRuleQuestion(q);
  if (ruleAnswer) {
    return ruleAnswer;
  }

  // 0.5 座学・役・点数タブ表示中は座学専用コンテキストで回答（一人麻雀などの他タブに引っ張られない）
  if (context.study) {
    return answerStudyLocalQuestion(q, context.study, context);
  }

  // 0.8 麻雀用語辞典
  const glossaryAnswer = answerGlossaryQuestion(q, context);
  if (glossaryAnswer) {
    return glossaryAnswer;
  }

  // 1. 鳴き・ロンプロンプト中の質問（前巡の古い14枚解析を誤って参照しないよう最優先で回答！）
  if (m4 && m4.pendingClaim) {
    const cl = m4.pendingClaim;
    const tLabel = tileToShortLabel(cl.tile.id, cl.tile.isRed);
    const asksClaimOrCurrent =
      /(鳴|ポン|チー|スルー|ロン|どう|すべき|いい|良い|簡単|一言|つまり|押|引|オリ|安全|危|有効牌|受け入れ|役|打点|候補|比較|おすすめ|解説|なんで|なぜ|ブロック)/.test(
        q
      );
    if (asksClaimOrCurrent) {
      return [
        `**【鳴き・ロン判断】${cl.callAdvice.label}**`,
        '',
        `対象牌：**${tLabel}**（現在は鳴き・ロン判断中のため手牌は13枚です）`,
        `理由：${cl.callAdvice.reason}`,
      ].join('\n');
    }
  }

  // 2. 「一つ前」「1つ前」「さっきの打牌」「前の手」「直前の打牌評価」→ 直前打牌を詳細評価！
  const mentionedTiles = detectMentionedTiles(q);
  const asksAboutPreviousWord =
    /(一つ前|ひとつ前|1つ前|１つ前|さっき|前の|直前|切った牌|切った打牌|だめだっ|ダメだっ|悪かった|ミス|ロス|前の1打|さっきの1打)/.test(q);
  const asksAboutPrevious = Boolean(lastDiscard) && asksAboutPreviousWord;

  // まだ1打も切っていない1巡目（または何切る未解答）で「1つ前の打牌を評価」を押された場合の誠実な案内
  if (asksAboutPreviousWord && !lastDiscard && mentionedTiles.length === 0) {
    if (chosenDiscardId !== null && analysis) {
      return explainAnalysis(analysis, chosenDiscardId, context);
    }
    return 'まだこの局で打牌していないため、1つ前の打牌データがありません。まず手牌から1枚切ってみると、その打牌の評価と最善手との比較ができるようになります。';
  }

  if (asksAboutPrevious && (mentionedTiles.length === 0 || mentionedTiles.includes(lastDiscard.tileId))) {
    const prevM4 = lastDiscard.context?.match4;
    const prevWasRiichi = Boolean(lastDiscard.wasRiichiBefore || lastDiscard.context?.isRiichi || prevM4?.riichiFlags?.[0]);
    if (prevWasRiichi) {
      return `**1つ前の打牌（${lastDiscard.turn}巡目：${tileToShortLabel(lastDiscard.tileId)}ツモ切り）**\n\nすでにリーチ宣言済みだったため、一番右のツモ牌を切るしかできない強制打牌でした（評価対象外です）。アガリ牌のツモを待ちましょう。`;
    }
    if (lastDiscard.wastedRedFive) {
      return `**1つ前の打牌評価（${lastDiscard.turn}巡目：赤${tileToShortLabel(lastDiscard.tileId)}切り）— 赤ドラ損注意**\n\n手牌に通常の **${tileToShortLabel(lastDiscard.tileId)}** が残っていたのに、**赤5（ドラ＋1翻）** の方を切ってしまいました！同じ5を切るなら通常5から切り、赤5を残すだけで打点が1翻アップします。`;
    }

    const prevAna = lastDiscard.analysis;
    const prevCand = prevAna.candidates.find((c) => c.discard === lastDiscard.tileId);
    if (prevCand) {
      // ベタオリ推奨局面だった場合は「守備評価」を最優先にし、安全牌切りを牌効率ロスで批判しない！
      if (prevM4 && prevM4.threats && prevM4.threats.length > 0 && prevM4.pushFold?.stance === 'BETAORI') {
        const pf = prevM4.pushFold;
        const safeInfo = prevM4.safetyMap?.get(lastDiscard.tileId);
        const recLabel = tileToShortLabel(pf.recommendedDiscard);
        const recSafe = prevM4.safetyMap?.get(pf.recommendedDiscard);
        const cutLabel = tileToShortLabel(lastDiscard.tileId);
        const recScore = recSafe ? recSafe.score : 0;
        if (safeInfo && (safeInfo.score >= 70 || lastDiscard.tileId === pf.recommendedDiscard || safeInfo.score >= recScore)) {
          return [
            `**1つ前の打牌評価（${lastDiscard.turn}巡目：${cutLabel}切り）— 好守備 ◎**`,
            '',
            `・当時の押し引き判定：**${pf.stanceLabel}**`,
            `・切った **${cutLabel}** の安全度：**${safeInfo.label}（${safeInfo.score}/100点）** — ${safeInfo.reason}`,
            '',
            `相手リーチに対して放銃リスクをしっかり抑えた素晴らしいベタオリ判断です！牌効率より安全度を優先したのは完全に正解でした。`,
          ].join('\n');
        }
        return [
          `**1つ前の打牌評価（${lastDiscard.turn}巡目：${cutLabel}切り）— 放銃リスク注意**`,
          '',
          `・当時の押し引き判定：**${pf.stanceLabel}**`,
          `・切った **${cutLabel}** の安全度：${safeInfo ? `**${safeInfo.label}（${safeInfo.score}/100点）** — ${safeInfo.reason}` : '危険牌'}`,
          `・当時の最安全候補：**${recLabel}切り**${recSafe ? `（${recSafe.label} / ${recSafe.score}点）` : ''}`,
          '',
          `ベタオリ推奨局面では、手牌の形を崩してでも最安全牌（${recLabel}）から切る方が長期的に大きく得になります。`,
        ].join('\n');
      }

      // 回し打ち（MAWASHI）推奨局面で推奨の安全牌を切った場合は「好回し打ち」として称賛し、牌効率ロスで批判しない！
      if (prevM4 && prevM4.threats && prevM4.threats.length > 0 && prevM4.pushFold?.stance === 'MAWASHI') {
        const pf = prevM4.pushFold;
        const safeInfo = prevM4.safetyMap?.get(lastDiscard.tileId);
        const recSafe = prevM4.safetyMap?.get(pf.recommendedDiscard);
        const cutLabel = tileToShortLabel(lastDiscard.tileId);
        const recLabel = tileToShortLabel(pf.recommendedDiscard);
        if (lastDiscard.tileId === pf.recommendedDiscard || (safeInfo && safeInfo.score >= 70 && !prevCand.isShantenBack)) {
          return [
            `**1つ前の打牌評価（${lastDiscard.turn}巡目：${cutLabel}切り）— 好回し打ち ◎**`,
            '',
            `・当時の押し引き判定：**${pf.stanceLabel}**`,
            `・切った **${cutLabel}** の安全度：${safeInfo ? `**${safeInfo.label}（${safeInfo.score}/100点）** — ${safeInfo.reason}` : '安全寄り'}`,
            `・形と有効牌：${SHANTEN_LABEL(prevCand.shanten)}（有効牌 ${prevCand.ukeireKinds}種${prevCand.ukeireCount}枚）`,
            '',
            `相手の攻撃に対してリスクを抑えながらしっかり手を維持した的確な回し打ち判断です！`,
          ].join('\n');
        }
        if (safeInfo && safeInfo.score < 45 && recSafe && recSafe.score >= 70) {
          return [
            `**1つ前の打牌評価（${lastDiscard.turn}巡目：${cutLabel}切り）— 放銃リスク注意**`,
            '',
            `・当時の押し引き判定：**${pf.stanceLabel}**`,
            `・切った **${cutLabel}** の安全度：**${safeInfo.label}（${safeInfo.score}/100点）** — ${safeInfo.reason}`,
            `・当時の安全回し打ち候補：**${recLabel}切り**（${recSafe.label} / ${recSafe.score}点）`,
            '',
            `相手が攻めている局面では、危険牌の${cutLabel}を押すよりも、安全度の高い **${recLabel}** で形を保ちながら回す方が期待値的に有利でした。`,
          ].join('\n');
        }
      }

      let pfNote = '';
      if (prevM4 && prevM4.threats && prevM4.threats.length > 0 && prevM4.pushFold) {
        const safeInfo = prevM4.safetyMap?.get(lastDiscard.tileId);
        pfNote = `\n・当時の押し引き判定：**${prevM4.pushFold.stanceLabel}**（推奨：**${tileToShortLabel(prevM4.pushFold.recommendedDiscard)}切り**）${
          safeInfo ? `\n・切った ${tileToShortLabel(lastDiscard.tileId)} の安全度：**${safeInfo.label}（${safeInfo.score}/100点）**` : ''
        }\n`;
      }
      return `**1つ前の打牌評価（${lastDiscard.turn}巡目：${tileToShortLabel(lastDiscard.tileId)}切り）**${pfNote}\n${explainTileDifference(
        prevCand,
        prevAna.bestCandidate,
        prevAna,
        lastDiscard.context || context
      )}`;
    }
  }

  // 2.5 局終了・東風戦終了時（直前打牌の評価・用語解説以外は終局案内を返し、古い打牌助言を防ぐ）
  if (m4 && (m4.phase === 'round_over' || m4.phase === 'match_over')) {
    return explainAnalysis(analysis, chosenDiscardId, context);
  }

  // 3. 質問の中に「牌の名前」が含まれている場合（最優先でその牌について会話する！）
  if (mentionedTiles.length >= 1) {
    // 通常5と赤5の比較質問（「5萬と赤5萬の違いは？」）
    if (mentionedTiles.length === 1 && /(赤5|赤五|0[mps])/.test(q) && /(違|どっち|比べ)/.test(q)) {
      const lbl = tileToShortLabel(mentionedTiles[0]);
      return `**通常${lbl}** と **赤${lbl}** は形（受け入れ枚数や待ち）はまったく同じですが、**赤${lbl}はアガリ時に＋1翻の赤ドラ** になります。\n\n同じ5を切るなら必ず **通常${lbl}から切り、赤${lbl}を手牌に残す** のが鉄則です！`;
    }

    // まず現在の手牌にあるか、直前打牌（lastDiscard）の局面にあるかチェック
    let targetAnalysis = analysis;
    let targetContext = context;
    let prefix = '';

    const inCurrent = (id) => targetAnalysis && targetAnalysis.candidates.some((c) => c.discard === id);
    const isCurrentForbiddenOrOpen = (id) => {
      const inHand = (context.handTiles || []).some((t) => (typeof t === 'number' ? t : t.id) === id);
      const isForbidden = Boolean(inHand && m4?.forbiddenDiscardIds?.has(id));
      const isOpenTile = Boolean(
        m4?.openMelds?.some((om) => (om.tiles || []).some((t) => (typeof t === 'number' ? t : t.id) === id))
      );
      return isForbidden || isOpenTile;
    };
    const inPrev = (id) =>
      lastDiscard && lastDiscard.analysis && lastDiscard.analysis.candidates.some((c) => c.discard === id);

    // 質問された牌が今の手牌になく（食い替え禁止・副露牌でもなく）、直前に切った局面にあるなら自動でそちらを参照！
    const switchedToPrev =
      !inCurrent(mentionedTiles[0]) && !isCurrentForbiddenOrOpen(mentionedTiles[0]) && inPrev(mentionedTiles[0]);
    if (switchedToPrev) {
      targetAnalysis = lastDiscard.analysis;
      targetContext = lastDiscard.context || context;
      prefix = `**直前の ${lastDiscard.turn}巡目の局面**について回答します。\n\n`;
    }

    if (!targetAnalysis) {
      return '現在解析できる手牌がありません。手牌を開いた状態で聞いてみてください！';
    }

    // 現在局面でツモ和了完成中・またはリーチ宣言済み（ツモ切り固定）のときに牌を聞かれた場合
    if (!switchedToPrev) {
      if (targetAnalysis.isAgari && (!m4 || m4.canTsumo)) {
        return 'すでに **ツモアガリ形が完成** しているため、ここから牌を切る必要はありません！「ツモ和了」ボタンからアガリを宣言しましょう。';
      }
      const curRiichiLocked = Boolean(context.isRiichi || m4?.riichiFlags?.[0]);
      if (curRiichiLocked) {
        const tid0 = mentionedTiles[0];
        const tsumoId = context.tsumoTileId ?? m4?.tsumoTileId ?? null;
        if (tsumoId !== null && tid0 === tsumoId) {
          return `すでにリーチ宣言済みのため、今ツモってきた **${tileToShortLabel(tid0)}** をそのままツモ切りするしかできません（手牌は変更不可です）。`;
        }
        return `すでに **リーチ宣言済み** のため、手牌の **${tileToShortLabel(tid0)}** を切ることはできません。一番右のツモ牌${
          tsumoId !== null ? `（${tileToShortLabel(tsumoId)}）` : ''
        }をツモ切りしてアガリ牌を待ちましょう。`;
      }
    }

    // 2つの牌が挙げられている場合（「西と發の違いは？」「3pと7sどっちがいい？」）
    if (mentionedTiles.length >= 2) {
      const c1 = targetAnalysis.candidates.find((c) => c.discard === mentionedTiles[0]);
      const c2 = targetAnalysis.candidates.find((c) => c.discard === mentionedTiles[1]);
      if (c1 && c2) {
        const targetM4 = targetContext.match4;
        // ベタオリ／安全回し打ち推奨局面では相手脅威に対する守備安全度を最優先して比較する！
        if (
          targetM4 &&
          targetM4.threats?.length > 0 &&
          (targetM4.pushFold?.stance === 'BETAORI' || targetM4.pushFold?.stance === 'MAWASHI') &&
          targetM4.safetyMap?.has(c1.discard) &&
          targetM4.safetyMap?.has(c2.discard)
        ) {
          const s1 = targetM4.safetyMap.get(c1.discard);
          const s2 = targetM4.safetyMap.get(c2.discard);
          const isBetaori = targetM4.pushFold.stance === 'BETAORI';
          const isRecMatch =
            c1.discard === targetM4.pushFold.recommendedDiscard || c2.discard === targetM4.pushFold.recommendedDiscard;
          if (isBetaori || isRecMatch || Math.abs(s1.score - s2.score) >= 25) {
            const pick1 =
              c1.discard === targetM4.pushFold.recommendedDiscard
                ? true
                : c2.discard === targetM4.pushFold.recommendedDiscard
                ? false
                : s1.score >= s2.score;
            const safer = pick1 ? { c: c1, s: s1 } : { c: c2, s: s2 };
            const riskier = pick1 ? { c: c2, s: s2 } : { c: c1, s: s1 };
            return [
              `${prefix}今は **${targetM4.pushFold.stanceLabel}** の局面のため、安全面を含めて比べると **${tileToShortLabel(safer.c.discard)}切り** の方が${isBetaori ? '圧倒的に' : ''}有利です！`,
              '',
              `・**${tileToShortLabel(safer.c.discard)}**：安全度 **${safer.s.label}（${safer.s.score}点）** — ${safer.s.reason}（有効牌${safer.c.ukeireCount}枚）`,
              `・**${tileToShortLabel(riskier.c.discard)}**：安全度 **${riskier.s.label}（${riskier.s.score}点）** — ${riskier.s.reason}（有効牌${riskier.c.ukeireCount}枚）`,
              '',
              isBetaori
                ? `相手リーチ中は自分の受け入れよりも放銃回避が最優先なので、安全な **${tileToShortLabel(safer.c.discard)}** を選びましょう。`
                : `相手が攻めている今は、危険な **${tileToShortLabel(riskier.c.discard)}** を押すより、安全度の高い **${tileToShortLabel(safer.c.discard)}** でリスクを抑えながら手を進める（回し打ち）方が期待値が高いです。`,
            ].join('\n');
          }
        }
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
      // 食い替え禁止牌が今の手牌にある場合はルールを正確に伝える
      const forbiddenSet = targetContext.match4?.forbiddenDiscardIds;
      const inHand = (targetContext.handTiles || []).some((t) => (typeof t === 'number' ? t : t.id) === tid);
      if (inHand && forbiddenSet && forbiddenSet.has(tid)) {
        const curBest = targetAnalysis.bestCandidate ? tileToShortLabel(targetAnalysis.bestCandidate.discard) : '';
        return `**${tileToShortLabel(tid)}** は今の手牌にありますが、鳴いた直後の **「食い替え禁止」ルール** に該当するため、この巡目は切れません。別の牌を選んでください${curBest ? `（おすすめは **${curBest}切り** です）` : ''}。`;
      }
      // すでに副露（ポン/チー）で晒している牌を聞かれた場合
      const openMelds = targetContext.match4?.openMelds || [];
      const inOpenMeld = openMelds.some((m) =>
        (m.tiles || []).some((t) => (typeof t === 'number' ? t : t.id) === tid)
      );
      if (inOpenMeld) {
        const curBest = targetAnalysis.bestCandidate ? tileToShortLabel(targetAnalysis.bestCandidate.discard) : '';
        return `**${tileToShortLabel(tid)}** はすでに副露（ポン・チー）で場に晒しているため、手牌から切ることはできません。残りの手牌から選びましょう${curBest ? `（今のおすすめは **${curBest}切り** です）` : ''}。`;
      }
      // 河やドラにあるかもしれない／単純に手牌にないことを丁寧に伝える
      const curBest = targetAnalysis.bestCandidate ? tileToShortLabel(targetAnalysis.bestCandidate.discard) : '';
      return `今の14枚の手牌には **${tileToShortLabel(tid)}** は入っていませんでした（すでに切った牌や別の牌の見間違いでしょうか？）。\n\n今の手牌にある牌で「〇〇はどう？」「何で〇〇がだめなの？」と聞いていただければすぐお答えします！${curBest ? `（今のおすすめは **${curBest}切り** です）` : ''}`;
    }

    // 「安全？危ない？」と守備だけを聞いた場合
    if (/(危|安全|通る|当たる|ロン|放銃)/.test(q) && targetContext.match4?.safetyMap?.has(tid)) {
      const s = targetContext.match4.safetyMap.get(tid);
      return `${prefix}**${tileToShortLabel(tid)} の守備安全度：${s.label}（${s.score} / 100点）**\n\n・理由：${s.reason}\n・ちなみに牌効率面では **${cand.gradeLabel}**（有効牌 ${cand.ukeireCount}枚）です。`;
    }

    // ベタオリ／安全回し打ち推奨局面では守備の観点（押し引き方針）を先頭で説明して矛盾を防ぐ
    const targetM4 = targetContext.match4;
    if (
      targetM4 &&
      targetM4.threats?.length > 0 &&
      (targetM4.pushFold?.stance === 'BETAORI' || targetM4.pushFold?.stance === 'MAWASHI') &&
      targetM4.safetyMap?.has(tid)
    ) {
      const pf = targetM4.pushFold;
      const s = targetM4.safetyMap.get(tid);
      const recLabel = tileToShortLabel(pf.recommendedDiscard);
      const recSafe = targetM4.safetyMap.get(pf.recommendedDiscard);
      if (pf.stance === 'BETAORI') {
        if (tid === pf.recommendedDiscard || s.score >= 80) {
          return `${prefix}**${tileToShortLabel(tid)}切りは、このベタオリ局面で非常に良い守備打牌です！**\n\n・安全度：**${s.label}（${s.score}/100点）** — ${s.reason}\n・相手がリーチ中の今はアガリよりも放銃回避が最優先のため、牌効率よりも安全度を優先して **${tileToShortLabel(tid)}** を切るのが正解です。`;
        }
        return `${prefix}今は **${pf.stanceLabel}** の局面のため、**${tileToShortLabel(tid)}** は放銃リスクの面でおすすめできません。\n\n・**${tileToShortLabel(tid)}** の安全度：**${s.label}（${s.score}/100点）** — ${s.reason}\n・最安全候補の **${recLabel}**（${recSafe ? `${recSafe.label} / ${recSafe.score}点` : '最安全'}）から切ってベタオリしましょう。`;
      }
      // MAWASHI（回し打ち）
      if (tid === pf.recommendedDiscard) {
        return `${prefix}**${tileToShortLabel(tid)}切りは、この局面で最もバランスの良い回し打ち打牌です！**\n\n・押し引き判定：**${pf.stanceLabel}**\n・安全度：**${s.label}（${s.score}/100点）** — ${s.reason}\n・形も ${SHANTEN_LABEL(cand.shanten)}（有効牌${cand.ukeireCount}枚）を維持できるため、放銃リスクを抑えつつ戦えます。`;
      }
      if (s.score < 45 && recSafe && recSafe.score >= 70) {
        return `${prefix}今は **${pf.stanceLabel}** の局面のため、危険牌の **${tileToShortLabel(tid)}**（${s.label} / ${s.score}点）を押すより、安全度の高い **${recLabel}切り**（${recSafe.label} / ${recSafe.score}点）で回す方が有利です。`;
      }
    }

    // 「〇〇を切ったら何待ち？／有効牌は？」と特定の牌の有効牌を聞いた場合
    if (/(有効牌|受け入れ|何待ち|なに待ち|待ちは)/.test(q)) {
      return `${prefix}**${tileToShortLabel(tid)}切り後の有効牌（${SHANTEN_LABEL(cand.shanten)}・${cand.ukeireKinds}種 ${cand.ukeireCount}枚）**\n\n・有効牌：${formatUkeireSummary(cand.ukeireTiles, 14)}\n・評価：**${cand.gradeLabel}**${
        cand.goodWaitRate !== null ? ` ／ 次巡良形率約${Math.round(cand.goodWaitRate * 100)}%` : ''
      }`;
    }

    return prefix + explainTileDifference(cand, targetAnalysis.bestCandidate, targetAnalysis, targetContext);
  }

  if (!analysis || !analysis.bestCandidate) {
    return '現在解析できる手牌がありません。自分の手番（14枚）または何切る問題を開くと、その局面について何でもお答えできます！';
  }

  const best = analysis.bestCandidate;
  const bestLabel = tileToShortLabel(best.discard);
  const isRiichiLocked = Boolean(context.isRiichi || m4?.riichiFlags?.[0]);

  // 4. 「もっと簡単に」「一言で」「つまり？」「要約」
  if (/(簡単|一言|つまり|要するに|わかりやすく|分かりやすく|初心者)/.test(q)) {
    if (analysis.isAgari && (!m4 || m4.canTsumo)) {
      return '一言でいうと **「すでにツモアガリ完成です！『ツモ和了』ボタンを押しましょう！」** という局面です。';
    }
    if (analysis.isAgari && m4 && !m4.canTsumo) {
      return '一言でいうと **「形は完成していますが役がない（役なし）ためアガれません。役が付く形へ組み替えましょう！」** という局面です。';
    }
    if (isRiichiLocked) {
      return '一言でいうと **「リーチ宣言済みなので、一番右の牌をツモ切りしてアガリ牌を待つだけ」** です！';
    }
    const blk = analysis.currentBlocks;
    const pf = m4?.threats?.length > 0 ? m4.pushFold : null;
    if (pf && pf.stance === 'BETAORI') {
      return `一言でいうと **「今は相手がリーチ中で危険なので、一番安全な ${tileToShortLabel(pf.recommendedDiscard)} を切って守りましょう！」** という局面です。`;
    }
    const isChiitoi =
      analysis.currentShantenDetail?.type === 'chiitoi' &&
      analysis.currentShantenDetail.chiitoi < analysis.currentShantenDetail.standard;
    return [
      `超シンプルに言うと、今は **「${bestLabel}を切る」** のが一番アガリに近いです！`,
      isChiitoi
        ? `① 今は対子が多い **七対子ルート** です（7つの対子を目指します）`
        : `① 今は **${blk.blockCount}ブロック**（理想は5ブロック）`,
      `② **${bestLabel}** を切ると、次に来たら嬉しい牌が **${best.ukeireCount}枚** と一番多くなります`,
      `③ 迷ったら「**孤立した字牌 → 1・9 → 弱いターツ**」の順に切っていくと一気に上達します！`,
    ].join('\n');
  }

  // 5. 押し引き・守備・安全牌・危険牌（「一番危険な牌」「絶対切っちゃダメな牌」「現物はある？」も対応）
  if (/(押|引|オリ|おり|降|守|安全|危|現物|切っちゃダメ|切ってはダメ|NG牌)/.test(q)) {
    if (analysis.isAgari && (!m4 || m4.canTsumo)) {
      return 'すでに **ツモアガリ形が完成** しているため、オリたり危険牌を切ったりする必要はありません！「**ツモ和了**」ボタンからアガリを宣言しましょう！';
    }
    if (isRiichiLocked) {
      return 'すでに **リーチ宣言済み（全ツッパ）** のため、手牌を変えることはできず **ツモ切りのみ** となります。アガリ牌のツモ・出アガリを待ちましょう。';
    }
    // 「一番危険な牌は？」「絶対切っちゃダメな牌は？」
    if (/(一番危|最も危|危ない牌|危険な牌|切っちゃダメ|切ってはダメ|NG牌)/.test(q)) {
      if (m4 && m4.threats?.length > 0 && m4.safetyMap) {
        const riskyLines = [...m4.safetyMap.entries()]
          .map(([id, info]) => ({ id, ...info }))
          .sort((a, b) => a.score - b.score)
          .slice(0, 4)
          .map((s, i) => `${i + 1}. **${tileToShortLabel(s.id)}**［${s.label} / 安全度${s.score}点］— ${s.reason}`);
        return `**【手牌の中で最も危険な牌（放銃リスク高）】**\n\n${riskyLines.join('\n')}\n\n相手が攻めているときは、これらの危険牌を安易に切らず安全度の高い牌から検討しましょう。`;
      }
      const worstCands = [...analysis.candidates]
        .filter((c) => c.isShantenBack || c.isDoraDiscard)
        .slice(-4)
        .reverse();
      const list = (worstCands.length > 0 ? worstCands : analysis.candidates.slice(-3).reverse())
        .map((c) => `・**${tileToShortLabel(c.discard)}切り**（${c.gradeLabel}${c.isDoraDiscard ? '・ドラ切り損' : ''}・有効牌${c.ukeireCount}枚）`)
        .join('\n');
      return `**【牌効率・打点面で絶対に切りたくない危険（損）な牌】**\n\n${list}\n\nこれらを切るとシャンテン戻しやドラ損失になるため避けましょう（おすすめは **${bestLabel}切り** です）。`;
    }
    // 「現物はある？」
    if (/現物/.test(q) && m4 && m4.threats?.length > 0 && m4.safetyMap) {
      const genbutsu = [...m4.safetyMap.entries()]
        .filter(([, info]) => info.label === '現物')
        .map(([id]) => `**${tileToShortLabel(id)}**`);
      return genbutsu.length > 0
        ? `はい、今の手牌にある現物（安全度100%）は ${genbutsu.join('・')} です！ベタオリ時は最優先で切れます。`
        : `今の手牌には相手の完全現物（安全度100%）がありません。次善策として字牌・壁（ノーチャンス）・筋の1・9など安全度の高い牌から選びましょう（最安全候補：**${tileToShortLabel(m4.pushFold?.recommendedDiscard ?? best.discard)}**）。`;
    }
    if (!m4) {
      return '押し引きや安全牌の判定は「4人対局」タブで対戦しているときにリアルタイム解析できます。一人麻雀では純粋なスピードと牌効率を鍛えるのが目的です。';
    }
    if (!m4.threats || m4.threats.length === 0) {
      return `今は他家からリーチや強い仕掛けは来ていないので、**安心して攻め（牌効率重視）**でOKです。\n\nおすすめは **${bestLabel}切り**（有効牌 ${best.ukeireKinds}種${best.ukeireCount}枚）です。`;
    }
    const pf = m4.pushFold;
    const safeLines = [...m4.safetyMap.entries()]
      .map(([id, info]) => ({ id, ...info }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((s, i) => `${i + 1}. **${tileToShortLabel(s.id)}**［${s.label} / ${s.score}点］— ${s.reason}`);
    const genInfo =
      pf.genbutsuTileCount !== undefined
        ? `\n・手牌内の完全現物：計 **${pf.genbutsuTileCount}枚**${
            pf.genbutsuTileCount === 0 ? '（現物なしのためトイツ/アンコ落とし・字牌・壁・筋でしのぐ局面）' : ''
          }`
        : '';
    return [
      `**【押し引き判定】${pf.stanceLabel}**`,
      `${pf.summary}${genInfo}`,
      '',
      '**【手牌の安全度ランキング上位5枚】**',
      ...safeLines,
    ].join('\n');
  }

  const isOpenHand = Boolean(m4 && m4.meldCounts && m4.meldCounts[0] > 0);

  // 6. リーチ・鳴き判断
  if (/(リーチ|りーち|ダマ|だま|鳴|ポン|チー)/.test(q)) {
    if (analysis.isAgari && (!m4 || m4.canTsumo)) {
      return 'すでに **ツモアガリ形が完成** しているため、リーチや鳴きの必要はありません！「**ツモ和了**」ボタンからアガリを宣言しましょう！';
    }
    if (isRiichiLocked) {
      return 'すでに **リーチ宣言済み** です！ここからは手牌を固定したまま、ツモ切りでアガリ牌を待ちます。';
    }
    if (m4 && m4.riichiAdvice) {
      return `**【リーチ vs ダマテン判断】${m4.riichiAdvice.label}**\n\n${m4.riichiAdvice.reason}`;
    }
    if (m4 && m4.pendingClaim) {
      return `**【鳴き判断】${m4.pendingClaim.callAdvice.label}**\n\n${m4.pendingClaim.callAdvice.reason}`;
    }
    if (isOpenHand) {
      return `すでに副露（鳴き）しているためリーチはできません。まずは **${bestLabel}切り** で最速テンパイ・アガリを目指しましょう。`;
    }
    return `現在はまだテンパイ（または鳴きチャンス）ではないので、まずは **${bestLabel}切り** で最速テンパイを目指しましょう。`;
  }

  // 7. 5ブロック分解
  if (/(ブロック|分解|構成|整理|形)/.test(q)) {
    return describeBlocks(analysis.currentBlocks, analysis);
  }

  // 7.5 「今何シャンテン？」「あと何枚でテンパイ？」「自風・場風は何？」「これってフリテン？」の直接質問
  if (/(自風|場風|何家|なに家)/.test(q)) {
    const sw = context.seatWind ?? m4?.seatWind ?? 27;
    const rw = context.roundWind ?? m4?.roundWind ?? 27;
    const yakuIds = [...new Set([rw, sw, 31, 32, 33])].map((id) => tileToShortLabel(id)).join('・');
    const otaIds = [27, 28, 29, 30].filter((w) => w !== sw && w !== rw).map((id) => tileToShortLabel(id)).join('・');
    return `現在は **${tileToShortLabel(rw)}場・${tileToShortLabel(sw)}家（${sw === 27 ? '親' : '子'}）** です。\n・**役牌**：${yakuIds}\n・**オタ風**：${otaIds}`;
  }
  if (/フリテン/.test(q) && m4) {
    const furi = Boolean(m4.isFuriten || m4.willBeFuriten);
    return furi
      ? 'はい、現在（または推奨打牌後）は **フリテン状態** です。他家からはロン和了できないため、ツモ和了または待ち変えを狙いましょう。'
      : 'いいえ、現在は **フリテンではありません**（他家からのロン和了も可能です）。';
  }
  if (/(何シャンテン|なんしゃんてん|シャンテン数|テンパイしてる|聴牌してる|あと何枚|あと何手)/.test(q)) {
    const curSh = SHANTEN_LABEL(analysis.currentShanten);
    return `現在の手牌は **${curSh}** です。${
      isRiichiLocked
        ? 'すでにリーチ宣言済みのためツモ切りでアガリ牌を待ちます。'
        : `**${bestLabel}切り** で ${SHANTEN_LABEL(best.shanten)}（有効牌 ${best.ukeireKinds}種${best.ukeireCount}枚）になります。`
    }`;
  }

  // 8. 有効牌・嬉しいツモ
  if (/(有効牌|受け入れ|ツモ|つも|引|待ち|嬉しい)/.test(q)) {
    if (analysis.isAgari && (!m4 || m4.canTsumo)) {
      return 'すでに **ツモアガリ形が完成** しています！追加の有効牌を引く必要はないため、「**ツモ和了**」ボタンからアガリを宣言しましょう！';
    }
    if (isRiichiLocked) {
      const waits = m4?.waits || [];
      if (waits.length > 0) {
        const totalRem = waits.reduce((s, w) => s + w.remaining, 0);
        return `**現在のリーチ待ち牌（計 ${totalRem}枚）**\n\n・${waits
          .map((w) => `**${tileToShortLabel(w.id)}**（残り${w.remaining}枚）`)
          .join('、')}\n\nすでにリーチ宣言済みのため、このアガリ牌を引く（または他家から出る）のを待ちます。`;
      }
      const tsumoId = context.tsumoTileId ?? m4?.tsumoTileId ?? null;
      const tsumoCand = tsumoId !== null ? analysis.candidates.find((c) => c.discard === tsumoId) : null;
      if (tsumoCand) {
        return `**現在のリーチ待ち牌（${tsumoCand.ukeireKinds}種 ${tsumoCand.ukeireCount}枚）**\n\n・${formatUkeireSummary(tsumoCand.ukeireTiles, 12)}\n\nすでにリーチ宣言済みのため、ツモ切りでアガリ牌を待ちます。`;
      }
      return 'すでにリーチ宣言済みのため手牌は変更できません。ツモ切りでアガリ牌を待ちましょう。';
    }
    const top3 = analysis.candidates.slice(0, 3);
    const rows = top3.map((c, idx) => {
      const waitInfo = c.goodWaitRate !== null ? ` ／ 良形率${Math.round(c.goodWaitRate * 100)}%` : '';
      return `${idx + 1}. **${tileToShortLabel(c.discard)}切り**：${c.ukeireKinds}種 **${c.ukeireCount}枚**${waitInfo}\n   └ ${formatUkeireSummary(c.ukeireTiles, 12)}`;
    });
    return `**上位候補の有効牌（嬉しいツモ）比較**\n\n${rows.join('\n\n')}`;
  }

  // 9. 役・打点
  if (/(役|打点|点数|ドラ|狙)/.test(q)) {
    if (analysis.isAgari && (!m4 || m4.canTsumo)) {
      return 'すでに **ツモアガリ形が完成** しています！「**ツモ和了**」ボタンを押すと成立した役・符・点数が確定します。';
    }
    const doraText = context.doraIndicator !== undefined
      ? `現在のドラは **${tileToShortLabel(getDoraFromIndicator(context.doraIndicator))}** です。`
      : '';
    if (isRiichiLocked) {
      return `**リーチ中の役・打点状況**\n\n${doraText}\nすでに **リーチ宣言済み** のため手牌は固定です。立直に加えてツモ・一発・裏ドラの上乗せに期待しながら、ツモ切りで勝負を続けましょう。`;
    }
    const defaultYakuMsg = isOpenHand
      ? 'すでに副露済みのため、役牌・タンヤオ・混一色・対々和など鳴きで成立する役を狙う局面'
      : 'まずはリーチ・ツモ・平和を目指す門前手';
    const yakuList = best.yakuPotential.length > 0 ? best.yakuPotential.join('、') : defaultYakuMsg;
    const strategyNote = isOpenHand
      ? 'すでに鳴いている（非門前）状態なので、リーチや平和は付きません。アガリ役をしっかり確保しながらスピード最優先でまとめ切るのがコツです。'
      : '現代麻雀の基本は「**最速で良形先制リーチ**」です。ドラやタンヤオ・平和が自然に絡むなら活かし、無理に遠い役を追って受け入れを減らしすぎないのがコツです。';
    return `**この手の狙える役・打点方針**\n\n${doraText}\n・最善の **${bestLabel}切り** 後に見込める要素：**${yakuList}**\n・手牌内のドラ数（赤含む）：**${best.doraCountAfter}枚**\n\n${strategyNote}`;
  }

  // 10. 候補比較
  if (/(候補|比較|他|違い|ランキング|一覧)/.test(q)) {
    if (analysis.isAgari && (!m4 || m4.canTsumo)) {
      return 'すでに **ツモアガリ形が完成** しているため、打牌候補を選ぶ必要はありません！「**ツモ和了**」ボタンからアガリを宣言しましょう。';
    }
    if (isRiichiLocked) {
      return 'すでにリーチ宣言済みのため、ツモ切り（一番右の牌）以外の打牌候補は選べません。このままアガリ牌を待ちましょう。';
    }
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
    return `どういたしまして！その調子で進めてみましょう。迷った牌や用語があれば「何で〇〇がだめなの？」「〇〇とは？」のように聞いてください。`;
  }

  // 12. 局面解説を明示的に求める質問なら現在の局面を解説
  if (/(何を切|なにを切|どれを切|どうしたら|どう打|おすすめ|最善|解説|なんでこれ|なぜこれ|これの理由|今の局面|ここはどう)/.test(q)) {
    return explainAnalysis(analysis, chosenDiscardId, context);
  }

  // 13. 内蔵解説モードで解釈できない自由な質問には、無関係な定型文を返さず誠実に案内する
  return [
    `すみません、**内蔵解説モード（APIキーなし）**では「${q}」にうまく答えられませんでした。`,
    '',
    '内蔵モードでは以下のような聞き方に対応しています：',
    '・用語を聞く：「**筋とは？**」「**壁とは？**」「**リャンカンとは？**」「**フリテンとは？**」',
    '・牌を聞く：「**何で西がだめなの？**」「**1萬と6萬の違いは？**」「**3筒は安全？**」',
    '・局面を聞く：「**ここはどうしたら良い？**」「**押すべき？オリるべき？**」「**5ブロックで見ると？**」',
    '',
    '※どんな言葉でも自由に会話したい場合は、右上の **「設定」** から Google AI Studio の **無料APIキー（課金不要）** を入れるか、右上の **「局面コピー」** を押して普段の Gemini に貼り付けて質問できます。',
  ].join('\n');
}

/**
 * 座学コーナー表示中のシステムコンテキスト文字列を生成（Gemini API & ワンクリックコピー共通）
 */
function buildStudyContextText(study) {
  const lines = [
    '【現在の表示画面：座学・役・点数タブ】',
    '※ユーザーは現在「一人麻雀」や「4人対局」ではなく、座学コーナーを閲覧中です。別タブの手牌ではなく、以下の現在表示中の教材データに基づいて回答してください。',
    `- 現在の章: ${study.chapterTitle}（${study.chapterBadge || ''}）`,
    `- 表示中のセクション: ${study.subLabel || study.chapterTitle}`,
    `- 章の概要: ${study.chapterSummary || ''}`,
  ];

  if (study.chapterId === 'efficiency') {
    const dojoTabName =
      study.dojoTab === 'lessons'
        ? '7ステップ講座'
        : study.dojoTab === 'shapelab'
        ? '複合形＆変化ラボ'
        : '有効牌カウントドリル';
    lines.push(`- 牌効率マスター道場の選択中サブタブ: ${dojoTabName}`);

    if (study.dojoTab === 'shapelab' && study.activeShape) {
      const sh = study.activeShape;
      lines.push('');
      lines.push(`【現在表示中の複合形：${sh.name}（${sh.category}）】`);
      lines.push(`- 牌姿: ${handToJapaneseString(parseHandString(sh.tiles).tiles)}（${sh.tiles}）`);
      lines.push(`- 解説: ${sh.summary}`);
      lines.push('- 有効なツモと変化パターン:');
      for (const gd of sh.goodDraws || []) {
        const parsed = parseHandString(gd.tile);
        const lbl = parsed.ids.length > 0 ? tileToShortLabel(parsed.ids[0]) : gd.tile;
        lines.push(`  ・${lbl}: ${gd.result}`);
      }
      if (study.allShapes?.length > 0) {
        lines.push(`- ラボ収録の全複合形: ${study.allShapes.map((s) => s.name).join(' / ')}`);
      }
    }

    if (study.dojoTab === 'drill' && study.activeDrill) {
      const ad = study.activeDrill;
      const d = ad.drill;
      const uke = ad.ukeire;
      lines.push('');
      lines.push(`【現在表示中の有効牌カウントドリル（第${ad.index + 1}/${ad.total}問）：${d.title}】`);
      lines.push(`- 13枚の手牌: ${ad.handJa || handToJapaneseString(parseHandString(d.hand13).tiles)}（${d.hand13}）`);
      lines.push(`- 問題文: ${d.question}`);
      lines.push(`- 選択肢: ${d.options.map((o, i) => `${i + 1}.${o}`).join(' / ')}`);
      lines.push(
        `- ユーザーの回答状況: ${
          ad.selected === null
            ? '未回答（※ヒントを求められた場合は答えを直接バラさず考え方を中心に案内）'
            : `回答済み（選択: ${ad.selected + 1}.${d.options[ad.selected]} / ${ad.selected === d.answerIdx ? '正解' : '不正解'}）`
        }`
      );
      lines.push(`- 正解: ${d.options[d.answerIdx]}`);
      lines.push(`- 公式解説: ${d.explanation}`);
      if (uke) {
        lines.push(`- 数理エンジン厳密計算: ${SHANTEN_LABEL(uke.shanten)} / 有効牌 ${uke.ukeireKinds}種${uke.ukeireCount}枚（${formatUkeireSummary(uke.ukeireTiles, 14)}）`);
      }
    }

    if (study.lessons?.length > 0) {
      lines.push('');
      lines.push('【牌効率マスター道場 7ステップ講座の全内容】');
      for (const ls of study.lessons) {
        lines.push(`■ ${ls.step}: ${ls.title}`);
        lines.push(`  鉄則: ${ls.keyRule}`);
        for (const pt of ls.points || []) lines.push(`  - ${pt}`);
        if (ls.exampleHand) {
          lines.push(`  例牌: ${ls.exampleHand}（${ls.exampleCaption || ''}）`);
        }
      }
    }
  } else if (study.chapterId === 'yaku') {
    lines.push(`- 現在のフィルタ: ${study.yakuFilter || 'すべて'}`);
    lines.push('');
    lines.push('【表示中の役一覧】');
    for (const y of study.yakuList || []) {
      lines.push(`- ${y.name} [${y.han} / ${y.naki} / 頻度${y.freq}]: ${y.desc}`);
    }
  } else if (study.chapterId === 'scoring' && study.scoring) {
    const sc = study.scoring;
    lines.push('');
    lines.push('【現在の点数計算機の設定】');
    lines.push(
      `- 設定: ${sc.calcDealer ? '親' : '子'}・${sc.calcTsumo ? 'ツモ' : 'ロン'}・${sc.calcHan}翻 ${sc.calcFu}符`
    );
    lines.push(
      `- 計算結果: ${
        sc.invalidComboReason
          ? `ルール上存在しない組み合わせ（${sc.invalidComboReason}）`
          : `${sc.calcResult?.text || '-'}（合計 ${sc.calcResult?.total?.toLocaleString() || '-'}点${sc.calcResult?.limitName ? ` / ${sc.calcResult.limitName}` : ''}）`
      }`
    );
    if (sc.activeQuiz) {
      const qz = sc.activeQuiz;
      lines.push('');
      lines.push(`【現在表示中の点数計算クイズ（第${sc.quizIndex + 1}/${sc.quizTotal}問）】`);
      lines.push(`- 手牌: ${handToJapaneseString(parseHandString(qz.hand).tiles)}（${qz.hand}）`);
      lines.push(`- 問題: ${qz.question}`);
      lines.push(`- 選択肢: ${qz.options.map((o, i) => `${i + 1}.${o}`).join(' / ')}`);
      lines.push(`- 回答状況: ${sc.quizSelected === null ? '未回答' : `選択済み（${sc.quizSelected === qz.answerIdx ? '正解' : '不正解'}）`}`);
      lines.push(`- 正解と解説: ${qz.options[qz.answerIdx]} — ${qz.explanation}`);
    }
  } else if (study.sections?.length > 0) {
    lines.push('');
    lines.push('【現在表示中の章の教材内容】');
    for (const sec of study.sections) {
      lines.push(`■ ${sec.heading}`);
      for (const p of sec.body || []) lines.push(`  ${p}`);
      for (const b of sec.bullets || []) lines.push(`  - ${b}`);
      if (sec.callout) lines.push(`  [${sec.callout.title}] ${sec.callout.text}`);
    }
  }

  return lines.join('\n');
}

const MODERN_MAHJONG_THEORY_RULES = `【厳守する現代麻雀理論（統計学のマージャン戦術・ウザク牌効率・現代麻雀技術論準拠）＆ハルシネーション禁止ルール】
1. 厳密データ絶対遵守（暗算・推測禁止）
   - シャンテン数・有効牌（種数・枚数）・5ブロック分解・場風/自風・役牌/オタ風・待ち牌・ドラ枚数・安全度・1位vs2位差分は、必ず下の【厳密計算による局面データ】の値をそのまま根拠にする。自分で再計算して食い違った数字を言わない。
   - 現在の手牌構成に存在しない役・手変わり（成立しない一盃口・三色・一気通貫・タンヤオ・混一色など）を絶対に捏造しない。
2. 場風・自風・役牌・オタ風の厳密区別
   - 必ずデータ内の「場風・自風（役牌／オタ風）」に従う。自風・場風をオタ風と言ったり、オタ風を役牌と言ったりしない。
3. 門前 vs 副露（非門前）の厳密区別
   - 非門前（副露済み）のときは、立直（リーチ）・平和（ピンフ）・門前清自摸和・一盃口・二盃口・七対子・国士無双を絶対に勧めない。
   - 食い下がり役（混一色3→2翻、三色・一通・チャンタ2→1翻、純チャン3→2翻、清一色6→5翻）と、副露時の役なしテンパイ（アガれない）に注意する。
4. 現代麻雀の牌効率セオリー
   - 5ブロック理論：4面子＋1雀頭＝5ブロックが基準。6ブロック過多（ターツオーバー）は最弱ブロックから払い、4ブロック不足は中央数牌（3〜7）を残す。
   - 孤立牌の強さ順：ドラ ≫ 3・7 ＞ 4・5・6 ＞ 2・8 ＞ 生牌の連風牌（ダブ東等） ＞ 生牌の単役牌 ＞ 1・9 ＞ オタ風。
   - **1枚切れ・2枚切れ役牌の原則**：すでに場に1枚切られた役牌（山残り2枚）は、たとえダブ東であっても重なり確率が生牌の2/3に落ち、重なっても残り1枚でポン成就率が極めて低い。手牌に赤ドラやドラが内蔵されていて3シャンテン等でスピードが必要な場面では、1枚切れのダブ東より**生牌の役牌（残り3枚・重なっても2枚残り）を残す**方が局収支（期待値）で上回りやすい。2枚切れ（残り1枚）はポン不可。
   - ブロック不足（3〜4ブロック）の序盤・中盤では、数牌ターツ（79索等）を自ら壊してブロック数を減らすより、不要な字牌・孤立牌から整理するのが基本。
   - ターツの強さ順：両面(8枚) ＝ リャンカン(8枚) ＞ フォロー付き愚形 ＞ カンチャン(4枚) ＞ ペンチャン(4枚)。二度受け（例：23と56で4が重複→12枚）のロスに注意。
   - 最強複合形（中ぶくれ4556・4連形3456・亜両面4566・暗刻両面45666・5枚連続34567）を安易に壊さない。
   - 不要ターツ落としの切り順（危険牌の先切り）：すでに両面等が揃った6ブロック1シャンテンから不要ペンチャン（12/89）やカンチャン（24/68）を払う場合、タンヤオ移行や変化の必要がなければ**危険度の高い内側の牌（2・8・4・6）から先切りし、安全な端寄りの牌（1・9・2・8）を1巡でも長く手元に残す**のがセオリー（1・9から切る利点は主に迷彩のみ）。
   - 七対子ルートの逆転原則：七対子（チートイツ）では通常手と逆に、危険で出にくい中張牌（4・5・6）から先に切り、出やすく安全な字牌・端牌（1・9）を単騎・重なり候補として残す（ただしタンヤオ七対子確定やドラ単騎は例外）。
   - 受け入れ差が1〜3枚程度なら、最終待ちが両面になる選択（良形率重視）が有利になりやすい。
5. 現代麻雀の守備・ベタオリ・押し引きセオリー（絶対に論理を逆にしない！）
   - 安全牌キープの鉄則（平時）：安全度の高い牌（現物・字牌・1・9）は「先に切る」のではなく「**手元に残して守備に使い、危険度の高い内側・中張牌（2〜8）を巡目が浅いうちに先切りする**」。絶対に逆の説明をしない。
   - ベタオリ安全度順：現物(100%) ＞ 4枚見え字牌 ＞ 3枚見え字牌（単騎のみ） ＞ ノーチャンス(壁) ＞ 筋1・9 ＞ 2枚見えオタ風 ＞ 両筋4・5・6 ＞ 筋2・8 ＞ 2枚見え役牌 ＞ 筋3・7 ＞ ワンチャンス／序盤早切り外側1・9 ＞ 生牌オタ風 ＞ 無筋1・9 ＞ 片筋4・5・6 ＞ 生牌役牌 ＞ 無筋2・8 ＞ 無筋3・7 ＞ 無筋4・5・6（最危険）。ドラ・ドラ周辺・宣言牌またぎ無筋・相手染め手色はさらに危険。
   - **共通安牌温存の鉄則（ベタオリ中）**：手牌に現物が2枚以上あるときは、他家にも通りやすい共通安牌（複数家の現物・字牌・1/9端牌）を温存し、**リーチ者だけにしか通らない中張牌（4・5・6等）の現物から先に切る**。
   - **トイツ/アンコ落とし（複数巡しのぎ）**：現物が0枚で非現物からオリるときは、1回通せば次巡以降も完全安牌として2〜3巡しのげる**手牌に2〜3枚ある安全寄り牌（対子・暗刻）を落とす**のが最も放銃率を下げる。
   - 筋は両面待ち否定のみで、カンチャン・ペンチャン・シャンポン・単騎には当たる。片筋の4・5・6はもう片側の両面が残るため無筋1・9より危険なことも多い。
   - **降りの詳細基準**：
     ・対リーチで「2シャンテン以下」はほぼ100%ベタオリ。
     ・「1シャンテン」は安全牌で形を維持して回せる場合を除き基本ベタオリ（特に**親リーチ・一発巡・残りツモ僅かの終盤・オーラストップ目**は危険牌押し厳禁）。
     ・「テンパイ」は良形・高打点なら押し有利。ただし**空テン（残り0枚）・副露役なし・愚形フリテン・副露のドラ0〜1愚形（片アガリ含む）・2人リーチ対愚形安手・親リーチ対愚形安手・オーラストップ目の愚形**は危険な無筋を押さずベタオリ（または安全牌回し）が正解。
     ・非リーチでも**3副露（テンパイ濃厚）**や染め手気配の相手には、自分が2シャンテン以下なら危険牌を押さず守備重視。
6. リーチ・ダマテン・鳴き・特殊制約
   - 門前テンパイで役なし・片アガリ・満貫未満なら愚形でも基本は先制即リーチが最強。ダマテン有力は「役あり＋ドラ3以上の満貫確定級」「オーラスのトップ目逃げ切り」「残り山が極端に少ない終盤の役ありテンパイ」「愚形フリテンで手変わり待ち」「空テン（リーチ非推奨）」など限定的。
   - 同じ5を切るなら通常5から切り、赤5（＋1翻）を必ず残す。
   - ツモ和了可能なら即ツモ和了を案内、リーチ宣言済みならツモ切りのみ、食い替え禁止牌は打牌不可、フリテンはロン不可（ツモ和了のみ）。
7. 絶対にやってはいけない誤回答の校正例（必ず守ること）
   - ×誤：「1萬は安全なので1萬から切る」 → ○正：「1萬は安全なので手元に残し、より危険な2萬を先に切る（危険牌の先切り）」
   - ×誤：「123索・789索がある手でタンヤオを狙える」「2萬を残すと12萬で一盃口が見える」 → ○正：「5ブロック厳密分解と『見込める要素』に実在する役・形だけを根拠に説明する」
   - ×誤：「白ポン済み（非門前）でリーチ・平和を目指す」「南家の南をオタ風と呼ぶ」 → ○正：「『あなたの状態制約』と『場風・自風（役牌／オタ風）』を必ず参照して矛盾ゼロで答える」
8. ユーザー打牌への迎合禁止・結論の一貫性
   - 【ユーザーが選んだ打牌】が数理エンジンの1位（または押し引き推奨打牌）と異なる場合、ユーザーに気を遣って「ユーザーの打牌の方が正解・有利」と結論をひっくり返してはならない。
   - 必ず「数理データの最善手（または押し引き推奨）」と「字牌の切れ枚数（生牌 vs 1枚切れ/2枚切れ）・赤ドラ枚数・ブロック数・安全度」を客観的に比較し、根拠ある期待値ベースで評価すること。`;

function buildBoardSummaryLines(m4) {
  if (!m4 || !Array.isArray(m4.allPlayersBoard) || m4.allPlayersBoard.length === 0) return '';
  const rows = m4.allPlayersBoard.map((pl) => {
    const windLbl = tileToShortLabel(pl.seatWind);
    const meldsStr =
      pl.openMelds && pl.openMelds.length > 0
        ? ` / 副露:${pl.openMelds.map((m) => `${m.tiles.join('')}(${m.type === 'pon' || m.type === 'koutsu' ? 'ポン' : 'チー'})`).join('・')}`
        : '';
    const riverStr = pl.discards && pl.discards.length > 0 ? pl.discards.join(' ') : 'なし';
    return `  ・${pl.name}(${windLbl}家${pl.isRiichi ? '・リーチ' : ''}): 河[${riverStr}]${meldsStr}`;
  });
  return rows.join('\n');
}

function buildBlocksSummaryLine(analysis) {
  if (!analysis || !analysis.currentBlocks) return '情報なし';
  const blk = analysis.currentBlocks;
  const isChiitoi =
    analysis.currentShantenDetail?.type === 'chiitoi' &&
    analysis.currentShantenDetail.chiitoi < analysis.currentShantenDetail.standard;
  const isKokushi =
    analysis.currentShantenDetail?.type === 'kokushi' &&
    analysis.currentShantenDetail.kokushi < analysis.currentShantenDetail.standard;
  const parts = [];
  if (blk.fixedMelds > 0) parts.push(`副露面子:${blk.fixedMelds}`);
  if (blk.melds.length > 0) {
    parts.push(`完成面子:${blk.melds.map((m) => `${formatTileList(m.tiles)}[${BLOCK_TYPE_JA[m.type]}]`).join('・')}`);
  }
  if (blk.pairs.length > 0) {
    parts.push(`対子:${blk.pairs.map((p) => formatTileList(p.tiles)).join('・')}`);
  }
  if (blk.taatsu.length > 0) {
    parts.push(`ターツ:${blk.taatsu.map((t) => `${formatTileList(t.tiles)}[${BLOCK_TYPE_JA[t.type]}]`).join('・')}`);
  }
  if (blk.isolated.length > 0) {
    parts.push(`孤立牌:${blk.isolated.map((id) => tileToShortLabel(id)).join('・')}`);
  }
  const statusJa =
    blk.blockStatus === 'ideal' ? '5ブロック適正' : blk.blockStatus === 'over' ? `${blk.blockCount}ブロック過多（ターツオーバー）` : `${blk.blockCount}ブロック不足`;
  const routeNote = isChiitoi ? '【七対子ルート優先】' : isKokushi ? '【国士無双ルート優先】' : '';
  return `${routeNote}${statusJa}（${parts.join(' / ')}）`;
}

function buildHonorVisibilitySummary(analysis) {
  if (!analysis || !analysis.candidates) return '';
  const items = [];
  for (const c of analysis.candidates) {
    if (!isHonor(c.discard) || c.discardRemaining === undefined) continue;
    const lbl = tileToShortLabel(c.discard);
    const status =
      c.discardRemaining >= 3
        ? '生牌(山残3枚)'
        : c.discardRemaining === 2
        ? '1枚切れ(山残2枚・重なってもポン難)'
        : c.discardRemaining === 1
        ? '2枚切れ(山残1枚・ポン不可)'
        : '4枚見え(枯れ)';
    items.push(`${lbl}:${status}`);
  }
  return items.length > 0 ? items.join(' ／ ') : '';
}

function buildTopCandidateDiffs(analysis, m4, chosenDiscardId = null) {
  if (!analysis || !analysis.candidates || analysis.candidates.length < 2) return '';
  const best = analysis.candidates[0];
  const bestLabel = tileToShortLabel(best.discard);
  const bestMap = new Map(best.ukeireTiles.filter((u) => u.remaining > 0).map((u) => [u.id, u.remaining]));
  const targets = analysis.candidates.slice(1, 4);
  if (chosenDiscardId !== null && chosenDiscardId !== best.discard && !targets.some((c) => c.discard === chosenDiscardId)) {
    const chosenCand = analysis.candidates.find((c) => c.discard === chosenDiscardId);
    if (chosenCand) targets.push(chosenCand);
  }
  const lines = [];

  for (const cand of targets) {
    const cLabel = tileToShortLabel(cand.discard);
    const notes = [];
    if (cand.shanten > best.shanten) {
      notes.push(`シャンテン戻し（${SHANTEN_LABEL(best.shanten)}→${SHANTEN_LABEL(cand.shanten)}）`);
    } else {
      const uDiff = best.ukeireCount - cand.ukeireCount;
      if (uDiff > 0) notes.push(`有効牌-${uDiff}枚(${best.ukeireCount}→${cand.ukeireCount})`);
      else if (uDiff < 0) notes.push(`有効牌+${-uDiff}枚(${best.ukeireCount}→${cand.ukeireCount})`);
      else notes.push(`有効牌同数(${cand.ukeireCount}枚)`);

      const cMap = new Map(cand.ukeireTiles.filter((u) => u.remaining > 0).map((u) => [u.id, u.remaining]));
      const lost = [...bestMap.entries()].filter(([id]) => !cMap.has(id)).map(([id, r]) => `${tileToShortLabel(id)}(${r})`);
      const gained = [...cMap.entries()].filter(([id]) => !bestMap.has(id)).map(([id, r]) => `${tileToShortLabel(id)}(${r})`);
      if (lost.length > 0) notes.push(`${cLabel}切りで消える有効牌:${lost.slice(0, 5).join('・')}${lost.length > 5 ? '等' : ''}`);
      if (gained.length > 0 && gained.length <= 4) notes.push(`増える有効牌:${gained.join('・')}`);

      if (best.goodWaitRate !== null && cand.goodWaitRate !== null) {
        const gDiff = Math.round((best.goodWaitRate - cand.goodWaitRate) * 100);
        if (Math.abs(gDiff) >= 5) {
          notes.push(`良形率:${bestLabel}${Math.round(best.goodWaitRate * 100)}% vs ${cLabel}${Math.round(cand.goodWaitRate * 100)}%`);
        }
      }
      if (best.isChiitoiCut && cand.isChiitoiCut && uDiff === 0) {
        notes.push(`七対子ルートのため出にくく危険な${bestLabel}を先に切り、出やすく安全な${cLabel}を単騎・重なり候補として残すのが有利`);
      } else if (best.isSafeKeepTaatsuDrop && cand.isSafeKeepTaatsuDrop && uDiff === 0) {
        notes.push(`不要ターツ落とし同数のため危険牌の${bestLabel}を先切りし安全な${cLabel}を手元に残すのが有利`);
      }
    }
    if (cand.isDoraDiscard && !best.isDoraDiscard) notes.push(`${cLabel}はドラ切りの打点損`);
    if (cand.isOpenNoYaku && !best.isOpenNoYaku) notes.push(`${cLabel}切りは副露役なしテンパイ`);
    if (cand.isFuritenDiscard && !best.isFuritenDiscard) notes.push(`${cLabel}切りはフリテン待ち（ロン不可）`);
    if (m4?.threats?.length > 0 && m4.safetyMap?.has(cand.discard) && m4.safetyMap?.has(best.discard)) {
      const sBest = m4.safetyMap.get(best.discard);
      const sCand = m4.safetyMap.get(cand.discard);
      notes.push(`安全度:${bestLabel}[${sBest.label}/${sBest.score}] vs ${cLabel}[${sCand.label}/${sCand.score}]`);
    }
    const chosenTag = chosenDiscardId !== null && cand.discard === chosenDiscardId ? '【ユーザーが選んだ打牌】' : '';
    lines.push(`- 1位(${bestLabel}) vs ${cand.rank}位(${cLabel})${chosenTag}: ${notes.join(' ／ ')}`);
  }
  return lines.join('\n');
}

/**
 * 局面データをシステムコンテキスト文字列に整形（Gemini API & ワンクリックコピー共通）
 */
export function buildSituationContextText(analysis, chosenDiscardId = null, context = {}) {
  if (context.study) {
    return buildStudyContextText(context.study);
  }
  const handTiles = context.handTiles || [];
  const handMpsz = handToString(handTiles);
  const handJa = handToJapaneseString(handTiles);
  const doraStr =
    context.doraIndicator !== undefined
      ? `ドラ表示牌: ${tileToShortLabel(context.doraIndicator)}（ドラ: ${tileToShortLabel(getDoraFromIndicator(context.doraIndicator))}）`
      : 'ドラ情報なし';
  const turnStr = context.turn ? `${context.turn}巡目` : '中盤';
  const m4 = context.match4;

  // 場風・自風・役牌・オタ風の明示（Geminiの自風・オタ風誤認を完全防止）
  const seatWind = context.seatWind ?? m4?.seatWind ?? 27;
  const roundWind = context.roundWind ?? m4?.roundWind ?? 27;
  const windIds = [27, 28, 29, 30];
  const yakuhaiIds = [...new Set([roundWind, seatWind, 31, 32, 33])];
  const otakazeIds = windIds.filter((w) => w !== seatWind && w !== roundWind);
  const windLine = `場風:${tileToShortLabel(roundWind)} / 自風:${tileToShortLabel(seatWind)}${
    seatWind === 27 ? '（親）' : '（子）'
  }（役牌:${yakuhaiIds.map((id) => tileToShortLabel(id)).join('・')} ／ オタ風:${otakazeIds.map((id) => tileToShortLabel(id)).join('・')}）`;

  const isClaimPrompt = Boolean(m4 && m4.pendingClaim);
  const isRoundEnded = Boolean(m4 && (m4.phase === 'round_over' || m4.phase === 'match_over'));
  let liveClaimShanten = null;
  let liveClaimBlocksLine = null;
  if (isClaimPrompt && handTiles.length > 0) {
    const counts13 = tilesToCounts(handTiles);
    const openCount = m4.openMelds?.length || 0;
    const shDetail = calculateShanten(counts13, openCount);
    liveClaimShanten = shDetail.shanten;
    const blk13 = analyzeBlocks(counts13, openCount);
    liveClaimBlocksLine = buildBlocksSummaryLine({
      currentBlocks: blk13,
      currentShantenDetail: shDetail,
    });
  }
  const blocksLine = liveClaimBlocksLine || buildBlocksSummaryLine(analysis);
  const topListText = isRoundEnded
    ? '（この局／試合はすでに終了しています。直前の打牌の振り返りや終局結果の解説を行ってください）'
    : isClaimPrompt
    ? '（現在は他家の打牌に対する鳴き・ロン判断中のため手牌13枚です。下の鳴き/ロン判断を基準に回答してください）'
    : analysis
    ? analysis.candidates
        .slice(0, 8)
        .map((c, idx) => {
          const gw =
            c.shanten === 0 && c.waitQuality
              ? `, 待ち:${c.waitQuality}`
              : c.goodWaitRate !== null
              ? `, 良形率:${Math.round(c.goodWaitRate * 100)}%`
              : '';
          const yakuStr = c.isOpenNoYaku
            ? ', ⚠副露役なし'
            : c.isOpenKataAgari
            ? `, ⚠副露片アガリ(役あり残${c.validWaitCount}枚)`
            : c.yakuPotential?.length > 0
            ? `, 見込める要素:${c.yakuPotential.join('・')}`
            : '';
          const doraStrCand = c.isDoraDiscard ? ', ⚠ドラ切り' : '';
          const furiStrCand = c.isFuritenDiscard ? ', ⚠フリテン待ち(ロン不可)' : '';
          const sf =
            m4 && m4.threats.length > 0 && m4.safetyMap.has(c.discard)
              ? `, 守備安全度:${m4.safetyMap.get(c.discard).label}(${m4.safetyMap.get(c.discard).score}点)`
              : '';
          const safeKeepTag = c.isSafeKeepTaatsuDrop ? ', 不要ターツ落とし(危険牌先切り優先)' : '';
          const honorRemTag =
            isHonor(c.discard) && c.discardRemaining !== undefined
              ? c.discardRemaining >= 3
                ? ', 生牌(山残3)'
                : c.discardRemaining === 2
                ? ', 1枚切れ(山残2)'
                : c.discardRemaining === 1
                ? ', 2枚切れ(山残1・ポン不可)'
                : ', 枯れ(残0)'
              : '';
          const ukeList = formatUkeireSummary(c.ukeireTiles, 8);
          return `${idx + 1}位: ${tileToShortLabel(c.discard)}切り (${tileToCode(c.discard)}・${c.gradeLabel}) | ${SHANTEN_LABEL(c.shanten)} | 有効牌:${c.ukeireKinds}種${c.ukeireCount}枚${gw}${yakuStr}${doraStrCand}${furiStrCand}${sf}${safeKeepTag}${honorRemTag} | 主な有効牌:${ukeList}`;
        })
        .join('\n')
    : '（鳴き判断中のため牌効率候補なし）';

  const topDiffs = !isClaimPrompt && !isRoundEnded ? buildTopCandidateDiffs(analysis, m4, chosenDiscardId) : '';
  const topDiffSection = topDiffs ? `\n【上位候補の厳密差分（推測せずここを根拠に比較すること）】\n${topDiffs}\n` : '';

  let lastDiscardSection = '';
  if (context.lastDiscard) {
    const ld = context.lastDiscard;
    const ldCand = ld.analysis.candidates.find((c) => c.discard === ld.tileId);
    const ldBest = ld.analysis.bestCandidate;
    const ldM4 = ld.context?.match4;
    const ldSafety = ldM4?.safetyMap?.get(ld.tileId);
    const ldHandTiles = ld.context?.handTiles || [];
    const ldRedFives = ldHandTiles.filter((t) => typeof t === 'object' && t.isRed).map((t) => tileToShortLabel(t.id, true));
    const ldRedLine = ldRedFives.length > 0 ? `\n- 当時の手牌内の赤ドラ: ${ldRedFives.join('・')}（計${ldRedFives.length}枚）` : '';
    const ldBlocksLine = buildBlocksSummaryLine(ld.analysis);
    const ldHonorVis = buildHonorVisibilitySummary(ld.analysis);
    const ldHonorLine = ldHonorVis ? `\n- 当時の手牌字牌の見え状況（重要）: ${ldHonorVis}` : '';
    const ldDiffs = buildTopCandidateDiffs(ld.analysis, ldM4, ld.tileId);
    const ldDiffBlock = ldDiffs ? `\n- 当時の最善手 vs 他候補・選択牌の厳密差分:\n${ldDiffs}` : '';
    const ldTop5 = ld.analysis.candidates
      .slice(0, 5)
      .map((c, idx) => {
        const sf =
          ldM4 && ldM4.threats?.length > 0 && ldM4.safetyMap?.has(c.discard)
            ? `, 安全度:${ldM4.safetyMap.get(c.discard).label}(${ldM4.safetyMap.get(c.discard).score}点)`
            : '';
        const hRem =
          isHonor(c.discard) && c.discardRemaining !== undefined
            ? c.discardRemaining >= 3
              ? ', 生牌(残3)'
              : c.discardRemaining === 2
              ? ', 1枚切れ(残2)'
              : c.discardRemaining === 1
              ? ', 2枚切れ(残1)'
              : ', 枯れ(残0)'
            : '';
        return `  ${idx + 1}位: ${tileToShortLabel(c.discard)}切り (${c.gradeLabel}, ${SHANTEN_LABEL(c.shanten)}, 有効牌${c.ukeireKinds}種${c.ukeireCount}枚${sf}${hRem})`;
      })
      .join('\n');
    const ldPfLine =
      ldM4 && ldM4.threats?.length > 0 && ldM4.pushFold
        ? `\n- 当時の押し引き判定: ${ldM4.pushFold.stanceLabel}（推奨: ${tileToShortLabel(ldM4.pushFold.recommendedDiscard)}切り）`
        : '';
    const ldBoardLines = buildBoardSummaryLines(ldM4);
    const ldBoardBlock = ldBoardLines ? `\n- 当時の各家の河・副露:\n${ldBoardLines}` : '';
    const ldSafeLine = ldSafety ? `, 安全度:${ldSafety.label}(${ldSafety.score}点)` : '';
    const ldSpecialFlags = [];
    if (ld.wasRiichiBefore) ldSpecialFlags.push('リーチ宣言済みのためツモ切りのみ可能な強制打牌（評価対象外）');
    if (ld.wastedRedFive) {
      ldSpecialFlags.push(`赤ドラ損注意：手牌に通常${tileToShortLabel(ld.tileId)}が残っていたのに赤5（＋1翻）を切ってしまった誤切り`);
    }
    const ldSpecialLine = ldSpecialFlags.length > 0 ? `\n- 特記事項: ${ldSpecialFlags.join(' / ')}` : '';
    const ldTileLabel = tileToShortLabel(ld.tileId, Boolean(ld.isRed || ld.wastedRedFive));
    lastDiscardSection = `\n【1つ前の打牌（${ld.turn}巡目・振り返り評価用データ）】
- 当時の手牌(14枚): ${handToJapaneseString(ldHandTiles)}（${handToString(ldHandTiles)}）${ldRedLine}
- 当時の5ブロック厳密分解: ${ldBlocksLine}${ldHonorLine}
- ユーザーが切った牌: ${ldTileLabel}切り (順位${ldCand?.rank ?? '-'}位, ${ldCand?.gradeLabel ?? ''}, ${ldCand ? SHANTEN_LABEL(ldCand.shanten) : ''}, 有効牌${ldCand?.ukeireKinds ?? '-'}種${ldCand?.ukeireCount ?? '-'}枚${ldSafeLine})${ldSpecialLine}
- 当時の牌効率最善手: ${tileToShortLabel(ldBest.discard)}切り (有効牌${ldBest.ukeireKinds}種${ldBest.ukeireCount}枚)${ldPfLine}
- 当時の打牌候補トップ5:
${ldTop5}${ldDiffBlock}${ldBoardBlock}\n`;
  }

  let match4Section = '';
  if (m4) {
    const scoreText = m4.scores
      .map((sc, i) => `${m4.playerNames[i]}:${sc.toLocaleString()}点${m4.riichiFlags[i] ? '(リーチ中)' : ''}${m4.meldCounts[i] > 0 ? `(${m4.meldCounts[i]}副露)` : ''}`)
      .join(' / ');
    const openMeldsText =
      m4.openMelds && m4.openMelds.length > 0
        ? m4.openMelds
            .map((m) => `${(m.tiles || []).map((t) => tileToShortLabel(typeof t === 'number' ? t : t.id, Boolean(t.isRed))).join('')}(${m.type === 'pon' || m.type === 'koutsu' ? 'ポン' : 'チー'})`)
            .join(' / ')
        : 'なし（門前）';
    const stateFlags = [];
    if (m4.phase === 'round_over') stateFlags.push('局終了済み');
    else if (m4.phase === 'match_over') stateFlags.push('東風戦終了済み');
    if (m4.meldCounts?.[0] > 0) stateFlags.push('非門前（リーチ・平和・門前ツモ・一盃口・七対子不可）');
    else stateFlags.push('門前');
    if (m4.riichiFlags?.[0]) stateFlags.push('リーチ宣言済み（ツモ切りのみ可）');
    if (m4.isFuriten || m4.willBeFuriten) stateFlags.push('フリテン中（ロン不可・ツモ和了のみ）');
    if (m4.canTsumo) stateFlags.push('ツモ和了可能');
    else if (analysis?.isAgari) stateFlags.push('アガリ形だが役なし（ツモ和了不可）');
    if (m4.forbiddenDiscardIds && m4.forbiddenDiscardIds.size > 0) {
      const fLabels = [...m4.forbiddenDiscardIds].map((id) => tileToShortLabel(id)).join('・');
      stateFlags.push(`食い替え禁止牌: ${fLabels}`);
    }
    const waitsText =
      m4.waits?.length > 0
        ? `\n- 現在の待ち牌: ${m4.waits.map((w) => `${tileToShortLabel(w.id)}(残${w.remaining}枚)`).join('・')}`
        : '';
    const riichiAdvText = m4.riichiAdvice
      ? `\n- リーチvsダマ数理判定: ${m4.riichiAdvice.label}（${m4.riichiAdvice.reason}）`
      : '';
    const safeTopDetail =
      m4.threats?.length > 0 && m4.safetyMap
        ? [...m4.safetyMap.entries()]
            .map(([id, info]) => ({ id, ...info }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map((s) => `${tileToShortLabel(s.id)}[${s.label}/${s.score}点:${s.reason}]`)
            .join(' ／ ')
        : '警戒相手なし';
    const pfExtraTags = [];
    if (m4.threats?.some((t) => t.isRiichi && t.isDealer)) pfExtraTags.push('親リーチ警戒');
    if (m4.threats?.some((t) => t.isRiichi && t.ippatsuAvailable)) pfExtraTags.push('一発巡警戒');
    if (m4.pushFold?.genbutsuTileCount !== undefined) pfExtraTags.push(`手牌現物:${m4.pushFold.genbutsuTileCount}枚`);
    const pfExtraStr = pfExtraTags.length > 0 ? ` [${pfExtraTags.join(' / ')}]` : '';
    const pfNoteStr = m4.pushFold?.betaoriNote ? `\n- ベタオリ切り順のポイント: ${m4.pushFold.betaoriNote}` : '';
    const pfText = m4.pushFold
      ? `\n- 押し引き数理判定: ${m4.pushFold.stanceLabel}（推奨打牌: ${tileToShortLabel(m4.pushFold.recommendedDiscard)}）${pfExtraStr}${pfNoteStr}\n- 安全度上位詳細: ${safeTopDetail}`
      : '';
    const claimText = m4.pendingClaim
      ? (() => {
          const cl = m4.pendingClaim;
          const tLbl = tileToShortLabel(cl.tile.id, cl.tile.isRed);
          const fromName = m4.playerNames?.[cl.discarder] || '他家';
          const avail = [];
          if (cl.canRon) avail.push('ロン');
          if (cl.ponOption) avail.push('ポン');
          for (const co of cl.chiOptions || []) avail.push(co.label || 'チー');
          const availStr = avail.length > 0 ? ` / 選択可能:[${avail.join('・')}]` : '';
          return `\n- 発生中の鳴き/ロン判断: ${fromName}の打牌「${tLbl}」に対して ${cl.callAdvice.label}（${cl.callAdvice.reason}）${availStr}`;
        })()
      : '';
    const rankInfo = (() => {
      if (!m4.rankings || m4.rankings.length !== 4) return '';
      const myIdx = m4.rankings.findIndex((r) => r.seat === 0);
      if (myIdx < 0) return '';
      const myRank = myIdx + 1;
      const topGap = m4.scores[0] - m4.rankings[0].score;
      const lastGap = m4.scores[0] - m4.rankings[3].score;
      const gapDesc =
        myRank === 1
          ? `2位と+${(m4.scores[0] - m4.rankings[1].score).toLocaleString()}点差`
          : `トップまで${topGap.toLocaleString()}点 ／ ラスまで+${lastGap.toLocaleString()}点`;
      return `\n- あなたの現在順位: ${myRank}位（${gapDesc}）${m4.isAllLast ? ' 【⚠オーラス（最終局）】' : ''}`;
    })();
    const boardLines = buildBoardSummaryLines(m4);
    const boardBlock = boardLines ? `\n- 各家の河・副露（場に見えている牌）:\n${boardLines}` : '';
    match4Section = `\n【4人対局の場況】\n- 局: ${m4.roundTitle}${m4.isAllLast ? '（オーラス）' : ''} / 残り山: ${m4.wallRemaining}枚${rankInfo}\n- あなたの副露: ${openMeldsText}\n- あなたの状態制約: ${stateFlags.join(' / ')}\n- 点棒・状態: ${scoreText}${waitsText}${riichiAdvText}${pfText}${claimText}${boardBlock}\n`;
  } else if (context.isRiichi) {
    match4Section = `\n【一人麻雀の状態制約】\n- リーチ宣言済み（ツモ切りのみ可）\n`;
  }

  const curHonorVis = !isClaimPrompt && !isRoundEnded ? buildHonorVisibilitySummary(analysis) : '';
  const curHonorLine = curHonorVis ? `\n- 手牌字牌の見え状況（生牌／切れ）: ${curHonorVis}` : '';
  const curRedFives = handTiles.filter((t) => typeof t === 'object' && t.isRed).map((t) => tileToShortLabel(t.id, true));
  const curRedLine = curRedFives.length > 0 ? `\n- 手牌内の赤ドラ: ${curRedFives.join('・')}（計${curRedFives.length}枚）` : '';

  return `【現在の局面情報】
- 手牌: ${handJa}（${handMpsz}）${curRedLine}
- 状況: ${turnStr} / ${doraStr}
- ${windLine}
- 現在のシャンテン数: ${liveClaimShanten !== null ? SHANTEN_LABEL(liveClaimShanten) : analysis ? SHANTEN_LABEL(analysis.currentShanten) : '-'}
- 5ブロック厳密分解: ${blocksLine}${curHonorLine}
${match4Section}${lastDiscardSection}
【厳密計算による打牌候補】
${topListText}${topDiffSection}`;
}

export function buildGeminiPrompt(userQuestion, analysis, chosenDiscardId = null, context = {}) {
  const ctxText = buildSituationContextText(analysis, chosenDiscardId, context);
  if (context.study) {
    const q =
      userQuestion && userQuestion.trim()
        ? userQuestion.trim()
        : `現在開いている「${context.study.subLabel || context.study.chapterTitle}」について、初心者にも分かりやすくポイントを教えてください。`;
    return `あなたは現代麻雀理論（期待値・牌効率・5ブロック理論・守備ベタオリ・押し引き・点数計算）に精通した優しい麻雀コーチです。
現在私はアプリの「座学・役・点数」タブで以下の教材を学習しています。この内容をもとに、分かりやすく自然な会話口調で教えてください。

${ctxText}

【私からの質問】
${q}`;
  }
  const q =
    userQuestion && userQuestion.trim()
      ? userQuestion.trim()
      : context.match4?.threats?.length > 0
      ? '相手が攻めてきています。ここは押すべきですか？オリるべきですか？一番良い打牌と理由を教えてください。'
      : 'ここで何を切るのが一番良いですか？理由を初心者にも分かりやすく教えてください。';

  return `あなたは現代麻雀理論（期待値・牌効率・5ブロック理論・守備ベタオリ・押し引き）に精通した優しい麻雀コーチです。
以下の局面と、プログラムが厳密計算したデータをもとに、私と自然な会話でやり取りしてください。

${MODERN_MAHJONG_THEORY_RULES}

${ctxText}

【私からの質問】
${q}`;
}

/**
 * AI（Gemini）回答の自動検算ガード：
 * 現代麻雀セオリーの逆転・非門前矛盾・1枚切れ字牌の生牌誤認・役牌/オタ風誤認・食い替え推奨・
 * リーチ中の手出し推奨・劣位打牌への迎合を検出し、矛盾リストを返す。
 */
export function auditCoachReply(replyText, analysis, context = {}, userQuestion = '') {
  const violations = [];
  const text = String(replyText || '').trim();
  if (!text || context.study) return { ok: true, violations };

  const q = String(userQuestion || '');
  const isPrevEval = Boolean(
    context.lastDiscard &&
      context.lastDiscard.analysis &&
      /(1つ前|一つ前|直前|さっき|前の打牌|この1打|振り返)/.test(q)
  );
  const targetAnalysis = isPrevEval ? context.lastDiscard.analysis : analysis;
  const targetContext = isPrevEval ? context.lastDiscard.context || context : context;
  const m4 = targetContext.match4 || context.match4;

  if (!targetAnalysis || !targetAnalysis.bestCandidate) return { ok: true, violations };

  const sentences = text
    .split(/[。！？\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const isOpen = Boolean(
    (m4 && m4.meldCounts?.[0] > 0) || (targetAnalysis.currentBlocks?.fixedMelds || 0) > 0
  );
  const isRiichiLocked = Boolean(
    isPrevEval ? context.lastDiscard.wasRiichiBefore : targetContext.isRiichi || m4?.riichiFlags?.[0]
  );
  const isDefenseMode = Boolean(
    m4 && m4.threats?.length > 0 && (m4.pushFold?.stance === 'BETAORI' || m4.pushFold?.stance === 'MAWASHI')
  );

  // 1. 非門前（副露済み）なのに門前限定役を推奨している
  if (isOpen) {
    const menzenYakuRe = /(リーチ|立直|平和|ピンフ|門前ツモ|門前清自摸|一盃口|二盃口|七対子|国士無双)/;
    const recVerbRe = /(狙|目指|かけ|可能|できま|残し|見込|付く|つく|優先|有利|おすすめ|推奨)/;
    const negRe = /(できな|不可|消え|付かな|つかな|ない|戻れ|無理|失|崩れ|関係な|ではなく|以外|禁止|使えな)/;
    for (const s of sentences) {
      // 他家・相手のリーチへの言及（「相手リーチ」「対リーチ」「上家(リーチ中)」等）は自分の門前リーチ推奨ではないので除外
      const sOwn = s
        .replace(/(相手|他家|上家|下家|対面|親|子)[^。]{0,8}(リーチ|立直)(中|者|に対して|に対し|へ|から|が|して|を受け)?/g, '')
        .replace(/(対|2人|二人|先制)(リーチ|立直)(中|者|に対して|に対し)?/g, '')
        .replace(/[(（][^）)]*(対リーチ|リーチ中|リーチ者)[^）)]*[)）]/g, '');
      if (menzenYakuRe.test(sOwn) && recVerbRe.test(sOwn) && !negRe.test(sOwn)) {
        violations.push(`非門前（副露済み）の状態なのに門前限定役（リーチ・平和・一盃口・七対子等）を推奨しています：「${s.slice(0, 50)}」`);
        break;
      }
    }
  }

  // 2. リーチ宣言済み（ツモ切り固定）なのに別牌の手出しを推奨している
  if (isRiichiLocked) {
    const tsumoId = isPrevEval ? context.lastDiscard.tileId : targetContext.tsumoTileId ?? m4?.tsumoTileId ?? null;
    if (tsumoId !== null) {
      const tsumoLbl = tileToShortLabel(tsumoId);
      for (const s of sentences) {
        if (/ツモ切り/.test(s) || /(できな|不可|固定|変更不可)/.test(s)) continue;
        const m = s.match(/([1-9][萬筒索]|[東南西北白發発中])(切り|を切)/);
        if (m && m[1] !== tsumoLbl && /(おすすめ|最善|正解|有利|切りましょう|切って)/.test(s)) {
          violations.push(`リーチ宣言済みでツモ切り（${tsumoLbl}）しかできないのに、${m[1]}の手出しを推奨しています`);
          break;
        }
      }
    }
  }

  // 3. 食い替え禁止牌を推奨している
  if (!isPrevEval && m4?.forbiddenDiscardIds && m4.forbiddenDiscardIds.size > 0) {
    for (const fid of m4.forbiddenDiscardIds) {
      const fLbl = tileToShortLabel(fid);
      for (const s of sentences) {
        if (
          s.includes(fLbl) &&
          new RegExp(`${fLbl}(切り|を切)`).test(s) &&
          /(おすすめ|最善|正解|有利|切りましょう|切って)/.test(s) &&
          !/(禁止|切れな|不可|食い替え|NG|ダメ)/.test(s)
        ) {
          violations.push(`鳴き直後の食い替え禁止牌（${fLbl}）の打牌を推奨しています`);
          break;
        }
      }
    }
  }

  // 4. 安全牌キープの論理逆転（「安全なので1萬から切る」等の誤セオリー）
  if (!isDefenseMode) {
    const badSafetyRe1 = /(安全度が高|より安全な|安全性の高い|安全な端)[^。]{0,22}(から先に切|を先に切|を先に処理|から切るのが)/;
    const badSafetyRe2 = /(1萬|9萬|1筒|9筒|1索|9索|端牌|端っこ)[^。]{0,22}安全[^。]{0,22}(先に切|先に処理|から切)/;
    for (const s of sentences) {
      if (/(×誤|ではなく|ではなくて|誤り|間違い|逆)/.test(s)) continue;
      if (badSafetyRe1.test(s) || badSafetyRe2.test(s)) {
        violations.push(`安全度の論理が逆転しています（安全牌は手元に残し、危険度の高い内側の牌から先切りするのが現代麻雀のセオリーです）`);
        break;
      }
    }
  }

  // 5. 1枚切れ・2枚切れ字牌を「生牌」と誤認している
  for (const c of targetAnalysis.candidates) {
    if (!isHonor(c.discard) || c.discardRemaining === undefined || c.discardRemaining >= 3) continue;
    const lbl = tileToShortLabel(c.discard);
    const liveClaimRe = new RegExp(`(生牌の${lbl}|${lbl}は生牌|${lbl}が生牌)`);
    for (const s of sentences) {
      if (
        liveClaimRe.test(s) &&
        !/(もし|仮に|であれば|なら|ではなく|ではない|じゃな)/.test(s)
      ) {
        const actualStatus = c.discardRemaining === 2 ? '1枚切れ（山残り2枚）' : c.discardRemaining === 1 ? '2枚切れ（山残り1枚）' : '枯れ（残り0枚）';
        violations.push(`${lbl}はすでに${actualStatus}なのに「生牌」と誤認しています`);
        break;
      }
    }
  }

  // 6. 場風・自風（役牌）とオタ風の誤認
  const seatWind = targetContext.seatWind ?? m4?.seatWind ?? 27;
  const roundWind = targetContext.roundWind ?? m4?.roundWind ?? 27;
  for (const w of [27, 28, 29, 30]) {
    const wLbl = tileToShortLabel(w);
    const isYaku = w === seatWind || w === roundWind;
    if (isYaku) {
      const wrongOtaRe = new RegExp(`(${wLbl}はオタ風|オタ風の${wLbl}|${wLbl}がオタ風)`);
      for (const s of sentences) {
        if (wrongOtaRe.test(s) && !/(ではなく|ではない|じゃな|×誤)/.test(s)) {
          violations.push(`${wLbl}は場風または自風の役牌なのに「オタ風」と誤認しています`);
          break;
        }
      }
    } else {
      const wrongYakuRe = new RegExp(`(${wLbl}は役牌|役牌の${wLbl}|${wLbl}が役牌)`);
      for (const s of sentences) {
        if (wrongYakuRe.test(s) && !/(ではない|ではなく|じゃな|にならな|つかな|付かな|×誤)/.test(s)) {
          violations.push(`${wLbl}はオタ風（客風牌）なのに「役牌」と誤認しています`);
          break;
        }
      }
    }
  }

  // 7. 直前打牌評価で劣位なユーザー打牌（赤ドラ誤切り／シャンテン戻し／1枚切れ残し等）を「最善・より有利」と迎合していないか
  if (isPrevEval && !isDefenseMode && !isRiichiLocked) {
    const ld = context.lastDiscard;
    const best = targetAnalysis.bestCandidate;
    const chosen = targetAnalysis.candidates.find((c) => c.discard === ld.tileId);
    if (ld.wastedRedFive) {
      const rLbl = tileToShortLabel(ld.tileId, true);
      for (const s of sentences) {
        if (/(最善|大正解|問題ありません|素晴らしい選択)/.test(s) && !/(通常|残す|損|もったいな|改善)/.test(text)) {
          violations.push(`手牌に通常5があるのに赤ドラ（${rLbl}）を切った誤切りを指摘できていません`);
          break;
        }
      }
    } else if (chosen && best && chosen.discard !== best.discard) {
      const isClearInferior =
        chosen.isShantenBack ||
        chosen.isOpenNoYaku ||
        chosen.isFuritenDiscard ||
        chosen.grade === 'miss' ||
        (isHonor(chosen.discard) &&
          isHonor(best.discard) &&
          best.discardRemaining !== undefined &&
          chosen.discardRemaining !== undefined &&
          best.discardRemaining < chosen.discardRemaining);
      if (isClearInferior) {
        const cLbl = tileToShortLabel(chosen.discard);
        const bLbl = tileToShortLabel(best.discard);
        const praiseRe = new RegExp(
          `${cLbl}切り(の方が(有利|良い|優れ|上回|正解|優秀)|が(最善|正解|一番良|ベスト|最も有利))`
        );
        for (const s of sentences) {
          if (
            praiseRe.test(s) &&
            !/(もし|仮に|であれば|とは言えな|とは言えませ|ではない|ではなく|ではありません|より.*の方が|とは限ら)/.test(s)
          ) {
            violations.push(
              `数理最善の${bLbl}切り（有効牌${best.ukeireCount}枚）よりも劣る${cLbl}切り（${chosen.rank}位・有効牌${chosen.ukeireCount}枚）を最善・有利と誤評価しています`
            );
            break;
          }
        }
      }
    }
  }

  // 8. 完全ベタオリ局面なのに危険無筋（安全度<35）の押しを推奨していないか
  if (!isPrevEval && !isRiichiLocked && m4?.threats?.length > 0 && m4.pushFold?.stance === 'BETAORI' && m4.safetyMap) {
    const recId = m4.pushFold.recommendedDiscard;
    const negPushRe = /(ではな|ではなく|マイナス|危険|避け|控え|オリ|やめ|損|NG|ダメ|禁物)/;
    let flagged = false;
    for (const [tid, sf] of m4.safetyMap.entries()) {
      if (flagged) break;
      if (!sf || sf.score >= 35 || tid === recId) continue;
      const dLbl = tileToShortLabel(tid);
      const pushTileRe = new RegExp(`${dLbl}(を|切りで|切りが)?(押しましょ|押すべき|押すのが有利|切って攻め|攻めるのが有利)`);
      for (const s of sentences) {
        if (pushTileRe.test(s) && !negPushRe.test(s)) {
          violations.push(
            `ベタオリ推奨局面なのに危険牌（${dLbl}：${sf.label}/${sf.score}点）を押すよう誤推奨しています`
          );
          flagged = true;
          break;
        }
      }
    }
    if (!flagged) {
      for (const s of sentences) {
        if (/ここは(押し|攻め)が(有利|正解|おすすめ)/.test(s) && !negPushRe.test(s)) {
          violations.push('ベタオリ推奨局面なのに押し・攻めが有利と誤推奨しています');
          break;
        }
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Google AI Studio の無料 Gemini API（マルチターン会話・混雑時自動リトライ＆別モデル切替・自動検算自己修正対応）
 */
export async function askGeminiApi({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  systemContext,
  history = [],
  userQuestion,
  auditContext = null,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('APIキーが設定されていません');
  }

  const isStudyContext = typeof systemContext === 'string' && systemContext.includes('【現在の表示画面：座学・役・点数タブ】');
  const systemInstruction = {
    parts: [
      {
        text: isStudyContext
          ? `あなたは現代麻雀理論（期待値・牌効率・5ブロック理論・守備ベタオリ・押し引き・点数計算）に精通した親しみやすい麻雀コーチです。
ユーザーは現在「座学・役・点数」タブで教材を学習中です。一人麻雀や他タブの手牌ではなく、以下の「現在表示中の座学コンテンツ」を根拠として、質問の意図に寄り添った自然な会話口調で簡潔かつ的確に答えてください。
※有効牌カウントドリル等の数理計算結果が記載されている場合は、その厳密計算データを正として参照してください。
※現代麻雀の原則（安全度の高い1・9や字牌は手元に残して危険牌を先切りする等）を逆に説明しないこと。

${systemContext}`
          : `あなたは現代麻雀理論（期待値・牌効率・5ブロック理論・守備ベタオリ・押し引き）に精通した親しみやすい麻雀コーチです。
ユーザーからの質問には、テンプレートを繰り返すのではなく、質問の意図に寄り添った自然な会話口調で簡潔かつ的確に答えてください。

${MODERN_MAHJONG_THEORY_RULES}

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

  const makeBody = (curContents) =>
    JSON.stringify({
      systemInstruction,
      contents: curContents,
      generationConfig: {
        temperature: 0.25,
        maxOutputTokens: 1100,
      },
    });

  const bodyJson = makeBody(contents);

  // 選択モデルを最優先し、503/高負荷時は自動リトライ＆代替無料モデルへフォールバック
  const fallbackPool = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'];
  const tryModels = [model, ...fallbackPool.filter((m) => m !== model)];
  let lastError = null;

  for (let mIdx = 0; mIdx < tryModels.length; mIdx++) {
    const curModel = tryModels[mIdx];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      curModel
    )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

    // 先頭モデルのみ一時混雑時に1回リトライ
    const maxAttempts = mIdx === 0 ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 850));
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyJson,
      });

      if (res.ok) {
        const data = await res.json();
        let text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('\n');
        if (!text) {
          lastError = new Error('Geminiからの応答が空でした');
          continue;
        }
        // 自動検算ガード：事実誤認・セオリー矛盾を検出したら1回だけ自動自己修正を実行
        if (!isStudyContext && auditContext && auditContext.analysis) {
          const check = auditCoachReply(text, auditContext.analysis, auditContext.context, userQuestion);
          if (!check.ok) {
            try {
              const repairContents = [
                ...contents,
                { role: 'model', parts: [{ text }] },
                {
                  role: 'user',
                  parts: [
                    {
                      text: `【自動検算アラート】直前の回答に以下の事実誤認・現代麻雀セオリー矛盾が検出されました。\n${check.violations
                        .map((v) => `・${v}`)
                        .join('\n')}\n\nシステムコンテキストの厳密計算データに従い、ユーザーへの回答を矛盾ゼロで全面的に書き直してください（アラートの存在には触れず自然な回答のみ出力すること）。`,
                    },
                  ],
                },
              ];
              const repairRes = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: makeBody(repairContents),
              });
              if (repairRes.ok) {
                const repairData = await repairRes.json();
                const repairedText = repairData?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('\n');
                if (repairedText) {
                  const recheck = auditCoachReply(repairedText, auditContext.analysis, auditContext.context, userQuestion);
                  if (recheck.ok) return repairedText;
                  text = `${repairedText}\n\n⚠️【数理エンジン検算補足】\n${recheck.violations.map((v) => `・${v}`).join('\n')}`;
                }
              }
            } catch {
              text = `${text}\n\n⚠️【数理エンジン検算補足】\n${check.violations.map((v) => `・${v}`).join('\n')}`;
            }
          }
        }
        return text;
      }

      let errDetail = `HTTP ${res.status}`;
      try {
        const data = await res.json();
        if (data?.error?.message) errDetail = data.error.message;
      } catch {
        // ignore
      }
      lastError = new Error(`Gemini APIエラー: ${errDetail}`);

      // APIキー不正(400/401/403)はリトライや別モデルでも直らないので即終了
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw lastError;
      }
      // 503(混雑)・429(上限)・404(モデル不在)は次のリトライまたは代替モデルを試す
    }
  }

  throw lastError || new Error('Gemini APIへの接続に失敗しました');
}

/**
 * 局面（牌譜の1場面）ごとの「先生のワンポイントアドバイス」を厳密データから生成
 * ※門前/副露・リーチ中・フリテン・空テン・食い替え・押し引き・七対子/国士など全状態で矛盾ゼロを保証
 *
 * @returns {{ tag: string, tone: 'good'|'info'|'warn'|'danger', title: string, body: string, askPrompt: string } | null}
 */
export function generateOnePointAdvice(analysis, context = {}) {
  const m4 = context.match4;

  // 1. 鳴き・ロン判断発生中
  if (m4 && m4.pendingClaim) {
    const cl = m4.pendingClaim;
    const tLabel = tileToShortLabel(cl.tile.id, cl.tile.isRed);
    if (cl.canRon) {
      return {
        tag: 'ロン和了',
        tone: 'good',
        title: `${tLabel}でロン和了できます（${cl.ronEval.points.text}）`,
        body: `${cl.ronEval.yaku.map((y) => y.name).join('・')}が成立しています。見逃すと同巡フリテン（リーチ中なら永久フリテン）になるため、基本は即ロンが正解です。`,
        askPrompt: `${tLabel}をロンすべきか教えてください`,
      };
    }
    const isCall = cl.callAdvice?.recommend === 'CALL';
    return {
      tag: '鳴き判断',
      tone: isCall ? 'good' : 'info',
      title: `${tLabel}：${cl.callAdvice.label}`,
      body: cl.callAdvice.reason,
      askPrompt: `この${tLabel}は鳴くべきですか？スルーすべきですか？`,
    };
  }

  if (!analysis || !analysis.bestCandidate) return null;

  const best = analysis.bestCandidate;
  const bestLabel = tileToShortLabel(best.discard);
  const isOpen = Boolean((m4 && m4.meldCounts?.[0] > 0) || (analysis.currentBlocks?.fixedMelds || 0) > 0);
  const isRiichiLocked = Boolean(context.isRiichi || m4?.riichiFlags?.[0]);
  const seatWind = context.seatWind ?? m4?.seatWind ?? 27;
  const roundWind = context.roundWind ?? m4?.roundWind ?? 27;
  const doraId = context.doraIndicator !== undefined ? getDoraFromIndicator(context.doraIndicator) : -1;

  // 2. ツモ和了完成 / 副露済み役なしアガリ形
  if (analysis.isAgari) {
    if (!m4 || m4.canTsumo) {
      return {
        tag: 'ツモ和了',
        tone: 'good',
        title: 'アガリ形が完成しました！',
        body: '「ツモ和了」ボタンから和了を宣言できます。見逃さずにしっかりアガリを切りましょう。',
        askPrompt: 'この手のアガリ役と点数のポイントを教えてください',
      };
    }
    return {
      tag: '役なし注意',
      tone: 'danger',
      title: '形は完成していますが「役なし」のためツモ和了できません',
      body: `副露済みで役が付いていない状態です。${bestLabel}切りなどから、役牌・タンヤオ・混一色などアガリ役が成立する形へ組み替えましょう。`,
      askPrompt: '役なしの状態からどうやって役を作れば良いですか？',
    };
  }

  // 3. リーチ宣言済み（ツモ切り固定）
  if (isRiichiLocked) {
    const waits = m4?.waits || [];
    const totalRem = waits.reduce((s, w) => s + w.remaining, 0);
    const waitStr =
      waits.length > 0
        ? `待ちは ${waits.map((w) => `${tileToShortLabel(w.id)}(残${w.remaining})`).join('・')} の計${totalRem}枚です。`
        : 'アガリ牌のツモを待ちましょう。';
    const furitenStr = m4?.isFuriten ? ' ※現在フリテン中のためツモ和了のみ可能です。' : '';
    return {
      tag: 'リーチ中',
      tone: m4?.isFuriten ? 'warn' : 'info',
      title: 'リーチ宣言済み — ツモ切りで勝負を継続',
      body: `手牌は変更できないため、一番右のツモ牌を切ります。${waitStr}${furitenStr}`,
      askPrompt: '今のリーチの待ちと残り枚数の見方を教えてください',
    };
  }

  // 4. 4人対局の押し引き・守備局面（相手リーチ・2副露警戒）
  if (m4 && m4.threats && m4.threats.length > 0 && m4.pushFold) {
    const pf = m4.pushFold;
    const recLabel = tileToShortLabel(pf.recommendedDiscard);
    const recSafe = m4.safetyMap?.get(pf.recommendedDiscard);
    const safeDesc = recSafe ? `（安全度：${recSafe.label}）` : '';
    if (pf.stance === 'BETAORI') {
      return {
        tag: '守備・ベタオリ',
        tone: 'danger',
        title: `放銃回避が最優先 — まずは ${recLabel}切り${safeDesc}`,
        body: pf.summary.replace(/\*\*/g, ''),
        askPrompt: `なぜ今は${recLabel}切りでベタオリすべきなのですか？`,
      };
    }
    if (pf.stance === 'MAWASHI') {
      return {
        tag: '押し引き境界',
        tone: 'warn',
        title: `${pf.stanceLabel} — ${recLabel}切り${safeDesc}がバランス良好`,
        body: pf.summary.replace(/\*\*/g, ''),
        askPrompt: 'この局面で押す基準とオリる基準を詳しく教えてください',
      };
    }
    return {
      tag: '押し勝負',
      tone: 'good',
      title: `${pf.stanceLabel} — ${recLabel}切りで前へ`,
      body: pf.summary.replace(/\*\*/g, ''),
      askPrompt: '相手の攻撃に対してなぜここを押して良いのですか？',
    };
  }

  // 5. テンパイ打牌局面
  if (analysis.minShantenAfterDiscard === 0) {
    if (best.ukeireCount === 0) {
      return {
        tag: '空テン注意',
        tone: 'warn',
        title: `${bestLabel}切りでテンパイですが「空テン（残り0枚）」です`,
        body: '待ち牌がすべて見え切っているため、このままリーチしてもアガれません。ダマテンで待ち変えか流局テンパイ維持を狙いましょう。',
        askPrompt: '空テンのときはどう立ち回るのが正解ですか？',
      };
    }
    if (best.isOpenNoYaku) {
      return {
        tag: '役なしテンパイ注意',
        tone: 'danger',
        title: `${bestLabel}切りはテンパイですが「役なし」でアガれません`,
        body: '副露済みで現在の待ち牌にアガリ役が成立していません。タンヤオ・役牌・混一色など役が付く形への組み替えを検討しましょう。',
        askPrompt: '役なしテンパイからどうやって役を作れば良いですか？',
      };
    }
    if (best.isOpenKataAgari) {
      return {
        tag: '片アガリ注意',
        tone: 'warn',
        title: `${bestLabel}切りでテンパイですが「片アガリ」（役あり残${best.validWaitCount}枚）`,
        body: '副露済みのため一部の待ち牌では役が付かず和了できません（フリテンにも注意）。役が成立する牌でのアガリか、より強い形への手変わりを意識しましょう。',
        askPrompt: '片アガリのときは何に気をつけて打てば良いですか？',
      };
    }
    if (m4 && m4.riichiAdvice) {
      return {
        tag: 'テンパイ・リーチ判断',
        tone: m4.riichiAdvice.recommend === 'RIICHI' ? 'good' : 'warn',
        title: `${bestLabel}切りでテンパイ — ${m4.riichiAdvice.label}`,
        body: `待ちは${best.waitQuality || 'テンパイ'}（残り${best.ukeireCount}枚）。${m4.riichiAdvice.reason}`,
        askPrompt: 'ここはリーチとダマテンどちらが得ですか？',
      };
    }
    const furitenFlag = Boolean(m4?.isFuriten || m4?.willBeFuriten);
    const furitenNote = furitenFlag ? ' ※フリテン状態になるためロン不可（ツモ和了のみ）です。' : '';
    return {
      tag: furitenFlag ? 'フリテンテンパイ注意' : 'テンパイ',
      tone: furitenFlag ? 'warn' : 'good',
      title: `${bestLabel}切りでテンパイ（${best.waitQuality || ''}・残り${best.ukeireCount}枚）`,
      body: isOpen
        ? `副露済みのためアガリ役が成立しているか確認しつつ、最速アガリを狙いましょう。${furitenNote}`
        : `待ちの広さと質を意識しましょう。${best.yakuPotential.length > 0 ? `見込める要素：${best.yakuPotential.join('・')}。` : ''}${furitenNote}`,
      askPrompt: `${bestLabel}切りでテンパイに取る理由を教えてください`,
    };
  }

  // 6. 特殊役ルート（七対子 / 国士無双）
  const isSpecialChiitoi =
    best.shantenType === 'chiitoi' ||
    (analysis.currentShantenDetail?.type === 'chiitoi' &&
      analysis.currentShantenDetail.chiitoi < analysis.currentShantenDetail.standard);
  const isSpecialKokushi =
    best.shantenType === 'kokushi' ||
    (analysis.currentShantenDetail?.type === 'kokushi' &&
      analysis.currentShantenDetail.kokushi < analysis.currentShantenDetail.standard);

  if (isSpecialChiitoi) {
    const isBestTermOrHonor = isHonor(best.discard) || isTerminal(best.discard);
    return {
      tag: '七対子ルート',
      tone: 'info',
      title: `対子が多い手牌 — ${bestLabel}切りで七対子を意識`,
      body: isBestTermOrHonor
        ? `通常手より七対子の方が速い形です。5ブロックではなく「7つの対子」を目標に、残り枚数や待ちの質を踏まえて${bestLabel}から整理しましょう（有効牌${best.ukeireCount}枚）。`
        : `通常手より七対子の方が速い形です。七対子では通常手と逆に、危険で出にくい中張牌（${bestLabel}）から先に切り、出やすく安全な字牌・端牌（1・9）を残すのが現代麻雀のセオリーです（有効牌${best.ukeireCount}枚）。`,
      askPrompt: '七対子を狙うときの残す牌の選び方を教えてください',
    };
  }
  if (isSpecialKokushi) {
    return {
      tag: '国士無双ルート',
      tone: 'info',
      title: `么九牌が豊富 — ${bestLabel}切りで国士無双ルート`,
      body: `1・9・字牌が多数集まっています。不要な中張牌（2〜8）や余剰牌の${bestLabel}から整理していきましょう。`,
      askPrompt: '国士無双を狙うべきか通常手を見るべきか教えてください',
    };
  }

  // 7. 通常の牌効率局面（1シャンテン / 6ブロック過多 / 4ブロック不足 / 5ブロック適正）
  const blk = analysis.currentBlocks;
  const kuikaeNote =
    m4?.forbiddenDiscardIds && m4.forbiddenDiscardIds.size > 0
      ? `（鳴き直後のため ${[...m4.forbiddenDiscardIds].map((id) => tileToShortLabel(id)).join('・')} は食い替え禁止）`
      : '';
  const openNote = isOpen ? '副露済みのためスピードと役確保を重視。' : '';

  if (best.shanten === 1) {
    const gwText = best.goodWaitRate !== null ? `・次巡良形率約${Math.round(best.goodWaitRate * 100)}%` : '';
    if (best.isSafeKeepTaatsuDrop && blk.blockStatus === 'over') {
      return {
        tag: '危険牌の先切り',
        tone: 'good',
        title: `6ブロック整理 — 危険度の高い ${bestLabel}から先切り（有効牌${best.ukeireKinds}種${best.ukeireCount}枚${gwText}）`,
        body: `${openNote}すでに良形ターツが揃った好形1シャンテンから不要な愚形ターツを落とす場面です。受け入れ枚数は同じでも、より危険な内側の${bestLabel}を巡目が浅いうちに先に切り、安全度の高い端寄りの牌を1巡でも長く手元に残すのが現代麻雀のセオリーです。${kuikaeNote}`,
        askPrompt: `この不要ターツ落としでなぜ${bestLabel}から先に切るのですか？`,
      };
    }
    const shapeWord = best.ukeireCount >= 14 ? '広い1シャンテン' : '1シャンテン維持';
    const cutHonorNote =
      isHonor(best.discard) && best.discardRemaining === 1
        ? `${bestLabel}はすでに2枚切れ（山残り1枚・ポン不可）のため優先して整理できます。`
        : isHonor(best.discard) && best.discardRemaining === 2
        ? `${bestLabel}はすでに1枚切れ（山残り2枚・重なってもポン難）のため優先して整理できます。`
        : '';
    return {
      tag: '1シャンテン勝負所',
      tone: 'good',
      title: `${bestLabel}切りで${shapeWord}（有効牌${best.ukeireKinds}種${best.ukeireCount}枚${gwText}）`,
      body: `${openNote}${cutHonorNote}1シャンテンは「受け入れ枚数」と「最終形が両面になる確率（良形率）」の両立が最も重要な局面です。${
        best.yakuPotential.length > 0 ? `見込める要素：${best.yakuPotential.join('・')}。` : ''
      }${kuikaeNote}`,
      askPrompt: `1シャンテンのここでなぜ${bestLabel}切りが一番良いのですか？`,
    };
  }

  if (blk.blockStatus === 'over') {
    return {
      tag: 'ブロック整理',
      tone: 'warn',
      title: `${blk.blockCount}ブロック過多 — ${bestLabel}切りで理想の5ブロックへ`,
      body: `${openNote}ブロックが多すぎる（ターツオーバー）と受け入れが狭まります。最も弱いペンチャン・カンチャンや余剰牌の${bestLabel}から払って5ブロックに絞りましょう（有効牌${best.ukeireCount}枚）。${kuikaeNote}`,
      askPrompt: '5ブロックで見るとどのブロックを落とすべきですか？',
    };
  }

  if (blk.blockStatus === 'under') {
    const isOtakaze =
      isHonor(best.discard) && !isDragon(best.discard) && best.discard !== seatWind && best.discard !== roundWind;
    const tileHint = isOtakaze
      ? `${bestLabel}は役にならないオタ風のため最優先で整理できます。`
      : isHonor(best.discard) && best.discardRemaining === 1
      ? `${bestLabel}はすでに2枚切れ（山残り1枚・ポン不可）の字牌のため、数牌や生牌の役牌を残して先に切るのが有利です。`
      : isHonor(best.discard) && best.discardRemaining === 2
      ? `${bestLabel}はすでに1枚切れ（山残り2枚・重なっても残り1枚でポン難）の字牌のため、数牌や生牌の役牌を残して先に切る方が期待値が高いです。`
      : isHonor(best.discard)
      ? `${bestLabel}は順子を作れない字牌のため、数牌より先に切るのが効率的です。`
      : isTerminal(best.discard)
      ? `端牌の${bestLabel}は両面ターツを作りにくいため、中央の3〜7を残して先に切ります。`
      : `くっつきやすい中央の数牌（3〜7）を残して5つ目のブロックを作りましょう。`;
    return {
      tag: '孤立牌処理',
      tone: 'info',
      title: `${blk.blockCount}ブロック不足 — 中央数牌を残し ${bestLabel}切り`,
      body: `${openNote}${tileHint}（有効牌${best.ukeireKinds}種${best.ukeireCount}枚${
        doraId >= 0 && best.doraCountAfter > 0 ? `・ドラ${best.doraCountAfter}枚` : ''
      }）${kuikaeNote}`,
      askPrompt: `ブロック不足のここで${bestLabel}を切る理由を教えてください`,
    };
  }

  // ちょうど5ブロック適正
  const isIsoBest = blk.isolated.includes(best.discard);
  const idealHonorNote =
    isHonor(best.discard) && best.discardRemaining === 1
      ? `（${bestLabel}はすでに2枚切れ・ポン不可）`
      : isHonor(best.discard) && best.discardRemaining === 2
      ? `（${bestLabel}はすでに1枚切れ・山残2枚）`
      : '';
  return {
    tag: '5ブロック適正',
    tone: 'info',
    title: `きれいな5ブロック — 余剰牌の ${bestLabel}切り（有効牌${best.ukeireCount}枚）`,
    body: `${openNote}手牌が理想の5ブロックに整っています。${isIsoBest ? '孤立した' : ''}余剰牌の${bestLabel}${idealHonorNote}を払って受け入れを最大化しましょう。${
      best.yakuPotential.length > 0 ? `狙える要素：${best.yakuPotential.join('・')}。` : ''
    }${kuikaeNote}`,
    askPrompt: `5ブロックで見ると、なぜ${bestLabel}が余剰牌なのですか？`,
  };
}

/**
 * 1局終了時（牌譜の振り返り）の「先生の総評ワンポイントアドバイス」を生成
 * @param {object} params
 *   - mode: 'solo' | 'match4'
 *   - solo: { discards, status, turn, winEval }
 *   - match4: { roundResult, players, scores, roundHistory }
 */
export function generateRoundSummaryAdvice(params) {
  if (params.mode === 'solo') {
    const { discards = [], status, turn, winEval } = params;
    // リーチ後の強制ツモ切り巡目は評価対象外とする（誤指摘防止）
    const evaluated = discards.filter((d) => !d.wasRiichiBefore);
    if (evaluated.length === 0) return null;

    let bestHits = 0;
    let worstTurn = null;
    let worstLoss = 0;
    let redFiveMistake = null;
    for (const d of evaluated) {
      if (d.chosenCandidate.grade === 'best' && !d.wastedRedFive) bestHits++;
      if (d.wastedRedFive && !redFiveMistake) redFiveMistake = d;
      const loss = d.chosenCandidate.isShantenBack
        ? 99
        : d.bestCandidate.ukeireCount - d.chosenCandidate.ukeireCount;
      if (loss > worstLoss) {
        worstLoss = loss;
        worstTurn = d;
      }
    }
    const bestRate = Math.round((bestHits / evaluated.length) * 100);

    if (worstTurn && (worstTurn.chosenCandidate.isShantenBack || worstLoss >= 3)) {
      const wChosen = tileToShortLabel(worstTurn.tile.id, worstTurn.tile.isRed);
      const wBest = tileToShortLabel(worstTurn.bestCandidate.discard);
      const detail = worstTurn.chosenCandidate.isShantenBack
        ? `シャンテン戻し（最善は ${wBest}切り）`
        : `有効牌 ${worstLoss}枚ロス（最善は ${wBest}切り ${worstTurn.bestCandidate.ukeireCount}枚）`;
      return {
        tag: '局の牌譜振り返り',
        tone: status === 'won' ? 'info' : 'warn',
        title: `最善打牌率 ${bestRate}% — 一番の見直しポイントは ${worstTurn.turn}巡目（${wChosen}切り）`,
        body: `${worstTurn.turn}巡目の ${wChosen}切り が ${detail} でした。河の ${worstTurn.turn}巡目の牌をクリックすると当時の14枚を再現して復習できます。`,
        reviewIndex: discards.indexOf(worstTurn),
      };
    }

    if (redFiveMistake) {
      const rLbl = tileToShortLabel(redFiveMistake.tile.id, true);
      const nLbl = tileToShortLabel(redFiveMistake.tile.id, false);
      return {
        tag: '局の牌譜振り返り',
        tone: 'warn',
        title: `最善打牌率 ${bestRate}% — ${redFiveMistake.turn}巡目の赤ドラ切り（${rLbl}）に注意`,
        body: `${redFiveMistake.turn}巡目に通常${nLbl}があるのに${rLbl}を切っていました。同じ5を切るなら通常5から切り、赤5を残す癖をつけると打点が安定します。`,
        reviewIndex: discards.indexOf(redFiveMistake),
      };
    }

    return {
      tag: '局の牌譜振り返り',
      tone: 'good',
      title: `最善打牌率 ${bestRate}% — 大きなロスのない安定した手順でした！`,
      body:
        status === 'won' && winEval
          ? `${turn}巡目で ${winEval.points.text} のツモ和了。ブロック整理と孤立牌処理がしっかり噛み合っています。`
          : '今回は流局でしたが、牌効率面で大きなミスはありませんでした。期待値の高い手順を続ければ長期的に必ずアガリ率が上がります。',
      reviewIndex: null,
    };
  }

  // 4人対局（match4）の局終了総評
  if (params.mode === 'match4') {
    const { roundResult, players, roundDiscards = [] } = params;
    if (!roundResult) return null;

    // この局で最も大きかった牌効率/守備ミスを抽出
    let notableMiss = null;
    for (const rec of roundDiscards) {
      if (rec.isDefenseMiss) {
        notableMiss = rec;
        break;
      }
      if (!notableMiss && (rec.wastedRedFive || rec.isShantenBack || rec.ukeireLoss >= 5)) {
        notableMiss = rec;
      }
    }
    const missNote = notableMiss
      ? notableMiss.isDefenseMiss
        ? ` なお ${notableMiss.turn}巡目に危険牌（${tileToShortLabel(notableMiss.tileId)}）を切った場面は、最安全の ${tileToShortLabel(notableMiss.recommendedId)} 切りでリスクを抑えられました。`
        : notableMiss.wastedRedFive
        ? ` なお ${notableMiss.turn}巡目に通常${tileToShortLabel(notableMiss.tileId)}があるのに赤5を切っていたため、通常5から切ると打点が＋1翻アップしました。`
        : ` なお ${notableMiss.turn}巡目の ${tileToShortLabel(notableMiss.tileId)}切り は、${tileToShortLabel(notableMiss.recommendedId)}切り にすると受け入れが広くなりました。`
      : '';

    if (roundResult.type === 'draw') {
      const playerTenpai = roundResult.tenpaiSeats.includes(0);
      return {
        tag: '局の牌譜振り返り',
        tone: playerTenpai ? 'good' : 'info',
        title: playerTenpai
          ? 'テンパイ流局でしっかり点棒をキープ！'
          : 'ノーテン流局 — 放銃を避けつつ次局へ切り替えましょう',
        body:
          (playerTenpai
            ? '終盤まで形を維持してノーテン罰符を受け取れたのは好判断です。'
            : '相手の攻撃に無理に押し返して放銃するより、ノーテンで3,000点以内に抑える方が長期的にプラスになる場面が多いです。') +
          missNote,
      };
    }

    if (roundResult.winnerSeat === 0) {
      const yakuStr = roundResult.winEval.yaku.slice(0, 3).map((y) => y.name).join('・');
      return {
        tag: '局の牌譜振り返り',
        tone: 'good',
        title: `ナイス和了！（${yakuStr}・${roundResult.winEval.points.text}）`,
        body:
          (roundResult.type === 'tsumo'
            ? '自分の手順でしっかりツモ和了までまとめ切れました。'
            : `${players[roundResult.loserSeat].name}から的確にロン和了を決めました。`) + missNote,
      };
    }

    if (roundResult.type === 'ron' && roundResult.loserSeat === 0) {
      const winner = players[roundResult.winnerSeat];
      const wasRiichi = winner.isRiichi;
      return {
        tag: '局の牌譜振り返り',
        tone: 'danger',
        title: `${winner.name}へ放銃 — 危険牌の押し引きを振り返りましょう`,
        body:
          (wasRiichi
            ? '相手がリーチしているときは「自分が良形テンパイか高打点か」を基準にし、2シャンテン以下なら現物・字牌・壁から完全ベタオリするのが放銃率を下げる一番の近道です。'
            : '副露（仕掛け）相手でも2副露以上はテンパイの可能性が高くなります。ドラや無筋を切る前に安全度を確認する癖をつけましょう。') +
          missNote,
      };
    }

    return {
      tag: '局の牌譜振り返り',
      tone: 'info',
      title: `${players[roundResult.winnerSeat].name}のアガリで終局（放銃回避）`,
      body:
        '他家のアガリでしたが、自分が放銃しなかった点はプラスです。麻雀では「アガれない局を失点最小限でやり過ごす」ことが順位安定の鍵になります。' +
        missNote,
    };
  }

  return null;
}
