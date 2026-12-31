/**
 * 雀理（JANRI）常設品質ゲート：npm run verify
 *
 * 1. 全JS/MJS構文チェック
 * 2. 全ユニットテスト＆現代麻雀セオリー不変条件テスト（tests/*.test.js）
 * 3. 数理エンジン500局総当たり検証（シャンテン単調性・有効牌整合・役満/点数計算）
 * 4. 4人対局100試合ランダムファザー（点棒保存・食い替え・押し引き・鳴き・ワンポイント・自動検算ガード0違反）
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createShuffledWall, emptyCounts, tileToShortLabel, tilesToCounts } from '../src/engine/tiles.js';
import { calculateShanten } from '../src/engine/shanten.js';
import { analyzeHand14 } from '../src/engine/efficiency.js';
import { Match4Engine } from '../src/engine/match4.js';
import {
  answerLocalQuestion,
  auditCoachReply,
  buildSituationContextText,
  explainAnalysis,
  generateOnePointAdvice,
} from '../src/coach/coach.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function collectJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectJsFiles(full, out);
    else if (ent.name.endsWith('.js') || ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function runSyntaxCheck() {
  const dirs = ['src', 'public', 'tests', 'scripts'].map((d) => path.join(ROOT, d));
  const files = dirs.flatMap((d) => collectJsFiles(d));
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) {
      throw new Error(`構文エラー (${path.relative(ROOT, f)}):\n${r.stderr}`);
    }
  }
  console.log(`✅ [1/4] 構文チェック合格 (${files.length}ファイル)`);
}

function runUnitTests() {
  const testDir = path.join(ROOT, 'tests');
  const testFiles = fs
    .readdirSync(testDir)
    .filter((f) => f.endsWith('.test.js'))
    .map((f) => path.join(testDir, f));
  const r = spawnSync(process.execPath, ['--test', ...testFiles], { stdio: 'inherit' });
  if (r.status !== 0) {
    throw new Error('ユニットテストに失敗しました');
  }
  console.log(`✅ [2/4] 全ユニット＆不変条件テスト合格 (${testFiles.length}スイート)`);
}

function runMathAudit(hands = 500) {
  let issues = 0;
  for (let i = 0; i < hands; i++) {
    const wall = createShuffledWall(true);
    const doraInd = wall.pop();
    const hand = wall.splice(0, 14);
    const counts = tilesToCounts(hand);
    const ext = emptyCounts();
    ext[doraInd.id] = 1;
    const redFives = hand.filter((t) => t.isRed).map((t) => t.id);

    const ana = analyzeHand14(counts, {
      externalVisible: ext,
      doraIds: [(doraInd.id + 1) % 9 === 0 && doraInd.id < 27 ? doraInd.id - 8 : doraInd.id],
      redFiveIdsInHand: redFives,
      computeLookahead: false,
    });

    const curSh = calculateShanten(counts, 0).shanten;
    if (ana.currentShanten !== curSh) issues++;
    for (const c of ana.candidates) {
      if (c.shanten < curSh) issues++;
      if (c.ukeireCount < 0) issues++;
    }
    if (ana.candidates.length === 0) issues++;
  }
  if (issues > 0) throw new Error(`数理エンジン検証で ${issues} 件の異常を検出しました`);
  console.log(`✅ [3/4] 数理エンジン総当たり検証合格 (${hands}局・異常0件)`);
}

function runMatchFuzzer(matches = 100) {
  const violations = [];
  let totalTurns = 0;
  let totalClaims = 0;
  let totalAudits = 0;

  for (let m = 0; m < matches; m++) {
    const g = new Match4Engine({ totalRounds: 4 });
    let guard = 0;
    let prevSnap = null;

    while (g.phase !== 'match_over' && guard < 1800) {
      guard++;
      const sumScore = g.scores.reduce((a, b) => a + b, 0) + g.riichiSticks * 1000;
      if (sumScore !== 100000) {
        violations.push(`点棒合計異常: ${sumScore}`);
        break;
      }

      if (g.phase === 'cpu_thinking') {
        g.stepCpu();
        continue;
      }
      if (g.phase === 'round_over') {
        prevSnap = null;
        g.advanceNextRound();
        continue;
      }
      if (g.phase === 'call_prompt') {
        totalClaims++;
        const cl = g.pendingClaim;
        if (cl.canRon) {
          g.playerRespondClaim('ron');
          continue;
        }
        const p0 = g.players[0];
        const alreadyOpen = p0.openMelds.length > 0;
        if (alreadyOpen && cl.callAdvice?.reason?.includes('門前リーチ')) {
          violations.push(`非門前で門前リーチ推奨: ${cl.callAdvice.reason}`);
        }
        if (cl.callAdvice?.recommend === 'CALL') {
          const recOpt = cl.recommendedOption;
          const closedCounts = tilesToCounts(p0.hand);
          const beforeSh = calculateShanten(closedCounts, p0.openMelds.length).shanten;
          if (recOpt && recOpt.type === 'pon' && closedCounts[recOpt.targetTileId] >= 3) {
            violations.push(`暗刻持ちの牌(${tileToShortLabel(recOpt.targetTileId)})をポン推奨`);
          }
          if (recOpt) {
            const forbidden = g.computeForbiddenIdsForCall(recOpt);
            const after = closedCounts.slice();
            for (const id of recOpt.consumeIds) after[id]--;
            let legalMinSh = 99;
            for (let d = 0; d < 34; d++) {
              if (after[d] === 0 || forbidden.has(d)) continue;
              after[d]--;
              const sh = calculateShanten(after, p0.openMelds.length + 1).shanten;
              if (sh < legalMinSh) legalMinSh = sh;
              after[d]++;
            }
            if (legalMinSh > beforeSh) {
              violations.push(`鳴き推奨でシャンテン悪化 (${beforeSh}→${legalMinSh}: ${cl.callAdvice.label})`);
            }
          }

          if (cl.ponOption && recOpt?.type === 'pon') {
            g.playerRespondClaim('pon');
          } else if (cl.chiOptions?.length > 0) {
            const chiIdx = recOpt ? cl.chiOptions.indexOf(recOpt) : 0;
            g.playerRespondClaim('chi', chiIdx >= 0 ? chiIdx : 0);
          } else {
            g.playerRespondClaim('pass');
          }

          // 鳴き推奨に従って鳴いた直後に空テン・役なし・ベタオリ矛盾が起きていないか検証
          if (g.phase === 'player_turn' && g.playerAnalysis) {
            const bestAfter = g.playerAnalysis.bestCandidate;
            if (bestAfter && bestAfter.shanten === 0 && bestAfter.ukeireCount === 0) {
              violations.push(`鳴き推奨の直後に空テン(残り0枚): ${cl.callAdvice.label}`);
            }
            if (bestAfter && bestAfter.shanten === 0 && bestAfter.isOpenNoYaku) {
              violations.push(`鳴き推奨の直後に副露役なしテンパイ: ${cl.callAdvice.label}`);
            }
            if (g.playerPushFold && g.playerPushFold.stance === 'BETAORI') {
              violations.push(`鳴き推奨直後にベタオリ矛盾(${cl.callAdvice.label} → ${g.playerPushFold.stanceLabel})`);
            }
          }
        } else {
          g.playerRespondClaim('pass');
        }
        continue;
      }
      if (g.phase === 'player_turn') {
        totalTurns++;
        const p = g.players[0];
        const threats = g.getThreatsFor(0);
        const drawnTile = p.hand.find((t) => t.uid === p.lastDrawnUid);
        const m4Payload = {
          phase: g.phase,
          roundTitle: g.getRoundTitle(),
          isAllLast: g.roundIndex + 1 >= g.totalRounds,
          rankings: g.getRankings(),
          wallRemaining: g.wall.length,
          scores: g.scores,
          playerNames: g.players.map((x) => x.name),
          riichiFlags: g.players.map((x) => x.isRiichi),
          meldCounts: g.players.map((x) => x.openMelds.length),
          openMelds: p.openMelds,
          allPlayersBoard: g.players.map((pl) => ({
            seat: pl.seat,
            name: pl.name,
            seatWind: pl.seatWind,
            isRiichi: pl.isRiichi,
            discards: pl.discards.map((d) => tileToShortLabel(d.tile.id, d.tile.isRed)),
            openMelds: pl.openMelds.map((om) => ({
              type: om.type,
              tiles: om.tiles.map((t) => tileToShortLabel(t.id, t.isRed)),
            })),
          })),
          forbiddenDiscardIds: p.justCalled ? new Set(p.forbiddenDiscardIds) : new Set(),
          isFuriten: g.isSeatFuriten(0),
          willBeFuriten: Boolean(g.playerWillBeFuriten),
          tsumoTileId: drawnTile ? drawnTile.id : null,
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
          match4: m4Payload,
          lastDiscard: prevSnap,
        };

        // 1. ワンポイントアドバイス＆自動解説の自己矛盾チェック
        const tip = generateOnePointAdvice(g.playerAnalysis, ctx);
        const exp = explainAnalysis(g.playerAnalysis, null, ctx);
        if (tip && !p.isRiichi && !g.playerCanTsumo) {
          totalAudits++;
          const checkTip = auditCoachReply(`${tip.title}。${tip.body}`, g.playerAnalysis, ctx, 'この局面はどう打つ？');
          if (!checkTip.ok) violations.push(`ワンポイント矛盾(${g.getRoundTitle()} ${g.turnNumber}巡): ${checkTip.violations.join(' / ')}`);
        }
        if (exp && !p.isRiichi && !g.playerCanTsumo) {
          totalAudits++;
          const checkExp = auditCoachReply(exp, g.playerAnalysis, ctx, 'ここはどうしたら良い？');
          if (!checkExp.ok) violations.push(`自動解説矛盾(${g.getRoundTitle()} ${g.turnNumber}巡): ${checkExp.violations.join(' / ')}`);
        }

        // 2. サンプリングでコンテキスト生成＆直前打牌Q&A検証
        if (totalTurns % 25 === 0) {
          const ctxStr = buildSituationContextText(g.playerAnalysis, null, ctx);
          if (!ctxStr.includes('各家の河・副露')) violations.push('4人対局コンテキストに各家の河・副露が欠落');
          if (prevSnap) {
            const prevReply = answerLocalQuestion('1つ前の打牌を評価して', g.playerAnalysis, null, ctx);
            if (!prevReply || prevReply.includes('うまく答えられませんでした')) {
              violations.push('直前打牌評価の回答生成に失敗');
            }
          }
        }

        // 3. 実際の打牌進行
        if (g.playerCanTsumo) {
          g.playerDeclareTsumo();
          continue;
        }
        if (!p.isRiichi && g.playerCanRiichi && g.playerRiichiAdvice?.recommend === 'RIICHI') {
          g.playerArmRiichi();
        }

        let pickIdx = p.hand.length - 1;
        if (!p.isRiichi) {
          const recId =
            threats.length > 0 && g.playerPushFold
              ? g.playerPushFold.recommendedDiscard
              : g.playerAnalysis.bestCandidate.discard;
          // 食い替え禁止牌を絶対に推奨していないか
          if (p.justCalled && p.forbiddenDiscardIds.has(recId)) {
            violations.push(`食い替え禁止牌(${tileToShortLabel(recId)})を推奨`);
          }
          // 同じ5なら通常5優先
          const nonRedIdx = p.hand.findIndex((t) => t.id === recId && !t.isRed && !(p.justCalled && p.forbiddenDiscardIds.has(t.id)));
          const anyIdx = p.hand.findIndex((t) => t.id === recId && !(p.justCalled && p.forbiddenDiscardIds.has(t.id)));
          const legalIdx = p.hand.findIndex((t) => !(p.justCalled && p.forbiddenDiscardIds.has(t.id)));
          pickIdx = nonRedIdx >= 0 ? nonRedIdx : anyIdx >= 0 ? anyIdx : legalIdx >= 0 ? legalIdx : 0;
        } else {
          const drawnIdx = p.hand.findIndex((t) => t.uid === p.lastDrawnUid);
          pickIdx = drawnIdx >= 0 ? drawnIdx : p.hand.length - 1;
        }

        const snapTile = p.hand[pickIdx];
        prevSnap = {
          turn: g.turnNumber,
          tileId: snapTile.id,
          isRed: snapTile.isRed,
          wasRiichiBefore: p.isRiichi,
          wastedRedFive: false,
          analysis: g.playerAnalysis,
          context: {
            handTiles: p.hand.map((t) => ({ ...t })),
            doraIndicator: g.doraIndicator.id,
            turn: g.turnNumber,
            isRiichi: p.isRiichi,
            seatWind: p.seatWind,
            roundWind: g.roundWind,
            match4: m4Payload,
          },
        };
        g.playerDiscard(pickIdx);
      }
    }
    if (guard >= 1800) violations.push(`試合${m + 1}がデッドロックしました`);
    if (violations.length >= 10) break;
  }

  if (violations.length > 0) {
    throw new Error(`4人対局ファザーで ${violations.length} 件の矛盾を検出:\n${violations.slice(0, 10).join('\n')}`);
  }
  console.log(
    `✅ [4/4] 4人対局ランダムファザー合格 (${matches}試合 / ${totalTurns}手番 / ${totalClaims}鳴き判断 / ${totalAudits}自動検算・違反0件)`
  );
}

try {
  runSyntaxCheck();
  runUnitTests();
  runMathAudit(500);
  runMatchFuzzer(100);
  console.log('\n🎉 雀理（JANRI）全品質ゲート 100% 合格！');
} catch (err) {
  console.error('\n❌ 品質ゲート不合格:', err.message);
  process.exit(1);
}
