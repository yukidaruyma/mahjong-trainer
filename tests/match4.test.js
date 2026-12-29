import test from 'node:test';
import assert from 'node:assert/strict';

import { emptyCounts, parseHandString, tileToCode } from '../src/engine/tiles.js';
import { evaluateWinningHand } from '../src/engine/scoring.js';
import {
  evaluateCallDecision,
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

test('Match4Engine(エッジケース): 鳴き直後の食い替え禁止・見逃しフリテン・ロン14枚完全表示', () => {
  const game = new Match4Engine({ totalRounds: 4 });

  // 1. チー直後の筋食い替え禁止検証 (45mで上家から3mをチー → 3mと6mが禁止になる)
  const p0 = game.players[0];
  p0.hand = parseHandString('3456m123p456p789s').tiles.map((t, i) => ({ ...t, uid: 500 + i }));
  p0.openMelds = [];
  p0.isRiichi = false;
  const calledTile = { id: 2, isRed: false, uid: 999 }; // 3m
  const chiOpt = {
    type: 'chi',
    targetTileId: 2,
    fromSeat: 3,
    consumeIds: [3, 4], // 4m, 5m
    meldTiles: [2, 3, 4],
  };
  game.players[3].discards.push({ tile: calledTile, isRiichiTile: false, isTsumogiri: false });
  game.executeCall(0, chiOpt, calledTile, 3);
  assert.equal(game.phase, 'player_turn');
  assert.ok(p0.forbiddenDiscardIds.has(2), '鳴いた3mは食い替え禁止');
  assert.ok(p0.forbiddenDiscardIds.has(5), '筋の6mも食い替え禁止');
  const idx3m = p0.hand.findIndex((t) => t.id === 2);
  const idx6m = p0.hand.findIndex((t) => t.id === 5);
  assert.equal(game.playerDiscard(idx3m), false, '3mの食い替え打牌は拒否されること');
  assert.equal(game.playerDiscard(idx6m), false, '6mの筋食い替え打牌も拒否されること');

  // 2. 見逃しフリテン＆ロン14枚表示検証
  const game2 = new Match4Engine({ totalRounds: 4 });
  const gp0 = game2.players[0];
  // 234m 456p 678s 45s 88p (タンヤオ・平和テンパイ: 36s待ち)
  gp0.hand = parseHandString('234m45688p45678s').tiles.map((t, i) => ({ ...t, uid: 700 + i }));
  gp0.openMelds = [];
  gp0.discards = [];
  gp0.isRiichi = false;
  const ronTile = { id: 20, isRed: false, uid: 998 }; // 3s
  game2.players[1].hand.push(ronTile);
  game2.executeDiscard(1, game2.players[1].hand.length - 1, true); // 下家リーチ宣言牌が3sでロン可能！
  assert.equal(game2.phase, 'call_prompt');
  assert.equal(game2.pendingClaim.canRon, true);
  // ロンを実行 → 下家のリーチ宣言1000点は取り消され、winnerHandは14枚（ロン牌含む）になる！
  game2.playerRespondClaim('ron');
  assert.equal(game2.phase, 'round_over');
  assert.equal(game2.roundResult.winnerHand.length, 14, 'ロン和了時の手牌はロン牌を含めて14枚であること');
  assert.equal(game2.riichiSticks, 0);
  const sumAfterRon = game2.scores.reduce((a, b) => a + b, 0);
  assert.equal(sumAfterRon, 100000, 'リーチ宣言牌ロン後も点棒合計は100,000点で完全保存されること');

  // 3. すでに白をポン済み（非門前）の状態で急所6索を5-7でチーできる場合：門前リーチと言わずCALL推奨になること！
  const handOpen = parseHandString('12m3344p57s17z').counts; // 10枚＋白ポン1副露
  const openMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  const chi6s = {
    type: 'chi',
    targetTileId: 23, // 6s
    consumeIds: [22, 24], // 5s, 7s
    meldTiles: [22, 23, 24],
  };
  const advice = evaluateCallDecision(handOpen, openMelds, chi6s, { doraId: 27, seatWind: 30, roundWind: 27, turn: 4 });
  assert.equal(advice.recommend, 'CALL', '白ポン済みでシャンテン数が進む6索チーはCALL推奨であるべき');
  assert.ok(!advice.reason.includes('門前リーチ'), 'すでに副露済みの局面で「門前リーチ」と解説してはいけない');

  // 4. 非門前での対仕掛け押し引き判定は「先制リーチ」と言わないこと
  const oppOpen = { name: '下家CPU', isRiichi: false, isDealer: false, openMelds: [{}, {}], genbutsuSet: new Set() };
  const openAna = analyzeHand14(parseHandString('23m456p67s2258s').counts, { fixedMelds: 1, openMelds });
  const pfOpen = evaluatePushFold(openAna, [oppOpen], new Map([[21, { score: 60, label: '筋' }]]), {
    isMenzen: false,
  });
  assert.ok(!pfOpen.summary.includes('先制リーチ'), `非門前時に「先制リーチ」と言ってはいけない: ${pfOpen.summary}`);

  // 5. 14枚（ツモ番）状態での isSeatFuriten 判定が正しく動作すること
  const game3 = new Match4Engine({ totalRounds: 4 });
  const p3 = game3.players[0];
  // 13枚テンパイ（45m待ち36m）＋無関係なツモ牌(1z)＝14枚、かつ自分の河に3mあり → フリテン判定true！
  const base13 = parseHandString('45m123456p22789s').tiles.map((t, i) => ({ ...t, uid: 100 + i }));
  const drawn = { id: 27, isRed: false, uid: 999 };
  p3.hand = [...base13, drawn];
  p3.lastDrawnUid = drawn.uid;
  p3.openMelds = [];
  p3.tempFuriten = false;
  p3.riichiFuriten = false;
  p3.discards = [{ tile: { id: 2, isRed: false, uid: 50 }, isRiichiTile: false, isTsumogiri: false }]; // 3m捨て済み
  assert.equal(game3.isSeatFuriten(0), true, '14枚ツモ番状態でも河の待ち牌フリテンを正確に検出すること');

  // 6. seat 0 がロンをスルーしても後続CPU（seat 1）のロンが成立すること
  const game4 = new Match4Engine({ totalRounds: 4 });
  // 上家(seat 3)が3s(id=20)を切る → あなた(seat 0)も下家(seat 1)も3sでロン可能
  const tenpaiTiles = () => parseHandString('234m45688p45678s').tiles.map((t, i) => ({ ...t, uid: Math.random() * 100000 + i }));
  game4.players[0].hand = tenpaiTiles();
  game4.players[0].openMelds = [];
  game4.players[0].discards = [];
  game4.players[0].tempFuriten = false;
  game4.players[0].riichiFuriten = false;
  game4.players[1].hand = tenpaiTiles();
  game4.players[1].openMelds = [];
  game4.players[1].discards = [];
  game4.players[1].tempFuriten = false;
  game4.players[1].riichiFuriten = false;
  const tile3s = { id: 20, isRed: false, uid: 88888 };
  game4.players[3].hand.push(tile3s);
  game4.executeDiscard(3, game4.players[3].hand.length - 1, false);
  assert.equal(game4.phase, 'call_prompt');
  assert.equal(game4.pendingClaim.canRon, true);
  // seat 0 が見逃し（pass）→ 後続の seat 1 がロン和了すること！
  game4.playerRespondClaim('pass');
  assert.equal(game4.phase, 'round_over', 'seat 0 がロンを見逃したら後続CPUのロンで終局すること');
  assert.equal(game4.roundResult.winnerSeat, 1);
  assert.equal(game4.roundResult.loserSeat, 3);
  assert.equal(game4.players[0].tempFuriten, true, '見逃した seat 0 は同巡フリテンになること');

  // 7. 鳴くと残り手牌すべてが食い替え禁止になる手詰まりチー（例: 3副露済みで手牌6789pから9pをチー）は選択肢に出ないこと
  const game5 = new Match4Engine({ totalRounds: 4 });
  const p5 = game5.players[0];
  p5.hand = parseHandString('6789p').tiles.map((t, i) => ({ ...t, uid: 200 + i }));
  p5.openMelds = [
    { type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] },
    { type: 'chi', tiles: [{ id: 2 }, { id: 3 }, { id: 4 }] },
    { type: 'pon', tiles: [{ id: 24 }, { id: 24 }, { id: 24 }] },
  ];
  p5.isRiichi = false;
  const chiOptsDeadlock = game5.getChiOptions(0, { id: 17, isRed: false, uid: 999 }); // 9p
  assert.equal(chiOptsDeadlock.length, 0, '鳴くと全牌が食い替え禁止で手詰まりになるチーは提示されないこと');
});

test('Match4Engine(ストレステスト): 20試合連続オートプレイで例外ゼロ・デッドロックゼロ・点棒完全保存・食い替え推奨ゼロ', () => {
  for (let matchIdx = 0; matchIdx < 20; matchIdx++) {
    let seed = 1000 + matchIdx * 7919;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const game = new Match4Engine({ rng, totalRounds: 4 });
    let steps = 0;

    while (game.phase !== 'match_over' && steps < 5000) {
      steps++;
      if (game.phase === 'cpu_thinking') {
        game.stepCpu();
      } else if (game.phase === 'player_turn') {
        const p = game.players[0];
        assert.equal(p.hand.length + p.openMelds.length * 3, 14, `手牌+副露は常に14枚 (match=${matchIdx})`);
        if (p.justCalled && p.forbiddenDiscardIds.size > 0 && game.playerPushFold) {
          const allForbidden = p.hand.every((t) => p.forbiddenDiscardIds.has(t.id));
          if (!allForbidden) {
            assert.equal(
              p.forbiddenDiscardIds.has(game.playerPushFold.recommendedDiscard),
              false,
              '推奨打牌が食い替え禁止牌になってはいけない'
            );
          }
        }
        if (game.playerCanTsumo) {
          game.playerDeclareTsumo();
        } else if (p.isRiichi) {
          const idx = p.hand.findIndex((t) => t.uid === p.lastDrawnUid);
          assert.equal(game.playerDiscard(idx >= 0 ? idx : p.hand.length - 1), true);
        } else if (game.playerRiichiAdvice && game.playerRiichiAdvice.recommend === 'RIICHI') {
          game.playerArmRiichi();
          const bestId = game.playerAnalysis.bestCandidate.discard;
          const idx = p.hand.findIndex((t) => t.id === bestId);
          assert.equal(game.playerDiscard(idx >= 0 ? idx : p.hand.length - 1), true);
        } else {
          const recId = game.playerPushFold.recommendedDiscard;
          const idx = p.hand.findIndex((t) => t.id === recId);
          assert.equal(game.playerDiscard(idx >= 0 ? idx : 0), true);
        }
      } else if (game.phase === 'call_prompt') {
        if (game.pendingClaim.canRon) {
          game.playerRespondClaim('ron');
        } else if (game.pendingClaim.ponOption && game.pendingClaim.callAdvice.recommend === 'CALL') {
          game.playerRespondClaim('pon');
        } else if (game.pendingClaim.chiOptions.length > 0 && game.pendingClaim.callAdvice.recommend === 'CALL') {
          game.playerRespondClaim('chi', 0);
        } else {
          game.playerRespondClaim('pass');
        }
      } else if (game.phase === 'round_over') {
        const sum = game.scores.reduce((a, b) => a + b, 0) + game.riichiSticks * 1000;
        assert.equal(sum, 100000, `点棒合計保存 (match=${matchIdx}, sum=${sum})`);
        game.advanceNextRound();
      }
    }
    assert.equal(game.phase, 'match_over', `match ${matchIdx} が完走すること`);
    const finalSum = game.scores.reduce((a, b) => a + b, 0) + game.riichiSticks * 1000;
    assert.equal(finalSum, 100000, `match ${matchIdx} 終局時の点棒合計保存`);
  }
});
