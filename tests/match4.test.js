import test from 'node:test';
import assert from 'node:assert/strict';

import { emptyCounts, parseHandString, tileToCode } from '../src/engine/tiles.js';
import { evaluateWinningHand } from '../src/engine/scoring.js';
import {
  evaluateHandSafety,
  evaluatePushFold,
  evaluateTileSafetyAgainst,
} from '../src/engine/defense.js';
import { analyzeHand14 } from '../src/engine/efficiency.js';
import { Match4Engine } from '../src/engine/match4.js';

test('scoring(副露対応): 白ポン＋混一色（食い下がり2翻）＋一気通貫（食い下がり1翻）の符・点数計算', () => {
  // 副露: 白ポン [31,31,31]
  // 門前11枚: 123m 456m 789m 22m (白1 + 混一色2 + 一気通貫1 = 4翻)
  const closed = parseHandString('123456789m22m').counts;
  const ev = evaluateWinningHand(closed, {
    openMelds: [{ type: 'koutsu', tiles: [31, 31, 31] }],
    winTile: 0, // 1m (23mの14m両面待ち)
    isTsumo: false,
    isDealer: false,
    seatWind: 28,
    roundWind: 27,
  });
  assert.equal(ev.isValid, true);
  assert.equal(ev.han, 4); // 白(1) + 混一色食い下がり(2) + 一気通貫食い下がり(1)
  assert.equal(ev.fu, 30); // 副底20 + 么九明刻4 = 24 -> 30符
  assert.equal(ev.points.ronPay, 7700);
});

test('scoring(副露対応): 喰いタン（断么九）チー・ポンありアガリ', () => {
  // 副露: 345p チー
  // 門前11枚: 234m 567m 456s 88s (タンヤオ1翻＋ドラ1 = 2翻)
  const closed = parseHandString('234567m45688s').counts;
  const ev = evaluateWinningHand(closed, {
    openMelds: [{ type: 'shuntsu', tiles: [11, 12, 13] }],
    winTile: 1, // 2m
    isTsumo: false,
    isDealer: false,
    doraCount: 1,
  });
  assert.equal(ev.isValid, true);
  assert.equal(ev.han, 2);
  assert.equal(ev.fu, 30); // 喰い平和形20符 -> 30符切り上げ
  assert.equal(ev.points.ronPay, 2000);
});

test('defense: 現物・字牌・壁(ノーチャンス)・筋・無筋の安全度ヒエラルキー', () => {
  const opp = {
    name: '下家CPU',
    isRiichi: true,
    isDealer: false,
    seatWind: 28,
    genbutsuSet: new Set([3]), // 4mが河にある
  };
  const vis = emptyCounts();
  vis[31] = 4; // 白が4枚見え
  vis[32] = 3; // 發が3枚見え
  vis[11] = 4; // 3pが4枚見え（→1p・2pがノーチャンス壁！）

  const sGenbutsu = evaluateTileSafetyAgainst(3, opp, vis); // 4m (現物)
  const sWhite4 = evaluateTileSafetyAgainst(31, opp, vis); // 白 (4枚見え)
  const sGreen3 = evaluateTileSafetyAgainst(32, opp, vis); // 發 (3枚見え)
  const sWall1p = evaluateTileSafetyAgainst(9, opp, vis); // 1p (3p4枚見えノーチャンス)
  const sSuji1m = evaluateTileSafetyAgainst(0, opp, vis); // 1m (4mの筋)
  const sDanger5s = evaluateTileSafetyAgainst(22, opp, vis); // 5s (完全無筋中張牌)

  assert.equal(sGenbutsu.score, 100);
  assert.equal(sGenbutsu.label, '現物');
  assert.ok(sWhite4.score > sGreen3.score);
  assert.ok(sWall1p.score >= 82);
  assert.ok(sSuji1m.score >= 78);
  assert.ok(sDanger5s.score <= 20);
  assert.ok(sGenbutsu.score > sWhite4.score && sWhite4.score > sWall1p.score && sSuji1m.score > sDanger5s.score);
});

test('defense: 押し引き判定（2シャンテン対リーチはベタオリ／良形テンパイ対リーチは押し）', () => {
  const opp = {
    name: '対面CPU',
    isRiichi: true,
    isDealer: false,
    seatWind: 29,
    genbutsuSet: new Set([27]), // 東が現物
  };
  const vis = emptyCounts();

  // ケース1: 2シャンテンのバラバラ手（東が現物あり）→ BETAORI推奨＋東切り推奨
  const badHand = parseHandString('138m259p147s12357z');
  const badAna = analyzeHand14(badHand.counts);
  const badSafety = evaluateHandSafety([...new Set(badHand.ids)], [opp], vis);
  const pfFold = evaluatePushFold(badAna, [opp], badSafety, { doraCount: 0, turn: 9 });
  assert.equal(pfFold.stance, 'BETAORI');
  assert.equal(tileToCode(pfFold.recommendedDiscard), '1z');

  // ケース2: 良形テンパイ（45m・123p・456p・789s・22s + 5s切り）→ PUSH推奨
  const goodHand = parseHandString('45m123456p225789s');
  const goodAna = analyzeHand14(goodHand.counts);
  const goodSafety = evaluateHandSafety([...new Set(goodHand.ids)], [opp], vis);
  const pfPush = evaluatePushFold(goodAna, [opp], goodSafety, { doraCount: 1, turn: 9 });
  assert.equal(pfPush.stance, 'PUSH');
});

test('Match4Engine: 東風戦フル試合の自動完走＆点棒合計保存の厳密検証', () => {
  // 再現可能な疑似乱数
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const game = new Match4Engine({ rng, totalRounds: 4 });
  let steps = 0;

  while (game.phase !== 'match_over' && steps < 4000) {
    steps++;
    if (game.phase === 'cpu_thinking') {
      game.stepCpu();
    } else if (game.phase === 'player_turn') {
      if (game.playerCanTsumo) {
        game.playerDeclareTsumo();
      } else {
        const p = game.players[0];
        if (p.isRiichi) {
          const idx = p.hand.findIndex((t) => t.uid === p.lastDrawnUid);
          game.playerDiscard(idx >= 0 ? idx : p.hand.length - 1);
        } else {
          // リーチ可能ならリーチ、そうでなければ推奨牌を切る
          if (game.playerRiichiAdvice && game.playerRiichiAdvice.recommend === 'RIICHI') {
            game.playerArmRiichi();
            const bestId = game.playerAnalysis.bestCandidate.discard;
            const idx = p.hand.findIndex((t) => t.id === bestId);
            game.playerDiscard(idx >= 0 ? idx : p.hand.length - 1);
          } else {
            const recId = game.playerPushFold.recommendedDiscard;
            const idx = p.hand.findIndex((t) => t.id === recId);
            game.playerDiscard(idx >= 0 ? idx : 0);
          }
        }
      }
    } else if (game.phase === 'call_prompt') {
      if (game.pendingClaim.canRon) {
        game.playerRespondClaim('ron');
      } else if (game.pendingClaim.ponOption && game.pendingClaim.callAdvice.recommend === 'CALL') {
        game.playerRespondClaim('pon');
      } else {
        game.playerRespondClaim('pass');
      }
    } else if (game.phase === 'round_over') {
      // 局終了時の点棒合計は常に 100,000 - 供託*1000 と一致すること！
      const sum = game.scores.reduce((a, b) => a + b, 0) + game.riichiSticks * 1000;
      assert.equal(sum, 100000, `点棒合計が100,000点で保存されること (実際: ${sum})`);
      game.advanceNextRound();
    }
  }

  assert.equal(game.phase, 'match_over', '東風戦がデッドロックなく完走すること');
  assert.ok(game.matchStats.roundsPlayed >= 4, '最低4局消化されていること');
  const finalSum = game.scores.reduce((a, b) => a + b, 0) + game.riichiSticks * 1000;
  assert.equal(finalSum, 100000);
});
