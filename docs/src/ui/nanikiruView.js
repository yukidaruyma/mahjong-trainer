/**
 * タブ2: 厳選「何切る」トレーニングビュー
 */

import { NANIKIRU_PROBLEMS } from '../data/nanikiruProblems.js';
import { getDoraFromIndicator, parseHandString, tileToShortLabel } from '../engine/tiles.js';
import { analyzeHand14 } from '../engine/efficiency.js';
import { generateOnePointAdvice } from '../coach/coach.js';
import { renderTileButtonHtml, renderTileSvg } from './tileSvg.js';

const STORAGE_KEY = 'janri_nanikiru_progress_v1';

export class NanikiruTrainer {
  constructor(containerEl, onCoachContextUpdate) {
    this.container = containerEl;
    this.onCoachContextUpdate = onCoachContextUpdate;

    this.levelFilter = 'すべて';
    this.currentProblemId = NANIKIRU_PROBLEMS[0].id;
    this.selectedDiscardId = null;
    this.showHint = false;
    this.progress = this.loadProgress();

    this.prepareProblem();
    this.render();
  }

  loadProgress() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  }

  saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.progress));
    } catch {
      // ignore storage errors
    }
  }

  getFilteredProblems() {
    if (this.levelFilter === 'すべて') return NANIKIRU_PROBLEMS;
    return NANIKIRU_PROBLEMS.filter((p) => p.level === this.levelFilter);
  }

  getCurrentProblem() {
    return NANIKIRU_PROBLEMS.find((p) => p.id === this.currentProblemId) || NANIKIRU_PROBLEMS[0];
  }

  prepareProblem() {
    const p = this.getCurrentProblem();
    this.parsedHand = parseHandString(p.hand);
    this.doraIndicatorId = parseHandString(p.doraIndicator).ids[0];
    this.doraId = getDoraFromIndicator(this.doraIndicatorId);
    this.analysis = analyzeHand14(this.parsedHand.counts, {
      doraIds: [this.doraId],
      redFiveIdsInHand: this.parsedHand.redFives,
      seatWind: p.seatWind,
      roundWind: p.roundWind,
      computeLookahead: true,
    });
    this.selectedDiscardId = null;
    this.showHint = false;
  }

  selectProblem(id) {
    this.currentProblemId = id;
    this.prepareProblem();
    this.render();
    this.pushCoachContext(false);
  }

  pushCoachContext(announce = false, openDrawer = false) {
    const p = this.getCurrentProblem();
    this.onCoachContextUpdate({
      source: 'nanikiru',
      label: `何切る ${p.id.toUpperCase()}（${p.level}・${p.category}）`,
      analysis: this.analysis,
      chosenDiscardId: this.selectedDiscardId,
      context: {
        handTiles: this.parsedHand.tiles,
        doraIndicator: this.doraIndicatorId,
        turn: p.turn,
        seatWind: p.seatWind,
        roundWind: p.roundWind,
      },
      announce,
      openDrawer,
    });
  }

  answer(tileId) {
    if (this.selectedDiscardId !== null) return;
    this.selectedDiscardId = tileId;

    const cand = this.analysis.candidates.find((c) => c.discard === tileId);
    const isCorrect = cand && cand.grade === 'best';
    const p = this.getCurrentProblem();
    this.progress[p.id] = {
      status: isCorrect ? 'correct' : 'wrong',
      chosen: tileId,
    };
    this.saveProgress();

    this.render();
    this.pushCoachContext(true, false);
  }

  render() {
    const list = this.getFilteredProblems();
    const p = this.getCurrentProblem();
    const isAnswered = this.selectedDiscardId !== null;
    const chosenCand = isAnswered
      ? this.analysis.candidates.find((c) => c.discard === this.selectedDiscardId)
      : null;

    const solvedCount = Object.keys(this.progress).length;
    const correctCount = Object.values(this.progress).filter((x) => x.status === 'correct').length;

    const levelButtons = ['すべて', '初級', '中級', '実践']
      .map(
        (lv) =>
          `<button type="button" class="btn btn-outline btn-xs ${this.levelFilter === lv ? 'is-active' : ''}" data-nk-level="${lv}">${lv}</button>`
      )
      .join('');

    const problemDots = list
      .map((item, idx) => {
        const st = this.progress[item.id]?.status;
        const cls = [
          'problem-dot',
          item.id === p.id ? 'is-active' : '',
          st === 'correct' ? 'is-correct' : st === 'wrong' ? 'is-wrong' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `<button type="button" class="${cls}" data-nk-select="${item.id}" title="${item.title}">${idx + 1}</button>`;
      })
      .join('');

    const candMap = new Map(this.analysis.candidates.map((c) => [c.discard, c]));
    const handHtml = this.parsedHand.tiles
      .map((t, idx) => {
        const cand = candMap.get(t.id);
        return renderTileButtonHtml(t, {
          size: 'lg',
          index: idx,
          isDora: t.id === this.doraId,
          badge: isAnswered && cand ? (cand.isShantenBack ? '戻' : `${cand.ukeireCount}枚`) : '',
          badgeType: isAnswered && cand ? cand.grade : '',
          selected: isAnswered && t.id === this.selectedDiscardId,
          clickable: !isAnswered,
          dataAttr: 'data-nk-tile',
        });
      })
      .join('');

    // 次の問題ボタン用
    const curListIdx = list.findIndex((x) => x.id === p.id);
    const nextProblem = list[(curListIdx + 1) % list.length];

    let resultHtml = '';
    if (isAnswered && chosenCand) {
      const maxUk = Math.max(1, this.analysis.bestUkeireCount);
      const rows = this.analysis.candidates
        .slice(0, 6)
        .map((c) => {
          const pct = Math.min(100, Math.round((c.ukeireCount / maxUk) * 100));
          const gw = c.goodWaitRate !== null ? `${Math.round(c.goodWaitRate * 100)}%` : '-';
          const ukeIcons = c.ukeireTiles
            .filter((u) => u.remaining > 0)
            .slice(0, 8)
            .map((u) => renderTileSvg(u.id, { size: 'xs' }))
            .join('');
          return `
            <tr class="${c.rank === 1 ? 'is-best-row' : ''} ${c.discard === this.selectedDiscardId ? 'is-chosen-row' : ''}">
              <td><strong>${c.rank}位</strong></td>
              <td>
                <div class="flex-row">
                  ${renderTileSvg(c.discard, { size: 'xs', isDora: c.discard === this.doraId })}
                  <strong>${tileToShortLabel(c.discard)}切り</strong>
                </div>
              </td>
              <td>${c.gradeLabel}</td>
              <td>
                <span class="ukeire-bar-wrap"><span class="ukeire-bar-fill" style="width:${pct}%"></span></span>
                <strong>${c.ukeireCount}枚</strong> (${c.ukeireKinds}種)
              </td>
              <td>${gw}</td>
              <td><div class="ukeire-tiles-inline">${ukeIcons}</div></td>
            </tr>
          `;
        })
        .join('');

      const tip = generateOnePointAdvice(this.analysis, {
        handTiles: this.parsedHand.tiles,
        doraIndicator: this.doraIndicatorId,
        turn: p.turn,
        seatWind: p.seatWind,
        roundWind: p.roundWind,
      });
      const onePointHtml = tip
        ? `
        <div class="onepoint-card is-${tip.tone}">
          <div class="onepoint-head">
            <span class="onepoint-badge">先生のワンポイント</span>
            <span class="onepoint-tag">${tip.tag}</span>
          </div>
          <div class="onepoint-title">${tip.title}</div>
          <div class="onepoint-body">${tip.body}</div>
        </div>
      `
        : '';

      resultHtml = `
        <div class="feedback-banner ${chosenCand.grade === 'best' ? '' : chosenCand.grade === 'good' ? 'is-warn' : 'is-miss'}">
          <div class="flex-between">
            <div>
              <strong style="font-size:15px;">
                ${chosenCand.grade === 'best' ? '正解：最善手です' : `${chosenCand.gradeLabel}（あなた：${tileToShortLabel(chosenCand.discard)}切り ／ 推奨：${tileToShortLabel(this.analysis.bestCandidate.discard)}切り）`}
              </strong>
              <p style="margin:6px 0 0;">${p.explanation}</p>
            </div>
            <div class="flex-row">
              <button type="button" class="btn btn-outline btn-sm" data-nk-ask-coach>解説を開く</button>
              <button type="button" class="btn btn-outline btn-sm" data-nk-retry>もう1回</button>
              <button type="button" class="btn btn-primary btn-sm" data-nk-select="${nextProblem.id}">次の問題へ</button>
            </div>
          </div>
        </div>

        ${onePointHtml}

        <div class="card">
          <h4 style="margin:0 0 10px;font-size:14px;">打牌候補の比較</h4>
          <div style="overflow-x:auto;">
            <table class="analysis-table">
              <thead>
                <tr>
                  <th>順位</th>
                  <th>打牌</th>
                  <th>評価</th>
                  <th>有効牌</th>
                  <th>次巡良形率</th>
                  <th>主な有効牌</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    this.container.innerHTML = `
      <div class="card" style="padding: 12px 16px;">
        <div class="flex-between">
          <div class="flex-row">
            <strong style="font-size:13px;">難易度：</strong>
            ${levelButtons}
          </div>
          <div class="flex-row">
            <span class="pill pill--emerald">正解: ${correctCount} / ${NANIKIRU_PROBLEMS.length}問（解答済 ${solvedCount}）</span>
          </div>
        </div>
        <div class="problem-pills">${problemDots}</div>
      </div>

      <div class="mahjong-table">
        <div class="table-topbar">
          <div>
            <div class="status-pills mb-8">
              <span class="pill pill--gold">${p.level}</span>
              <span class="pill">${p.category}</span>
              <span class="pill">${p.situation}</span>
            </div>
            <h3 style="margin:0;font-size:17px;">Q. ${p.title}</h3>
          </div>
          <div class="dora-box">
            <span>ドラ表示</span>
            ${renderTileSvg(this.doraIndicatorId, { size: 'xs' })}
            <span>→ ドラ: <strong>${tileToShortLabel(this.doraId)}</strong></span>
          </div>
        </div>

        <div class="hand-row">${handHtml}</div>

        <div class="flex-between mt-12">
          <div style="font-size:12.5px; color: rgba(255,255,255,0.82);">
            ${isAnswered ? '右のAIコーチパネルで「なんでこれが良いの？」「〇〇切りとどう違う？」と質問できます！' : '14枚の中から「切るべき牌」を1枚クリックしてください'}
          </div>
          ${
            !isAnswered
              ? `<button type="button" class="btn btn-outline btn-xs" data-nk-hint>${this.showHint ? 'ヒントを隠す' : 'ヒントを見る'}</button>`
              : ''
          }
        </div>

        ${
          this.showHint && !isAnswered
            ? `<div class="study-callout" style="margin-top:10px;"><strong>ヒント：</strong>${p.hint}</div>`
            : ''
        }
      </div>

      ${resultHtml}
    `;

    this.bindEvents();
  }

  bindEvents() {
    this.container.querySelectorAll('[data-nk-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.levelFilter = btn.dataset.nkLevel;
        const filtered = this.getFilteredProblems();
        if (!filtered.some((x) => x.id === this.currentProblemId)) {
          this.currentProblemId = filtered[0].id;
          this.prepareProblem();
          this.pushCoachContext(false, false);
        }
        this.render();
      });
    });

    const askNk = this.container.querySelector('[data-nk-ask-coach]');
    if (askNk) {
      askNk.addEventListener('click', () => {
        this.pushCoachContext(true, true);
      });
    }

    this.container.querySelectorAll('[data-nk-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectProblem(btn.dataset.nkSelect);
      });
    });

    this.container.querySelectorAll('[data-nk-tile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.answer(Number(btn.dataset.tileId));
      });
    });

    const hintBtn = this.container.querySelector('[data-nk-hint]');
    if (hintBtn) {
      hintBtn.addEventListener('click', () => {
        this.showHint = !this.showHint;
        this.render();
      });
    }

    const retryBtn = this.container.querySelector('[data-nk-retry]');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        this.selectedDiscardId = null;
        this.render();
        this.pushCoachContext(false, false);
      });
    }
  }
}
