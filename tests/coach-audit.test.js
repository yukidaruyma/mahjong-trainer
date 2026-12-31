import test from 'node:test';
import assert from 'node:assert/strict';

import {
  emptyCounts,
  getDoraFromIndicator,
  parseHandString,
} from '../src/engine/tiles.js';
import { analyzeHand14, evaluateYakuPotential } from '../src/engine/efficiency.js';
import { evaluateWinningHand } from '../src/engine/scoring.js';
import {
  evaluateCallDecision,
  evaluateHandSafety,
  evaluatePushFold,
  evaluateRiichiDecision,
  evaluateTileSafetyAgainst,
} from '../src/engine/defense.js';
import { Match4Engine } from '../src/engine/match4.js';
import {
  answerLocalQuestion,
  buildGeminiPrompt,
  buildSituationContextText,
  detectMentionedTiles,
  explainAnalysis,
  generateOnePointAdvice,
  generateRoundSummaryAdvice,
} from '../src/coach/coach.js';
import { NANIKIRU_PROBLEMS } from '../src/data/nanikiruProblems.js';
import {
  EFFICIENCY_LESSONS,
  SCORING_QUIZZES,
  SHAPE_LAB_ITEMS,
  STUDY_CHAPTERS,
  UKEIRE_DRILLS,
  YAKU_CATALOG,
} from '../src/data/studyData.js';
import { calculateUkeire } from '../src/engine/efficiency.js';

const FORBIDDEN_OPEN_PATTERNS = [
  /先制リーチを目指/,
  /門前リーチを目指/,
  /最速で良形先制リーチ/,
  /まずはリーチ・ツモ・平和/,
  /平和\(ピンフ\)/,
  /狙える要素：[^\n]*七対子/,
  /見込める要素：[^\n]*平和/,
  /見込める要素：[^\n]*七対子/,
];

function assertNoOpenContradiction(text, label) {
  for (const re of FORBIDDEN_OPEN_PATTERNS) {
    assert.equal(re.test(text), false, `[${label}] 副露済みなのに門前矛盾 (${re}):\n${text}`);
  }
}

test('coach全場面検証: リーチ中・空テン・七対子・役なしアガリ・食い替え禁止・ベタオリ・Geminiコンテキスト', () => {
  // 1. リーチ中の手番（ツモ切りしかできない）
  const riichiHand = parseHandString('234m456p678s34s88p1z');
  const riichiAna = analyzeHand14(riichiHand.counts);
  const riichiCtx = {
    handTiles: riichiHand.tiles,
    doraIndicator: 0,
    turn: 9,
    isRiichi: true,
    tsumoTileId: 27,
    match4: {
      roundTitle: '東1局',
      wallRemaining: 30,
      scores: [24000, 25000, 25000, 25000],
      playerNames: ['あなた', '下家', '対面', '上家'],
      riichiFlags: [true, false, false, false],
      meldCounts: [0, 0, 0, 0],
      openMelds: [],
      waits: [{ id: 19, remaining: 3 }, { id: 22, remaining: 4 }],
      isFuriten: false,
      threats: [],
      safetyMap: new Map(),
      pushFold: { stance: 'PUSH', stanceLabel: 'リーチ中', summary: '', recommendedDiscard: 27, safestDiscards: [] },
      canTsumo: false,
    },
  };
  const expRiichi = explainAnalysis(riichiAna, null, riichiCtx);
  assert.ok(expRiichi.includes('リーチ中') && expRiichi.includes('ツモ切り'), `リーチ中はツモ切りを案内すべき: ${expRiichi}`);
  const tipRiichi = generateOnePointAdvice(riichiAna, riichiCtx);
  assert.equal(tipRiichi.tag, 'リーチ中');
  assert.ok(tipRiichi.body.includes('ツモ牌'));

  // 2. 空テン（待ち牌が残り0枚）でリーチ非推奨になること
  // 123m 456m 789s 89p 55s 1z -> 1z切りで7p(id=15)ペンチャン待ち。7pが4枚見えなら残り0枚の空テン！
  const karaHand = parseHandString('123456m89p55789s1z');
  const extVis = emptyCounts();
  extVis[15] = 4; // 7p 4枚見え
  const karaAna = analyzeHand14(karaHand.counts, { externalVisible: extVis });
  assert.equal(karaAna.bestCandidate.ukeireCount, 0);
  const karaRiichi = evaluateRiichiDecision(karaAna.bestCandidate, {
    doraCount: 0,
    hasNaturalYaku: false,
    opponentRiichiCount: 0,
  });
  assert.equal(karaRiichi.recommend, 'DAMA', '空テンはリーチ非推奨(DAMA)であるべき');
  assert.ok(karaRiichi.label.includes('空テン'));
  const tipKara = generateOnePointAdvice(karaAna, { handTiles: karaHand.tiles, doraIndicator: 0, turn: 12 });
  assert.equal(tipKara.tag, '空テン注意');

  // 3. 七対子ルートで5ブロック理論を押し付けないこと
  const chiiHand = parseHandString('1199m2288p3377s12z');
  const chiiAna = analyzeHand14(chiiHand.counts);
  const chiiExp = explainAnalysis(chiiAna, null, { handTiles: chiiHand.tiles, doraIndicator: 0, turn: 8 });
  assert.ok(chiiExp.includes('七対子') && !chiiExp.includes('理想の5ブロックに近づける'), `七対子手で5ブロック指示をしてはいけない: ${chiiExp}`);
  const chiiBlkAns = answerLocalQuestion('5ブロックで見ると？', chiiAna, null, { handTiles: chiiHand.tiles });
  assert.ok(chiiBlkAns.includes('七対子'), `七対子手のブロック質問は七対子ルートで答えるべき: ${chiiBlkAns}`);
  const tipChii = generateOnePointAdvice(chiiAna, { handTiles: chiiHand.tiles, doraIndicator: 0, turn: 8 });
  assert.ok(tipChii.title.includes('テンパイ') || tipChii.tag === '七対子ルート');

  // 4. 副露済み役なしアガリ形（canTsumo = false）で役なし警告を出すこと
  const noYakuClosed = parseHandString('789m234p567s11z'); // 11枚 + 123mチー (自風南・場風南で東はオタ風)
  const noYakuAna = analyzeHand14(noYakuClosed.counts, {
    fixedMelds: 1,
    openMelds: [{ type: 'chi', tiles: [{ id: 0 }, { id: 1 }, { id: 2 }] }],
    seatWind: 28,
    roundWind: 28,
  });
  const noYakuCtx = {
    handTiles: noYakuClosed.tiles,
    match4: {
      meldCounts: [1, 0, 0, 0],
      riichiFlags: [false, false, false, false],
      threats: [],
      safetyMap: new Map(),
      canTsumo: false,
    },
  };
  assert.equal(noYakuAna.isAgari, true);
  const noYakuExp = explainAnalysis(noYakuAna, null, noYakuCtx);
  assert.ok(noYakuExp.includes('役がない') || noYakuExp.includes('役なし'), `役なしアガリ形は役なし警告すべき: ${noYakuExp}`);
  const tipNoYaku = generateOnePointAdvice(noYakuAna, noYakuCtx);
  assert.equal(tipNoYaku.tag, '役なし注意');

  // 5. 食い替え禁止牌を質問されたときに「食い替え禁止」と正確に答えること
  const kuikaeHand = parseHandString('36m123p456p789s');
  const kuikaeAna = analyzeHand14(kuikaeHand.counts, {
    fixedMelds: 1,
    openMelds: [{ type: 'chi', tiles: [{ id: 2 }, { id: 3 }, { id: 4 }] }],
    forbiddenDiscards: new Set([2, 5]),
  });
  const kuikaeCtx = {
    handTiles: kuikaeHand.tiles,
    doraIndicator: 0,
    turn: 7,
    match4: {
      roundTitle: '東1局',
      wallRemaining: 40,
      scores: [25000, 25000, 25000, 25000],
      playerNames: ['あなた', '下家', '対面', '上家'],
      riichiFlags: [false, false, false, false],
      meldCounts: [1, 0, 0, 0],
      openMelds: [{ type: 'chi', tiles: [{ id: 2 }, { id: 3 }, { id: 4 }] }],
      forbiddenDiscardIds: new Set([2, 5]),
      isFuriten: true,
      threats: [],
      safetyMap: new Map(),
    },
  };
  const ansKuikae = answerLocalQuestion('何で6萬はだめなの？', kuikaeAna, null, kuikaeCtx);
  assert.ok(ansKuikae.includes('食い替え禁止'), `食い替え禁止と答えるべき: ${ansKuikae}`);
  assert.ok(!ansKuikae.includes('入っていません'), '手牌にあるのに「入っていません」と嘘をついてはいけない');

  // 6. ベタオリ推奨局面で安全牌(3m現物・効率最善ではない)を聞かれたとき、守備最優先で肯定すること
  const foldHand = parseHandString('2358m259p147s1237z');
  const opp = { name: '対面CPU', isRiichi: true, isDealer: false, seatWind: 29, genbutsuSet: new Set([2]), openMelds: [] }; // 3m現物
  const vis = emptyCounts();
  const foldAna = analyzeHand14(foldHand.counts);
  const foldSafety = evaluateHandSafety([...new Set(foldHand.ids)], [opp], vis);
  const pf = evaluatePushFold(foldAna, [opp], foldSafety, { doraCount: 0, turn: 10 });
  assert.equal(pf.stance, 'BETAORI');
  assert.equal(pf.recommendedDiscard, 2); // 3m
  const ansSafe = answerLocalQuestion('3萬はどう？', foldAna, null, {
    handTiles: foldHand.tiles,
    match4: {
      meldCounts: [0, 0, 0, 0],
      riichiFlags: [false, false, true, false],
      threats: [opp],
      safetyMap: foldSafety,
      pushFold: pf,
    },
  });
  assert.ok(ansSafe.includes('ベタオリ') && !ansSafe.includes('有効牌が'), `ベタオリ最安全牌は守備面から肯定すべき: ${ansSafe}`);

  // 7. Geminiシステムコンテキストに副露詳細・フリテン・食い替え禁止がすべて含まれること
  const gemCtx = buildSituationContextText(kuikaeAna, null, kuikaeCtx);
  assert.ok(gemCtx.includes('3萬4萬5萬(チー)'), '副露の具体牌が含まれること');
  assert.ok(gemCtx.includes('非門前'), '非門前フラグが含まれること');
  assert.ok(gemCtx.includes('フリテン中'), 'フリテン状態が含まれること');
  assert.ok(gemCtx.includes('食い替え禁止牌: 3萬・6萬'), '食い替え禁止牌が含まれること');

  // 8. ベタオリで最安全牌(現物)を切った直後の「1つ前の打牌評価」で好守備と肯定し、牌効率ロス批判しないこと
  const prevBetaHand = parseHandString('135m259p1457s1237z');
  const oppBeta = { name: '上家CPU', isRiichi: true, isDealer: false, seatWind: 30, genbutsuSet: new Set([0]), openMelds: [] };
  const prevBetaAna = analyzeHand14(prevBetaHand.counts);
  const prevBetaSf = evaluateHandSafety([...new Set(prevBetaHand.ids)], [oppBeta], emptyCounts());
  const prevBetaPf = evaluatePushFold(prevBetaAna, [oppBeta], prevBetaSf, { doraCount: 0, turn: 10 });
  const prevBetaCtx = {
    handTiles: prevBetaHand.tiles,
    doraIndicator: 0,
    turn: 10,
    match4: { threats: [oppBeta], safetyMap: prevBetaSf, pushFold: prevBetaPf, meldCounts: [0, 0, 0, 0], riichiFlags: [false, false, false, true] },
  };
  const ansPrevBeta = answerLocalQuestion('1つ前に切った牌を評価して', prevBetaAna, null, {
    handTiles: prevBetaHand.tiles,
    lastDiscard: { turn: 10, tileId: 0, analysis: prevBetaAna, context: prevBetaCtx },
  });
  assert.ok(ansPrevBeta.includes('好守備') && !ansPrevBeta.includes('損なポイント'), `ベタオリ最安全牌切りは好守備と評価すべき: ${ansPrevBeta}`);

  // 9. ベタオリ局面での2牌比較「1萬と5索どっちがいい？」で安全牌(1萬)を推奨すること
  const ans2TileBeta = answerLocalQuestion('1萬と5索どっちがいい？', prevBetaAna, null, prevBetaCtx);
  assert.ok(ans2TileBeta.includes('1萬切り** の方が圧倒的に有利'), `ベタオリ中の2牌比較は安全度で1萬を推すべき: ${ans2TileBeta}`);

  // 10. リーチ中の強制ツモ切り直後に「1つ前の打牌を評価して」でロス扱いしないこと＆局総評からも除外されること
  const ansPrevRiichi = answerLocalQuestion('1つ前に切った牌を評価して', riichiAna, null, {
    handTiles: riichiHand.tiles,
    lastDiscard: { turn: 9, tileId: 27, wasRiichiBefore: true, analysis: riichiAna, context: riichiCtx },
  });
  assert.ok(ansPrevRiichi.includes('強制打牌') || ansPrevRiichi.includes('評価対象外'), `リーチ中ツモ切りは評価対象外と答えるべき: ${ansPrevRiichi}`);
  const soloSum = generateRoundSummaryAdvice({
    mode: 'solo',
    status: 'won',
    turn: 11,
    winEval: { points: { text: '2,000 / 4,000点' } },
    discards: [
      { turn: 5, tile: { id: 27, isRed: false }, wasRiichiBefore: false, chosenCandidate: { grade: 'best', isShantenBack: false, ukeireCount: 16 }, bestCandidate: { discard: 27, ukeireCount: 16 } },
      { turn: 8, tile: { id: 0, isRed: false }, wasRiichiBefore: true, chosenCandidate: { grade: 'back', isShantenBack: true, ukeireCount: 4 }, bestCandidate: { discard: 27, ukeireCount: 16 } },
    ],
  });
  assert.equal(soloSum.reviewIndex, null, 'リーチ後の強制ツモ切りを「一番の見直しポイント」にしてはいけない');

  // 11. 誤役ポテンシャル防止（字牌だらけの平和、他スート副露あり清一色/混一色、他スート2副露あり一通）
  const honorRich = parseHandString('234m45p1234567z8s');
  assert.equal(evaluateYakuPotential(honorRich.counts).potential.includes('平和(ピンフ)'), false, '字牌だらけで平和候補を出さないこと');

  const otherSuitOpen = [{ type: 'chi', tiles: [{ id: 9 }, { id: 10 }, { id: 11 }] }];
  const manzu10 = parseHandString('123456789m2m');
  assert.equal(
    evaluateYakuPotential(manzu10.counts, { fixedMelds: 1, openMelds: otherSuitOpen }).potential.some((y) => y.includes('一色')),
    false,
    '他スート副露済みで清一色・混一色を出さないこと'
  );

  const twoNonIttsuOpen = [
    { type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] },
    { type: 'chi', tiles: [{ id: 10 }, { id: 11 }, { id: 12 }] },
  ];
  assert.equal(
    evaluateYakuPotential(parseHandString('1234567m').counts, { fixedMelds: 2, openMelds: twoNonIttsuOpen }).potential.includes('一気通貫の種'),
    false,
    '他スート2副露済みで一気通貫の種を出さないこと'
  );

  // 12. 111m999p11z入り手牌で中張牌チーに対し「喰いタン」と誤推奨しないこと
  const yaochuClosed = parseHandString('111m999p11z45s236m').counts;
  const chi6sOpt = { type: 'chi', targetTileId: 23, consumeIds: [21, 22], meldTiles: [21, 22, 23] };
  const callAdv = evaluateCallDecision(yaochuClosed, [], chi6sOpt, { doraId: 0, seatWind: 27, roundWind: 27, turn: 5 });
  assert.equal(callAdv.recommend, 'SKIP', '111m999p11zの手牌で喰いタン仕掛けを推奨してはいけない');
  assert.equal(callAdv.reason.includes('喰いタン'), false);

  // 13. 副露済みテンパイで「役あり(タンヤオ)テンパイ」が「役なしテンパイ」より必ず優先されること
  const openTanyaoVsNoYaku = parseHandString('1234m4556667s'); // 11枚 + 456pチー
  const chi456p = [{ type: 'chi', tiles: [{ id: 12 }, { id: 13 }, { id: 14 }] }];
  const openNoYakuVis = emptyCounts();
  openNoYakuVis[0] = 3; // 1m見え
  const anaOpenYaku = analyzeHand14(openTanyaoVsNoYaku.counts, { fixedMelds: 1, openMelds: chi456p, externalVisible: openNoYakuVis });
  assert.notEqual(anaOpenYaku.bestCandidate.discard, 3, '4m切り(123m残り役なし)ではなくタンヤオ確定打牌を優先すべき');
  assert.equal(anaOpenYaku.candidates.find((c) => c.discard === 3).isOpenNoYaku, true, '4m切りは副露役なしテンパイと判定されること');

  // 14. 空テン(残り0枚)＋ドラ2で相手リーチに対して危険牌押し推奨にならずベタオリになること
  const karaPushHand = parseHandString('123456m89p55789s5m');
  const karaVis = emptyCounts();
  karaVis[15] = 4; // 7p 4枚見え
  const karaPushAna = analyzeHand14(karaPushHand.counts, { externalVisible: karaVis, doraIds: [16] });
  const karaOpp = { name: '下家CPU', isRiichi: true, isDealer: false, seatWind: 28, genbutsuSet: new Set([0]), openMelds: [] };
  const karaSf = evaluateHandSafety([...new Set(karaPushHand.ids)], [karaOpp], karaVis, { doraId: 16 });
  const karaPf = evaluatePushFold(karaPushAna, [karaOpp], karaSf, { doraCount: 2, turn: 12 });
  assert.equal(karaPf.stance, 'BETAORI', '空テン対リーチで危険牌を押させずベタオリ推奨にすること');

  // 15. ポン済みの牌について質問したとき「副露で晒している」と答えること
  const openWhiteHand = parseHandString('23m456p67s2258s');
  const openWhiteMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  const openWhiteAna = analyzeHand14(openWhiteHand.counts, { fixedMelds: 1, openMelds: openWhiteMelds });
  const ansOpenWhite = answerLocalQuestion('白はどう？', openWhiteAna, null, {
    handTiles: openWhiteHand.tiles,
    match4: { meldCounts: [1, 0, 0, 0], openMelds: openWhiteMelds, threats: [], safetyMap: new Map() },
  });
  assert.ok(ansOpenWhite.includes('副露'), `ポン済みの牌は副露済みと説明すべき: ${ansOpenWhite}`);

  // 16. 切るとフリテンになるテンパイ打牌でワンポイントアドバイスがフリテン警告すること
  const willFuriHand = parseHandString('45m123456p22789s1z');
  const willFuriAna = analyzeHand14(willFuriHand.counts);
  const tipWillFuri = generateOnePointAdvice(willFuriAna, {
    handTiles: willFuriHand.tiles,
    doraIndicator: 0,
    turn: 8,
    match4: { meldCounts: [0, 0, 0, 0], riichiFlags: [false, false, false, false], isFuriten: false, willBeFuriten: true, threats: [], safetyMap: new Map() },
  });
  assert.ok(tipWillFuri.body.includes('フリテン') || tipWillFuri.tag.includes('フリテン'), '切るとフリテンになることを事前警告すべき');

  // 17. シャンポン(最大4枚)や残り2枚の枯れ待ちを「良形テンパイ」と誤判定しないこと
  const shanponHand = parseHandString('234m456p678s55p99s1z');
  const shanponAna = analyzeHand14(shanponHand.counts);
  assert.equal(shanponAna.bestCandidate.goodWaitRate, 0, 'シャンポン4枚待ちは良形(goodWaitRate=1)ではない');
  const oppDealer = { name: '親CPU', isRiichi: true, isDealer: true, seatWind: 27, genbutsuSet: new Set([27]), openMelds: [] };
  const shanponSf = evaluateHandSafety([...new Set(shanponHand.ids)], [oppDealer], emptyCounts());
  const shanponPf = evaluatePushFold(shanponAna, [oppDealer], shanponSf, { doraCount: 0, turn: 10 });
  assert.equal(shanponPf.summary.includes('良形テンパイ'), false, `シャンポン4枚待ちを良形テンパイと言ってはいけない: ${shanponPf.summary}`);

  const thinHand = parseHandString('234m456p678s45m99s1z');
  const thinVis = emptyCounts();
  thinVis[2] = 3; // 3m残1
  thinVis[5] = 3; // 6m残1 (計2枚)
  const thinAna = analyzeHand14(thinHand.counts, { externalVisible: thinVis });
  assert.equal(thinAna.bestCandidate.goodWaitRate, 0, '残り2枚の枯れ待ちは良形扱いしないこと');
  const thinSf = evaluateHandSafety([...new Set(thinHand.ids)], [oppDealer], thinVis);
  const thinPf = evaluatePushFold(thinAna, [oppDealer], thinSf, { doraCount: 0, turn: 12 });
  assert.equal(thinPf.summary.includes('良形テンパイ'), false, `残り2枚の待ちを良形テンパイと言ってはいけない: ${thinPf.summary}`);

  // 18. クイックチップ「有効牌（嬉しいツモ）を教えて」が用語辞典(ツモ)に吸われず有効牌一覧を返すこと
  const normalHand = parseHandString('23m45p67s123s89m336z');
  const normalAna = analyzeHand14(normalHand.counts);
  const ansQuickUke = answerLocalQuestion('有効牌（嬉しいツモ）を教えて', normalAna, null, { handTiles: normalHand.tiles });
  assert.ok(ansQuickUke.includes('上位候補の有効牌'), `有効牌クイックチップが用語辞典に吸われてはいけない: ${ansQuickUke}`);

  // 19. シャンテン戻し同士の2牌比較で「Xシャンテン → Xシャンテンに戻る」と矛盾しないこと
  const backs = normalAna.candidates.filter((c) => c.isShantenBack);
  assert.ok(backs.length >= 2);
  const ansSameBack = answerLocalQuestion(
    `${backs[0].discard === 18 ? '1s' : '3z'}と${backs[1].discard === 18 ? '1s' : '3z'}の違いは？`,
    normalAna,
    null,
    { handTiles: normalHand.tiles }
  );
  assert.equal(/(\dシャンテン[^→\n]*) → \1/.test(ansSameBack), false, `同シャンテンで戻ると書いてはいけない: ${ansSameBack}`);

  // 20. リーチ中の振り返り・有効牌質問・候補比較で強制打牌を批判したりロック牌を候補に出さないこと
  const expRiichiRev = explainAnalysis(riichiAna, 19, riichiCtx);
  assert.ok(expRiichiRev.includes('強制ツモ切り') || expRiichiRev.includes('リーチ中'));
  const ansRiichiUke = answerLocalQuestion('有効牌（嬉しいツモ）を教えて', riichiAna, null, riichiCtx);
  assert.ok(ansRiichiUke.includes('リーチ待ち牌') && !ansRiichiUke.includes('2位'));
  const ansRiichiComp = answerLocalQuestion('他の候補トップ5を比較して', riichiAna, null, riichiCtx);
  assert.ok(ansRiichiComp.includes('リーチ宣言済み') && !ansRiichiComp.includes('2位'));

  // 21. 副露済み役なしテンパイ打牌(4萬)の理由に「役なし」が明記されること＆グレードが「役なし ✕」になること
  assert.equal(anaOpenYaku.candidates.find((c) => c.discard === 3).gradeLabel, '役なし ✕');
  const ansOpenNoYakuDiff = answerLocalQuestion('なんで4萬がだめなの？', anaOpenYaku, null, {
    handTiles: openTanyaoVsNoYaku.tiles,
    match4: { meldCounts: [1, 0, 0, 0], openMelds: chi456p, threats: [], safetyMap: new Map() },
  });
  assert.ok(ansOpenNoYakuDiff.includes('役なし'), `役なしテンパイ打牌は役なしを理由に明記すべき: ${ansOpenNoYakuDiff}`);

  // 22. 赤5のMPSZ表記(0m/0p/0s)検出＆非リーチ仕掛け安全度tierの同期
  assert.ok(detectMentionedTiles('0pと3pの違いは？').includes(13), '0pを5筒(13)として検出すること');
  const opp2Meld = { name: '下家CPU', isRiichi: false, isDealer: false, seatWind: 28, genbutsuSet: new Set(), openMelds: [{}, {}] };
  const sf2Meld = evaluateHandSafety([22], [opp2Meld], emptyCounts());
  assert.equal(sf2Meld.get(22).tier, 'warn', 'score=34ならtierもwarnに同期されていること');

  // 23. 親リーチ対愚形安手テンパイで pushFold=BETAORI と playerRiichiAdvice が画面上で矛盾しないこと
  const gBeta = new Match4Engine({ totalRounds: 4 });
  const gpBeta = gBeta.players[0];
  gpBeta.isDealer = false;
  gpBeta.hand = parseHandString('123456m13p578999s').tiles.map((t, i) => ({ ...t, uid: 100 + i }));
  gpBeta.openMelds = [];
  gpBeta.isRiichi = false;
  gpBeta.discards = [];
  gBeta.dealerSeat = 1;
  gBeta.players[1].isDealer = true;
  gBeta.players[1].isRiichi = true;
  gBeta.players[1].genbutsuSet = new Set([0]); // 1m現物
  gBeta.doraIndicator = { id: 27, isRed: false, uid: 999 }; // ドラ南
  gBeta.doraId = 28;
  gBeta.computePlayerCoachData();
  assert.equal(gBeta.playerPushFold.stance, 'BETAORI');
  assert.equal(gBeta.playerRiichiAdvice.recommend, 'FOLD', 'ベタオリ推奨局面ではリーチアドバイスもFOLDで統一すること');

  // 24. すでにテンパイ済み（門前/副露）の鳴き提案で「鳴けば即テンパイ」と誤推奨しないこと
  const menzenTenpai = parseHandString('234m34456p56788s').counts;
  const chi2p = { type: 'chi', targetTileId: 10, consumeIds: [11, 12], meldTiles: [10, 11, 12] };
  assert.equal(evaluateCallDecision(menzenTenpai, [], chi2p, { doraId: 4 }).recommend, 'SKIP', '門前良形テンパイを崩すチーはSKIP');

  const openTenpai = parseHandString('234m45688p45s').counts;
  const whitePon = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  const chi3s = { type: 'chi', targetTileId: 20, consumeIds: [21, 22], meldTiles: [20, 21, 22] };
  assert.equal(evaluateCallDecision(openTenpai, whitePon, chi3s, { doraId: 4 }).recommend, 'SKIP', '副露済み両面テンパイが悪化するチーはSKIP');

  // 25. 4が4枚見えの「3」、6が4枚見えの「7」を「危険37（両面待ちの急所）」と誤判定しないこと
  const vis37 = emptyCounts();
  vis37[3] = 4; // 4m 4枚見え
  vis37[14] = 4; // 6p 4枚見え
  const oppR = { name: '下家CPU', isRiichi: true, isDealer: false, seatWind: 28, genbutsuSet: new Set() };
  const s3m = evaluateTileSafetyAgainst(2, oppR, vis37);
  const s7p = evaluateTileSafetyAgainst(15, oppR, vis37);
  assert.equal(s3m.label, '壁3･7');
  assert.ok(s3m.score >= 70 && !s3m.reason.includes('両面待ちの急所'));
  assert.equal(s7p.label, '壁3･7');
  assert.ok(s7p.score >= 70 && !s7p.reason.includes('両面待ちの急所'));

  // 26. テンパイ(shanten=0)で1m入りの「タンヤオ狙い」や別スート面子入りの「清一色狙い」を出さないこと
  const yTenpai1 = evaluateYakuPotential(parseHandString('123m34456p56788s').counts, { shanten: 0 });
  assert.equal(yTenpai1.potential.includes('タンヤオ狙い'), false);
  const yTenpai2 = evaluateYakuPotential(parseHandString('123456789m2m456p').counts, { shanten: 0 });
  assert.equal(yTenpai2.potential.some((y) => y.includes('一色')), false);

  // 27. リーチ中に全12パターンの質問をしても「まだテンパイではない」「〇〇切りがおすすめ」と矛盾しないこと＆ドラ実牌回答
  const ALL_RIICHI_QS = [
    'ここはどうしたら良い？',
    'なんでこれを打つのが良いの？',
    '有効牌（嬉しいツモ）を教えて',
    '他の候補トップ5を比較して',
    'ここは押すべき？オリるべき？',
    '一番安全な牌はどれ？',
    '鳴き・リーチはどう判断する？',
    '何の役を狙うべき？',
    'もっと簡単に教えて',
    'リーチすべき？',
  ];
  for (const rq of ALL_RIICHI_QS) {
    const rAns = answerLocalQuestion(rq, riichiAna, null, riichiCtx);
    assert.equal(
      /まだテンパイ|おすすめは \*\*|最善の \*\*/.test(rAns),
      false,
      `リーチ中の質問「${rq}」に矛盾回答: ${rAns}`
    );
  }
  const ansDoraLive = answerLocalQuestion('ドラとは？', riichiAna, null, riichiCtx);
  assert.ok(ansDoraLive.includes('2萬'), 'ドラ質問に現在の局の実際のドラ(2萬)が添えられること');

  // 28. 食い替え禁止牌が「前巡の手牌(lastDiscard)」にも含まれていた場合、前巡へ逃げずに現巡の食い替え禁止を答えること
  const kuikaeWithPrevCtx = {
    ...kuikaeCtx,
    lastDiscard: {
      turn: 6,
      tileId: 0,
      analysis: analyzeHand14(parseHandString('136m123p456p789s45m').counts),
      context: { handTiles: parseHandString('136m123p456p789s45m').tiles, turn: 6 },
    },
  };
  const ansKuikaeWithPrev = answerLocalQuestion('何で6萬はだめなの？', kuikaeAna, null, kuikaeWithPrevCtx);
  assert.ok(ansKuikaeWithPrev.includes('食い替え禁止'), `前巡に6萬があっても現巡の食い替え禁止を優先して答えるべき: ${ansKuikaeWithPrev}`);
  assert.equal(ansKuikaeWithPrev.includes('直前の 6巡目'), false);

  // 29. 鳴きプロンプト中に「有効牌」「役」「候補比較」等を聞いても前巡の古い14枚候補を出さないこと＆Geminiコンテキストにも混ぜないこと
  const staleAna = analyzeHand14(parseHandString('23m45p67s123s89m336z').counts);
  const claimOnlyCtx = {
    handTiles: parseHandString('23m45p67s123s89m33z').tiles,
    doraIndicator: 0,
    turn: 6,
    match4: {
      roundTitle: '東1局',
      wallRemaining: 50,
      scores: [25000, 25000, 25000, 25000],
      playerNames: ['あなた', '下家', '対面', '上家'],
      riichiFlags: [false, false, false, false],
      meldCounts: [0, 0, 0, 0],
      openMelds: [],
      threats: [],
      safetyMap: new Map(),
      pendingClaim: {
        discarder: 1,
        tile: { id: 29, isRed: false },
        canRon: false,
        ponOption: { type: 'pon', targetTileId: 29 },
        chiOptions: [],
        callAdvice: { recommend: 'SKIP', label: 'スルー推奨（門前重視）', reason: 'オタ風の西なので門前リーチを目指しましょう。' },
      },
    },
  };
  for (const cq of ['有効牌（嬉しいツモ）を教えて', '何の役を狙うべき？', '他の候補トップ5を比較して']) {
    const cAns = answerLocalQuestion(cq, staleAna, null, claimOnlyCtx);
    assert.equal(cAns.includes('發切り'), false, `鳴き中に前巡の發切りを出してはいけない: ${cAns}`);
    assert.ok(cAns.includes('鳴き・ロン判断'));
  }
  const claimGem = buildSituationContextText(staleAna, null, claimOnlyCtx);
  assert.equal(claimGem.includes('發切り (6z)'), false, '鳴き中のGeminiコンテキストに前巡の打牌候補を混ぜないこと');

  // 30. 通常5があるのに赤5を切ったとき「最善手」と褒めず「赤ドラ注意」を返すこと
  const gRed = new Match4Engine({ totalRounds: 4 });
  const pRed = gRed.players[0];
  pRed.hand = [
    ...parseHandString('234p678p123s678s').tiles.map((t, i) => ({ ...t, uid: 10 + i })),
    { id: 4, isRed: false, uid: 90 },
    { id: 4, isRed: true, uid: 91 },
  ];
  pRed.openMelds = [];
  pRed.isRiichi = false;
  gRed.doraIndicator = { id: 0, isRed: false, uid: 999 };
  gRed.doraId = 1;
  gRed.phase = 'player_turn';
  gRed.computePlayerCoachData();
  const red5Idx = pRed.hand.findIndex((t) => t.id === 4 && t.isRed);
  gRed.playerDiscard(red5Idx);
  assert.ok(gRed.lastTurnFeedback.text.includes('赤ドラ注意'), `通常5ありで赤5切りは赤ドラ注意を出すべき: ${gRed.lastTurnFeedback.text}`);

  // 31. 「一発とは？」「三暗刻とは？」「四暗刻とは？」「今何シャンテン？」が牌名や別用語に誤爆しないこと
  assert.ok(answerLocalQuestion('一発とは？', normalAna, null, { handTiles: normalHand.tiles }).includes('一発（イッパツ'));
  assert.ok(answerLocalQuestion('三暗刻とは？', normalAna, null, { handTiles: normalHand.tiles }).includes('三暗刻（サンアンコウ'));
  assert.ok(answerLocalQuestion('四暗刻とは？', normalAna, null, { handTiles: normalHand.tiles }).includes('四暗刻（スーアンコウ'));
  assert.ok(answerLocalQuestion('今何シャンテン？', normalAna, null, { handTiles: normalHand.tiles }).includes('シャンテン'));

  // 32. 1巡目（未打牌・lastDiscard=null）で「1つ前に切った牌を評価して」を押してもエラーにならず案内すること
  const ansTurn1Prev = answerLocalQuestion('1つ前に切った牌を評価して', normalAna, null, {
    handTiles: normalHand.tiles,
    lastDiscard: null,
  });
  assert.ok(ansTurn1Prev.includes('まだこの局で打牌していない'), `未打牌時の直前評価案内が必要: ${ansTurn1Prev}`);
  assert.equal(ansTurn1Prev.includes('うまく答えられませんでした'), false);

  // 33. 通常5と赤5の比較質問（「5萬と赤5萬の違いは？」）
  const ansRedVsNorm = answerLocalQuestion('5萬と赤5萬の違いは？', normalAna, null, { handTiles: normalHand.tiles });
  assert.ok(ansRedVsNorm.includes('赤ドラ') && ansRedVsNorm.includes('通常5萬'));

  // 34. ツモ和了可能中・リーチ中に特定の牌を聞かれても、不要な打牌比較ではなくツモ和了／ツモ切りを案内すること
  const agariHand = parseHandString('123m456p789s234m55p');
  const agariAna = analyzeHand14(agariHand.counts);
  const ansAgariTile = answerLocalQuestion('5筒はどう？', agariAna, null, { handTiles: agariHand.tiles });
  assert.ok(ansAgariTile.includes('ツモアガリ'), `ツモ和了完成中に牌質問されたらツモ和了を案内すべき: ${ansAgariTile}`);

  const ansRiichiTile = answerLocalQuestion('2萬はどう？', riichiAna, null, riichiCtx);
  assert.ok(ansRiichiTile.includes('リーチ宣言済み') && ansRiichiTile.includes('切ることはできません'), `リーチ中にロック牌を聞かれたら切れないと答えるべき: ${ansRiichiTile}`);

  // 35. 「〇〇を切ったら何待ち？／有効牌は？」で具体的な有効牌リストを返すこと
  const ansWaitOfTile = answerLocalQuestion('發を切ったら有効牌は？', normalAna, null, { handTiles: normalHand.tiles });
  assert.ok(ansWaitOfTile.includes('發切り後の有効牌') && ansWaitOfTile.includes('枚'));

  // 36. 鳴くと「100%役なしテンパイ」になる仕掛けは必ずSKIP推奨になり、混一色進行はCALL推奨になること
  // 123mチー済み + 55m 458p 23789s (10枚・1シャンテン): 上家から4s(21)をチーして8pを切ると 3p/6p待ちの100%役なしテンパイ
  const openNoYakuClosed = parseHandString('55m458p23789s').counts;
  const open123m = [{ type: 'chi', tiles: [{ id: 0 }, { id: 1 }, { id: 2 }] }];
  const chi4s = { type: 'chi', targetTileId: 21, consumeIds: [19, 20], meldTiles: [19, 20, 21] };
  const advNoYakuCall = evaluateCallDecision(openNoYakuClosed, open123m, chi4s, { seatWind: 28, roundWind: 27 });
  assert.equal(advNoYakuCall.recommend, 'SKIP', '鳴くと役なしテンパイになるチーは必ずSKIP推奨');
  assert.ok(advNoYakuCall.label.includes('役なし'), `ラベルに役なしが含まれるべき: ${advNoYakuCall.label}`);

  // 西ポン(オタ風)済み＋萬子混一色1シャンテンへ進むチー → 混一色認識でCALL推奨
  const honitsuClosed = parseHandString('1234578m556z').counts;
  const ponWest = [{ type: 'pon', tiles: [{ id: 29 }, { id: 29 }, { id: 29 }] }];
  const chi6m = { type: 'chi', targetTileId: 5, consumeIds: [3, 4], meldTiles: [3, 4, 5] };
  const advHonitsuCall = evaluateCallDecision(honitsuClosed, ponWest, chi6m, { seatWind: 28, roundWind: 27 });
  assert.equal(advHonitsuCall.recommend, 'CALL', '混一色進行のチーはCALL推奨であるべき');

  // 37. 九蓮宝燈（役満）の正確な判定
  const chuuren = parseHandString('1112345678999m5m').counts;
  const evChuuren = evaluateWinningHand(chuuren, { winTile: 4, isTsumo: true, isMenzen: true });
  assert.equal(evChuuren.isYakuman, true);
  assert.ok(evChuuren.yaku.some((y) => y.name === '九蓮宝燈'));

  // 38. 日常日本語（「中盤」「ほとんど」「ページ」「発展」「白紙」「面白い」「ナンセンス」）で字牌誤爆しないこと
  for (const phrase of ['中盤はどう打つ？', 'ほとんど同じ？', 'このページの見方は？', '発展性がある牌は？', '白紙に戻す', '面白い手牌', 'ナンセンス？']) {
    assert.deepEqual(detectMentionedTiles(phrase), [], `字牌誤爆してはいけない: ${phrase}`);
  }
  // 一方で正当な字牌質問は引き続き認識すること
  assert.deepEqual(detectMentionedTiles('ペーとハツと中はどう？'), [30, 32, 33]);

  // 39. ツモ和了完成中（canTsumo=true）は全クイックチップが「ツモ和了」を案内すること
  const agariCtxFull = {
    handTiles: agariHand.tiles,
    doraIndicator: 0,
    turn: 8,
    match4: {
      phase: 'player_turn',
      roundTitle: '東1局',
      wallRemaining: 40,
      scores: [25000, 25000, 25000, 25000],
      playerNames: ['あなた', '下家', '対面', '上家'],
      riichiFlags: [false, false, false, true],
      meldCounts: [0, 0, 0, 0],
      openMelds: [],
      threats: [{ name: '上家CPU', isRiichi: true, isDealer: false, openMelds: [], genbutsuSet: new Set([0]) }],
      safetyMap: new Map([[0, { score: 100, label: '現物', reason: '現物' }]]),
      pushFold: { stance: 'PUSH', stanceLabel: '押し推奨', summary: '', recommendedDiscard: 12, safestDiscards: [] },
      pendingClaim: null,
      canTsumo: true,
    },
  };
  for (const q of ['ここは押すべき？オリるべき？', '鳴き・リーチはどう判断する？', '有効牌（嬉しいツモ）を教えて', '何の役を狙うべき？', '他の候補トップ5を比較して']) {
    const a = answerLocalQuestion(q, agariAna, null, agariCtxFull);
    assert.ok(a.includes('ツモ和了') || a.includes('ツモアガリ'), `ツモ和了完成中に「${q}」へツモ和了案内が必要: ${a}`);
  }

  // 40. 局終了（round_over）後に古い打牌助言を返さず終局案内を返すこと（ただし直前打牌評価・用語辞典は利用可）
  const endedCtx = {
    ...agariCtxFull,
    match4: {
      ...agariCtxFull.match4,
      phase: 'round_over',
      roundResult: { type: 'draw', tenpaiSeats: [0] },
    },
  };
  const ansEnded = answerLocalQuestion('ここはどうしたら良い？', normalAna, null, endedCtx);
  assert.ok(ansEnded.includes('終了しました'), `終局後は終局案内を返すべき: ${ansEnded}`);

  // 41. 複数チー候補のうち chiOpts[0] が役なし(SKIP)でも chiOpts[1] がタンヤオ即テンパイ(CALL)ならCALL推奨＆具体ラベルになること
  const gMultiChi = new Match4Engine({ totalRounds: 4 });
  const gpMulti = gMultiChi.players[0];
  gpMulti.openMelds = [
    { type: 'chi', tiles: [{ id: 11 }, { id: 12 }, { id: 13 }] }, // 345p
    { type: 'chi', tiles: [{ id: 21 }, { id: 22 }, { id: 23 }] }, // 456s
  ];
  gpMulti.hand = parseHandString('1245m222p').tiles.map((t, i) => ({ ...t, uid: 200 + i }));
  gpMulti.discards = [];
  gpMulti.isRiichi = false;
  gMultiChi.players[3].hand.push({ id: 2, isRed: false, uid: 999 }); // 3m
  gMultiChi.executeDiscard(3, gMultiChi.players[3].hand.length - 1, false);
  assert.equal(gMultiChi.phase, 'call_prompt');
  assert.equal(gMultiChi.pendingClaim.callAdvice.recommend, 'CALL', '2-4でチーによるタンヤオ即テンパイを見逃してはいけない');
  assert.ok(gMultiChi.pendingClaim.callAdvice.label.includes('2-4でチー'), `具体的なチー組み合わせ名がラベルに入るべき: ${gMultiChi.pendingClaim.callAdvice.label}`);

  // 42. 流局時に自分の手牌で4枚使い切った純カラ単騎（5555m等）はノーテン扱いになること
  const gDraw = new Match4Engine({ totalRounds: 4 });
  gDraw.players[0].openMelds = [];
  gDraw.players[0].hand = parseHandString('123m456p789s5555m').tiles.map((t, i) => ({ ...t, uid: 300 + i }));
  gDraw.finishByDraw();
  assert.equal(gDraw.roundResult.tenpaiSeats.includes(0), false, '4枚使い純カラ単騎はノーテン扱い');

  // 43. Geminiコンテキスト（buildSituationContextText）に赤5誤切り・リーチ強制打牌が明記されること
  const ctxRedWarn = buildSituationContextText(normalAna, null, {
    handTiles: normalHand.tiles,
    doraIndicator: 0,
    turn: 5,
    lastDiscard: {
      turn: 4,
      tileId: 13,
      isRed: true,
      wastedRedFive: true,
      wasRiichiBefore: false,
      analysis: normalAna,
      context: { handTiles: normalHand.tiles },
    },
  });
  assert.ok(ctxRedWarn.includes('赤ドラ損注意') && ctxRedWarn.includes('赤5'), 'Geminiコンテキストに赤5誤切り情報が明記されること');

  // 44. 6ブロック好形イーシャンテンからの不要ペンチャン/カンチャン落としは「危険牌先切り（2m→1m / 4m→2m）」が1位になること
  // 一方でタンヤオ移行が絡む場合は従来どおり1m切りが1位になること
  const penchanHand = parseHandString('1256m3466p123789s');
  const penchanAna = analyzeHand14(penchanHand.counts, { doraIds: [22], seatWind: 27, roundWind: 27 });
  assert.equal(penchanAna.bestCandidate.discard, 1, '1256m3466p123789s では危険牌先切りの2萬(id=1)が1位であるべき');
  const ans1mVs2m = answerLocalQuestion('1萬と2萬のどちらから切るべき？', penchanAna, null, {
    handTiles: penchanHand.tiles,
    doraIndicator: 21,
    turn: 6,
  });
  assert.ok(
    ans1mVs2m.includes('2萬') && ans1mVs2m.includes('危険牌の先切り'),
    `1萬と2萬の比較では2萬先切り（危険牌の先切り）を案内すべき: ${ans1mVs2m}`
  );
  // タンヤオが狙える形（123s/789s → 234s/678s）では1m切りが1位のまま
  const penchanTanyao = parseHandString('1256m3466p234678s');
  const penchanTanyaoAna = analyzeHand14(penchanTanyao.counts, { doraIds: [22], seatWind: 27, roundWind: 27 });
  assert.equal(penchanTanyaoAna.bestCandidate.discard, 0, 'タンヤオが成立する1256m3466p234678s では1萬(id=0)切りが1位であるべき');

  // 45. ダブ東＞単役牌の孤立牌順序・生牌ドラ役牌のドラ危ペナルティ・4の4枚見え壁(2の両面否定)・Gemini厳密コンテキスト（5ブロック分解＋場風自風＋1位vs2位差分）
  const doubleWindHand = parseHandString('234m456p678s34s88p15z'); // 東場東家: 1z(ダブ東) vs 5z(白)
  const doubleWindAna = analyzeHand14(doubleWindHand.counts, { seatWind: 27, roundWind: 27 });
  assert.equal(doubleWindAna.bestCandidate.discard, 31, 'ダブ東を残して単役牌の白(31)から切るべき');

  const oppRiichiForDora = { name: '上家', isRiichi: true, isDealer: false, seatWind: 28, genbutsuSet: new Set([4]) };
  const visDora = emptyCounts();
  visDora[31] = 1; // 生牌の白（ドラ）
  visDora[32] = 1; // 生牌の發（非ドラ）
  visDora[3] = 4;  // 4mが4枚見え → 2mの両面3-4完全否定
  const sWhiteDora = evaluateTileSafetyAgainst(31, oppRiichiForDora, visDora, { doraId: 31, roundWind: 27 });
  const sGreenNorm = evaluateTileSafetyAgainst(32, oppRiichiForDora, visDora, { doraId: 31, roundWind: 27 });
  assert.ok(sWhiteDora.score < sGreenNorm.score && sWhiteDora.label === 'ドラ危', '生牌ドラ役牌にドラ危ペナルティが付くべき');
  const s2mWall4 = evaluateTileSafetyAgainst(1, { ...oppRiichiForDora, genbutsuSet: new Set() }, visDora, { roundWind: 27 });
  assert.ok(s2mWall4.score >= 70 && s2mWall4.label === '壁2･8', `4m4枚見えの2mは壁2･8として高安全評価すべき: ${JSON.stringify(s2mWall4)}`);

  const richCtx = buildSituationContextText(penchanAna, null, {
    handTiles: penchanHand.tiles,
    doraIndicator: 21,
    turn: 6,
    seatWind: 28,
    roundWind: 27,
  });
  assert.ok(richCtx.includes('5ブロック厳密分解:') && richCtx.includes('場風:東 / 自風:南') && richCtx.includes('上位候補の厳密差分'),
    'Geminiコンテキストに5ブロック分解・場風自風・上位候補の厳密差分が含まれるべき');

  // 46. 鳴き判断：赤5を2枚持つ喰いタン(1シャンテンへ進む)はドラ2としてCALL推奨
  const redTanyaoClosed = parseHandString('23m456p3578s44s').counts; // 11枚? → 13枚に調整: 23m 456p 35s 78s 44s 2p (12枚) → 13枚: 23m 456p 35s 67s 44p 8p
  const red13 = parseHandString('23m456p35s67s44p88p').counts; // 23m+456p+35s+67s+44p+88p (13枚・1シャンテン)
  const chi4mOpt = { type: 'chi', targetTileId: 3, consumeIds: [1, 2], meldTiles: [1, 2, 3] }; // 234m
  const advRedTanyao = evaluateCallDecision(red13, [], chi4mOpt, {
    doraId: 27, // 表ドラなし
    redFiveCount: 2, // 赤5が2枚！
    seatWind: 28,
    roundWind: 27,
    turn: 5,
  });
  assert.equal(advRedTanyao.recommend, 'CALL', '赤5を2枚持つ喰いタン仕掛けはドラ2としてCALL推奨であるべき');

  // 47. 門前から序盤(turn=4)に「ドラ0・愚形4枚以下」の1,000点タンヤオテンパイ鳴きはSKIP推奨（門前リーチ重視）
  // 234m 456p 24s 56s 88p (13枚・1シャンテン): 7sをチーすると24sカンチャン3s待ち(4枚)ドラ0の1000点テンパイ
  const cheapGukeiClosed = parseHandString('234m456p24s56s88p7p').counts; // 13枚
  const chi7sOpt = { type: 'chi', targetTileId: 24, consumeIds: [22, 23], meldTiles: [22, 23, 24] }; // 567s
  const advCheapGukei = evaluateCallDecision(cheapGukeiClosed, [], chi7sOpt, {
    doraId: 27,
    redFiveCount: 0,
    seatWind: 28,
    roundWind: 27,
    turn: 4,
  });
  assert.equal(advCheapGukei.recommend, 'SKIP', '序盤ドラ0・愚形4枚の1000点門前鳴きは門前リーチ重視でSKIP推奨であるべき');

  // 48. 2人リーチに対する愚形安手テンパイはBETAORI／ダマ検討になること
  const oppR1 = { name: '下家', isRiichi: true, isDealer: false, seatWind: 28, genbutsuSet: new Set([27]) };
  const oppR2 = { name: '上家', isRiichi: true, isDealer: false, seatWind: 30, genbutsuSet: new Set([27]) };
  const gukei14 = parseHandString('24m456p678s123s88p1z'); // 1z(現物)切りで3mカンチャン4枚待ち、5m切りだと仮定してmusuji
  const gukei14Musuji = parseHandString('24m456p678s123s88p5p'); // 5p(超危険)切りで3mカンチャン待ち、1m等あり
  const gukeiAna = analyzeHand14(gukei14Musuji.counts, { seatWind: 28, roundWind: 27 });
  const visTwoR = emptyCounts();
  const safeTwoR = evaluateHandSafety([...new Set(gukei14Musuji.ids)], [oppR1, oppR2], visTwoR);
  const pfTwoR = evaluatePushFold(gukeiAna, [oppR1, oppR2], safeTwoR, { doraCount: 0, turn: 10 });
  assert.equal(pfTwoR.stance, 'BETAORI', `2人リーチ対愚形安手テンパイの無筋切りはBETAORI推奨であるべき: ${pfTwoR.stanceLabel}`);
  const rdTwoR = evaluateRiichiDecision(gukeiAna.bestCandidate, {
    doraCount: 1,
    hasNaturalYaku: true,
    allWaitsHaveYaku: true,
    opponentRiichiCount: 2,
  });
  assert.equal(rdTwoR.recommend, 'DAMA', '2人リーチ対愚形ドラ1は追いかけリーチよりダマ/オリ検討であるべき');

  // 49. evaluateYakuPotential で三色同順・一盃口・対々和・三暗刻を正確に認識すること
  const sanshoku13 = parseHandString('234m234p234s67s88p').counts;
  const ypSanshoku = evaluateYakuPotential(sanshoku13, { shanten: 0 });
  assert.ok(ypSanshoku.potential.includes('三色同順'), `三色同順を認識すべき: ${JSON.stringify(ypSanshoku.potential)}`);
  const iipeiko13 = parseHandString('223344m567p67s88p').counts;
  const ypIipeiko = evaluateYakuPotential(iipeiko13, { shanten: 0 });
  assert.ok(ypIipeiko.potential.includes('一盃口'), `一盃口を認識すべき: ${JSON.stringify(ypIipeiko.potential)}`);
  const toitoi13 = parseHandString('222m555p888s33s66z').counts;
  const ypToitoi = evaluateYakuPotential(toitoi13, { shanten: 0 });
  assert.ok(ypToitoi.potential.includes('三暗刻') && ypToitoi.potential.includes('対々和'), `三暗刻・対々和を認識すべき: ${JSON.stringify(ypToitoi.potential)}`);

  // 50. 先生のワンポイントで6ブロック不要ターツ落とし時の「危険牌の先切り」を解説し、戦術用語辞典も回答できること
  const tipSafeKeep = generateOnePointAdvice(penchanAna, { handTiles: penchanHand.tiles, doraIndicator: 21, turn: 6 });
  assert.ok(tipSafeKeep && tipSafeKeep.tag === '危険牌の先切り' && tipSafeKeep.title.includes('2萬'), `危険牌の先切りワンポイントが出るべき: ${JSON.stringify(tipSafeKeep)}`);
  const ansSakigiri = answerLocalQuestion('危険牌の先切りとは？', penchanAna, null, { handTiles: penchanHand.tiles });
  assert.ok(ansSakigiri.includes('安全牌') && ansSakigiri.includes('先に切り'), `危険牌の先切り用語解説が返るべき: ${ansSakigiri}`);

  // 51. 七対子1シャンテン・テンパイで中張牌(5p等)を先に切り、出やすく安全な字牌(西)・端牌(1m)を残すこと
  const chiiTen = parseHandString('1199m22588p3377s3z'); // 5p vs 3z → 5p切り西単騎が最善
  const chiiTenAna = analyzeHand14(chiiTen.counts, { doraIds: [18], seatWind: 27, roundWind: 27 });
  assert.equal(chiiTenAna.bestCandidate.discard, 13, '七対子テンパイ(5p vs 3z)は5筒(13)切り西単騎が1位であるべき');
  const chiiTenExp = explainAnalysis(chiiTenAna, null, { handTiles: chiiTen.tiles, doraIndicator: 26, turn: 8 });
  assert.ok(chiiTenExp.includes('5筒') && chiiTenExp.includes('字牌・端牌'), `七対子解説が中張先切り・字牌端牌残しを説明すべき: ${chiiTenExp}`);

  // 52. 守備：壁＋自身4枚見えの完全壁(96点)＆リーチ宣言牌の筋(モロ引っ掛け微警戒)
  const oppMH = { name: '上家', isRiichi: true, isDealer: false, seatWind: 30, riichiTileId: 3, genbutsuSet: new Set([3]) }; // 4m宣言牌
  const oppEarly = { name: '上家', isRiichi: true, isDealer: false, seatWind: 30, riichiTileId: 27, genbutsuSet: new Set([3, 27]) }; // 4mは早期切り
  const visMH = emptyCounts();
  const s7mMH = evaluateTileSafetyAgainst(6, oppMH, visMH);       // 7m (宣言牌4mのモロ引っ掛け筋)
  const s7mEarly = evaluateTileSafetyAgainst(6, oppEarly, visMH); // 7m (通常スジ)
  assert.ok(s7mMH.score < s7mEarly.score && s7mMH.reason.includes('モロ引っ掛け'), `宣言牌の筋はモロ引っ掛け微警戒になるべき: ${JSON.stringify(s7mMH)}`);
  const visFullWall = emptyCounts();
  visFullWall[11] = 4; // 3pが4枚見え
  visFullWall[9] = 4;  // 1p自身も4枚見え
  const s1pFullWall = evaluateTileSafetyAgainst(9, oppEarly, visFullWall);
  assert.equal(s1pFullWall.label, '完全壁');
  assert.ok(s1pFullWall.score >= 95);

  // 53. 終盤残り山僅か(wallRemaining=6)＆オーラストップ目の役ありテンパイはダマテン有力、オーラストップ1シャンテン対リーチはベタオリ
  const goodTen = parseHandString('45m123456p225789s');
  const goodTenAna = analyzeHand14(goodTen.counts);
  const rdEndgame = evaluateRiichiDecision(goodTenAna.bestCandidate, {
    doraCount: 0,
    hasNaturalYaku: true,
    allWaitsHaveYaku: true,
    opponentRiichiCount: 0,
    wallRemaining: 6,
  });
  assert.equal(rdEndgame.recommend, 'DAMA', '残り山6枚の終盤役ありテンパイはダマテン有力であるべき');
  const rdAllLastTop = evaluateRiichiDecision(goodTenAna.bestCandidate, {
    doraCount: 0,
    hasNaturalYaku: true,
    allWaitsHaveYaku: true,
    opponentRiichiCount: 0,
    isAllLast: true,
    myRank: 1,
    topLead: 3500,
  });
  assert.equal(rdAllLastTop.recommend, 'DAMA', 'オーラストップ目の役ありテンパイはダマテン逃げ切り有力であるべき');

  // 54. chosenDiscardId が5位以下でも buildSituationContextText の厳密差分セクションに必ず含まれること
  const worstTile = penchanAna.candidates[penchanAna.candidates.length - 1].discard;
  const ctxChosenWorst = buildSituationContextText(penchanAna, worstTile, {
    handTiles: penchanHand.tiles,
    doraIndicator: 21,
    turn: 6,
  });
  assert.ok(ctxChosenWorst.includes('【ユーザーが選んだ打牌】'), '5位以下の選択牌でもGemini差分セクションに含まれるべき');

  // 55. 相手の染め手2副露気配（萬子2副露＋河に萬子0枚）では非染め色(4p)が染め色(5m/1m)より安全評価されること
  const oppHonitsuDef = {
    name: '下家',
    isRiichi: false,
    isDealer: false,
    seatWind: 28,
    openMelds: [
      { type: 'chi', tiles: [{ id: 0 }, { id: 1 }, { id: 2 }] },
      { type: 'pon', tiles: [{ id: 7 }, { id: 7 }, { id: 7 }] },
    ],
    discards: [{ tile: { id: 10 } }, { tile: { id: 13 } }, { tile: { id: 19 } }, { tile: { id: 23 } }],
    genbutsuSet: new Set([10, 13, 19, 23]),
  };
  const sHonitsu5m = evaluateTileSafetyAgainst(4, oppHonitsuDef, emptyCounts());
  const sHonitsu4p = evaluateTileSafetyAgainst(12, oppHonitsuDef, emptyCounts());
  assert.ok(sHonitsu4p.score > sHonitsu5m.score && sHonitsu4p.label === '染め外', `染め手外の色は高く評価すべき: 4p=${JSON.stringify(sHonitsu4p)}, 5m=${JSON.stringify(sHonitsu5m)}`);

  // 56. 用語辞典の最長一致（「形式テンパイとは？」が「テンパイ」に吸われない）＆実戦質問（「絶対切っちゃダメな牌は？」「自風は何？」「あと何枚でテンパイ？」）
  const ansKeiten = answerLocalQuestion('形式テンパイとは？', penchanAna, null, { handTiles: penchanHand.tiles });
  assert.ok(ansKeiten.includes('形式テンパイ'), `最長一致で形式テンパイ解説が返るべき: ${ansKeiten}`);
  const ansNgTile = answerLocalQuestion('絶対切っちゃダメな牌は？', penchanAna, null, { handTiles: penchanHand.tiles });
  assert.ok(ansNgTile.includes('危険') || ansNgTile.includes('損'), `危険牌質問に回答すべき: ${ansNgTile}`);
  const ansWindQ = answerLocalQuestion('自風は何？', penchanAna, null, { handTiles: penchanHand.tiles, seatWind: 28, roundWind: 27 });
  assert.ok(ansWindQ.includes('南家') && ansWindQ.includes('東場'), `自風・場風質問に正確に回答すべき: ${ansWindQ}`);
  const ansLeftSh = answerLocalQuestion('あと何枚でテンパイ？', penchanAna, null, { handTiles: penchanHand.tiles });
  assert.ok(ansLeftSh.includes('1向聴') || ansLeftSh.includes('イーシャンテン'), `あと何枚でテンパイ質問にシャンテン数を返すべき: ${ansLeftSh}`);

  // 57. ベタオリで同安全度の現物が2枚あるとき「面子を壊さない現物」を優先選択すること
  const eqSafeHand = parseHandString('234m14p269s158p77s3z');
  const eqSafeAna = analyzeHand14(eqSafeHand.counts, { seatWind: 28, roundWind: 27 });
  const oppEq = { name: '上家', isRiichi: true, isDealer: false, seatWind: 30, genbutsuSet: new Set([1, 29]) }; // 2m(面子破壊)と3z(孤立)が現物
  const eqSafeMap = evaluateHandSafety([...new Set(eqSafeHand.ids)], [oppEq], emptyCounts());
  const pfEq = evaluatePushFold(eqSafeAna, [oppEq], eqSafeMap, { doraCount: 0, turn: 10 });
  assert.equal(pfEq.recommendedDiscard, 29, '同安全度100%の現物が2枚あるなら面子を壊さない西(29)を選ぶべき');

  // 58. 1シャンテン対リーチで「牌効率1位(2m)は危険だが2位(1m)が現物で16枚1シャンテン維持」なら安全牌回し打ち(MAWASHI)になること
  const oppMawashi = { name: '上家', isRiichi: true, isDealer: false, seatWind: 30, genbutsuSet: new Set([0]) }; // 1mが現物
  const mawashiMap = evaluateHandSafety([...new Set(penchanHand.ids)], [oppMawashi], emptyCounts());
  const pfMawashi = evaluatePushFold(penchanAna, [oppMawashi], mawashiMap, { doraCount: 0, turn: 9 });
  assert.equal(pfMawashi.stance, 'MAWASHI');
  assert.equal(pfMawashi.recommendedDiscard, 0, '現物1m切りで16枚1シャンテン維持できる回し打ちを推奨すべき');

  // 59. 副露テンパイの片アガリ（1-4m待ちで1m役なし・4mタンヤオ）を正確に検出して片アガリ警告を出すこと
  const openKataMelds = [{ type: 'chi', tiles: [{ id: 20 }, { id: 21 }, { id: 22 }] }]; // 345s
  const openKataHand = parseHandString('23m456p67888s9p');
  const openKataAna = analyzeHand14(openKataHand.counts, { fixedMelds: 1, openMelds: openKataMelds, seatWind: 28, roundWind: 27 });
  const kataCut9p = openKataAna.candidates.find((c) => c.discard === 17);
  assert.equal(kataCut9p.isOpenKataAgari, true, '副露1-4m片アガリは isOpenKataAgari=true になるべき');
  assert.ok(kataCut9p.waitQuality.includes('片アガリ'), `waitQualityに片アガリ表示が必要: ${kataCut9p.waitQuality}`);
  const kataTip = generateOnePointAdvice(openKataAna, {
    handTiles: openKataHand.tiles,
    doraIndicator: 0,
    turn: 9,
    match4: {
      phase: 'player_turn',
      meldCounts: [1, 0, 0, 0],
      openMelds: openKataMelds,
      riichiFlags: [false, false, false, false],
      threats: [],
      safetyMap: new Map(),
      pushFold: null,
      pendingClaim: null,
    },
  });
  assert.ok(kataTip && kataTip.tag === '片アガリ注意', `副露片アガリ時は片アガリ注意ワンポイントを出すべき: ${JSON.stringify(kataTip)}`);

  // 60. テンパイ打牌のフリテン回避（河に西がある七対子テンパイは西切り5p単騎を1位に、河に2mがある23456mノベタンは2m切り36m待ちを1位に）
  const chiiFuriAna = analyzeHand14(chiiTen.counts, { doraIds: [18], myDiscardIds: new Set([29]) });
  assert.equal(chiiFuriAna.bestCandidate.discard, 29, '河に西(29)がある七対子テンパイではフリテン回避の西切り5筒単騎が1位であるべき');
  const nobetanHand = parseHandString('23456m456p123789s');
  const nobetanAna = analyzeHand14(nobetanHand.counts, { doraIds: [27], myDiscardIds: new Set([1]) }); // 2m捨て済み
  assert.equal(nobetanAna.bestCandidate.discard, 1, '河に2mがある23456mノベタンではフリテン回避の2m切り(36m待ち)が1位であるべき');
  const ansFuriDiff = answerLocalQuestion('なぜ6萬じゃなくて2萬なの？', nobetanAna, null, { handTiles: nobetanHand.tiles });
  assert.ok(ansFuriDiff.includes('フリテン'), `フリテン回避の理由を明記すべき: ${ansFuriDiff}`);

  // 61. スート省略の赤5質問（「赤5と普通の5はどっちを切るべき？」）に的確回答すること
  const ansRed5Generic = answerLocalQuestion('赤5と普通の5はどっちを切るべき？', penchanAna, null, { handTiles: penchanHand.tiles });
  assert.ok(ansRed5Generic.includes('通常の5') && ansRed5Generic.includes('赤5'), `スート省略の赤5質問に回答すべき: ${ansRed5Generic}`);

  // 62. 安全牌回し打ち（MAWASHI）局面で「1萬と2萬どっち？」「1萬はどう？」「1つ前の1萬切り評価」がすべて現物1萬回し打ちで一貫すること
  const mawashiCtx = {
    handTiles: penchanHand.tiles,
    doraIndicator: 21,
    turn: 9,
    seatWind: 28,
    roundWind: 27,
    match4: {
      phase: 'player_turn',
      roundTitle: '東1局',
      wallRemaining: 32,
      scores: [25000, 25000, 25000, 25000],
      playerNames: ['あなた', '下家', '対面', '上家'],
      riichiFlags: [false, false, false, true],
      meldCounts: [0, 0, 0, 0],
      openMelds: [],
      threats: [oppMawashi],
      safetyMap: mawashiMap,
      pushFold: pfMawashi,
      riichiAdvice: null,
      pendingClaim: null,
      canTsumo: false,
    },
  };
  const ansMawashiCompare = answerLocalQuestion('1萬と2萬のどちらから切るべき？', penchanAna, null, mawashiCtx);
  assert.ok(ansMawashiCompare.includes('1萬切り') && ansMawashiCompare.includes('回し打ち'), `MAWASHI時の2牌比較は現物1萬切りを推奨すべき: ${ansMawashiCompare}`);
  const ansMawashiSingle = answerLocalQuestion('1萬はどう？', penchanAna, null, mawashiCtx);
  assert.ok(ansMawashiSingle.includes('最もバランスの良い回し打ち'), `MAWASHI時の1萬単体質問は好回し打ちと回答すべき: ${ansMawashiSingle}`);
  const ansMawashiPrev = answerLocalQuestion('1つ前の打牌を評価して', normalAna, null, {
    handTiles: normalHand.tiles,
    lastDiscard: {
      turn: 9,
      tileId: 0, // 1m 現物
      wasRiichiBefore: false,
      wastedRedFive: false,
      analysis: penchanAna,
      context: mawashiCtx,
    },
  });
  assert.ok(ansMawashiPrev.includes('好回し打ち'), `MAWASHIで推奨の現物1萬を切った直前評価は好回し打ちと称賛すべき: ${ansMawashiPrev}`);

  // 63. 実戦報告局面（20m 24067p 12279s 17z・東1枚切れ・赤2内蔵）：
  // 1位=東切り(90枚・生牌の中残し)、2位=中切り(89枚・79sカンチャン維持)、9索切り(79s破壊)より中切りが上になること！
  const userReportHand = parseHandString('20m24067p12279s17z');
  const extEast1Cut = emptyCounts();
  extEast1Cut[27] = 1; // 東がすでに場に1枚切れ！
  const userReportAna = analyzeHand14(userReportHand.counts, {
    externalVisible: extEast1Cut,
    redFiveIdsInHand: [4, 13],
    seatWind: 27,
    roundWind: 27,
  });
  assert.equal(userReportAna.candidates[0].discard, 27, '1枚切れの東切り(90枚・生牌の中残し)が1位であるべき');
  assert.equal(userReportAna.candidates[1].discard, 33, '79sカンチャンを壊す9索切りより、ターツを保つ中切り(33)が2位であるべき');
  const ansEastVsChun = answerLocalQuestion('中切りと東切りの違いは？', userReportAna, null, {
    handTiles: userReportHand.tiles,
    seatWind: 27,
    roundWind: 27,
  });
  assert.ok(
    ansEastVsChun.includes('東切り') && ansEastVsChun.includes('1枚切れ'),
    `1枚切れ東 vs 生牌中の比較で1枚切れ理由を明記すべき: ${ansEastVsChun}`
  );
  // 直前打牌コンテキスト（この1打をAI評価）にも「1枚切れ(山残2枚)」「生牌(山残3枚)」「赤ドラ」「厳密差分」が必ず含まれること
  const ctxPrevReport = buildSituationContextText(normalAna, null, {
    handTiles: normalHand.tiles,
    seatWind: 27,
    roundWind: 27,
    lastDiscard: {
      turn: 3,
      tileId: 33,
      wasRiichiBefore: false,
      wastedRedFive: false,
      analysis: userReportAna,
      context: { handTiles: userReportHand.tiles, seatWind: 27, roundWind: 27 },
    },
  });
  assert.ok(
    ctxPrevReport.includes('東:1枚切れ') &&
      ctxPrevReport.includes('中:生牌') &&
      ctxPrevReport.includes('赤5萬') &&
      ctxPrevReport.includes('当時の最善手 vs 他候補・選択牌の厳密差分'),
    `直前打牌AI評価コンテキストに1枚切れ・生牌・赤ドラ・厳密差分がすべて含まれるべき`
  );
});

test('coach全場面検証: 12試合ランダム対局の全手番＋全何切る30問で先生のワンポイント＆回答に矛盾ゼロ', () => {
  const QUESTIONS = [
    'ここはどうしたら良い？',
    'なんでこれが良いの？',
    '5ブロックで見ると？',
    '何の役を狙うべき？',
    '押すべき？オリるべき？',
    'リーチすべき？',
    'もっと簡単に教えて',
  ];

  let totalTurns = 0;
  let totalClaims = 0;
  let totalRounds = 0;

  for (let m = 0; m < 12; m++) {
    let seed = 8000 + m * 4219;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const g = new Match4Engine({ rng, totalRounds: 4 });
    let steps = 0;

    while (g.phase !== 'match_over' && steps++ < 4500) {
      if (g.phase === 'cpu_thinking') {
        g.stepCpu();
      } else if (g.phase === 'player_turn') {
        totalTurns++;
        const p = g.players[0];
        const threats = g.getThreatsFor(0);
        const drawn = p.hand.find((t) => t.uid === p.lastDrawnUid);

        // 残り山4枚未満でリーチアドバイスが出ないこと
        if (g.wall.length < 4) {
          assert.equal(g.playerRiichiAdvice, null, '残り山4枚未満ではリーチアドバイスを出さないこと');
        }

        const m4 = {
          roundTitle: g.getRoundTitle(),
          wallRemaining: g.wall.length,
          scores: g.scores,
          playerNames: g.players.map((x) => x.name),
          riichiFlags: g.players.map((x) => x.isRiichi),
          meldCounts: g.players.map((x) => x.openMelds.length),
          openMelds: p.openMelds,
          forbiddenDiscardIds: p.justCalled ? new Set(p.forbiddenDiscardIds) : new Set(),
          isFuriten: g.isSeatFuriten(0),
          tsumoTileId: drawn ? drawn.id : null,
          seatWind: p.seatWind,
          roundWind: g.roundWind,
          waits: g.getWaitDetailsForSeat(0),
          threats,
          safetyMap: g.playerSafetyMap || new Map(),
          pushFold: g.playerPushFold,
          riichiAdvice: g.playerRiichiAdvice,
          pendingClaim: null,
          canTsumo: Boolean(g.playerCanTsumo),
        };
        const ctx = {
          handTiles: p.hand,
          doraIndicator: g.doraIndicator.id,
          turn: g.turnNumber,
          isRiichi: p.isRiichi,
          seatWind: p.seatWind,
          roundWind: g.roundWind,
          match4: m4,
        };

        // ワンポイントアドバイスが常に有効な日本語で返り、undefined/NaN/矛盾がないこと
        const tip = generateOnePointAdvice(g.playerAnalysis, ctx);
        assert.ok(tip && tip.title && tip.body && tip.tag, 'ワンポイントアドバイスが全手番で生成されること');
        const tipText = `${tip.tag} ${tip.title} ${tip.body}`;
        assert.equal(/undefined|NaN/.test(tipText), false, `不正文字列なし: ${tipText}`);

        const exp = explainAnalysis(g.playerAnalysis, null, ctx);
        assert.equal(/undefined|NaN/.test(exp), false, `解説に不正文字列なし: ${exp}`);

        if (p.openMelds.length > 0) {
          assertNoOpenContradiction(tipText, `m=${m},s=${steps},tip`);
          assertNoOpenContradiction(exp, `m=${m},s=${steps},exp`);
          for (const q of QUESTIONS) {
            const ans = answerLocalQuestion(q, g.playerAnalysis, null, ctx);
            assertNoOpenContradiction(ans, `m=${m},s=${steps},q=${q}`);
          }
        }
        if (p.isRiichi && !g.playerCanTsumo) {
          assert.equal(tip.tag, 'リーチ中', 'リーチ中(非ツモ和了)のワンポイントは必ず「リーチ中」であること');
          assert.ok(exp.includes('リーチ中') && exp.includes('ツモ切り'), 'リーチ中の解説は必ずツモ切り案内であること');
        }

        // 進行
        if (g.playerCanTsumo) g.playerDeclareTsumo();
        else if (p.isRiichi) g.playerDiscard(p.hand.findIndex((t) => t.uid === p.lastDrawnUid));
        else if (g.playerRiichiAdvice?.recommend === 'RIICHI' && g.playerArmRiichi()) {
          const idx = p.hand.findIndex((t) => t.id === g.playerAnalysis.bestCandidate.discard);
          g.playerDiscard(idx >= 0 ? idx : 0);
        } else {
          const idx = p.hand.findIndex((t) => t.id === g.playerPushFold.recommendedDiscard);
          g.playerDiscard(idx >= 0 ? idx : 0);
        }
      } else if (g.phase === 'call_prompt') {
        totalClaims++;
        const cl = g.pendingClaim;
        const tip = generateOnePointAdvice(g.playerAnalysis, {
          handTiles: g.players[0].hand,
          doraIndicator: g.doraIndicator.id,
          turn: g.turnNumber,
          match4: {
            meldCounts: g.players.map((x) => x.openMelds.length),
            riichiFlags: g.players.map((x) => x.isRiichi),
            pendingClaim: cl,
          },
        });
        assert.ok(tip && tip.title && tip.body);
        if (g.players[0].openMelds.length > 0) {
          assertNoOpenContradiction(`${tip.title} ${tip.body}`, `m=${m},s=${steps},claimTip`);
        }
        if (cl.canRon) g.playerRespondClaim('ron');
        else if (cl.ponOption && cl.callAdvice.recommend === 'CALL') g.playerRespondClaim('pon');
        else if (cl.chiOptions.length > 0 && cl.callAdvice.recommend === 'CALL') g.playerRespondClaim('chi', 0);
        else g.playerRespondClaim('pass');
      } else if (g.phase === 'round_over') {
        totalRounds++;
        const summary = generateRoundSummaryAdvice({
          mode: 'match4',
          roundResult: g.roundResult,
          players: g.players,
          roundDiscards: [],
        });
        assert.ok(summary && summary.title && summary.body, '局終了時の牌譜振り返りワンポイントが必ず生成されること');
        assert.equal(/undefined|NaN/.test(`${summary.title} ${summary.body}`), false);
        g.advanceNextRound();
      }
    }
  }

  assert.ok(totalTurns > 500, `十分な局面数を検証したこと (実際: ${totalTurns}手番, ${totalClaims}鳴き, ${totalRounds}局)`);

  // 全何切る30問でもワンポイントアドバイスを検証
  for (const prob of NANIKIRU_PROBLEMS) {
    const h = parseHandString(prob.hand);
    const doraInd = parseHandString(prob.doraIndicator).ids[0];
    const dora = getDoraFromIndicator(doraInd);
    const ana = analyzeHand14(h.counts, { doraIds: [dora], seatWind: prob.seatWind, roundWind: prob.roundWind });
    const tip = generateOnePointAdvice(ana, {
      handTiles: h.tiles,
      doraIndicator: doraInd,
      turn: prob.turn,
      seatWind: prob.seatWind,
      roundWind: prob.roundWind,
    });
    assert.ok(tip && tip.title && tip.body && !/undefined|NaN/.test(`${tip.title} ${tip.body}`), `${prob.id} ワンポイント正常`);
  }
});

test('座学・役・点数タブ連携: 牌効率マスター道場（7ステップ・複合形ラボ・有効牌ドリル）や他章で一人麻雀に引っ張られず正確に回答すること', () => {
  const effChapter = STUDY_CHAPTERS[0];
  const baseDojoStudy = {
    chapterId: effChapter.id,
    chapterTitle: effChapter.title,
    chapterBadge: effChapter.badge,
    chapterSummary: effChapter.summary,
    subLabel: '牌効率マスター道場（7ステップ講座）',
    dojoTab: 'lessons',
    lessons: EFFICIENCY_LESSONS,
    allShapes: SHAPE_LAB_ITEMS,
  };

  // 1. 7ステップ講座で「STEP 2」「なぜ3・7が最強？」「牌効率マスター道場」等を聞いたとき
  const ansStep2 = answerLocalQuestion('STEP 2を詳しく教えて', null, null, { study: baseDojoStudy });
  assert.ok(ansStep2.includes('STEP 2') && ansStep2.includes('3・7'), `STEP 2の内容が返ること: ${ansStep2}`);
  assert.equal(ansStep2.includes('一人麻雀'), false);

  const ansDojoOverview = answerLocalQuestion('牌効率マスター道場について教えて', null, null, { study: baseDojoStudy });
  assert.ok(ansDojoOverview.includes('牌効率マスター道場') && ansDojoOverview.includes('STEP 1'), `道場全体ガイドが返ること: ${ansDojoOverview}`);

  const ansNidouke = answerLocalQuestion('二度受けの罠を教えて', null, null, { study: baseDojoStudy });
  assert.ok(ansNidouke.includes('二度受け') && ansNidouke.includes('12枚'), `二度受けの解説が返ること: ${ansNidouke}`);

  // 2. 複合形＆変化ラボで現在表示中の形（中ぶくれ形）について質問したとき
  const shapeStudy = {
    ...baseDojoStudy,
    dojoTab: 'shapelab',
    activeShape: SHAPE_LAB_ITEMS[0],
    subLabel: `牌効率マスター道場（複合形ラボ：${SHAPE_LAB_ITEMS[0].name}）`,
  };
  const ansShape = answerLocalQuestion('今見ている複合形のポイントを教えて', null, null, { study: shapeStudy });
  assert.ok(ansShape.includes('中ぶくれ形') && ansShape.includes('3萬'), `選択中の複合形と変化パターンが返ること: ${ansShape}`);

  // 3. 有効牌カウントドリルでヒント（未回答）と解説を聞いたとき
  const drill0 = UKEIRE_DRILLS[0];
  const parsed0 = parseHandString(drill0.hand13);
  const uke0 = calculateUkeire(parsed0.counts, parsed0.counts);
  const drillStudy = {
    ...baseDojoStudy,
    dojoTab: 'drill',
    activeDrill: {
      index: 0,
      total: UKEIRE_DRILLS.length,
      drill: drill0,
      handJa: '2萬3萬9萬9萬5筒6筒1索2索3索7索8索9索西',
      ukeire: uke0,
      selected: null,
    },
    subLabel: '牌効率マスター道場（有効牌ドリル 第1問）',
  };
  const ansHint = answerLocalQuestion('答えを見ずに数え方のヒントを教えて', null, null, { study: drillStudy });
  assert.ok(ansHint.includes('ヒント') && !ansHint.includes('正解：**4種 16枚**'), `未回答ヒントでは答えを直接バラさないこと: ${ansHint}`);

  const ansDrillExp = answerLocalQuestion('この問題の有効牌と解説を教えて', null, null, { study: drillStudy });
  assert.ok(ansDrillExp.includes('4種 16枚') && ansDrillExp.includes('1萬(4枚)'), `有効牌ドリルの厳密解説が返ること: ${ansDrillExp}`);

  // 4. Gemini用システムコンテキスト＆プロンプトに「座学」内容のみが入り、一人麻雀の手牌・打牌候補が一切混入しないこと
  const studySysCtx = buildSituationContextText(null, null, { study: drillStudy });
  assert.ok(studySysCtx.includes('【現在の表示画面：座学・役・点数タブ】'), '座学タブ表示中ヘッダが含まれること');
  assert.ok(studySysCtx.includes('牌効率マスター道場'), '牌効率マスター道場が含まれること');
  assert.ok(studySysCtx.includes('有効牌 4種16枚'), 'ドリルの厳密計算結果が含まれること');
  assert.equal(studySysCtx.includes('【厳密計算による打牌候補】'), false, '一人麻雀の打牌候補セクションが混入しないこと');

  const studyPrompt = buildGeminiPrompt('牌効率マスター道場のコツは？', null, null, { study: baseDojoStudy });
  assert.ok(studyPrompt.includes('座学・役・点数') && studyPrompt.includes('牌効率マスター道場'));

  // 5. 役一覧・点数計算クイズでも座学コンテキストで正確に回答できること
  const yakuStudy = {
    chapterId: 'yaku',
    chapterTitle: '3. 役一覧（実戦頻度・図解）',
    chapterBadge: '必須知識',
    chapterSummary: '',
    subLabel: '役一覧（すべて）',
    yakuFilter: 'すべて',
    yakuList: YAKU_CATALOG,
    allYaku: YAKU_CATALOG,
  };
  const ansMust4 = answerLocalQuestion('まず覚えるべき必須4役を教えて', null, null, { study: yakuStudy });
  assert.ok(ansMust4.includes('立直') && ansMust4.includes('平和'), `必須4役が返ること: ${ansMust4}`);

  const scoringStudy = {
    chapterId: 'scoring',
    chapterTitle: '4. 点数計算＆早見表・クイズ',
    chapterBadge: '実践スキル',
    chapterSummary: '',
    subLabel: '点数計算＆クイズ（第1問）',
    scoring: {
      calcHan: 3,
      calcFu: 30,
      calcDealer: false,
      calcTsumo: false,
      calcResult: { text: '3,900点', total: 3900 },
      invalidComboReason: null,
      quizIndex: 0,
      quizTotal: SCORING_QUIZZES.length,
      activeQuiz: SCORING_QUIZZES[0],
      quizSelected: null,
    },
  };
  const ansScoreQuiz = answerLocalQuestion('今の点数計算クイズの解説を教えて', null, null, { study: scoringStudy });
  assert.ok(ansScoreQuiz.includes('700 / 1,300点'), `点数計算クイズ解説が返ること: ${ansScoreQuiz}`);
});
