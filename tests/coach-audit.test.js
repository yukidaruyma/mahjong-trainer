import test from 'node:test';
import assert from 'node:assert/strict';

import {
  emptyCounts,
  getDoraFromIndicator,
  parseHandString,
} from '../src/engine/tiles.js';
import { analyzeHand14 } from '../src/engine/efficiency.js';
import {
  evaluateHandSafety,
  evaluatePushFold,
  evaluateRiichiDecision,
} from '../src/engine/defense.js';
import { Match4Engine } from '../src/engine/match4.js';
import {
  answerLocalQuestion,
  buildSituationContextText,
  explainAnalysis,
  generateOnePointAdvice,
  generateRoundSummaryAdvice,
} from '../src/coach/coach.js';
import { NANIKIRU_PROBLEMS } from '../src/data/nanikiruProblems.js';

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
