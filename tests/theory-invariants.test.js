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
import { evaluateTileSafetyAgainst } from '../src/engine/defense.js';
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
