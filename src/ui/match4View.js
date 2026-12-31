/**
 * タブ4: 本格4人対局（東風戦CPU対戦・鳴き・リーチ・ベタオリ安全度・押し引きコーチ）ビュー
 */

import { Match4Engine } from '../engine/match4.js';
import { tileToShortLabel, tilesToCounts } from '../engine/tiles.js';
import { calculateShanten } from '../engine/shanten.js';
import { generateOnePointAdvice, generateRoundSummaryAdvice } from '../coach/coach.js';
import { renderTileButtonHtml, renderTileSvg } from './tileSvg.js';

const SHANTEN_LABEL = (sh) => {
  if (sh === -1) return '和了';
  if (sh === 0) return 'テンパイ';
  if (sh === 1) return '1シャンテン';
  return `${sh}シャンテン`;
};

const SPEED_MS = {
  fast: 160,
  normal: 360,
  slow: 680,
};

export class Match4View {
  constructor(containerEl, onCoachContextUpdate) {
    this.container = containerEl;
    this.onCoachContextUpdate = onCoachContextUpdate;

    this.guideMode = true; // ガイドON（平時：受け入れ枚数 / 危険時：安全度バッジ＆押し引きバナー）
    this.confirmTapMode = typeof window !== 'undefined' && window.innerWidth <= 900;
    this.selectedIndex = null;
    this.speed = 'normal';
    this.cpuTimer = null;
    this.isActiveTab = false;

    this.game = new Match4Engine({ totalRounds: 4 });
    this.lastPlayerDiscard = null;
    this.roundDiscards = [];
    this.showPrevDetail = false;
    this.render();
  }

  setActive(active) {
    this.isActiveTab = active;
    if (active) {
      this.pushCoachContext(false);
      this.scheduleCpuIfNeeded();
    } else {
      this.clearCpuTimer();
    }
  }

  clearCpuTimer() {
    if (this.cpuTimer) {
      clearTimeout(this.cpuTimer);
      this.cpuTimer = null;
    }
  }

  scheduleCpuIfNeeded() {
    this.clearCpuTimer();
    if (!this.isActiveTab) return;
    if (this.game.phase === 'cpu_thinking') {
      this.cpuTimer = setTimeout(() => {
        this.game.stepCpu();
        this.render();
        if (this.game.phase === 'player_turn' || this.game.phase === 'call_prompt' || this.game.phase === 'round_over' || this.game.phase === 'match_over') {
          this.pushCoachContext(false);
        } else if (this.game.phase === 'cpu_thinking') {
          this.scheduleCpuIfNeeded();
        }
      }, SPEED_MS[this.speed]);
    }
  }

  buildMatch4CoachPayload() {
    const g = this.game;
    const p = g.players[0];
    const threats = g.getThreatsFor(0);
    const drawnTile = p.hand.find((t) => t.uid === p.lastDrawnUid);
    return {
      phase: g.phase,
      roundResult: g.roundResult,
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
        openMelds: pl.openMelds.map((m) => ({
          type: m.type,
          tiles: m.tiles.map((t) => tileToShortLabel(t.id, t.isRed)),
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
      pendingClaim: g.pendingClaim,
      canTsumo: Boolean(g.playerCanTsumo),
    };
  }

  pushCoachContext(announce = false, openDrawer = false, autoAsk = null) {
    const g = this.game;
    const p = g.players[0];
    const threats = g.getThreatsFor(0);
    const threatTag =
      g.phase === 'round_over'
        ? '局終了・振り返り'
        : g.phase === 'match_over'
        ? '東風戦終了'
        : threats.some((t) => t.isRiichi)
        ? '相手リーチ中'
        : threats.length > 0
        ? '相手仕掛け中'
        : '通常進行';

    this.onCoachContextUpdate({
      source: 'match4',
      label: `4人対局 ${g.getRoundTitle()} ${g.turnNumber}巡目（${threatTag}）`,
      analysis: g.playerAnalysis,
      chosenDiscardId: null,
      context: {
        handTiles: p.hand,
        doraIndicator: g.doraIndicator.id,
        turn: g.turnNumber,
        isRiichi: p.isRiichi,
        seatWind: p.seatWind,
        roundWind: g.roundWind,
        match4: this.buildMatch4CoachPayload(),
        lastDiscard: this.lastPlayerDiscard,
      },
      announce,
      openDrawer,
      autoAsk,
    });
  }

  renderOnePointCard() {
    const g = this.game;
    const p = g.players[0];

    // 局終了時は「この局の牌譜振り返りワンポイント」を表示（ガイドOFFでも表示）
    if (g.phase === 'round_over' && g.roundResult) {
      const sum = generateRoundSummaryAdvice({
        mode: 'match4',
        roundResult: g.roundResult,
        players: g.players,
        roundDiscards: this.roundDiscards,
      });
      if (!sum) return '';
      return `
        <div class="onepoint-card is-${sum.tone}">
          <div class="onepoint-head">
            <span class="onepoint-badge">先生のワンポイント</span>
            <span class="onepoint-tag">${sum.tag}</span>
          </div>
          <div class="onepoint-title">${sum.title}</div>
          <div class="onepoint-body">${sum.body}</div>
        </div>
      `;
    }

    if (!this.guideMode) return '';
    if (g.phase !== 'player_turn' && g.phase !== 'call_prompt') return '';

    const tip = generateOnePointAdvice(g.playerAnalysis, {
      handTiles: p.hand,
      doraIndicator: g.doraIndicator.id,
      turn: g.turnNumber,
      isRiichi: p.isRiichi,
      seatWind: p.seatWind,
      roundWind: g.roundWind,
      match4: this.buildMatch4CoachPayload(),
    });
    if (!tip) return '';
    this._lastOnePointAsk = tip.askPrompt;

    return `
      <div class="onepoint-card is-${tip.tone}">
        <div class="flex-between">
          <div>
            <div class="onepoint-head">
              <span class="onepoint-badge">先生のワンポイント（${g.getRoundTitle()} ${g.turnNumber}巡目）</span>
              <span class="onepoint-tag">${tip.tag}</span>
            </div>
            <div class="onepoint-title">${tip.title}</div>
            <div class="onepoint-body">${tip.body}</div>
          </div>
          <button type="button" class="btn btn-outline btn-xs" data-m4-ask-onepoint>詳しく聞く</button>
        </div>
      </div>
    `;
  }

  renderPrevDiscardCard() {
    const ld = this.lastPlayerDiscard;
    if (!ld || !ld.analysis) return '';

    // リーチ中の強制ツモ切りはロス扱いせず中立表示
    if (ld.wasRiichiBefore) {
      return `
        <div class="prev-eval-card">
          <div class="prev-eval-tiles">
            <div class="prev-eval-col">
              <span class="prev-eval-label">1つ前の打牌（${ld.turn}巡目）</span>
              <div class="flex-row">
                ${renderTileSvg(ld.tileId, { isRed: ld.isRed, size: 'sm', isDora: ld.tileId === this.game.doraId })}
                <div>
                  <strong>${tileToShortLabel(ld.tileId, ld.isRed)}ツモ切り</strong>
                  <span class="pill" style="margin-left:4px;">リーチ中（固定）</span>
                  <div class="muted-text" style="font-size:12px;">リーチ宣言済みのためツモ切りのみ可能です</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (ld.wastedRedFive) {
      return `
        <div class="prev-eval-card is-warn">
          <div class="flex-between">
            <div class="prev-eval-tiles">
              <div class="prev-eval-col">
                <span class="prev-eval-label">1つ前の打牌（${ld.turn}巡目）</span>
                <div class="flex-row">
                  ${renderTileSvg(ld.tileId, { isRed: true, size: 'sm', isDora: ld.tileId === this.game.doraId })}
                  <div>
                    <strong>${tileToShortLabel(ld.tileId, true)}切り</strong>
                    <span class="pill" style="margin-left:4px;">赤ドラ損注意</span>
                    <div class="muted-text" style="font-size:12px;">通常${tileToShortLabel(ld.tileId)}が残っているため、通常5から切って赤5を残すのが得でした</div>
                  </div>
                </div>
              </div>
            </div>
            <button type="button" class="btn btn-primary btn-xs" data-m4-eval-prev>この1打をAI評価</button>
          </div>
        </div>
      `;
    }

    const chosen = ld.analysis.candidates.find((c) => c.discard === ld.tileId);
    const best = ld.analysis.bestCandidate;
    if (!chosen || !best) return '';

    const m4 = ld.context?.match4;
    const hasThreat = m4 && m4.threats && m4.threats.length > 0;
    const pf = hasThreat ? m4.pushFold : null;
    const chosenSafety = hasThreat ? m4.safetyMap?.get(ld.tileId) : null;
    const recTileId = pf ? pf.recommendedDiscard : best.discard;
    const recCand = ld.analysis.candidates.find((c) => c.discard === recTileId) || best;
    const recSafety = hasThreat ? m4.safetyMap?.get(recTileId) : null;

    let evalLabel = chosen.gradeLabel;
    let toneClass =
      chosen.grade === 'best' ? '' : chosen.grade === 'good' || chosen.grade === 'ok' ? 'is-warn' : 'is-miss';

    if (pf && pf.stance === 'BETAORI' && chosenSafety) {
      const recScore = recSafety ? recSafety.score : 0;
      if (chosenSafety.score >= 70 || ld.tileId === recTileId || chosenSafety.score >= recScore) {
        evalLabel = `好守備（${chosenSafety.label}）`;
        toneClass = '';
      } else {
        evalLabel = `危険牌放銃リスク（${chosenSafety.label}）`;
        toneClass = 'is-miss';
      }
    } else if (pf && pf.stance === 'MAWASHI' && chosenSafety && (ld.tileId === recTileId || chosenSafety.score >= 70)) {
      evalLabel = `好バランス（${chosenSafety.label}）`;
      toneClass = '';
    }

    const detailHtml = this.showPrevDetail
      ? (() => {
          const prevHandStrip = (ld.context?.handTiles || [])
            .map((t) =>
              `<span style="${t.id === ld.tileId ? 'outline:2px solid #b45309;border-radius:4px;' : ''}">${renderTileSvg(t.id, { isRed: t.isRed, size: 'xs', isDora: t.id === this.game.doraId })}</span>`
            )
            .join('');
          const rows = ld.analysis.candidates
            .slice(0, 5)
            .map((c) => {
              const sf = hasThreat ? m4.safetyMap?.get(c.discard) : null;
              return `
                <tr class="${c.discard === recTileId ? 'is-best-row' : ''} ${c.discard === ld.tileId ? 'is-chosen-row' : ''}">
                  <td>${c.rank}位</td>
                  <td><strong>${tileToShortLabel(c.discard)}切り</strong>${c.discard === ld.tileId ? '（あなた）' : ''}</td>
                  <td>${c.gradeLabel}</td>
                  <td>${c.ukeireCount}枚 (${c.ukeireKinds}種)</td>
                  ${hasThreat ? `<td>${sf ? `${sf.label} (${sf.score})` : '-'}</td>` : ''}
                </tr>
              `;
            })
            .join('');
          return `
            <div class="prev-eval-detail">
              <div class="muted-text" style="font-size:11.5px;margin-bottom:4px;">当時の手牌（枠付きがあなたが切った牌）</div>
              <div class="yaku-tiles-strip" style="padding:6px;margin-bottom:8px;">${prevHandStrip}</div>
              <div style="overflow-x:auto;">
                <table class="analysis-table">
                  <thead>
                    <tr>
                      <th>牌効率</th>
                      <th>打牌</th>
                      <th>評価</th>
                      <th>有効牌</th>
                      ${hasThreat ? '<th>安全度</th>' : ''}
                    </tr>
                  </thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>
            </div>
          `;
        })()
      : '';

    const showVs =
      pf && pf.stance === 'BETAORI'
        ? ld.tileId !== recTileId && !(chosenSafety && (chosenSafety.score >= 95 || (recSafety && chosenSafety.score >= recSafety.score)))
        : pf
        ? ld.tileId !== recTileId && chosen.grade !== 'best'
        : chosen.grade !== 'best' && ld.tileId !== recTileId;
    return `
      <div class="prev-eval-card ${toneClass}">
        <div class="flex-between">
          <div class="prev-eval-tiles">
            <div class="prev-eval-col">
              <span class="prev-eval-label">1つ前の打牌（${ld.turn}巡目）</span>
              <div class="flex-row">
                ${renderTileSvg(ld.tileId, { isRed: ld.isRed, size: 'sm', isDora: ld.tileId === this.game.doraId })}
                <div>
                  <strong>${tileToShortLabel(ld.tileId, ld.isRed)}切り</strong>
                  <span class="pill" style="margin-left:4px;">${evalLabel}</span>
                  <div class="muted-text" style="font-size:12px;">
                    有効牌 ${chosen.ukeireCount}枚${chosenSafety ? ` ／ 安全度 ${chosenSafety.label}(${chosenSafety.score})` : ''}
                  </div>
                </div>
              </div>
            </div>
            ${
              showVs
                ? `
              <div class="prev-eval-divider">vs</div>
              <div class="prev-eval-col">
                <span class="prev-eval-label">${pf ? `推奨（${pf.stanceLabel}）` : '当時の最善手'}</span>
                <div class="flex-row">
                  ${renderTileSvg(recTileId, { size: 'sm', isDora: recTileId === this.game.doraId })}
                  <div>
                    <strong>${tileToShortLabel(recTileId)}切り</strong>
                    <div class="muted-text" style="font-size:12px;">
                      有効牌 ${recCand.ukeireCount}枚${recSafety ? ` ／ 安全度 ${recSafety.label}(${recSafety.score})` : ''}
                    </div>
                  </div>
                </div>
              </div>
            `
                : ''
            }
          </div>
          <div class="flex-row">
            <button type="button" class="btn btn-outline btn-xs" data-m4-toggle-prev-detail>
              ${this.showPrevDetail ? '詳細を閉じる' : '当時の候補を見る'}
            </button>
            <button type="button" class="btn btn-primary btn-xs" data-m4-eval-prev>この1打をAI評価</button>
          </div>
        </div>
        ${detailHtml}
      </div>
    `;
  }

  renderOpponentBox(player, isCurrent) {
    const meldsHtml = player.openMelds
      .map(
        (m) =>
          `<div class="m4-meld-group">${m.tiles
            .map((t) => renderTileSvg(t.id, { isRed: t.isRed, size: 'xs', isDora: t.id === this.game.doraId }))
            .join('')}</div>`
      )
      .join('');

    const discardsHtml = player.discards
      .map((d) => {
        const cls = [
          'm4-river-tile',
          d.isRiichiTile ? 'is-riichi-tile' : '',
          d.wasCalled ? 'is-called-tile' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `<span class="${cls}">${renderTileSvg(d.tile.id, { isRed: d.tile.isRed, size: 'xs', isDora: d.tile.id === this.game.doraId })}</span>`;
      })
      .join('');

    return `
      <div class="m4-seat-box ${isCurrent ? 'is-turn' : ''} ${player.isRiichi ? 'is-riichi-seat' : ''}">
        <div class="m4-seat-head">
          <div class="flex-row" style="gap:5px;">
            <span class="m4-wind-badge ${player.isDealer ? 'is-dealer' : ''}">${player.seatWindLabel}</span>
            <strong style="font-size:12px;">${player.name}</strong>
            ${player.isRiichi ? '<span class="m4-riichi-pill">リーチ</span>' : ''}
          </div>
          <span class="m4-score">${this.game.scores[player.seat].toLocaleString()}</span>
        </div>
        ${meldsHtml ? `<div class="m4-melds-row">${meldsHtml}</div>` : ''}
        <div class="m4-river-grid">${discardsHtml || '<span class="muted-text" style="font-size:10.5px;">河なし</span>'}</div>
      </div>
    `;
  }

  renderPlayerArea() {
    const g = this.game;
    const p = g.players[0];
    const isMyTurn = g.phase === 'player_turn';
    const threats = g.getThreatsFor(0);
    const hasThreat = threats.length > 0 && g.playerSafetyMap;
    const candMap = g.playerAnalysis ? new Map(g.playerAnalysis.candidates.map((c) => [c.discard, c])) : new Map();

    // 自分の副露
    const meldsHtml = p.openMelds
      .map(
        (m) =>
          `<div class="m4-meld-group">${m.tiles
            .map((t) => renderTileSvg(t.id, { isRed: t.isRed, size: 'sm', isDora: t.id === g.doraId }))
            .join('')}</div>`
      )
      .join('');

    // 自分の河
    const myRiverHtml = p.discards
      .map((d) => {
        const cls = ['m4-river-tile', d.isRiichiTile ? 'is-riichi-tile' : '', d.wasCalled ? 'is-called-tile' : '']
          .filter(Boolean)
          .join(' ');
        return `<span class="${cls}">${renderTileSvg(d.tile.id, { isRed: d.tile.isRed, size: 'xs', isDora: d.tile.id === g.doraId })}</span>`;
      })
      .join('');

    // 自分の手牌
    const handHtml = p.hand
      .map((tile, idx) => {
        const isLastDrawn = isMyTurn && !p.justCalled && tile.uid === p.lastDrawnUid && idx === p.hand.length - 1;
        let badge = '';
        let badgeType = '';
        if (this.guideMode && isMyTurn && g.playerAnalysis) {
          if (hasThreat) {
            const sf = g.playerSafetyMap.get(tile.id);
            if (sf) {
              badge = sf.label;
              badgeType =
                sf.tier === 'safe'
                  ? 'best'
                  : sf.tier === 'high'
                  ? 'good'
                  : sf.tier === 'mid'
                  ? 'ok'
                  : 'miss';
            }
          } else {
            const cand = candMap.get(tile.id);
            if (cand) {
              badge = cand.isShantenBack ? '戻' : `${cand.ukeireCount}枚`;
              badgeType = cand.grade;
            }
          }
        }

        const disabledInRiichi = p.isRiichi && tile.uid !== p.lastDrawnUid;
        const forbiddenKuikae = p.justCalled && p.forbiddenDiscardIds && p.forbiddenDiscardIds.has(tile.id);
        const isLocked = disabledInRiichi || forbiddenKuikae;
        const isConfirmSelected = isMyTurn && this.confirmTapMode && this.selectedIndex === idx;
        return renderTileButtonHtml(tile, {
          size: 'md',
          index: idx,
          isTsumoGap: isLastDrawn,
          isDora: tile.id === g.doraId,
          badge: forbiddenKuikae ? '禁' : badge,
          badgeType: forbiddenKuikae ? 'miss' : badgeType,
          selected: (g.riichiArmed && candMap.get(tile.id)?.shanten === 0) || isConfirmSelected,
          clickable: isMyTurn && !isLocked,
          dataAttr: `data-m4-discard ${isLocked ? 'data-disabled-tile="1"' : ''}`,
        });
      })
      .join('');

    // アクションバー（ツモ和了・リーチ・鳴きプロンプト）
    let actionBarHtml = '';
    if (g.phase === 'call_prompt' && g.pendingClaim) {
      const cl = g.pendingClaim;
      const chiBtns = cl.chiOptions
        .map(
          (opt, i) =>
            `<button type="button" class="btn btn-primary btn-sm" data-m4-claim="chi" data-chi-idx="${i}">${opt.label}</button>`
        )
        .join('');
      actionBarHtml = `
        <div class="m4-claim-banner">
          <div class="flex-between">
            <div class="flex-row">
              ${renderTileSvg(cl.tile.id, { isRed: cl.tile.isRed, size: 'sm', isDora: cl.tile.id === g.doraId })}
              <div>
                <strong>${g.players[cl.discarder].name} の打牌「${tileToShortLabel(cl.tile.id, cl.tile.isRed)}」</strong>
                ${
                  this.guideMode
                    ? `<div style="font-size:12px;color:var(--accent);font-weight:700;">推奨：${cl.callAdvice.label}（${cl.callAdvice.reason}）</div>`
                    : ''
                }
              </div>
            </div>
            <div class="flex-row">
              ${cl.canRon ? '<button type="button" class="btn btn-gold" data-m4-claim="ron">ロン</button>' : ''}
              ${cl.ponOption ? '<button type="button" class="btn btn-primary btn-sm" data-m4-claim="pon">ポン</button>' : ''}
              ${chiBtns}
              <button type="button" class="btn btn-outline btn-sm" data-m4-claim="pass">スルー</button>
            </div>
          </div>
        </div>
      `;
    } else if (isMyTurn) {
      const btns = [];
      if (g.playerCanTsumo) {
        btns.push('<button type="button" class="btn btn-gold" data-m4-tsumo>ツモ和了</button>');
      }
      if (
        !p.isRiichi &&
        p.openMelds.length === 0 &&
        g.scores[0] >= 1000 &&
        g.wall.length >= 4 &&
        g.playerAnalysis?.minShantenAfterDiscard === 0 &&
        !g.playerCanTsumo
      ) {
        btns.push(
          `<button type="button" class="btn ${g.riichiArmed ? 'btn-gold' : 'btn-danger'} btn-sm" data-m4-riichi>
            ${g.riichiArmed ? 'リーチ宣言中（テンパイ牌を選択 / 取消）' : 'リーチ宣言'}
          </button>`
        );
      }
      if (p.isRiichi && !g.playerCanTsumo) {
        btns.push('<button type="button" class="btn btn-primary btn-sm" data-m4-tsumogiri>ツモ切り</button>');
      }
      if (btns.length > 0) {
        actionBarHtml = `
          <div class="m4-claim-banner">
            <div class="flex-between">
              <div class="flex-row">${btns.join('')}</div>
              ${
                this.guideMode && g.playerRiichiAdvice
                  ? `<span style="font-size:12px;color:var(--accent);font-weight:700;">推奨：${g.playerRiichiAdvice.label}</span>`
                  : ''
              }
            </div>
          </div>
        `;
      }
    }

    // 押し引きアドバイスバナー（ガイドONかつ相手脅威あり）
    let pushFoldBanner = '';
    if (this.guideMode && isMyTurn && hasThreat && g.playerPushFold) {
      const pf = g.playerPushFold;
      const cls = pf.stance === 'BETAORI' ? 'is-miss' : pf.stance === 'MAWASHI' ? 'is-warn' : '';
      pushFoldBanner = `
        <div class="feedback-banner ${cls}" style="margin:8px 0;">
          <div class="flex-between">
            <div>
              <strong>${pf.stanceLabel}</strong> — ${pf.summary.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}
            </div>
            <button type="button" class="btn btn-outline btn-xs" data-m4-ask-coach>解説を開く</button>
          </div>
        </div>
      `;
    }

    // 待ち牌＆フリテン表示
    const waits = g.getWaitDetailsForSeat(0);
    const isFuriten = waits.length > 0 && g.isSeatFuriten(0);
    const waitsBarHtml =
      waits.length > 0
        ? `
          <div class="waits-bar">
            <strong style="font-size:12px;color:#fde68a;">待ち牌（計${waits.reduce((s, w) => s + w.remaining, 0)}枚）</strong>
            <div class="flex-row" style="gap:5px;">
              ${waits.map((w) => `<span class="wait-pill">${renderTileSvg(w.id, { size: 'xs' })}<span>残${w.remaining}</span></span>`).join('')}
            </div>
            ${isFuriten ? '<span class="pill" style="background:#b91c1c;color:#fff;border-color:#fca5a5;font-size:11px;">フリテン（ツモのみ可）</span>' : ''}
          </div>
        `
        : '';

    return `
      <div class="m4-my-area ${isMyTurn ? 'is-turn' : ''}">
        <div class="flex-between mb-8">
          <div class="flex-row">
            <span class="m4-wind-badge ${p.isDealer ? 'is-dealer' : ''}">${p.seatWindLabel}</span>
            <strong>あなた</strong>
            <span class="m4-score">${g.scores[0].toLocaleString()}点</span>
            ${p.isRiichi ? '<span class="m4-riichi-pill">リーチ中</span>' : ''}
            ${
              p.hand.length % 3 === 1
                ? `<span class="pill pill--emerald">${SHANTEN_LABEL(calculateShanten(tilesToCounts(p.hand), p.openMelds.length).shanten)}</span>`
                : g.playerAnalysis
                ? `<span class="pill pill--emerald">${SHANTEN_LABEL(g.playerAnalysis.currentShanten)}</span>`
                : ''
            }
          </div>
          <div class="muted-text" style="font-size:11.5px;">
            ${
              g.phase === 'cpu_thinking'
                ? `${g.players[g.currentSeat].name} が思考中...`
                : isMyTurn
                ? p.isRiichi
                  ? 'リーチ中：ツモ切り（一番右の牌）のみ切れます'
                  : this.confirmTapMode && this.selectedIndex !== null && p.hand[this.selectedIndex]
                  ? `「${tileToShortLabel(p.hand[this.selectedIndex].id, p.hand[this.selectedIndex].isRed)}」を選択中 — もう1回タップで打牌`
                  : hasThreat && this.guideMode
                  ? '相手警戒中：牌の上のバッジは「安全度」を表示しています'
                  : '切る牌をクリックしてください'
                : ''
            }
          </div>
        </div>

        <div class="m4-my-river">
          <span class="muted-text" style="font-size:10.5px;margin-right:6px;">あなたの河:</span>
          ${myRiverHtml || '<span class="muted-text" style="font-size:10.5px;">まだ打牌なし</span>'}
        </div>

        ${waitsBarHtml}
        ${actionBarHtml}
        ${pushFoldBanner}

        <div class="m4-hand-wrap">
          <div class="hand-row" style="padding-top:22px;">${handHtml}</div>
          ${meldsHtml ? `<div class="m4-my-melds">${meldsHtml}</div>` : ''}
        </div>
      </div>
    `;
  }

  renderRoundOrMatchResult() {
    const g = this.game;
    if (g.phase === 'round_over' && g.roundResult) {
      const r = g.roundResult;
      const deltaRows = [0, 1, 2, 3]
        .map((s) => {
          const d = r.deltas[s];
          const sign = d > 0 ? `+${d.toLocaleString()}` : d < 0 ? d.toLocaleString() : '±0';
          const color = d > 0 ? 'var(--accent)' : d < 0 ? 'var(--danger)' : 'var(--text-sub)';
          return `<div class="stat-box"><div style="font-size:11.5px;font-weight:700;">${g.players[s].name}</div><div class="stat-val" style="font-size:16px;">${g.scores[s].toLocaleString()}</div><div style="font-size:12px;font-weight:800;color:${color};">${sign}</div></div>`;
        })
        .join('');

      if (r.type === 'draw') {
        return `
          <div class="card" style="border-color: var(--blue);">
            <div class="flex-between mb-8">
              <h3 style="margin:0;">${g.getRoundTitle()} 流局（ノーテン罰符精算）</h3>
              <button type="button" class="btn btn-primary" data-m4-next-round>次の局へ</button>
            </div>
            <p class="muted-text" style="margin:0 0 10px;">
              テンパイ者：${r.tenpaiSeats.length > 0 ? r.tenpaiSeats.map((s) => g.players[s].name).join('・') : '全員ノーテン'}
              ${r.dealerContinues ? '（親テンパイのため連荘！）' : ''}
            </p>
            <div class="stats-grid">${deltaRows}</div>
          </div>
        `;
      }

      const winner = g.players[r.winnerSeat];
      const yakuChips = r.winEval.yaku
        .map((y) => `<span class="pill pill--gold">${y.name} (${y.han}翻)</span>`)
        .join(' ');
      const handStrip = r.winnerHand
        .map(
          (t) =>
            `<span style="${t.isWinTile ? 'margin-left:8px;outline:2px solid var(--gold);border-radius:5px;' : ''}">${renderTileSvg(t.id, { isRed: t.isRed, size: 'sm', isDora: t.id === g.doraId })}</span>`
        )
        .join('');
      const meldsStrip = r.winnerMelds
        .map(
          (m) =>
            `<span class="m4-meld-group" style="margin-left:8px;">${m.tiles
              .map((t) => renderTileSvg(t.id, { isRed: t.isRed, size: 'sm', isDora: t.id === g.doraId }))
              .join('')}</span>`
        )
        .join('');

      return `
        <div class="card" style="border-color: var(--accent); background: var(--accent-soft);">
          <div class="flex-between mb-8">
            <h3 style="margin:0;color:var(--accent);">
              ${winner.name} ${r.type === 'tsumo' ? 'ツモ和了' : `${g.players[r.loserSeat].name}からロン和了`}
            </h3>
            <button type="button" class="btn btn-primary" data-m4-next-round>次の局へ</button>
          </div>
          <div class="yaku-tiles-strip">${handStrip}${meldsStrip}</div>
          <div class="flex-row mb-8">${yakuChips}</div>
          <div style="font-size:19px;font-weight:900;margin-bottom:8px;">
            ${r.winEval.isYakuman ? r.winEval.points.limitName : `${r.winEval.han}翻 ${r.winEval.fu}符 ${r.winEval.points.limitName}`}
            — ${r.winEval.points.text}
            ${r.riichiBonus > 0 ? `（+供託${r.riichiBonus.toLocaleString()}）` : ''}
          </div>
          <div class="stats-grid">${deltaRows}</div>
        </div>
      `;
    }

    if (g.phase === 'match_over') {
      const ranks = g.getRankings();
      const st = g.matchStats;
      const winRate = st.roundsPlayed ? Math.round((st.playerWins / st.roundsPlayed) * 100) : 0;
      const dealInRate = st.roundsPlayed ? Math.round((st.playerDealIns / st.roundsPlayed) * 100) : 0;
      const pfRate = st.pushFoldChecks ? Math.round((st.pushFoldMatches / st.pushFoldChecks) * 100) : 100;

      const rankRows = ranks
        .map(
          (rk, idx) => `
          <div class="stat-box" style="${rk.seat === 0 ? 'border-color:var(--gold);background:var(--gold-soft);' : ''}">
            <div style="font-size:12px;font-weight:800;">${idx + 1}位：${rk.name}</div>
            <div class="stat-val">${rk.score.toLocaleString()}点</div>
          </div>
        `
        )
        .join('');

      return `
        <div class="card" style="border-color: var(--accent);">
          <div class="flex-between mb-12">
            <h2 style="margin:0;color:var(--accent);">東風戦 終局</h2>
            <button type="button" class="btn btn-primary" data-m4-new-match>もう1試合打つ</button>
          </div>
          <div class="stats-grid mb-12">${rankRows}</div>
          <h4 style="margin:8px 0;">今回のスタッツ（全${st.roundsPlayed}局）</h4>
          <div class="stats-grid">
            <div class="stat-box"><div class="stat-val">${winRate}%</div><div class="stat-label">和了率（目安21〜24%）</div></div>
            <div class="stat-box"><div class="stat-val">${dealInRate}%</div><div class="stat-label">放銃率（目安11〜13%）</div></div>
            <div class="stat-box"><div class="stat-val">${st.playerRiichiCount}回</div><div class="stat-label">リーチ回数</div></div>
            <div class="stat-box"><div class="stat-val">${pfRate}%</div><div class="stat-label">押し引き・守備精度</div></div>
          </div>
        </div>
      `;
    }

    return '';
  }

  render() {
    const g = this.game;
    const recentLogs = g.actionLog
      .slice(0, 3)
      .map((l) => `<div>${l}</div>`)
      .join('');

    this.container.innerHTML = `
      <!-- 上部コントロール -->
      <div class="card" style="padding:10px 14px;">
        <div class="flex-between">
          <div class="flex-row">
            <button type="button" class="btn btn-primary btn-sm" data-m4-new-match>新しい東風戦</button>
            <button type="button" class="btn btn-outline btn-sm ${this.guideMode ? 'is-active' : ''}" data-m4-toggle-guide>
              ${this.guideMode ? '押し引き・安全度: ON' : 'ガイド: OFF'}
            </button>
            <button type="button" class="btn btn-outline btn-sm ${this.confirmTapMode ? 'is-active' : ''}" data-m4-toggle-confirm title="ONにすると2回タップで打牌します（誤タップ防止）">
              ${this.confirmTapMode ? '2タップ確認: ON' : '1タップ打牌'}
            </button>
            <select id="m4-speed-select" class="text-input" style="width:auto;padding:5px 8px;font-size:12.5px;">
              <option value="fast" ${this.speed === 'fast' ? 'selected' : ''}>CPU速度: 速い</option>
              <option value="normal" ${this.speed === 'normal' ? 'selected' : ''}>CPU速度: 標準</option>
              <option value="slow" ${this.speed === 'slow' ? 'selected' : ''}>CPU速度: じっくり</option>
            </select>
          </div>
          <button type="button" class="btn btn-outline btn-xs" data-m4-ask-coach>この局面を解説</button>
        </div>
      </div>

      ${this.renderRoundOrMatchResult()}

      <!-- 4人麻雀卓 -->
      <div class="mahjong-table m4-table">
        <!-- 対面（seat 2） -->
        <div class="m4-top-row">
          ${this.renderOpponentBox(g.players[2], g.currentSeat === 2 && g.phase === 'cpu_thinking')}
        </div>

        <!-- 中段：上家（seat 3） + 中央卓情報 + 下家（seat 1） -->
        <div class="m4-mid-row">
          ${this.renderOpponentBox(g.players[3], g.currentSeat === 3 && g.phase === 'cpu_thinking')}

          <div class="m4-center-hub">
            <div class="m4-round-title">${g.getRoundTitle()}</div>
            <div class="flex-row" style="justify-content:center;gap:6px;margin:6px 0;">
              <span class="pill" style="font-size:11px;">残り山 ${g.wall.length}</span>
              <span class="pill pill--gold" style="font-size:11px;">供託 ${g.riichiSticks}本</span>
            </div>
            <div class="dora-box" style="justify-content:center;margin:6px auto;">
              <span>ドラ表示</span>
              ${renderTileSvg(g.doraIndicator.id, { size: 'xs' })}
              <span>→ <strong>${tileToShortLabel(g.doraId)}</strong></span>
            </div>
            <div class="m4-log-box">${recentLogs}</div>
          </div>

          ${this.renderOpponentBox(g.players[1], g.currentSeat === 1 && g.phase === 'cpu_thinking')}
        </div>

        <!-- 下段：あなた（seat 0） -->
        ${this.renderPlayerArea()}
      </div>

      ${this.renderOnePointCard()}

      ${this.renderPrevDiscardCard()}

      ${
        g.lastTurnFeedback && g.phase !== 'round_over' && g.phase !== 'match_over' && (!this.lastPlayerDiscard || g.lastTurnFeedback.type === 'warn')
          ? `<div class="feedback-banner ${g.lastTurnFeedback.type === 'miss' ? 'is-miss' : g.lastTurnFeedback.type === 'warn' ? 'is-warn' : ''}">
               ${g.lastTurnFeedback.text}
             </div>`
          : ''
      }
    `;

    this.bindEvents();
  }

  bindEvents() {
    const executePlayerDiscard = (idx) => {
      const p = this.game.players[0];
      const snapTile = p.hand[idx];
      const snapHand = p.hand.map((t) => ({ ...t }));
      const snapAnalysis = this.game.playerAnalysis;
      const snapTurn = this.game.turnNumber;
      const snapMatch4 = this.buildMatch4CoachPayload();
      const wasRiichiBefore = p.isRiichi;
      const wastedRedFive =
        !wasRiichiBefore &&
        Boolean(snapTile?.isRed) &&
        p.hand.some((t, i) => i !== idx && t.id === snapTile.id && !t.isRed);
      this.selectedIndex = null;
      if (this.game.playerDiscard(idx)) {
        if (snapTile && snapAnalysis) {
          const chosenCand = snapAnalysis.candidates.find((c) => c.discard === snapTile.id);
          const pf = snapMatch4.threats?.length > 0 ? snapMatch4.pushFold : null;
          const chosenSafe = pf ? snapMatch4.safetyMap?.get(snapTile.id) : null;
          const recSafeScore = pf ? (snapMatch4.safetyMap?.get(pf.recommendedDiscard)?.score ?? 0) : 0;
          const isDefenseMiss = Boolean(
            pf &&
              pf.stance === 'BETAORI' &&
              chosenSafe &&
              chosenSafe.score < 70 &&
              snapTile.id !== pf.recommendedDiscard &&
              chosenSafe.score < recSafeScore
          );
          if (!wasRiichiBefore && chosenCand) {
            this.roundDiscards.push({
              turn: snapTurn,
              tileId: snapTile.id,
              recommendedId: pf ? pf.recommendedDiscard : snapAnalysis.bestCandidate.discard,
              ukeireLoss: chosenCand.ukeireLoss ?? 0,
              isShantenBack: Boolean(chosenCand.isShantenBack),
              isDefenseMiss,
              wastedRedFive,
            });
          }
          this.lastPlayerDiscard = {
            turn: snapTurn,
            tileId: snapTile.id,
            isRed: snapTile.isRed,
            wasRiichiBefore,
            wastedRedFive,
            analysis: snapAnalysis,
            context: {
              handTiles: snapHand,
              doraIndicator: this.game.doraIndicator.id,
              turn: snapTurn,
              isRiichi: wasRiichiBefore,
              seatWind: snapMatch4.seatWind,
              roundWind: snapMatch4.roundWind,
              match4: snapMatch4,
            },
          };
          this.showPrevDetail = false;
        }
        this.render();
        if (
          this.game.phase === 'player_turn' ||
          this.game.phase === 'call_prompt' ||
          this.game.phase === 'round_over' ||
          this.game.phase === 'match_over'
        ) {
          this.pushCoachContext(false);
        } else {
          this.scheduleCpuIfNeeded();
        }
      } else {
        this.render();
      }
    };

    this.container.querySelectorAll('[data-m4-discard]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.disabledTile === '1') return;
        const idx = Number(btn.dataset.index);
        if (this.confirmTapMode && !this.game.players[0].isRiichi) {
          if (this.selectedIndex === idx) {
            executePlayerDiscard(idx);
          } else {
            this.selectedIndex = idx;
            this.render();
          }
        } else {
          executePlayerDiscard(idx);
        }
      });
    });

    const tsumogiriBtn = this.container.querySelector('[data-m4-tsumogiri]');
    if (tsumogiriBtn) {
      tsumogiriBtn.addEventListener('click', () => {
        const p = this.game.players[0];
        const idx = p.hand.findIndex((t) => t.uid === p.lastDrawnUid);
        executePlayerDiscard(idx >= 0 ? idx : p.hand.length - 1);
      });
    }

    const confirmBtn = this.container.querySelector('[data-m4-toggle-confirm]');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', () => {
        this.confirmTapMode = !this.confirmTapMode;
        this.selectedIndex = null;
        this.render();
      });
    }

    const riichiBtn = this.container.querySelector('[data-m4-riichi]');
    if (riichiBtn) {
      riichiBtn.addEventListener('click', () => {
        this.game.playerArmRiichi();
        this.render();
      });
    }

    const tsumoBtn = this.container.querySelector('[data-m4-tsumo]');
    if (tsumoBtn) {
      tsumoBtn.addEventListener('click', () => {
        this.game.playerDeclareTsumo();
        this.render();
        this.pushCoachContext(false);
      });
    }

    this.container.querySelectorAll('[data-m4-claim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.m4Claim;
        const chiIdx = Number(btn.dataset.chiIdx || 0);
        this.game.playerRespondClaim(act, chiIdx);
        this.render();
        if (
          this.game.phase === 'player_turn' ||
          this.game.phase === 'round_over' ||
          this.game.phase === 'match_over'
        ) {
          this.pushCoachContext(false);
        } else {
          this.scheduleCpuIfNeeded();
        }
      });
    });

    this.container.querySelectorAll('[data-m4-next-round]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.lastPlayerDiscard = null;
        this.roundDiscards = [];
        this.showPrevDetail = false;
        this.game.advanceNextRound();
        this.render();
        if (this.game.phase === 'player_turn' || this.game.phase === 'match_over') {
          this.pushCoachContext(false);
        } else {
          this.scheduleCpuIfNeeded();
        }
      });
    });

    this.container.querySelectorAll('[data-m4-new-match]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.clearCpuTimer();
        this.lastPlayerDiscard = null;
        this.roundDiscards = [];
        this.showPrevDetail = false;
        this.game.resetMatch();
        this.render();
        if (this.game.phase === 'player_turn') this.pushCoachContext(false);
        else this.scheduleCpuIfNeeded();
      });
    });

    const togglePrevDetail = this.container.querySelector('[data-m4-toggle-prev-detail]');
    if (togglePrevDetail) {
      togglePrevDetail.addEventListener('click', () => {
        this.showPrevDetail = !this.showPrevDetail;
        this.render();
      });
    }

    const evalPrevBtn = this.container.querySelector('[data-m4-eval-prev]');
    if (evalPrevBtn && this.lastPlayerDiscard) {
      evalPrevBtn.addEventListener('click', () => {
        const ld = this.lastPlayerDiscard;
        const tLabel = tileToShortLabel(ld.tileId, ld.isRed);
        this.pushCoachContext(
          false,
          true,
          `1つ前に切った${ld.turn}巡目の${tLabel}切りを評価してください。牌効率・押し引き・安全度の観点で良かった点や改善点はありますか？`
        );
      });
    }

    const toggleGuide = this.container.querySelector('[data-m4-toggle-guide]');
    if (toggleGuide) {
      toggleGuide.addEventListener('click', () => {
        this.guideMode = !this.guideMode;
        this.render();
      });
    }

    const speedSel = this.container.querySelector('#m4-speed-select');
    if (speedSel) {
      speedSel.addEventListener('change', (e) => {
        this.speed = e.target.value;
      });
    }

    const askOnePoint = this.container.querySelector('[data-m4-ask-onepoint]');
    if (askOnePoint) {
      askOnePoint.addEventListener('click', () => {
        this.pushCoachContext(
          false,
          true,
          this._lastOnePointAsk || 'この局面のポイントを詳しく教えてください'
        );
      });
    }

    this.container.querySelectorAll('[data-m4-ask-coach]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pushCoachContext(true, true);
      });
    });
  }
}
