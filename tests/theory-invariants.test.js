/**
 * 現代麻雀セオリー不変条件・AI回答自動検算・全モードコンテキスト完全性テスト
 *
 * 過去に発生した誤回答・誤評価（安全度逆転・非門前リーチ推奨・1枚切れダブ東 vs 生牌役牌・
 * ブロック不足でのターツ破壊・直前打牌コンテキスト欠損・迎合回答）の再発を構造的に防止する。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyCounts, parseHandString, tileToShortLabel } from '../src/engine/tiles.js';
import { analyzeHand14 } from '../src/engine/efficiency.js';
import {
  evaluateCallDecision,
  evaluateHandSafety,
  evaluatePushFold,
  evaluateTileSafetyAgainst,
} from '../src/engine/defense.js';
import { Match4Engine } from '../src/engine/match4.js';
import {
  answerLocalQuestion,
  auditCoachReply,
  buildSituationContextText,
  explainAnalysis,
  generateOnePointAdvice,
} from '../src/coach/coach.js';

test('自動検算ガード(auditCoachReply): 過去の誤回答パターンを100%検出し、正しい現代麻雀解説では誤検知ゼロ', () => {
  // 1. ユーザー実戦局面: 3巡目 東1局親、東1枚切れ(残2)・中生牌(残3)・赤5萬＆赤5筒
  const pEast = parseHandString('20m24067p12279s17z');
  const extEast = emptyCounts();
  extEast[27] = 1; // 東が場に1枚切れ
  const anaEast = analyzeHand14(pEast.counts, {
    externalVisible: extEast,
    doraIds: [1],
    redFiveIdsInHand: [4, 13],
    seatWind: 27,
    roundWind: 27,
  });
  const ctxEastPrev = {
    handTiles: parseHandString('20m24067p12279s1z').tiles,
    doraIndicator: 0,
    turn: 4,
    seatWind: 27,
    roundWind: 27,
    lastDiscard: {
      turn: 3,
      tileId: 33, // ユーザーは中切り(3位)
      isRed: false,
      wasRiichiBefore: false,
      wastedRedFive: false,
      analysis: anaEast,
      context: {
        handTiles: pEast.tiles,
        doraIndicator: 0,
        turn: 3,
        seatWind: 27,
        roundWind: 27,
      },
    },
  };

  // 1a. 誤回答: 1枚切れの東を「生牌」と誤認＋ユーザーの中切りに迎合
  const badEastReply = 'この局面はダブトンの価値が高いため、生牌の東を残して中切りの方が有利です。中切りが正解と言えます。';
  const auditBadEast = auditCoachReply(badEastReply, anaEast, ctxEastPrev, '1つ前に切った3巡目の中切りを評価してください');
  assert.equal(auditBadEast.ok, false, '1枚切れ東の生牌誤認＋中切り迎合を検出すること');
  assert.ok(auditBadEast.violations.some((v) => v.includes('生牌')));
  assert.ok(auditBadEast.violations.some((v) => v.includes('中切り')));

  // 1b. 正回答（Neonと同趣旨の解説：仮定表現「もし東が生牌であれば」を含む）
  const goodNeonReply =
    'この局面は東切り（中残し）の方が実戦の期待値で上回ります。東はすでに1枚切れ（山残り2枚）で重なってもポン成就率が低いのに対し、生牌の中は残り3枚で仕掛けが現実的です。もし東が生牌であれば中切りが正解となりますが、赤2枚があるため東切りが有力で、中切りが一概に優れているとは言えません。';
  const auditGoodNeon = auditCoachReply(goodNeonReply, anaEast, ctxEastPrev, '1つ前に切った3巡目の中切りを評価してください');
  assert.equal(auditGoodNeon.ok, true, `正しい解説は誤検知ゼロであること: ${JSON.stringify(auditGoodNeon.violations)}`);

  // 2. 6ブロック1シャンテン: 12萬ペンチャン落としで「1萬は安全なので1萬から切る」と論理逆転する誤回答
  const pPen = parseHandString('1256m3466p123789s');
  const anaPen = analyzeHand14(pPen.counts, { doraIds: [1], seatWind: 27, roundWind: 27 });
  const ctxPen = { handTiles: pPen.tiles, doraIndicator: 0, turn: 6, seatWind: 27, roundWind: 27 };

  const badSafetyReply = '実戦では1萬切りが有利です。理由は安全度の高い端っこを先に処理するセオリーにあり、1萬は安全なので1萬から切るのがおすすめです。';
  const auditBadSafety = auditCoachReply(badSafetyReply, anaPen, ctxPen, '1萬と2萬どっちから切るべき？');
  assert.equal(auditBadSafety.ok, false, '安全牌先切りという論理逆転を検出すること');

  const goodSafetyReply = '2萬から切るのがセオリーです。1萬よりも2萬の方が危険度が高いため、巡目が浅いうちに2萬を先切りし、安全度の高い1萬を手元に残すのが守備面で有利です。';
  const auditGoodSafety = auditCoachReply(goodSafetyReply, anaPen, ctxPen, '1萬と2萬どっちから切るべき？');
  assert.equal(auditGoodSafety.ok, true, `正しい危険牌先切り解説は誤検知ゼロであること: ${JSON.stringify(auditGoodSafety.violations)}`);

  // 3. 非門前（白ポン済み）なのにリーチ・平和を勧める誤回答
  const pOpen = parseHandString('12m3456p678s17z');
  const openMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  const anaOpen = analyzeHand14(pOpen.counts, { openMelds, doraIds: [27], seatWind: 30, roundWind: 27 });
  const ctxOpen = {
    handTiles: pOpen.tiles,
    doraIndicator: 30,
    turn: 5,
    seatWind: 30,
    roundWind: 27,
    match4: { meldCounts: [1, 0, 0, 0], openMelds, riichiFlags: [false, false, false, false], threats: [] },
  };
  const badOpenReply = 'ここは門前を活かしてリーチや平和（ピンフ）を目指しましょう。';
  const auditBadOpen = auditCoachReply(badOpenReply, anaOpen, ctxOpen, 'ここはどう打つべき？');
  assert.equal(auditBadOpen.ok, false, '非門前でリーチ・平和推奨を検出すること');

  const goodOpenReply = 'すでに白をポンしているため非門前となり、リーチや平和は付けられません。役牌の白が確定しているのでスピード最優先でテンパイを目指しましょう。';
  const auditGoodOpen = auditCoachReply(goodOpenReply, anaOpen, ctxOpen, 'ここはどう打つべき？');
  assert.equal(auditGoodOpen.ok, true, `非門前の正しい否定説明は誤検知ゼロであること: ${JSON.stringify(auditGoodOpen.violations)}`);

  // 4. 自風/場風とオタ風の誤認（東場・南家で南をオタ風、西を役牌と呼ぶ誤回答）
  const pWind = parseHandString('234m567p2388s1234z');
  const anaWind = analyzeHand14(pWind.counts, { doraIds: [0], seatWind: 28, roundWind: 27 });
  const ctxWind = { handTiles: pWind.tiles, doraIndicator: 8, turn: 4, seatWind: 28, roundWind: 27 };
  const badWindReply = '南はオタ風なので最優先で切り、役牌の西を残しましょう。';
  const auditBadWind = auditCoachReply(badWindReply, anaWind, ctxWind, 'どの字牌から切る？');
  assert.equal(auditBadWind.ok, false, '南(自風)をオタ風・西(オタ風)を役牌とする誤認を検出すること');
  assert.ok(auditBadWind.violations.length >= 2);

  // 5. 食い替え禁止牌の推奨を検出
  const ctxKuikae = {
    ...ctxOpen,
    match4: { ...ctxOpen.match4, forbiddenDiscardIds: new Set([11]) }, // 3筒が食い替え禁止
  };
  const badKuikaeReply = 'ここでは3筒切りが一番おすすめです。3筒を切って進めましょう。';
  assert.equal(auditCoachReply(badKuikaeReply, anaOpen, ctxKuikae, '何を切る？').ok, false, '食い替え禁止牌の推奨を検出すること');

  // 6. リーチ宣言済みなのに手出しを推奨する誤回答を検出
  const pRiichi = parseHandString('234m456p678s2355m');
  const anaRiichi = analyzeHand14(pRiichi.counts, { doraIds: [0], seatWind: 27, roundWind: 27 });
  const ctxRiichi = {
    handTiles: pRiichi.tiles,
    doraIndicator: 8,
    turn: 9,
    isRiichi: true,
    tsumoTileId: 4, // 5mツモ
    seatWind: 27,
    roundWind: 27,
  };
  const badRiichiReply = 'ここでは2萬切りがおすすめです。2萬を切って待ちを広げましょう。';
  assert.equal(auditCoachReply(badRiichiReply, anaRiichi, ctxRiichi, '何を切る？').ok, false, 'リーチ中の手出し推奨を検出すること');
});

test('コンテキスト完全性契約(buildSituationContextText): 盤面・河・他家副露・赤ドラ・字牌見え・厳密差分が全モードで欠損しない', () => {
  const p = parseHandString('20m24067p12279s17z');
  const ext = emptyCounts();
  ext[27] = 1;
  const ana = analyzeHand14(p.counts, {
    externalVisible: ext,
    doraIds: [1],
    redFiveIdsInHand: [4, 13],
    seatWind: 27,
    roundWind: 27,
  });

  const m4Board = {
    phase: 'player_turn',
    roundTitle: '東1局',
    isAllLast: false,
    rankings: [
      { seat: 0, score: 25000 },
      { seat: 1, score: 25000 },
      { seat: 2, score: 25000 },
      { seat: 3, score: 25000 },
    ],
    wallRemaining: 58,
    scores: [25000, 25000, 25000, 25000],
    playerNames: ['あなた', '下家', '対面', '上家'],
    riichiFlags: [false, false, false, false],
    meldCounts: [0, 1, 0, 0],
    openMelds: [],
    allPlayersBoard: [
      { seat: 0, name: 'あなた', seatWind: 27, isRiichi: false, discards: ['西', '北'], openMelds: [] },
      { seat: 1, name: '下家', seatWind: 28, isRiichi: false, discards: ['東', '9萬'], openMelds: [{ type: 'pon', tiles: ['白', '白', '白'] }] },
      { seat: 2, name: '対面', seatWind: 29, isRiichi: false, discards: ['1筒', '9索'], openMelds: [] },
      { seat: 3, name: '上家', seatWind: 30, isRiichi: false, discards: ['南', '1萬'], openMelds: [] },
    ],
    forbiddenDiscardIds: new Set(),
    isFuriten: false,
    willBeFuriten: false,
    seatWind: 27,
    roundWind: 27,
    waits: [],
    threats: [],
    safetyMap: new Map(),
    pushFold: null,
    riichiAdvice: null,
    pendingClaim: null,
    canTsumo: false,
  };

  const ctxText = buildSituationContextText(ana, null, {
    handTiles: p.tiles,
    doraIndicator: 0,
    turn: 3,
    seatWind: 27,
    roundWind: 27,
    match4: m4Board,
    lastDiscard: {
      turn: 3,
      tileId: 33,
      isRed: false,
      wasRiichiBefore: false,
      wastedRedFive: false,
      analysis: ana,
      context: {
        handTiles: p.tiles,
        doraIndicator: 0,
        turn: 3,
        seatWind: 27,
        roundWind: 27,
        match4: m4Board,
      },
    },
  });

  // 必須コンテキスト項目が現在局面・直前打牌の双方に含まれていること
  for (const required of [
    '場風:東 / 自風:東',
    '手牌内の赤ドラ: 赤5萬・赤5筒（計2枚）',
    '5ブロック厳密分解:',
    '手牌字牌の見え状況（生牌／切れ）: 東:1枚切れ(山残2枚・重なってもポン難) ／ 中:生牌(山残3枚)',
    '各家の河・副露（場に見えている牌）:',
    '河[東 9萬] / 副露:白白白(ポン)',
    '当時の手牌内の赤ドラ: 赤5萬・赤5筒（計2枚）',
    '当時の5ブロック厳密分解:',
    '当時の手牌字牌の見え状況（重要）:',
    '当時の最善手 vs 他候補・選択牌の厳密差分:',
    '当時の各家の河・副露:',
  ]) {
    assert.ok(ctxText.includes(required), `必須コンテキストが欠落しています: ${required}`);
  }
});

test('現代麻雀セオリー不変条件: 字牌切れ枚数・ブロック不足・解説整合・安全度ヒエラルキー', () => {
  // 1. 1枚切れダブ東 vs 生牌中 vs ブロック不足の79索破壊回避
  const p = parseHandString('20m24067p12279s17z');
  const ext = emptyCounts();
  ext[27] = 1;
  const ana = analyzeHand14(p.counts, {
    externalVisible: ext,
    doraIds: [1],
    redFiveIdsInHand: [4, 13],
    seatWind: 27,
    roundWind: 27,
  });
  assert.equal(ana.candidates[0].discard, 27, '1枚切れ東が最善1位');
  assert.equal(ana.candidates[1].discard, 33, '生牌中が2位（79索ターツを壊す9索切りより上）');

  // ワンポイント解説＆自動解説にも「1枚切れ」が反映されていること
  const tip = generateOnePointAdvice(ana, { handTiles: p.tiles, doraIndicator: 0, turn: 3, seatWind: 27, roundWind: 27 });
  assert.ok(tip && tip.body.includes('1枚切れ'), `ワンポイント解説に1枚切れ理由が含まれること: ${tip?.body}`);
  const exp = explainAnalysis(ana, null, { handTiles: p.tiles, doraIndicator: 0, turn: 3, seatWind: 27, roundWind: 27 });
  assert.ok(exp.includes('1枚切れ'), `自動解説に1枚切れ理由が含まれること: ${exp}`);
  assert.equal(auditCoachReply(exp, ana, { handTiles: p.tiles, doraIndicator: 0, turn: 3, seatWind: 27, roundWind: 27 }).ok, true);

  // 2. 東が生牌（0枚切れ）ならダブ東の価値が生牌中を上回り「中切り」が1位になること
  const anaLiveEast = analyzeHand14(p.counts, {
    externalVisible: emptyCounts(),
    doraIds: [1],
    redFiveIdsInHand: [4, 13],
    seatWind: 27,
    roundWind: 27,
  });
  assert.equal(anaLiveEast.candidates[0].discard, 33, '生牌ダブ東 vs 生牌中なら中切り(ダブ東残し)が1位');

  // 3. 2枚切れ役牌（山残1枚・ポン不可）は生牌役牌や端牌より先に切る
  const p2cut = parseHandString('23m456p23789s567z1m'); // 5z=白,6z=發,7z=中
  const ext2cut = emptyCounts();
  ext2cut[31] = 2; // 白が2枚切れ
  const ana2cut = analyzeHand14(p2cut.counts, { externalVisible: ext2cut, seatWind: 27, roundWind: 27 });
  assert.equal(ana2cut.candidates[0].discard, 31, '2枚切れ白(ポン不可)が最優先切り');
  const tip2cut = generateOnePointAdvice(ana2cut, { handTiles: p2cut.tiles, doraIndicator: 0, turn: 5, seatWind: 27, roundWind: 27 });
  assert.ok(tip2cut && tip2cut.body.includes('2枚切れ'), `2枚切れワンポイント解説: ${tip2cut?.body}`);

  // 4. 守備安全度ヒエラルキーの厳密順序（現物 > 4枚字 > 3枚字 > 壁1･9 > 筋1･9 > 2枚オタ風 > 両筋 > 筋2･8 > 2枚役牌 > 筋3･7 > 片筋 > 生役牌 > 無筋28 > 無筋37 > 無筋456）
  const opp = {
    genbutsuSet: new Set([0, 3, 4, 5, 12, 14]), // 1m現物, 4m/5m/6m(筋1m/2m/3m), 4p/6p
    discards: [0, 3, 4, 5, 12, 14],
    isRiichi: true,
    seatWind: 28,
    riichiTileId: 0,
    openMelds: [],
  };
  const vis = emptyCounts();
  vis[30] = 4; // 北4枚見え
  vis[29] = 3; // 西3枚見え
  vis[19] = 4; // 2s 4枚見え -> 1s壁(88)
  vis[28] = 2; // 南(相手自風) 2枚見え役牌(66)
  vis[27] = 2; // 東(場風) -> 別のオタ風を作るため roundWind=27 とし 29/30 以外は... 南は役牌、31白は生役牌(40)
  const sGenbutsu = evaluateTileSafetyAgainst(0, opp, vis, { doraId: -1, roundWind: 27 }).score;
  const sHonor4 = evaluateTileSafetyAgainst(30, opp, vis, { doraId: -1, roundWind: 27 }).score;
  const sHonor3 = evaluateTileSafetyAgainst(29, opp, vis, { doraId: -1, roundWind: 27 }).score;
  const sWall19 = evaluateTileSafetyAgainst(18, opp, vis, { doraId: -1, roundWind: 27 }).score; // 1s
  const sSuji28 = evaluateTileSafetyAgainst(1, opp, vis, { doraId: -1, roundWind: 27 }).score; // 2m(5m現物)
  const sYakuhai2 = evaluateTileSafetyAgainst(28, opp, vis, { doraId: -1, roundWind: 27 }).score; // 2枚見え南
  const sSuji37 = evaluateTileSafetyAgainst(2, opp, vis, { doraId: -1, roundWind: 27 }).score; // 3m(6m現物)
  const sLiveYaku = evaluateTileSafetyAgainst(31, opp, vis, { doraId: -1, roundWind: 27 }).score; // 生白
  const sMusuji456 = evaluateTileSafetyAgainst(22, opp, vis, { doraId: -1, roundWind: 27 }).score; // 5s無筋

  assert.ok(sGenbutsu > sHonor4 && sHonor4 > sHonor3 && sHonor3 > sWall19, `上位安全度順序: ${sGenbutsu}>${sHonor4}>${sHonor3}>${sWall19}`);
  assert.ok(sSuji28 > sYakuhai2 && sYakuhai2 > sSuji37 && sSuji37 > sLiveYaku && sLiveYaku > sMusuji456, `中〜下位安全度順序: ${sSuji28}>${sYakuhai2}>${sSuji37}>${sLiveYaku}>${sMusuji456}`);

  // 5. 内蔵コーチの回答自体が auditCoachReply を常にパスすること
  const qRes = answerLocalQuestion('東と中の違いは？', ana, null, { handTiles: p.tiles, doraIndicator: 0, turn: 3, seatWind: 27, roundWind: 27 });
  assert.equal(auditCoachReply(qRes, ana, { handTiles: p.tiles, doraIndicator: 0, turn: 3, seatWind: 27, roundWind: 27 }, '東と中の違いは？').ok, true);
  assert.ok(tileToShortLabel(ana.bestCandidate.discard) === '東');
});

test('鳴き判断(evaluateCallDecision / evaluateBestCallOption)不変条件: 暗刻ポン・七対子破壊・対リーチ矛盾・複数チー良形・空テン・役転換・役別シャンテン・コンテキスト整合', () => {
  // 1. すでに暗刻(3枚)を持つ役牌の4枚目ポンは必ずSKIP
  const ankoHand = parseHandString('13779m4p78s33555z').counts;
  const ponWhite = { type: 'pon', targetTileId: 31, consumeIds: [31, 31], meldTiles: [31, 31, 31] };
  const advAnko = evaluateCallDecision(ankoHand, [], ponWhite, { doraId: 0, seatWind: 27, roundWind: 27, turn: 6 });
  assert.equal(advAnko.recommend, 'SKIP', '暗刻3枚持ちの白ポンは必ずSKIP');
  assert.ok(advAnko.label.includes('暗刻'));

  // 2. 七対子1シャンテン(5対子)・国士無双1シャンテンでシャンテン悪化する役牌ポンは必ずSKIP
  const chiitoi1sh = parseHandString('335m99p455899s66z').counts;
  const ponGreen = { type: 'pon', targetTileId: 32, consumeIds: [32, 32], meldTiles: [32, 32, 32] };
  const advChii = evaluateCallDecision(chiitoi1sh, [], ponGreen, { doraId: 0, seatWind: 27, roundWind: 27, turn: 7 });
  assert.equal(advChii.recommend, 'SKIP', '七対子1シャンテンを2シャンテンへ悪化させる發ポンはSKIP');
  assert.ok(advChii.label.includes('七対子'));

  const kokushi1sh = parseHandString('19m19p19s1234z55z2m').counts;
  const advKoku = evaluateCallDecision(kokushi1sh, [], ponWhite, { doraId: 0, seatWind: 27, roundWind: 27, turn: 6 });
  assert.equal(advKoku.recommend, 'SKIP', '国士無双1シャンテンを壊す白ポンはSKIP');
  assert.ok(advKoku.label.includes('国士'));

  // 3. 親リーチ中に無筋5p切り必須の安手愚形即テンパイチー／白ポンで「CALL → 直後BETAORI」矛盾が起きないこと
  const gBetaCall = new Match4Engine({ totalRounds: 4 });
  gBetaCall.dealerSeat = 1;
  gBetaCall.players[1].isDealer = true;
  gBetaCall.players[1].isRiichi = true;
  gBetaCall.players[1].genbutsuSet = new Set([0]);
  gBetaCall.players[0].isDealer = false;
  gBetaCall.players[0].openMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  gBetaCall.players[0].hand = parseHandString('123m2478s588p').tiles.map((t, i) => ({ ...t, uid: 100 + i }));
  gBetaCall.doraIndicator = { id: 27, isRed: false, uid: 999 };
  gBetaCall.doraId = 28;
  gBetaCall.players[3].hand.push({ id: 26, isRed: false, uid: 998 });
  gBetaCall.executeDiscard(3, gBetaCall.players[3].hand.length - 1, false);
  assert.equal(gBetaCall.phase, 'call_prompt');
  assert.equal(gBetaCall.pendingClaim.callAdvice.recommend, 'SKIP', '鳴いた直後にベタオリになる親リーチ対安手愚形チーはSKIP');

  // 4. 複数チー候補(5689mに7m)でペンチャン89m(3枚)ではなく両面56m(7枚)を残す8-9でチーを推奨すること
  const gMulti = new Match4Engine({ totalRounds: 4 });
  gMulti.players[0].openMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  gMulti.players[0].hand = parseHandString('5689m456p88s1z').tiles.map((t, i) => ({ ...t, uid: 100 + i }));
  gMulti.players[0].isRiichi = false;
  const chiOptsMulti = gMulti.getChiOptions(0, { id: 6, isRed: false, uid: 999 });
  const bestMulti = gMulti.evaluateBestCallOption(0, null, chiOptsMulti, { id: 6, isRed: false });
  assert.equal(bestMulti.advice.recommend, 'CALL');
  assert.equal(bestMulti.option.label, '8-9でチー', '両面56mを残す8-9でチーを推奨すべき');

  // 5. 待ち牌が4枚見えの空テン(残り0枚)へ進む鳴きは必ずSKIP
  const gKara = new Match4Engine({ totalRounds: 4 });
  gKara.players[0].openMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  gKara.players[0].hand = parseHandString('234m45p89s55m1z').tiles.map((t, i) => ({ ...t, uid: 100 + i }));
  gKara.players[1].discards = [0, 1, 2, 3].map((k) => ({ tile: { id: 24, isRed: false, uid: 500 + k }, isRiichiTile: false, isTsumogiri: false }));
  const chiOptsKara = gKara.getChiOptions(0, { id: 14, isRed: false, uid: 999 });
  const bestKara = gKara.evaluateBestCallOption(0, null, chiOptsKara, { id: 14, isRed: false });
  assert.equal(bestKara.advice.recommend, 'SKIP', '4枚見えの空テンへ進むチーは必ずSKIP');
  assert.ok(bestKara.advice.label.includes('空テン'));

  // 6. 副露済み役なしテンパイから白ポンで役ありテンパイへ転換できる場合はCALL推奨
  const noYakuOpen = parseHandString('123m55z45566p').counts;
  const open234s = [{ type: 'chi', tiles: [{ id: 19 }, { id: 20 }, { id: 21 }] }];
  const advRescue = evaluateCallDecision(noYakuOpen, open234s, ponWhite, { doraId: 0, seatWind: 28, roundWind: 27, turn: 8 });
  assert.equal(advRescue.recommend, 'CALL', '副露役なしテンパイから白ポンで役ありテンパイになる場合はCALL');
  assert.ok(advRescue.label.includes('役ありテンパイ'));

  // 7. タンヤオ即テンパイ時に切る孤立ドラ(東)を実質ドラ0として正しく評価すること
  const dropDoraHand = parseHandString('234m456p24s56s88p1z').counts;
  const chi7s = { type: 'chi', targetTileId: 24, consumeIds: [22, 23], meldTiles: [22, 23, 24] };
  const advDropDora = evaluateCallDecision(dropDoraHand, [], chi7s, { doraId: 27, redFiveCount: 0, seatWind: 28, roundWind: 27, turn: 4 });
  assert.equal(advDropDora.recommend, 'SKIP', '切るドラを除くと実質ドラ0・愚形4枚になる序盤チーはSKIP');

  // 8. 123m完成面子入りの偽喰いタン／他スート23p頼りの偽混一色1シャンテンを誤推奨しないこと
  const fakeTanyao = parseHandString('123m35m46p7p68s55p').counts;
  const chi4m = { type: 'chi', targetTileId: 3, consumeIds: [2, 4], meldTiles: [2, 3, 4] };
  assert.equal(
    evaluateCallDecision(fakeTanyao, [], chi4m, { doraId: 27, redFiveCount: 2, seatWind: 28, roundWind: 27, turn: 5 }).recommend,
    'SKIP',
    '123m完成面子を残したままの偽喰いタン仕掛けはSKIP'
  );
  const fakeHonitsu = parseHandString('123m57m89m23p55z12z').counts;
  const chi6m = { type: 'chi', targetTileId: 5, consumeIds: [4, 6], meldTiles: [4, 5, 6] };
  assert.equal(
    evaluateCallDecision(fakeHonitsu, [], chi6m, { doraId: 27, seatWind: 28, roundWind: 27, turn: 5 }).recommend,
    'SKIP',
    '他スート23p頼りの偽混一色1シャンテンはSKIP'
  );

  // 9. 副露済みの対々和(2→1シャンテン)＆一気通貫確定をCALL推奨できること
  const toitoiOpen = parseHandString('99m22p88p33s57p').counts;
  const open111m = [{ type: 'pon', tiles: [{ id: 0 }, { id: 0 }, { id: 0 }] }];
  const pon9m = { type: 'pon', targetTileId: 8, consumeIds: [8, 8], meldTiles: [8, 8, 8] };
  assert.equal(
    evaluateCallDecision(toitoiOpen, open111m, pon9m, { doraId: 27, seatWind: 28, roundWind: 27, turn: 6 }).recommend,
    'CALL',
    '副露済み対々和2→1シャンテンはCALL推奨'
  );
  const ittsuOpen = parseHandString('45m789m24p8p12z').counts;
  const open123m = [{ type: 'chi', tiles: [{ id: 0 }, { id: 1 }, { id: 2 }] }];
  const chi6mIttsu = { type: 'chi', targetTileId: 5, consumeIds: [3, 4], meldTiles: [3, 4, 5] };
  assert.equal(
    evaluateCallDecision(ittsuOpen, open123m, chi6mIttsu, { doraId: 27, seatWind: 28, roundWind: 27, turn: 6 }).recommend,
    'CALL',
    '副露済み一気通貫確定チーはCALL推奨'
  );

  // 10. 役牌ポン基準: 門前2両面ピンフ1シャンテン・4シャンテンバラバラ手はSKIP、ダブ東2翻2シャンテンはCALL
  const pinfu1sh = parseHandString('234m456m45p67s55z9s').counts; // 13枚: 2面子+2両面+白対子+孤立9s
  assert.equal(
    evaluateCallDecision(pinfu1sh, [], ponWhite, { doraId: 0, seatWind: 28, roundWind: 27, turn: 5 }).recommend,
    'SKIP',
    '門前両面ピンフ1シャンテンでシャンテン進まない白ポンはSKIP'
  );
  const farHand = parseHandString('148m259p147s12z55z').counts;
  assert.equal(
    evaluateCallDecision(farHand, [], ponWhite, { doraId: 0, seatWind: 28, roundWind: 27, turn: 6 }).recommend,
    'SKIP',
    '4シャンテン・ドラ0でシャンテン進まない白ポンはSKIP'
  );
  const doubleEastHand = parseHandString('23m45p68s123p11z79m').counts;
  const ponEast = { type: 'pon', targetTileId: 27, consumeIds: [27, 27], meldTiles: [27, 27, 27] };
  assert.equal(
    evaluateCallDecision(doubleEastHand, [], ponEast, { doraId: 0, seatWind: 27, roundWind: 27, turn: 3 }).recommend,
    'CALL',
    'ダブ東(2翻確定)の2シャンテン3巡目ポンはCALL推奨'
  );

  // 11. 鳴き判断中のGeminiコンテキストが古い14枚シャンテンではなく現在の13枚シャンテン＆候補一覧を出力すること
  const staleAna14 = analyzeHand14(parseHandString('148m259p147s12357z').counts); // 4シャンテン
  const claimHand13 = parseHandString('234m456p678s45m88p').tiles; // テンパイ(0シャンテン)
  const claimCtxText = buildSituationContextText(staleAna14, null, {
    handTiles: claimHand13,
    doraIndicator: 0,
    turn: 9,
    seatWind: 27,
    roundWind: 27,
    match4: {
      phase: 'call_prompt',
      roundTitle: '東1局',
      wallRemaining: 40,
      scores: [25000, 25000, 25000, 25000],
      playerNames: ['あなた', '下家', '対面', '上家'],
      riichiFlags: [false, false, false, false],
      meldCounts: [0, 0, 0, 0],
      openMelds: [],
      threats: [],
      safetyMap: new Map(),
      pendingClaim: {
        discarder: 3,
        tile: { id: 4, isRed: true },
        canRon: false,
        ponOption: null,
        chiOptions: [{ label: '3-4でチー' }],
        callAdvice: { recommend: 'SKIP', label: 'スルー推奨（すでに門前テンパイ）', reason: '門前維持' },
      },
    },
  });
  assert.ok(claimCtxText.includes('現在のシャンテン数: テンパイ（聴牌）'), `鳴き中は現在13枚のテンパイを表示すべき:\n${claimCtxText}`);
  assert.ok(claimCtxText.includes('赤5萬') && claimCtxText.includes('3-4でチー'), '鳴きコンテキストに赤5表記と候補一覧が含まれるべき');
});

test('現代麻雀の降り判断(evaluatePushFold / evaluateTileSafetyAgainst / コーチ辞典 / 自動検算)不変条件', () => {
  // 1. 共通安牌の温存: リーチ者に対する現物が2枚（中張牌5m vs 複数家の現物＆字牌の西）あるとき、
  //    共通安牌の西を温存し、リーチ者専用の中張牌5mから先に切る！
  const pCommon = parseHandString('145m268p1479s1234z'); // 2シャンテン以上
  const anaCommon = analyzeHand14(pCommon.counts);
  const riichiOpp = {
    seat: 1,
    name: '下家',
    isRiichi: true,
    isDealer: false,
    ippatsuAvailable: false,
    seatWind: 28,
    riichiTileId: 4,
    discards: [4, 29],
    genbutsuSet: new Set([4, 29]), // 5m(4)と西(29)がどちらも現物
    openMelds: [],
  };
  const otherOpp = {
    seat: 2,
    name: '対面',
    isRiichi: false,
    genbutsuSet: new Set([29]), // 対面も西が現物（西＝共通安牌）
    openMelds: [],
  };
  const visCommon = emptyCounts();
  visCommon[4] = 2;
  visCommon[29] = 3;
  const safeCommon = evaluateHandSafety(
    [...new Set(pCommon.tiles.map((t) => t.id))],
    [riichiOpp],
    visCommon,
    { doraId: -1, roundWind: 27 }
  );
  const pfCommon = evaluatePushFold(anaCommon, [riichiOpp], safeCommon, {
    handCounts: pCommon.counts,
    allOpponents: [riichiOpp, otherOpp],
  });
  assert.equal(pfCommon.stance, 'BETAORI');
  assert.equal(pfCommon.recommendedDiscard, 4, '共通安牌の西を温存し、中張牌現物の5萬から先に切ること');
  assert.ok(pfCommon.betaoriNote.includes('温存'), `共通安牌温存の説明が含まれること: ${pfCommon.betaoriNote}`);

  // 2. 現物0枚のトイツ落とし／アンコ落とし（複数巡しのぎ）:
  //    手牌に現物がなく、1枚だけの筋2･8(70)と、3枚(暗刻)ある筋3･7(64)があるとき、3巡しのげる暗刻落としを優先！
  const pDrop = parseHandString('2333m57p1479s1234z'); // 2m(1枚), 3m(3枚)
  const anaDrop = analyzeHand14(pDrop.counts);
  const oppNoGen = {
    seat: 1,
    name: '下家',
    isRiichi: true,
    isDealer: false,
    ippatsuAvailable: false,
    seatWind: 28,
    riichiTileId: 17,
    discards: [4, 5], // 5m(筋2m=70), 6m(筋3m=64)
    genbutsuSet: new Set([4, 5]),
    openMelds: [],
  };
  const visDrop = emptyCounts();
  visDrop[4] = 1;
  visDrop[5] = 1;
  visDrop[2] = 3;
  const safeDrop = evaluateHandSafety(
    [...new Set(pDrop.tiles.map((t) => t.id))],
    [oppNoGen],
    visDrop,
    { doraId: -1, roundWind: 27 }
  );
  const pfDrop = evaluatePushFold(anaDrop, [oppNoGen], safeDrop, {
    handCounts: pDrop.counts,
    allOpponents: [oppNoGen],
  });
  assert.equal(pfDrop.stance, 'BETAORI');
  assert.equal(pfDrop.recommendedDiscard, 2, '現物0枚時は3巡しのげる3萬のアンコ落としを優先すること');
  assert.ok(pfDrop.betaoriNote.includes('アンコ落とし'), `アンコ落とし説明: ${pfDrop.betaoriNote}`);

  // 3. 副露（非門前）のドラ0愚形テンパイ対リーチで無筋中張牌押し → BETAORI！
  const pOpenGukei = parseHandString('234m57p88s5m123s'); // 11枚(1副露想定): 5m切りで6pカンチャン待ち(愚形)
  const openMeld = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  const anaOpenGukei = analyzeHand14(pOpenGukei.counts, { openMelds: openMeld, fixedMelds: 1 });
  const oppRiichiMid = {
    seat: 1,
    name: '下家',
    isRiichi: true,
    isDealer: false,
    ippatsuAvailable: false,
    seatWind: 28,
    riichiTileId: 30,
    discards: [30, 26], // 北・9索（8索は9索で筋ではないが、8索を現物にすれば安全牌あり）
    genbutsuSet: new Set([30, 25]), // 8索(25)が現物
    openMelds: [],
  };
  const safeOpenGukei = evaluateHandSafety(
    [...new Set(pOpenGukei.tiles.map((t) => t.id))],
    [oppRiichiMid],
    emptyCounts(),
    { doraId: -1, roundWind: 27 }
  );
  const pfOpenGukei = evaluatePushFold(anaOpenGukei, [oppRiichiMid], safeOpenGukei, {
    isMenzen: false,
    doraCount: 0,
    handCounts: pOpenGukei.counts,
  });
  assert.equal(pfOpenGukei.stance, 'BETAORI', '副露ドラ0愚形テンパイから無筋5m押しはベタオリ推奨');
  assert.equal(pfOpenGukei.recommendedDiscard, 25, '現物の8索からオリること');

  // 4. 愚形フリテンテンパイ（門前でもロン不可）対リーチで無筋5m押し → BETAORI！
  const pFuri = parseHandString('234m57p123789s88s5m'); // 5m切りで6pカンチャン(愚形)
  const anaFuri = analyzeHand14(pFuri.counts);
  const safeFuri = evaluateHandSafety(
    [...new Set(pFuri.tiles.map((t) => t.id))],
    [oppRiichiMid],
    emptyCounts(),
    { doraId: -1, roundWind: 27 }
  );
  const pfFuri = evaluatePushFold(anaFuri, [oppRiichiMid], safeFuri, {
    isMenzen: true,
    isFuriten: true,
    doraCount: 1,
    handCounts: pFuri.counts,
  });
  assert.equal(pfFuri.stance, 'BETAORI', '愚形フリテンテンパイから無筋押しはベタオリ推奨');

  // 5. オーラス・トップ目（+5,000点リード）の愚形テンパイ対リーチで無筋押し → BETAORI！
  const pfAllLastTop = evaluatePushFold(anaFuri, [oppRiichiMid], safeFuri, {
    isMenzen: true,
    isFuriten: false,
    doraCount: 1,
    isAllLast: true,
    myRank: 1,
    topLead: 5000,
    handCounts: pFuri.counts,
  });
  assert.equal(pfAllLastTop.stance, 'BETAORI', 'オーラストップ目の愚形テンパイから無筋押しはベタオリ逃げ切り');

  // 6. 序盤（1〜4巡目）の3切りに対する外側1・2安全度アップ＆宣言牌またぎ微警戒
  const oppEarly3 = {
    genbutsuSet: new Set([2, 13]), // 3m(序盤切り), 5p(リーチ宣言牌)
    discards: [2, 30, 29, 13],
    isRiichi: true,
    seatWind: 28,
    riichiTileId: 13, // 5p宣言牌
    openMelds: [],
  };
  const sOut1m = evaluateTileSafetyAgainst(0, oppEarly3, emptyCounts(), { doraId: -1, roundWind: 27 }); // 1m外側
  const sPlain1s = evaluateTileSafetyAgainst(18, oppEarly3, emptyCounts(), { doraId: -1, roundWind: 27 }); // 1s通常無筋端
  const sMatagi4p = evaluateTileSafetyAgainst(12, oppEarly3, emptyCounts(), { doraId: -1, roundWind: 27 }); // 4p(5pまたぎ)
  const sPlain4s = evaluateTileSafetyAgainst(21, oppEarly3, emptyCounts(), { doraId: -1, roundWind: 27 }); // 4s通常無筋456
  assert.ok(sOut1m.score > sPlain1s.score && sOut1m.label === '外側端', `序盤3切りの外側1m(${sOut1m.score}) > 通常無筋端(${sPlain1s.score})`);
  assert.ok(sMatagi4p.score < sPlain4s.score, `宣言牌5pのまたぎ4p(${sMatagi4p.score}) < 通常無筋4s(${sPlain4s.score})`);

  // 7. 3副露相手（ほぼテンパイ濃厚）に対して自分が2シャンテン＋最善牌が危険ドラ → 危険牌回避（安全維持でMAWASHI、安全維持不可ならBETAORI）
  const opp3Melds = {
    seat: 1,
    name: '下家',
    isRiichi: false,
    isDealer: false,
    seatWind: 28,
    discards: [29],
    genbutsuSet: new Set([29]),
    openMelds: [
      { type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] },
      { type: 'chi', tiles: [{ id: 0 }, { id: 1 }, { id: 2 }] },
      { type: 'chi', tiles: [{ id: 6 }, { id: 7 }, { id: 8 }] },
    ],
  };
  const p2sh = parseHandString('5m12p45s79s1234z8p9p6m');
  const ana2sh = analyzeHand14(p2sh.counts);
  const best2shSafe = evaluateTileSafetyAgainst(ana2sh.bestCandidate.discard, opp3Melds, emptyCounts(), {
    doraId: ana2sh.bestCandidate.discard,
    roundWind: 27,
  });
  const safe3m = evaluateHandSafety(
    [...new Set(p2sh.tiles.map((t) => t.id))],
    [opp3Melds],
    emptyCounts(),
    { doraId: ana2sh.bestCandidate.discard, roundWind: 27 }
  );
  const pf3m = evaluatePushFold(ana2sh, [opp3Melds], safe3m, { handCounts: p2sh.counts });
  assert.ok(best2shSafe.score < 40);
  assert.notEqual(pf3m.recommendedDiscard, ana2sh.bestCandidate.discard, '3副露相手に2シャンテンから危険牌ドラは切らない');
  assert.ok(safe3m.get(pf3m.recommendedDiscard).score >= 48, '安全寄りの牌を選ぶこと');
  assert.ok(pf3m.stance === 'MAWASHI' || pf3m.stance === 'BETAORI');

  // 同シャンテン候補に安全牌が一切ない2シャンテン（全牌が中張無筋）なら明確にBETAORI
  const p2shAllDanger = parseHandString('24568m24568p2458s'); // 2シャンテン・全牌2〜8無筋
  const ana2shAllDanger = analyzeHand14(p2shAllDanger.counts);
  const opp3AllDanger = { ...opp3Melds, discards: [30], genbutsuSet: new Set([30]) };
  const safe3AllDanger = evaluateHandSafety(
    [...new Set(p2shAllDanger.tiles.map((t) => t.id))],
    [opp3AllDanger],
    emptyCounts(),
    { doraId: ana2shAllDanger.bestCandidate.discard, roundWind: 27 }
  );
  const pf3AllDanger = evaluatePushFold(ana2shAllDanger, [opp3AllDanger], safe3AllDanger, { handCounts: p2shAllDanger.counts });
  assert.ok(ana2shAllDanger.bestCandidate.shanten >= 2);
  assert.equal(pf3AllDanger.stance, 'BETAORI', '3副露相手に2シャンテンで安全維持牌がなければ守備重視(BETAORI)');

  // 8. 新規用語辞典（共通安牌・トイツ落とし・親リーチ）と auditCoachReply Check #8（ベタオリ局面での無筋押し誤推奨検出）
  const g1 = answerLocalQuestion('共通安牌とは？', anaCommon, null, { handTiles: pCommon.tiles });
  const g2 = answerLocalQuestion('トイツ落としとは？', anaCommon, null, { handTiles: pCommon.tiles });
  const g3 = answerLocalQuestion('親リーチにはどう対応する？', anaCommon, null, { handTiles: pCommon.tiles });
  assert.ok(g1.includes('温存'), '共通安牌の解説を返すこと');
  assert.ok(g2.includes('2〜3巡しのぎ'), 'トイツ落としの解説を返すこと');
  assert.ok(g3.includes('1.5倍'), '親リーチ解説を返すこと');

  const badPushInBetaori = 'ここは5萬を押しましょう！5萬切りで攻めるのが有利です。';
  const auditPush = auditCoachReply(
    badPushInBetaori,
    anaOpenGukei,
    {
      handTiles: pOpenGukei.tiles,
      match4: {
        meldCounts: [1, 0, 0, 0],
        openMelds: openMeld,
        riichiFlags: [false, true, false, false],
        threats: [oppRiichiMid],
        safetyMap: safeOpenGukei,
        pushFold: pfOpenGukei,
      },
    },
    'ここは押すべき？オリるべき？'
  );
  assert.equal(auditPush.ok, false, 'ベタオリ推奨局面で危険無筋押しを勧める誤回答を自動検算で検出すること');
  assert.ok(auditPush.violations.some((v) => v.includes('ベタオリ推奨局面')));
});
