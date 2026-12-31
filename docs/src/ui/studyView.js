/**
 * タブ3: 座学コーナー
 * - 1. 牌効率マスター道場（7ステップ徹底講座 / 最強複合形＆変化ラボ / 有効牌カウント特訓ドリル）
 * - 2. 麻雀が「強い」とは？
 * - 3. 役一覧（SVG図解）
 * - 4. 点数計算＆早見表・クイズ
 * - 5. 守備（ベタオリ）＆押し引き入門
 */

import {
  EFFICIENCY_LESSONS,
  SCORING_QUIZZES,
  SHAPE_LAB_ITEMS,
  STUDY_CHAPTERS,
  UKEIRE_DRILLS,
  YAKU_CATALOG,
} from '../data/studyData.js';
import { handToJapaneseString, parseHandString, tileToShortLabel } from '../engine/tiles.js';
import { calculateUkeire } from '../engine/efficiency.js';
import { calculatePoints } from '../engine/scoring.js';
import { renderTileSvg } from './tileSvg.js';

function renderTileStrip(mpsz, size = 'sm') {
  const parsed = parseHandString(mpsz);
  return parsed.tiles.map((t) => renderTileSvg(t.id, { isRed: t.isRed, size })).join('');
}

export class StudyView {
  constructor(containerEl, onCoachContextUpdate = null) {
    this.container = containerEl;
    this.onCoachContextUpdate = onCoachContextUpdate;
    this.isActive = false;
    this.activeChapterId = STUDY_CHAPTERS[0].id; // デフォルトは「1. 牌効率マスター道場」
    this.dojoTab = 'lessons'; // 'lessons' | 'shapelab' | 'drill'
    this.activeShapeId = SHAPE_LAB_ITEMS[0].id;
    this.ukeDrillIndex = 0;
    this.ukeDrillSelected = null;

    this.yakuFilter = 'すべて';

    // 点数計算機の状態
    this.calcHan = 3;
    this.calcFu = 30;
    this.calcDealer = false;
    this.calcTsumo = false;

    // 点数クイズの状態
    this.quizIndex = 0;
    this.quizSelected = null;

    this.render();
  }

  setActive(active) {
    this.isActive = Boolean(active);
    if (this.isActive) {
      this.pushCoachContext();
    }
  }

  buildStudyContextPayload() {
    const chapter = STUDY_CHAPTERS.find((c) => c.id === this.activeChapterId) || STUDY_CHAPTERS[0];
    const study = {
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      chapterBadge: chapter.badge,
      chapterSummary: chapter.summary,
      subLabel: chapter.title,
    };

    if (chapter.isEfficiencyDojo) {
      study.dojoTab = this.dojoTab;
      study.lessons = EFFICIENCY_LESSONS;
      study.allShapes = SHAPE_LAB_ITEMS;

      if (this.dojoTab === 'lessons') {
        study.subLabel = '牌効率マスター道場（7ステップ講座）';
      } else if (this.dojoTab === 'shapelab') {
        const shape = SHAPE_LAB_ITEMS.find((s) => s.id === this.activeShapeId) || SHAPE_LAB_ITEMS[0];
        study.activeShape = shape;
        study.subLabel = `牌効率マスター道場（複合形ラボ：${shape.name}）`;
      } else {
        const drill = UKEIRE_DRILLS[this.ukeDrillIndex] || UKEIRE_DRILLS[0];
        const parsed = parseHandString(drill.hand13);
        const ukeire = calculateUkeire(parsed.counts, parsed.counts);
        study.activeDrill = {
          index: this.ukeDrillIndex,
          total: UKEIRE_DRILLS.length,
          drill,
          handJa: handToJapaneseString(parsed.tiles),
          ukeire,
          selected: this.ukeDrillSelected,
        };
        study.subLabel = `牌効率マスター道場（有効牌ドリル 第${this.ukeDrillIndex + 1}問）`;
      }
    } else if (chapter.isYakuCatalog) {
      const filtered =
        this.yakuFilter === 'すべて'
          ? YAKU_CATALOG
          : YAKU_CATALOG.filter((y) => y.tier === this.yakuFilter);
      study.yakuFilter = this.yakuFilter;
      study.yakuList = filtered;
      study.allYaku = YAKU_CATALOG;
      study.subLabel = `役一覧（${this.yakuFilter}）`;
    } else if (chapter.isScoringLab) {
      const invalidComboReason =
        this.calcHan < 5 && this.calcFu === 20 && (!this.calcTsumo || this.calcHan === 1)
          ? '20符は平和ツモ（2翻以上）専用の符です'
          : this.calcHan < 5 && this.calcFu === 25 && this.calcHan === 2 && this.calcTsumo
          ? '七対子ツモは門前ツモ(1翻)が必ず付くため3翻以上のみ存在します'
          : this.calcHan < 5 && this.calcFu === 25 && this.calcHan === 1
          ? '25符（七対子）は2翻以上のみ存在します'
          : null;
      const calcResult = calculatePoints(
        this.calcHan,
        this.calcFu,
        this.calcDealer,
        this.calcTsumo,
        this.calcHan >= 13
      );
      study.scoring = {
        calcHan: this.calcHan,
        calcFu: this.calcFu,
        calcDealer: this.calcDealer,
        calcTsumo: this.calcTsumo,
        calcResult,
        invalidComboReason,
        quizIndex: this.quizIndex,
        quizTotal: SCORING_QUIZZES.length,
        activeQuiz: SCORING_QUIZZES[this.quizIndex],
        quizSelected: this.quizSelected,
      };
      study.subLabel = `点数計算＆クイズ（第${this.quizIndex + 1}問）`;
    } else {
      study.sections = chapter.sections || [];
      study.subLabel = chapter.title;
    }

    return {
      source: 'study',
      label: `座学・${study.subLabel}`,
      analysis: null,
      chosenDiscardId: null,
      context: { study },
      announce: false,
    };
  }

  pushCoachContext() {
    if (!this.onCoachContextUpdate) return;
    this.onCoachContextUpdate(this.buildStudyContextPayload());
  }

  renderEfficiencyDojo() {
    const subTabs = [
      { id: 'lessons', label: '7ステップ講座' },
      { id: 'shapelab', label: '複合形＆変化ラボ' },
      { id: 'drill', label: '有効牌カウントドリル（6問）' },
    ]
      .map(
        (t) =>
          `<button type="button" class="btn btn-outline btn-sm ${this.dojoTab === t.id ? 'is-active' : ''}" data-dojo-tab="${t.id}">${t.label}</button>`
      )
      .join('');

    let innerHtml = '';

    if (this.dojoTab === 'lessons') {
      innerHtml = EFFICIENCY_LESSONS.map(
        (ls) => `
        <div class="card">
          <div class="flex-row mb-8">
            <span class="pill pill--gold">${ls.step}</span>
            <h3 style="margin:0;font-size:15.5px;">${ls.title}</h3>
          </div>
          <div class="study-callout" style="margin:8px 0 10px;">
            <strong>鉄則：${ls.keyRule}</strong>
          </div>
          <ul style="margin:6px 0 10px;padding-left:20px;font-size:13.2px;">
            ${ls.points.map((pt) => `<li style="margin-bottom:5px;">${pt}</li>`).join('')}
          </ul>
          <div class="yaku-tiles-strip" style="padding:10px;">${renderTileStrip(ls.exampleHand, 'sm')}</div>
          <p class="muted-text" style="margin:4px 0 0;">${ls.exampleCaption}</p>
        </div>
      `
      ).join('');
    } else if (this.dojoTab === 'shapelab') {
      const shape = SHAPE_LAB_ITEMS.find((s) => s.id === this.activeShapeId) || SHAPE_LAB_ITEMS[0];
      const buttons = SHAPE_LAB_ITEMS.map(
        (s) =>
          `<button type="button" class="btn btn-outline btn-xs ${s.id === shape.id ? 'is-active' : ''}" data-shape-id="${s.id}">${s.name}</button>`
      ).join('');

      const drawsHtml = shape.goodDraws
        .map((gd) => {
          const parsed = parseHandString(gd.tile);
          const tid = parsed.ids[0];
          return `
            <div class="shape-draw-row">
              ${renderTileSvg(tid, { size: 'sm' })}
              <div>
                <strong>${tileToShortLabel(tid)} を引くと</strong>
                <div style="font-size:12.5px;color:var(--text-sub);">${gd.result}</div>
              </div>
            </div>
          `;
        })
        .join('');

      innerHtml = `
        <div class="card">
          <h3 style="margin:0 0 8px;font-size:15.5px;">複合形＆変化ラボ</h3>
          <p class="muted-text" style="margin:0 0 10px;">
            実戦で勝率に直結する7つの定番形です。ボタンを切り替えて、どの牌を引くとどう変化するかを確認できます。
          </p>
          <div class="flex-row mb-12">${buttons}</div>

          <div class="mahjong-table" style="padding:14px;margin-bottom:12px;">
            <div class="flex-between mb-8">
              <strong style="font-size:15.5px;color:#fde68a;">${shape.name}</strong>
              <span class="pill pill--emerald">${shape.category}</span>
            </div>
            <div class="hand-row" style="padding:10px 0;">
              ${renderTileStrip(shape.tiles, 'lg')}
            </div>
            <p style="margin:8px 0 0;font-size:13px;text-align:center;color:#f3f6f4;">${shape.summary}</p>
          </div>

          <h4 style="margin:0 0 8px;font-size:13.5px;">有効なツモと変化パターン</h4>
          <div class="shape-draws-grid">${drawsHtml}</div>
        </div>
      `;
    } else {
      // 有効牌カウント特訓ドリル
      const d = UKEIRE_DRILLS[this.ukeDrillIndex];
      const parsed = parseHandString(d.hand13);
      const uke = calculateUkeire(parsed.counts, parsed.counts);
      const optionsHtml = d.options
        .map((opt, idx) => {
          let cls = 'quiz-option';
          if (this.ukeDrillSelected !== null) {
            if (idx === d.answerIdx) cls += ' is-correct';
            else if (idx === this.ukeDrillSelected) cls += ' is-wrong';
          }
          return `<button type="button" class="${cls}" data-uk-opt="${idx}">${idx + 1}. ${opt}</button>`;
        })
        .join('');

      const ukeTilesVisual = uke.ukeireTiles
        .filter((u) => u.remaining > 0)
        .map(
          (u) =>
            `<span class="uke-chip">${renderTileSvg(u.id, { size: 'xs' })}<span>${u.remaining}枚</span></span>`
        )
        .join('');

      innerHtml = `
        <div class="card">
          <div class="flex-between mb-8">
            <h3 style="margin:0;font-size:15.5px;">有効牌カウントドリル（第 ${this.ukeDrillIndex + 1} / ${UKEIRE_DRILLS.length} 問）</h3>
            <button type="button" class="btn btn-primary btn-xs" data-uk-next>次の問題</button>
          </div>
          <p class="muted-text" style="margin:0 0 8px;">
            13枚をブロックに分けて、シャンテン数が進む有効牌の総数を数えてみましょう。
          </p>
          <div class="pill pill--gold mb-8">${d.title}</div>
          <div class="yaku-tiles-strip" style="padding:12px;justify-content:center;">${renderTileStrip(d.hand13, 'md')}</div>
          <p style="font-weight:700;margin:10px 0;">${d.question}</p>
          <div>${optionsHtml}</div>

          ${
            this.ukeDrillSelected !== null
              ? `
            <div class="feedback-banner ${this.ukeDrillSelected === d.answerIdx ? '' : 'is-miss'}">
              <strong>${this.ukeDrillSelected === d.answerIdx ? '正解です' : '不正解（数え方の確認）'}</strong>
              <p style="margin:6px 0 8px;">${d.explanation}</p>
              <div style="font-size:12px;font-weight:700;margin-bottom:6px;">
                有効牌一覧：全 ${uke.ukeireKinds}種 ${uke.ukeireCount}枚
              </div>
              <div class="flex-row">${ukeTilesVisual}</div>
            </div>
          `
              : ''
          }
        </div>
      `;
    }

    return `
      <div class="card">
        <span class="pill pill--emerald mb-8">牌効率カリキュラム</span>
        <h2 style="margin:4px 0 6px;font-size:18px;">牌効率マスター道場</h2>
        <p class="muted-text" style="margin:0 0 12px;">
          基礎理論（7ステップ）→ 複合形の確認 → 有効牌カウントの順に進めると定着しやすくなります。
        </p>
        <div class="flex-row">${subTabs}</div>
      </div>
      ${innerHtml}
    `;
  }

  renderYakuCatalog() {
    const tiers = ['すべて', '必須4役', '1翻', '2翻', '3〜6翻', '役満'];
    const filtered =
      this.yakuFilter === 'すべて'
        ? YAKU_CATALOG
        : YAKU_CATALOG.filter((y) => y.tier === this.yakuFilter);

    const filterBtns = tiers
      .map(
        (t) =>
          `<button type="button" class="btn btn-outline btn-xs ${this.yakuFilter === t ? 'is-active' : ''}" data-yaku-tier="${t}">${t}</button>`
      )
      .join('');

    const cards = filtered
      .map(
        (y) => `
        <div class="yaku-card">
          <div class="yaku-card-head">
            <strong style="font-size:14px;">${y.name}</strong>
            <span class="pill pill--gold" style="padding:2px 8px;font-size:11px;">${y.han}</span>
          </div>
          <div class="flex-row mb-8" style="font-size:12px;color:var(--text-sub);">
            <span>${y.naki}</span>
            <span>／ 実戦頻度: <strong style="color:var(--gold);">${y.freq}</strong></span>
          </div>
          <div class="yaku-tiles-strip">${renderTileStrip(y.example, 'xs')}</div>
          <p style="margin:6px 0 0;font-size:12.5px;color:var(--text-main);">${y.desc}</p>
        </div>
      `
      )
      .join('');

    return `
      <div class="card">
        <h3 style="margin:0 0 8px;">3. 麻雀の役一覧（まずは「必須4役」を完璧に！）</h3>
        <p class="muted-text" style="margin:0 0 12px;">
          実戦の8割以上は「立直・役牌・タンヤオ・平和（＋ツモ・七対子・ホンイツ）」で決まります。まずは必須4役から覚えましょう。
        </p>
        <div class="flex-row mb-12">${filterBtns}</div>
        <div class="yaku-grid">${cards}</div>
      </div>
    `;
  }

  renderScoringLab() {
    const pts = calculatePoints(this.calcHan, this.calcFu, this.calcDealer, this.calcTsumo, this.calcHan >= 13);

    const fus = [20, 25, 30, 40, 50];
    const hans = [1, 2, 3, 4];
    const tableRows = fus
      .map((fu) => {
        const cols = hans
          .map((han) => {
            if (fu === 20 && (!this.calcTsumo || han === 1)) return '<td class="muted-text">-</td>';
            if (fu === 25 && (han === 1 || (han === 2 && this.calcTsumo))) return '<td class="muted-text">-</td>';
            const r = calculatePoints(han, fu, this.calcDealer, this.calcTsumo);
            return `<td><strong>${r.text}</strong>${r.limitName ? `<br><span style="font-size:10px;color:var(--gold);">${r.limitName}</span>` : ''}</td>`;
          })
          .join('');
        return `<tr><td><strong>${fu}符</strong></td>${cols}</tr>`;
      })
      .join('');

    const q = SCORING_QUIZZES[this.quizIndex];
    const optionsHtml = q.options
      .map((opt, idx) => {
        let cls = 'quiz-option';
        if (this.quizSelected !== null) {
          if (idx === q.answerIdx) cls += ' is-correct';
          else if (idx === this.quizSelected) cls += ' is-wrong';
        }
        return `<button type="button" class="${cls}" data-quiz-opt="${idx}">${idx + 1}. ${opt}</button>`;
      })
      .join('');

    return `
      <div class="card">
        <h3 style="margin:0 0 8px;">4. 点数計算マスター講座＆シミュレーター</h3>
        <div class="study-callout">
          <strong>覚えるべき「よく出る符」はこの4つだけ！</strong>
          ・<strong>20符</strong>：平和（ピンフ）ツモ専用（例：子3翻20符＝700/1,300）
          ・<strong>25符</strong>：七対子（チートイツ）専用（例：子ロン 1,600 → 3,200 → 6,400）
          ・<strong>30符</strong>：最も標準的！（ピンフロン、鳴き手の多く）子ロン 1,000 → 2,000 → 3,900 → 7,700
          ・<strong>40符</strong>：門前ロンで暗刻やカンチャン・単騎が1つでも付くと40符！子ロン 1,300 → 2,600 → 5,200 → 満貫8,000
        </div>

        <h4 style="margin:14px 0 8px;">点数計算機</h4>
        <div class="calc-controls">
          <div>
            <label class="form-label">翻数（ハン）</label>
            <select id="calc-han" class="text-input">
              ${[1, 2, 3, 4, 5, 6, 7, 8, 11, 13]
                .map(
                  (h) =>
                    `<option value="${h}" ${this.calcHan === h ? 'selected' : ''}>${h}翻${
                      h === 5 ? ' (満貫)' : h === 6 ? ' (跳満)' : h === 8 ? ' (倍満)' : h === 11 ? ' (三倍満)' : h === 13 ? ' (役満)' : ''
                    }</option>`
                )
                .join('')}
            </select>
          </div>
          <div>
            <label class="form-label">符数（フ）</label>
            <select id="calc-fu" class="text-input">
              ${[20, 25, 30, 40, 50, 60, 70]
                .map((f) => `<option value="${f}" ${this.calcFu === f ? 'selected' : ''}>${f}符</option>`)
                .join('')}
            </select>
          </div>
          <div>
            <label class="form-label">親 / 子</label>
            <select id="calc-dealer" class="text-input">
              <option value="0" ${!this.calcDealer ? 'selected' : ''}>子（南・西・北家）</option>
              <option value="1" ${this.calcDealer ? 'selected' : ''}>親（東家・1.5倍）</option>
            </select>
          </div>
          <div>
            <label class="form-label">アガリ方</label>
            <select id="calc-tsumo" class="text-input">
              <option value="0" ${!this.calcTsumo ? 'selected' : ''}>ロン</option>
              <option value="1" ${this.calcTsumo ? 'selected' : ''}>ツモ</option>
            </select>
          </div>
        </div>

        <div class="score-result-box">
          <div class="muted-text">${this.calcDealer ? '親' : '子'}・${this.calcTsumo ? 'ツモ' : 'ロン'}・${this.calcHan}翻 ${this.calcHan >= 5 ? '' : `${this.calcFu}符`} ${pts.limitName ? `【${pts.limitName}】` : ''}</div>
          ${
            this.calcHan < 5 &&
            ((this.calcFu === 20 && (!this.calcTsumo || this.calcHan === 1)) ||
              (this.calcFu === 25 && (this.calcHan === 1 || (this.calcHan === 2 && this.calcTsumo))))
              ? `<div class="score-big" style="font-size:18px;color:var(--text-sub);">ルール上存在しない組み合わせ</div>
                 <div style="font-size:12px;color:var(--text-sub);">${
                   this.calcFu === 20
                     ? '※20符は平和ツモ（2翻以上）専用の符です'
                     : this.calcHan === 2 && this.calcTsumo
                     ? '※七対子ツモは門前ツモ(1翻)が必ず付くため3翻以上のみ存在します'
                     : '※25符（七対子）は2翻以上のみ存在します'
                 }</div>`
              : `<div class="score-big">${pts.text}</div>
                 <div style="font-size:12px;color:var(--text-sub);">合計収入：${pts.total.toLocaleString()}点</div>`
          }
        </div>

        <h4 style="margin:14px 0 8px;">点数早見表（${this.calcDealer ? '親' : '子'}・${this.calcTsumo ? 'ツモ' : 'ロン'}）</h4>
        <div style="overflow-x:auto;">
          <table class="analysis-table">
            <thead>
              <tr><th>符 ＼ 翻</th><th>1翻</th><th>2翻</th><th>3翻</th><th>4翻</th></tr>
            </thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="flex-between mb-8">
          <h4 style="margin:0;">点数計算クイズ（第 ${this.quizIndex + 1} / ${SCORING_QUIZZES.length} 問）</h4>
          <button type="button" class="btn btn-outline btn-xs" data-quiz-next>次のクイズ</button>
        </div>
        <div class="yaku-tiles-strip">${renderTileStrip(q.hand, 'sm')}</div>
        <p style="font-weight:700;margin:8px 0 10px;">${q.question}</p>
        <div>${optionsHtml}</div>
        ${
          this.quizSelected !== null
            ? `<div class="feedback-banner ${this.quizSelected === q.answerIdx ? '' : 'is-miss'}">
                 <strong>${this.quizSelected === q.answerIdx ? '◎ 正解！' : '✕ 惜しい！'}</strong> ${q.explanation}
               </div>`
            : ''
        }
      </div>
    `;
  }

  renderChapterBody(chapter) {
    if (chapter.isEfficiencyDojo) return this.renderEfficiencyDojo();
    if (chapter.isYakuCatalog) return this.renderYakuCatalog();
    if (chapter.isScoringLab) return this.renderScoringLab();

    const sectionsHtml = chapter.sections
      .map((sec) => {
        const paras = (sec.body || []).map((p) => `<p style="margin:0 0 8px;font-size:13.5px;">${p}</p>`).join('');
        const bullets = sec.bullets
          ? `<ul style="margin:6px 0 10px;padding-left:20px;font-size:13.2px;">${sec.bullets
              .map((b) => `<li style="margin-bottom:5px;">${b}</li>`)
              .join('')}</ul>`
          : '';
        const callout = sec.callout
          ? `<div class="study-callout"><strong>${sec.callout.title}</strong>\n${sec.callout.text}</div>`
          : '';
        const example = sec.exampleHand
          ? `
            <div class="yaku-tiles-strip" style="padding:10px;">${renderTileStrip(sec.exampleHand, 'sm')}</div>
            <p class="muted-text" style="margin:4px 0 0;">${sec.exampleCaption || ''}</p>
          `
          : '';
        return `
          <div class="card">
            <h3 style="margin:0 0 10px;font-size:15.5px;color:var(--accent);">${sec.heading}</h3>
            ${paras}
            ${bullets}
            ${callout}
            ${example}
          </div>
        `;
      })
      .join('');

    return `
      <div class="card">
        <span class="pill pill--emerald mb-8">${chapter.badge}</span>
        <h2 style="margin:4px 0 6px;font-size:18px;">${chapter.title}</h2>
        <p class="muted-text" style="margin:0;">${chapter.summary}</p>
      </div>
      ${sectionsHtml}
    `;
  }

  render() {
    const chapter = STUDY_CHAPTERS.find((c) => c.id === this.activeChapterId) || STUDY_CHAPTERS[0];

    const navHtml = STUDY_CHAPTERS.map(
      (c) => `
        <button type="button" class="study-nav-btn ${c.id === chapter.id ? 'is-active' : ''}" data-study-ch="${c.id}">
          <span class="study-nav-badge">${c.badge}</span>
          <div style="font-size:13px;font-weight:700;">${c.title}</div>
        </button>
      `
    ).join('');

    this.container.innerHTML = `
      <div class="study-layout">
        <div class="study-sidebar">${navHtml}</div>
        <div>${this.renderChapterBody(chapter)}</div>
      </div>
    `;

    this.bindEvents();
    if (this.isActive) {
      this.pushCoachContext();
    }
  }

  bindEvents() {
    this.container.querySelectorAll('[data-study-ch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeChapterId = btn.dataset.studyCh;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-dojo-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.dojoTab = btn.dataset.dojoTab;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-shape-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeShapeId = btn.dataset.shapeId;
        this.render();
      });
    });

    this.container.querySelectorAll('[data-uk-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.ukeDrillSelected !== null) return;
        this.ukeDrillSelected = Number(btn.dataset.ukOpt);
        this.render();
      });
    });

    const ukNext = this.container.querySelector('[data-uk-next]');
    if (ukNext) {
      ukNext.addEventListener('click', () => {
        this.ukeDrillIndex = (this.ukeDrillIndex + 1) % UKEIRE_DRILLS.length;
        this.ukeDrillSelected = null;
        this.render();
      });
    }

    this.container.querySelectorAll('[data-yaku-tier]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.yakuFilter = btn.dataset.yakuTier;
        this.render();
      });
    });

    const hanEl = this.container.querySelector('#calc-han');
    if (hanEl) {
      hanEl.addEventListener('change', (e) => {
        this.calcHan = Number(e.target.value);
        this.render();
      });
    }
    const fuEl = this.container.querySelector('#calc-fu');
    if (fuEl) {
      fuEl.addEventListener('change', (e) => {
        this.calcFu = Number(e.target.value);
        this.render();
      });
    }
    const dealerEl = this.container.querySelector('#calc-dealer');
    if (dealerEl) {
      dealerEl.addEventListener('change', (e) => {
        this.calcDealer = e.target.value === '1';
        this.render();
      });
    }
    const tsumoEl = this.container.querySelector('#calc-tsumo');
    if (tsumoEl) {
      tsumoEl.addEventListener('change', (e) => {
        this.calcTsumo = e.target.value === '1';
        this.render();
      });
    }

    this.container.querySelectorAll('[data-quiz-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.quizSelected !== null) return;
        this.quizSelected = Number(btn.dataset.quizOpt);
        this.render();
      });
    });

    const nextQuiz = this.container.querySelector('[data-quiz-next]');
    if (nextQuiz) {
      nextQuiz.addEventListener('click', () => {
        this.quizIndex = (this.quizIndex + 1) % SCORING_QUIZZES.length;
        this.quizSelected = null;
        this.render();
      });
    }
  }
}
