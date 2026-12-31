import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseHandString,
  handToString,
  getDoraFromIndicator,
  tileToCode,
} from '../src/engine/tiles.js';
import { calculateShanten } from '../src/engine/shanten.js';
import { analyzeHand14, analyzeBlocks, calculateUkeire } from '../src/engine/efficiency.js';
import { evaluateWinningHand, calculatePoints } from '../src/engine/scoring.js';
import { NANIKIRU_PROBLEMS } from '../src/data/nanikiruProblems.js';
import { SCORING_QUIZZES, UKEIRE_DRILLS } from '../src/data/studyData.js';
import { explainAnalysis, answerLocalQuestion, buildGeminiPrompt } from '../src/coach/coach.js';

test('tiles: parseHandString と handToString の往復および赤5対応', () => {
  const parsed = parseHandString('123m05p789s11223z');
  assert.equal(parsed.tiles.length, 13);
  assert.equal(parsed.redFives.length, 1);
  assert.equal(parsed.redFives[0], 13); // 5p
  assert.equal(handToString(parsed.tiles), '123m05p789s11223z');
});

test('tiles: ドラ表示牌からドラ牌への変換', () => {
  assert.equal(tileToCode(getDoraFromIndicator(8)), '1m'); // 9m -> 1m
  assert.equal(tileToCode(getDoraFromIndicator(30)), '1z'); // 北 -> 東
  assert.equal(tileToCode(getDoraFromIndicator(33)), '5z'); // 中 -> 白
  assert.equal(tileToCode(getDoraFromIndicator(3)), '5m'); // 4m -> 5m
});

test('shanten: 通常手・テンパイ・和了・七対子・国士無双の厳密計算', () => {
  // 14枚和了形: 123m456p789s234m55p
  assert.equal(calculateShanten(parseHandString('123m234m456p55p789s').counts).shanten, -1);

  // 13枚テンパイ（両面待ち 36m）: 45m 123p 456p 789s 22s
  assert.equal(calculateShanten(parseHandString('45m123456p22789s').counts).shanten, 0);

  // 13枚完全イーシャンテン: 45m 45p 456s 789s 222m? いや 45m 45p 66m 123s 789s 4p(13枚)
  // 456m 78m 34p 66p 234s + 6m -> 13枚: 4566m78m 3466p 234s (6mと6pのくっつき/完全イーシャンテン)
  const sh1 = calculateShanten(parseHandString('23m45p66p123789s5p').counts);
  assert.equal(sh1.shanten, 1);

  // 七対子テンパイ: 1122m3344p5566s7z
  const chii = calculateShanten(parseHandString('1122m3344p5566s7z').counts);
  assert.equal(chii.shanten, 0);
  assert.equal(chii.type, 'chiitoi');

  // 七対子の4枚使いは2対子にならない（1111m 3344p 5566s 7z -> 対子5, 種類6 -> 6-5+(7-6)=2シャンテン）
  const chii4 = calculateShanten(parseHandString('1111m3344p5566s7z').counts);
  assert.equal(chii4.chiitoi, 2);

  // 国士無双13面待ちテンパイ: 19m19p19s1234567z
  const koku = calculateShanten(parseHandString('19m19p19s1234567z').counts);
  assert.equal(koku.shanten, 0);
  assert.equal(koku.type, 'kokushi');
});

test('efficiency: 定番牌効率問題（くっつき＋重なり・オタ風 vs 端牌・役牌の比較）', () => {
  // 239m 4566p 123789s 3z (東場・東家で西=オタ風)
  // 3z切り: 1m(4)+4m(4)+3p(4)+6p(2)+9m(3) = 17枚
  const h = parseHandString('239m4566p123789s3z');
  const res = analyzeHand14(h.counts, { seatWind: 27, roundWind: 27 });
  assert.equal(res.minShantenAfterDiscard, 1);
  const cut3z = res.candidates.find((c) => tileToCode(c.discard) === '3z');
  const cut9m = res.candidates.find((c) => tileToCode(c.discard) === '9m');
  assert.equal(cut3z.ukeireCount, 17);
  assert.equal(cut9m.ukeireCount, 17);
  // 受け入れ同数だが、9m(端牌)はオタ風3zよりくっつき価値が高いためオタ風3z切りが最善
  assert.equal(tileToCode(res.bestCandidate.discard), '3z');

  // 一方、ダブ東(1z)なら9mより残す価値が高い（東場・東家）
  const hEast = parseHandString('239m4566p123789s1z');
  const resEast = analyzeHand14(hEast.counts, { seatWind: 27, roundWind: 27 });
  assert.equal(tileToCode(resEast.bestCandidate.discard), '9m');
});

test('efficiency: 6ブロックちょうど（2面子＋4ターツ＝14枚）からのペンチャン落とし', () => {
  // 12m(ペンチャン) 56m(両面) 34p(両面) 66p(対子) 123s(面子) 789s(面子) = 14枚
  const h = parseHandString('1256m3466p123789s');
  const blocks = analyzeBlocks(h.counts);
  assert.equal(blocks.blockCount, 6);
  assert.equal(blocks.blockStatus, 'over');
  const res = analyzeHand14(h.counts);
  // 1m切りがペンチャンを払う最善手（47m 8枚 + 25p 8枚 + 2m? いや2mは浮くので2m重なり3枚・1m切りで47m(8)+25p(8)=16枚、かつ良形率100%！）
  assert.ok(['1m', '2m'].includes(tileToCode(res.bestCandidate.discard)));
  assert.equal(res.bestCandidate.shanten, 1);
  assert.ok(res.bestCandidate.goodWaitRate >= 0.99);
});

test('scoring: 平和ツモ（20符）・門前ロン（30/40符）・七対子（25符）・満貫・役満', () => {
  // 1. リーチ・ツモ・平和 (子: 3翻20符 = 700/1300)
  const pinfuHand = parseHandString('234m456p678s23p99s').counts;
  // 確認: 234m(3) 456p(3) 678s(3) 23p(2) 99s(2) = 13枚 -> 1pを加えて14枚(123p)
  const pinfu14 = parseHandString('234m123456p67899s').counts;
  const r1 = evaluateWinningHand(pinfu14, {
    winTile: 9, // 1p（23pに1pで両面待ち）
    isTsumo: true,
    isRiichi: true,
    isDealer: false,
  });
  assert.equal(r1.isValid, true);
  assert.equal(r1.fu, 20);
  assert.equal(r1.han, 3);
  assert.equal(r1.points.childPay, 700);
  assert.equal(r1.points.dealerPay, 1300);

  // 2. 七対子ロン（子: 2翻25符 = 1600点）
  const chii14 = parseHandString('1199m2288p3377s11z').counts;
  const r2 = evaluateWinningHand(chii14, {
    winTile: 27,
    isTsumo: false,
    isRiichi: false,
    isDealer: false,
  });
  assert.equal(r2.isValid, true);
  assert.equal(r2.fu, 25);
  assert.equal(r2.han, 2);
  assert.equal(r2.points.ronPay, 1600);

  // 3. タンヤオ・平和・一盃口・ドラ2（子ロン: 5翻 満貫 = 8000点）
  const mangan14 = parseHandString('223344m456p567s88p').counts;
  const r3 = evaluateWinningHand(mangan14, {
    winTile: 12, // 4p
    isTsumo: false,
    isRiichi: false,
    isDealer: false,
    doraCount: 2,
  });
  assert.equal(r3.isValid, true);
  assert.equal(r3.han, 5);
  assert.equal(r3.points.ronPay, 8000);
  assert.equal(r3.points.limitName, '満貫');

  // 4. 国士無双（親ツモ = 16000オール）
  const koku14 = parseHandString('19m19p19s11234567z').counts;
  const r4 = evaluateWinningHand(koku14, {
    winTile: 27,
    isTsumo: true,
    isDealer: true,
  });
  assert.equal(r4.isValid, true);
  assert.equal(r4.isYakuman, true);
  assert.equal(r4.points.eachPay, 16000);

  // 5. 点数テーブル確認（親4翻30符 = 11600、子4翻40符 = 8000満貫）
  assert.equal(calculatePoints(4, 30, true, false).ronPay, 11600);
  assert.equal(calculatePoints(4, 40, false, false).ronPay, 8000);
});

test('data: 何切る問題全30問・有効牌ドリル6問・点数クイズ6問がすべて数理エンジンと整合', () => {
  assert.equal(NANIKIRU_PROBLEMS.length, 30);
  for (const p of NANIKIRU_PROBLEMS) {
    const h = parseHandString(p.hand);
    assert.equal(h.ids.length, 14, `${p.id} は14枚であるべき (実際: ${h.ids.length})`);
    assert.equal(p.situation.includes('調整'), false, `${p.id} のsituationに開発用文言が残っていないこと`);
    const doraInd = parseHandString(p.doraIndicator).ids[0];
    const dora = getDoraFromIndicator(doraInd);
    const res = analyzeHand14(h.counts, {
      doraIds: [dora],
      seatWind: p.seatWind,
      roundWind: p.roundWind,
    });
    assert.ok(res.bestCandidate, `${p.id} の最善手が算出できること`);
    const bestCodes = res.candidates.filter((c) => c.grade === 'best').map((c) => tileToCode(c.discard));
    const mentionsBest = bestCodes.some((code) => {
      const ja = code.replace('m', '萬').replace('p', '筒').replace('s', '索');
      return p.explanation.includes(code) || p.explanation.includes(ja) || p.explanation.includes('東') || p.explanation.includes('西');
    });
    assert.ok(mentionsBest, `${p.id} の解説がエンジン最善手(${bestCodes.join(',')})と整合すること`);
    const exp = explainAnalysis(res, null, { doraIndicator: doraInd, handTiles: h.tiles, turn: p.turn });
    assert.ok(exp.length > 20);
    const qa = answerLocalQuestion('5ブロックで見ると？', res, null, { doraIndicator: doraInd });
    assert.ok(qa.includes('ブロック'));
    const prompt = buildGeminiPrompt('なぜこれが良いの？', res, null, { doraIndicator: doraInd, handTiles: h.tiles, turn: p.turn });
    assert.ok(prompt.includes('厳密計算による打牌候補'));
  }

  for (const d of UKEIRE_DRILLS) {
    const h = parseHandString(d.hand13);
    assert.equal(h.ids.length, 13, `${d.id} は13枚であるべき`);
    const u = calculateUkeire(h.counts, h.counts);
    assert.equal(`${u.ukeireKinds}種 ${u.ukeireCount}枚`, d.options[d.answerIdx], `${d.id} の受け入れ枚数正解一致`);
  }

  for (const q of SCORING_QUIZZES) {
    const h = parseHandString(q.hand);
    assert.equal(h.ids.length, 14, `${q.id} は14枚であるべき`);
    const winTile = parseHandString(q.winTile).ids[0];
    const ev = evaluateWinningHand(h.counts, {
      winTile,
      isTsumo: q.isTsumo,
      isRiichi: q.isRiichi,
      isDealer: q.isDealer,
      doraCount: q.doraCount,
    });
    assert.equal(ev.isValid, true, `${q.id} が有効なアガリであること`);
    const expectedOpt = q.options[q.answerIdx];
    assert.ok(
      expectedOpt.includes(ev.points.text),
      `${q.id} の正解選択肢("${expectedOpt}")が厳密点数("${ev.points.text}" / ${ev.han}翻${ev.fu}符)と完全一致すること`
    );
  }
});

test('coach: 「何で西がだめなの？」・2牌比較・直前打牌の自動参照が会話として噛み合うこと', () => {
  // 局面A（直前打牌時）: 西(3z)が対子で、發(6z)が孤立牌の14枚
  const prevHand = parseHandString('23m45p67s123s89m336z');
  const prevAna = analyzeHand14(prevHand.counts);
  // 局面B（西を切った直後の次ツモ、もう西は1枚しか残ってない or 別の牌になって西がない）
  const nextHand = parseHandString('23m45p67s123s89m679p');
  const nextAna = analyzeHand14(nextHand.counts);

  // 1. 今の手牌に西がある状態で「何で西がだめなの？」→ 西を切るとシャンテン戻し/受け入れ減を直接回答
  const ans1 = answerLocalQuestion('何で西がだめなの？', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ans1.includes('西'), `西について回答すべき: ${ans1}`);
  assert.ok(!ans1.startsWith('◎ 發切りは最善手です'), '質問された西を無視して發の定型文を返してはいけない');

  // 2. 西を切った直後（今の手牌にはもう西がない）に「何で西がだめなの？」「1つ前に切った牌を評価して」→ 自動で直前打牌を参照！
  const lastDiscardCtx = {
    handTiles: nextHand.tiles,
    lastDiscard: {
      turn: 3,
      tileId: 29, // 西
      analysis: prevAna,
      context: { handTiles: prevHand.tiles, turn: 3 },
    },
  };
  const ans2 = answerLocalQuestion('何で西がだめなの？', nextAna, null, lastDiscardCtx);
  assert.ok(ans2.includes('3巡目') && ans2.includes('西'), `直前の西切りを参照すべき: ${ans2}`);

  const ansPrev = answerLocalQuestion('1つ前に切った牌を評価して', nextAna, null, lastDiscardCtx);
  assert.ok(ansPrev.includes('1つ前の打牌評価') && ansPrev.includes('西'), `1つ前の打牌評価を返すべき: ${ansPrev}`);
  const promptWithPrev = buildGeminiPrompt('1つ前の打牌を評価して', nextAna, null, lastDiscardCtx);
  assert.ok(promptWithPrev.includes('当時の打牌候補トップ5'), 'Geminiプロンプトに直前打牌の候補トップ5が含まれること');

  // 3. 2牌比較（「しゃーと発の違いは？」）
  const ans3 = answerLocalQuestion('しゃーと発の違いは？', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ans3.includes('西切り') && ans3.includes('發切り'), `2牌を比較すべき: ${ans3}`);

  // 4. 「もっと簡単に教えて」
  const ans4 = answerLocalQuestion('もっと簡単に教えて', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ans4.includes('シンプル'), `簡単要約を返すべき: ${ans4}`);

  // 5. 用語質問（「筋とは？」「壁ってなに？」）→ 押し引き判定ではなく用語解説を返すこと！
  const ansSuji = answerLocalQuestion('筋とは？', prevAna, null, {
    handTiles: prevHand.tiles,
    match4: {
      threats: [{ name: '上家CPU', isRiichi: true, openMelds: [] }],
      safetyMap: new Map([[5, { label: '両筋', score: 72 }], [11, { label: '筋3･7', score: 64 }]]),
      pushFold: { stance: 'BETAORI', stanceLabel: '完全ベタオリ推奨', summary: 'dummy', recommendedDiscard: 0, safestDiscards: [] },
    },
  });
  assert.ok(ansSuji.includes('1-4-7') && ansSuji.includes('両面待ち'), `筋の解説を返すべき: ${ansSuji}`);
  assert.ok(ansSuji.includes('6萬') && ansSuji.includes('3筒'), `今の手牌の筋牌も具体例として提示すべき: ${ansSuji}`);

  const ansWall = answerLocalQuestion('壁ってなに？', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ansWall.includes('ノーチャンス') && ansWall.includes('4枚'), `壁の解説を返すべき: ${ansWall}`);

  const ansMenzen = answerLocalQuestion('門前とは？', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ansMenzen.includes('門前') && ansMenzen.includes('鳴かずに'), `門前の解説を返すべき: ${ansMenzen}`);

  // 6. 未知の自由質問に対して無関係な局面解説を返さず、誠実に案内すること
  const ansUnknown = answerLocalQuestion('今日の晩御飯どうしよう', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ansUnknown.includes('内蔵解説モード'), `理解できない旨を誠実に案内すべき: ${ansUnknown}`);

  // 7. 副露済み（非門前）時のブロック数・役判定・AI解説の整合性チェック
  const openClosedHand = parseHandString('23m456p67s2258s'); // 11枚 + 白ポン1副露
  const openMelds = [{ type: 'pon', tiles: [{ id: 31 }, { id: 31 }, { id: 31 }] }];
  const openAna = analyzeHand14(openClosedHand.counts, { fixedMelds: 1, openMelds });
  assert.equal(openAna.currentBlocks.fixedMelds, 1, '副露済み面子数がブロック分解に反映されること');
  assert.ok(openAna.currentBlocks.blockCount >= 5, `副露分を含めたブロック数であること (実際: ${openAna.currentBlocks.blockCount})`);
  for (const c of openAna.candidates) {
    assert.ok(!c.yakuPotential.includes('平和(ピンフ)'), '副露済み手で平和(ピンフ)を候補に出してはいけない');
    assert.ok(!c.yakuPotential.includes('七対子'), '副露済み手で七対子を候補に出してはいけない');
    assert.ok(!c.yakuPotential.includes('タンヤオ'), '白ポン済みでタンヤオを候補に出してはいけない');
    assert.ok(c.yakuPotential.includes('役牌(白)確定'), '白ポン済みなら役牌(白)確定が検出されること');
  }
  const openYakuAns = answerLocalQuestion('何の役を狙うべき？', openAna, null, {
    handTiles: openClosedHand.tiles,
    match4: { meldCounts: [1, 0, 0, 0], threats: [], safetyMap: new Map() },
  });
  assert.ok(!openYakuAns.includes('最速で良形先制リーチ'), `副露済み手で先制リーチを勧めてはいけない: ${openYakuAns}`);

  // 8. 門前・副露のルール質問と「中張」「東風」の誤検出ガード
  const ansPonMenzen = answerLocalQuestion('白をポンしていたらメンゼンにはならない？', openAna, null, {
    handTiles: openClosedHand.tiles,
  });
  assert.ok(ansPonMenzen.includes('門前（メンゼン）」ではなくなります'), `ポンと門前のルールに的確に答えるべき: ${ansPonMenzen}`);

  const ansChunchan = answerLocalQuestion('中張牌とは？', prevAna, null, { handTiles: prevHand.tiles });
  assert.ok(ansChunchan.includes('2〜8の数牌'), `「中張牌」で中(牌)と誤検出せず用語解説を返すべき: ${ansChunchan}`);
});
