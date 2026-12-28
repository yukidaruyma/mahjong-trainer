/**
 * タブ4: 本格4人対局（東風戦CPU対戦・鳴き・リーチ・ベタオリ安全度・押し引きコーチ）ビュー
 */

import { Match4Engine } from '../engine/match4.js';
import { tileToShortLabel } from '../engine/tiles.js';
import { renderTileButtonHtml, renderTileSvg } from './tileSvg.js';

const SHANTEN_LABEL = (sh) => {
  if (sh === -1) return '🎉 アガリ！';
  if (sh === 0) return '🔥 テンパイ';
  if (sh === 1) return '⚡ 1シャンテン';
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
        if (this.game.phase === 'player_turn' || this.game.phase === 'call_prompt') {
          this.pushCoachContext(false);
        } else if (this.game.phase === 'cpu_thinking') {
          this.scheduleCpuIfNeeded();
        }
      }, SPEED_MS[this.speed]);
    }
  }

  buildMatch4CoachPayload() {
    const g = this.game;
    const threats = g.getThreatsFor(0);
    return {
      roundTitle: g.getRoundTitle(),
      wallRemaining: g.wall.length,
      scores: g.scores,
      playerNames: g.players.map((p) => p.name),
      riichiFlags: g.players.map((p) => p.isRiichi),
      meldCounts: g.players.map((p) => p.openMelds.length),
      threats,
      safetyMap: g.playerSafetyMap || new Map(),
      pushFold: g.playerPushFold,
      riichiAdvice: g.playerRiichiAdvice,
      pendingClaim: g.pendingClaim,
    };
  }

  pushCoachContext(announce = false, openDrawer = false) {
    const g = this.game;
    const p = g.players[0];
    const threats = g.getThreatsFor(0);
    const threatTag = threats.some((t) => t.isRiichi) ? '⚠️相手リーチ中' : threats.length > 0 ? '👀相手仕掛け中' : '通常進行';

    this.onCoachContextUpdate({
      source: 'match4',
      label: `4人対局 ${g.getRoundTitle()} ${g.turnNumber}巡目（${threatTag}）`,
      analysis: g.playerAnalysis,
      chosenDiscardId: null,
      context: {
        handTiles: p.hand,
        doraIndicator: g.doraIndicator.id,
        turn: g.turnNumber,
        match4: this.buildMatch4CoachPayload(),
        lastDiscard: this.lastPlayerDiscard,
      },
      announce,
      openDrawer,
    });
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
            ${player.isRiichi ? '<span class="m4-riichi-pill">🔴リーチ</span>' : ''}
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
            `<button type="button" class="btn btn-primary btn-sm" data-m4-claim="chi" data-chi-idx="${i}">📣 ${opt.label}</button>`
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
                    ? `<div style="font-size:12px;color:#fef08a;">AIコーチ推奨：${cl.callAdvice.label}（${cl.callAdvice.reason}）</div>`
                    : ''
                }
              </div>
            </div>
            <div class="flex-row">
              ${cl.canRon ? '<button type="button" class="btn btn-gold" data-m4-claim="ron">🔥 ロン！</button>' : ''}
              ${cl.ponOption ? '<button type="button" class="btn btn-primary btn-sm" data-m4-claim="pon">📣 ポン</button>' : ''}
              ${chiBtns}
              <button type="button" class="btn btn-outline btn-sm" data-m4-claim="pass">⏭️ スルー</button>
            </div>
          </div>
        </div>
      `;
    } else if (isMyTurn) {
      const btns = [];
      if (g.playerCanTsumo) {
        btns.push('<button type="button" class="btn btn-gold" data-m4-tsumo>🎉 ツモ和了！</button>');
      }
      if (!p.isRiichi && p.openMelds.length === 0 && g.scores[0] >= 1000 && g.playerAnalysis?.minShantenAfterDiscard === 0 && !g.playerCanTsumo) {
        btns.push(
          `<button type="button" class="btn ${g.riichiArmed ? 'btn-gold' : 'btn-danger'} btn-sm" data-m4-riichi>
            ${g.riichiArmed ? '🔴 リーチ宣言中（テンパイ打牌を選択 / クリックで取消）' : '🔴 リーチを宣言する'}
          </button>`
        );
      }
      if (p.isRiichi && !g.playerCanTsumo) {
        btns.push('<button type="button" class="btn btn-primary btn-sm" data-m4-tsumogiri>⏭️ ツモ切り（リーチ中）</button>');
      }
      if (btns.length > 0) {
        actionBarHtml = `
          <div class="m4-claim-banner" style="border-color: var(--gold);">
            <div class="flex-between">
              <div class="flex-row">${btns.join('')}</div>
              ${
                this.guideMode && g.playerRiichiAdvice
                  ? `<span style="font-size:12px;color:#fef08a;">AI推奨：${g.playerRiichiAdvice.label}</span>`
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
            <button type="button" class="btn btn-outline btn-xs" data-m4-ask-coach>💬 AIコーチに詳しく聞く</button>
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
            <strong style="font-size:11.5px;color:var(--gold);">🎯 現在の待ち（計${waits.reduce((s, w) => s + w.remaining, 0)}枚）:</strong>
            <div class="flex-row" style="gap:5px;">
              ${waits.map((w) => `<span class="wait-pill">${renderTileSvg(w.id, { size: 'xs' })}<span>残${w.remaining}</span></span>`).join('')}
            </div>
            ${isFuriten ? '<span class="pill" style="background:#e11d48;color:#fff;font-size:11px;">⚠️ フリテン（ツモのみ可）</span>' : ''}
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
            ${p.isRiichi ? '<span class="m4-riichi-pill">🔴リーチ中</span>' : ''}
            ${g.playerAnalysis ? `<span class="pill pill--emerald">${SHANTEN_LABEL(g.playerAnalysis.currentShanten)}</span>` : ''}
          </div>
          <div class="muted-text" style="font-size:11.5px;">
            ${
              g.phase === 'cpu_thinking'
                ? `⏳ ${g.players[g.currentSeat].name} が思考中...`
                : isMyTurn
                ? this.confirmTapMode && this.selectedIndex !== null && p.hand[this.selectedIndex]
                  ? `👆 「${tileToShortLabel(p.hand[this.selectedIndex].id, p.hand[this.selectedIndex].isRed)}」を選択中 — もう1回タップで打牌`
                  : hasThreat && this.guideMode
                  ? '🛡️ 相手警戒中：牌の上のバッジは「安全度」を表示しています'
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
          const color = d > 0 ? 'var(--emerald)' : d < 0 ? 'var(--rose)' : 'var(--text-muted)';
          return `<div class="stat-box"><div style="font-size:11.5px;font-weight:700;">${g.players[s].name}</div><div class="stat-val" style="font-size:16px;">${g.scores[s].toLocaleString()}</div><div style="font-size:12px;font-weight:800;color:${color};">${sign}</div></div>`;
        })
        .join('');

      if (r.type === 'draw') {
        return `
          <div class="card" style="border-color: var(--sky);">
            <div class="flex-between mb-8">
              <h3 style="margin:0;">🏁 ${g.getRoundTitle()} 流局（ノーテン罰符精算）</h3>
              <button type="button" class="btn btn-gold" data-m4-next-round>次の局へ進む →</button>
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
        <div class="card" style="border-color: var(--gold); background: linear-gradient(135deg, rgba(245,185,66,0.14), rgba(22,32,38,0.95));">
          <div class="flex-between mb-8">
            <h3 style="margin:0;color:var(--gold);">
              🎉 ${winner.name} ${r.type === 'tsumo' ? 'ツモ和了' : `${g.players[r.loserSeat].name}からロン和了`}！
            </h3>
            <button type="button" class="btn btn-gold" data-m4-next-round>次の局へ進む →</button>
          </div>
          <div class="yaku-tiles-strip">${handStrip}${meldsStrip}</div>
          <div class="flex-row mb-8">${yakuChips}</div>
          <div style="font-size:20px;font-weight:900;margin-bottom:8px;">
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
        <div class="card" style="border-color: var(--gold);">
          <div class="flex-between mb-12">
            <h2 style="margin:0;color:var(--gold);">🏆 東風戦 終局！お疲れさまでした！</h2>
            <button type="button" class="btn btn-gold" data-m4-new-match>🔄 もう1試合打つ</button>
          </div>
          <div class="stats-grid mb-12">${rankRows}</div>
          <h4 style="margin:8px 0;">📊 今回のあなたのスタッツ（全${st.roundsPlayed}局）</h4>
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
            <button type="button" class="btn btn-primary btn-sm" data-m4-new-match>🔄 新しい東風戦</button>
            <button type="button" class="btn btn-outline btn-sm ${this.guideMode ? 'is-active' : ''}" data-m4-toggle-guide>
              ${this.guideMode ? '🛡️ 押し引き・安全度: ON' : '🎯 実戦モード'}
            </button>
            <button type="button" class="btn btn-outline btn-sm ${this.confirmTapMode ? 'is-active' : ''}" data-m4-toggle-confirm title="ONにすると2回タップで打牌します（誤タップ防止）">
              ${this.confirmTapMode ? '👆 2タップ確認: ON' : '👆 1タップ打牌'}
            </button>
            <select id="m4-speed-select" class="text-input" style="width:auto;padding:5px 9px;font-size:12px;">
              <option value="fast" ${this.speed === 'fast' ? 'selected' : ''}>CPU速度: 速い</option>
              <option value="normal" ${this.speed === 'normal' ? 'selected' : ''}>CPU速度: 標準</option>
              <option value="slow" ${this.speed === 'slow' ? 'selected' : ''}>CPU速度: じっくり</option>
            </select>
          </div>
          <button type="button" class="btn btn-outline btn-xs" data-m4-ask-coach>💬 今の局面をAIコーチに相談</button>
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

      ${
        g.lastTurnFeedback && g.phase !== 'round_over' && g.phase !== 'match_over'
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
      this.selectedIndex = null;
      if (this.game.playerDiscard(idx)) {
        if (snapTile && snapAnalysis) {
          this.lastPlayerDiscard = {
            turn: snapTurn,
            tileId: snapTile.id,
            analysis: snapAnalysis,
            context: {
              handTiles: snapHand,
              doraIndicator: this.game.doraIndicator.id,
              turn: snapTurn,
              match4: snapMatch4,
            },
          };
        }
        this.render();
        this.scheduleCpuIfNeeded();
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
      });
    }

    this.container.querySelectorAll('[data-m4-claim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.m4Claim;
        const chiIdx = Number(btn.dataset.chiIdx || 0);
        this.game.playerRespondClaim(act, chiIdx);
        this.render();
        if (this.game.phase === 'player_turn') {
          this.pushCoachContext(false);
        } else {
          this.scheduleCpuIfNeeded();
        }
      });
    });

    this.container.querySelectorAll('[data-m4-next-round]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.lastPlayerDiscard = null;
        this.game.advanceNextRound();
        this.render();
        if (this.game.phase === 'player_turn') this.pushCoachContext(false);
        else this.scheduleCpuIfNeeded();
      });
    });

    this.container.querySelectorAll('[data-m4-new-match]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.clearCpuTimer();
        this.lastPlayerDiscard = null;
        this.game.resetMatch();
        this.render();
        if (this.game.phase === 'player_turn') this.pushCoachContext(false);
        else this.scheduleCpuIfNeeded();
      });
    });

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

    this.container.querySelectorAll('[data-m4-ask-coach]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pushCoachContext(true, true);
      });
    });
  }
}
