/**
 * メインアプリコントローラ
 * - タブ切替（一人麻雀 / 何切る / 座学 / 4人対局）
 * - 常駐AI麻雀コーチパネル（無料内蔵コーチ + Gemini API無料枠 + ワンクリックGemini相談プロンプトコピー）
 * - 設定モーダル・自由手牌モーダル管理
 */

import {
  answerLocalQuestion,
  askGeminiApi,
  buildGeminiPrompt,
  buildSituationContextText,
  explainAnalysis,
} from '../coach/coach.js';
import { SoloTrainer } from './soloView.js';
import { NanikiruTrainer } from './nanikiruView.js';
import { StudyView } from './studyView.js';
import { Match4View } from './match4View.js';

const SETTINGS_KEY = 'janri_ai_settings_v1';

const QUICK_CHIPS_EFFICIENCY = [
  { q: '1つ前に切った牌を評価して', label: '1つ前の打牌を評価' },
  { q: 'なんでこれを打つのが良いの？', label: 'なんでこれが良いの？' },
  { q: '5ブロックで見るとどうなる？', label: '5ブロックで見ると？' },
  { q: '有効牌（嬉しいツモ）を教えて', label: '有効牌を教えて' },
  { q: '他の候補トップ5を比較して', label: '他の候補と比較' },
];

const QUICK_CHIPS_MATCH4 = [
  { q: '1つ前に切った牌を評価して', label: '1つ前の打牌を評価' },
  { q: 'ここは押すべき？オリるべき？', label: '押すべき？オリるべき？' },
  { q: '一番安全な牌はどれ？', label: '一番安全な牌は？' },
  { q: 'なんでこれを打つのが良いの？', label: 'なんでこれが良いの？' },
  { q: '鳴き・リーチはどう判断する？', label: '鳴き・リーチ判断' },
];

function getStudyQuickChips(study) {
  if (!study || study.chapterId === 'efficiency') {
    if (study?.dojoTab === 'shapelab') {
      return [
        { q: '今見ている複合形のポイントを教えて', label: 'この形のポイント' },
        { q: 'どの牌を引くと強い形に変化する？', label: '変化パターンを解説' },
        { q: '他の複合形7パターンをまとめて', label: '全複合形まとめ' },
        { q: '二度受けの罠を教えて', label: '二度受けとは？' },
      ];
    }
    if (study?.dojoTab === 'drill') {
      return [
        { q: '答えを見ずに数え方のヒントを教えて', label: '数え方のヒント' },
        { q: 'この問題の有効牌と解説を教えて', label: 'この問題の解説' },
        { q: '牌効率マスター道場のまとめを教えて', label: '道場の全体まとめ' },
      ];
    }
    return [
      { q: '牌効率マスター道場のまとめを教えて', label: '道場の全体まとめ' },
      { q: '5ブロック理論をわかりやすく教えて', label: '5ブロック理論' },
      { q: 'なぜ3・7の孤立牌が最強なの？', label: 'なぜ3・7が最強？' },
      { q: '二度受けの罠を教えて', label: '二度受けの罠' },
      { q: '受け入れ枚数と良形率はどっちが大事？', label: '枚数 vs 良形率' },
    ];
  }
  if (study.chapterId === 'essence') {
    return [
      { q: '麻雀が「強い」とは？ポイントを教えて', label: '強さの本質' },
      { q: '強者のスタッツ目安（和了率・放銃率）を教えて', label: '強者のスタッツ目安' },
      { q: '麻雀の5大能力を教えて', label: '5大能力とは？' },
    ];
  }
  if (study.chapterId === 'yaku') {
    return [
      { q: 'まず覚えるべき必須4役を教えて', label: '必須4役を解説' },
      { q: '鳴いても成立する主な役は？', label: '鳴きOKの役' },
      { q: '平和（ピンフ）の条件を詳しく教えて', label: '平和の条件' },
      { q: '混一色（ホンイツ）の狙い方を教えて', label: 'ホンイツ解説' },
    ];
  }
  if (study.chapterId === 'scoring') {
    return [
      { q: 'よく出る4つの符の覚え方を教えて', label: '4つの符の覚え方' },
      { q: '今の点数計算クイズのヒントを教えて', label: 'クイズのヒント' },
      { q: '今の点数計算クイズの解説を教えて', label: 'クイズの解説' },
    ];
  }
  return [
    { q: 'ベタオリの安全度ランキングを教えて', label: '安全度ランキング' },
    { q: '押し引きの3原則をわかりやすく教えて', label: '押し引き3原則' },
    { q: '筋（スジ）とは？', label: '筋（スジ）とは？' },
    { q: '壁（ノーチャンス）とは？', label: '壁（カベ）とは？' },
  ];
}

class MahjongTrainerApp {
  constructor() {
    this.settings = this.loadSettings();
    this.coachState = null;
    this.chatHistory = [];
    this.isSending = false;

    this.initCoachUi();
    this.initTabs();
    this.initModals();
    this.initMobileDrawer();
    this.initFullscreen();
    this.registerServiceWorker();

    // 各タブ初期化
    this.solo = new SoloTrainer(document.getElementById('tab-solo'), (ctx) =>
      this.updateCoachContext(ctx)
    );
    this.nanikiru = new NanikiruTrainer(document.getElementById('tab-nanikiru'), (ctx) =>
      this.updateCoachContext(ctx)
    );
    this.study = new StudyView(document.getElementById('tab-study'), (ctx) =>
      this.updateCoachContext(ctx)
    );
    this.match4 = new Match4View(document.getElementById('tab-match4'), (ctx) =>
      this.updateCoachContext(ctx)
    );

    // 初期状態は一人麻雀をコーチに連携
    this.solo.pushCoachContext(null, false);
    this.renderQuickChips('solo');
    this.appendMessage(
      'ai',
      '現在の手牌や直前の打牌について質問できます。\n例：「何で西がだめなの？」「3pと7sの違いは？」「5ブロックで見ると？」\n※右上の「局面コピー」から普段のGemini画面へそのまま貼り付けて相談することもできます。'
    );
  }

  loadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      const deprecated = new Set(['gemini-2.5-flash', 'gemini-2.0-flash', '']);
      const model = !raw.model || deprecated.has(raw.model) ? 'gemini-3.5-flash' : raw.model;
      return {
        apiKey: raw.apiKey || '',
        model,
      };
    } catch {
      return { apiKey: '', model: 'gemini-3.5-flash' };
    }
  }

  saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // ignore
    }
    this.updateCoachModeBadge();
  }

  updateCoachModeBadge() {
    const badge = document.getElementById('coach-mode-badge');
    if (this.settings.apiKey) {
      badge.textContent = `Gemini API 連携中（${this.settings.model}）`;
      badge.style.color = '#1d5fa7';
    } else {
      badge.textContent = '内蔵解説モード（無料）';
      badge.style.color = '#1b5e3c';
    }
  }

  initTabs() {
    const tabs = document.querySelectorAll('.nav-tab');
    const panels = document.querySelectorAll('.tab-panel');
    tabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        tabs.forEach((t) => t.classList.toggle('is-active', t === btn));
        panels.forEach((p) => p.classList.toggle('is-active', p.id === `tab-${target}`));

        if (target === 'solo') this.solo.pushCoachContext(null, false);
        if (target === 'nanikiru') this.nanikiru.pushCoachContext(false);
        this.study.setActive(target === 'study');
        this.match4.setActive(target === 'match4');
        this.renderQuickChips(target, target === 'study' ? this.coachState?.context?.study : null);
      });
    });
  }

  renderQuickChips(tabName, studyCtx = null) {
    const container = document.getElementById('coach-quick-chips');
    const chips =
      tabName === 'match4'
        ? QUICK_CHIPS_MATCH4
        : tabName === 'study'
        ? getStudyQuickChips(studyCtx || this.coachState?.context?.study)
        : QUICK_CHIPS_EFFICIENCY;
    container.innerHTML = chips
      .map((c) => `<button type="button" class="chip" data-q="${c.q}">${c.label}</button>`)
      .join('');
    container.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        this.handleUserQuestion(chip.dataset.q);
      });
    });
  }

  initCoachUi() {
    this.messagesEl = document.getElementById('coach-messages');
    this.contextBarEl = document.getElementById('coach-context-bar');
    this.inputEl = document.getElementById('coach-input');
    this.updateCoachModeBadge();

    // 自由入力フォーム送信
    document.getElementById('coach-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = this.inputEl.value.trim();
      if (!q) return;
      this.inputEl.value = '';
      this.handleUserQuestion(q);
    });

    // ワンクリック Gemini相談プロンプトコピー（APIキー不要・完全無料）
    document.getElementById('btn-copy-gemini').addEventListener('click', async () => {
      if (!this.coachState) {
        this.showToast('解析中の局面がありません');
        return;
      }
      const typed = this.inputEl.value.trim();
      const isStudy = this.coachState.source === 'study' || Boolean(this.coachState.context?.study);
      const defaultPrompt = isStudy
        ? `現在開いている「${this.coachState.context?.study?.subLabel || this.coachState.label}」について、初心者にも分かりやすくポイントを教えてください。`
        : 'ここで何を切るのが一番良いですか？理由と今後の手組みのコツを教えてください。';
      const prompt = buildGeminiPrompt(
        typed || defaultPrompt,
        this.coachState.analysis,
        this.coachState.chosenDiscardId,
        this.coachState.context
      );
      try {
        await navigator.clipboard.writeText(prompt);
        this.showToast(
          isStudy
            ? '座学ページの学習内容をコピーしました。Geminiに貼り付けて質問できます'
            : '正確な局面データをコピーしました。Geminiに貼り付けて質問できます'
        );
      } catch {
        // clipboard API非対応時のフォールバック
        const ta = document.createElement('textarea');
        ta.value = prompt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        this.showToast('コピーしました。Geminiに貼り付けて質問できます');
      }
    });
  }

  initModals() {
    const settingsModal = document.getElementById('settings-modal');
    const customModal = document.getElementById('custom-hand-modal');
    const mobileGuideModal = document.getElementById('mobile-guide-modal');
    const apiKeyInput = document.getElementById('gemini-api-key');
    const modelSelect = document.getElementById('gemini-model-select');

    document.getElementById('btn-open-mobile-guide').addEventListener('click', () => {
      mobileGuideModal.hidden = false;
      this.loadLanNetworkInfo();
    });

    document.getElementById('btn-open-settings').addEventListener('click', () => {
      apiKeyInput.value = this.settings.apiKey;
      modelSelect.value = this.settings.model;
      settingsModal.hidden = false;
    });

    document.getElementById('btn-save-settings').addEventListener('click', () => {
      this.settings.apiKey = apiKeyInput.value.trim();
      this.settings.model = modelSelect.value;
      this.saveSettings();
      settingsModal.hidden = true;
      this.showToast(
        this.settings.apiKey
          ? 'Gemini API連携を保存しました！'
          : '無料内蔵コーチモードに設定しました'
      );
    });

    document.getElementById('btn-clear-api-key').addEventListener('click', () => {
      apiKeyInput.value = '';
      this.settings.apiKey = '';
      this.saveSettings();
      settingsModal.hidden = true;
      this.showToast('APIキーを削除し、無料内蔵コーチに戻しました');
    });

    // 自由手牌読み込み
    document.getElementById('btn-apply-custom-hand').addEventListener('click', () => {
      const handStr = document.getElementById('custom-hand-input').value;
      const doraStr = document.getElementById('custom-dora-input').value;
      const errEl = document.getElementById('custom-hand-error');
      errEl.textContent = '';
      try {
        this.solo.loadCustomHand(handStr, doraStr);
        customModal.hidden = true;
        this.showToast('自由手牌を読み込みました！');
      } catch (err) {
        errEl.textContent = err.message;
      }
    });

    // モーダル閉じる
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settingsModal.hidden = true;
        customModal.hidden = true;
        mobileGuideModal.hidden = true;
      });
    });

    [settingsModal, customModal, mobileGuideModal].forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m) m.hidden = true;
      });
    });
  }

  initMobileDrawer() {
    this.coachPanelEl = document.getElementById('coach-panel');
    this.drawerBackdropEl = document.getElementById('coach-drawer-backdrop');
    const openBtn = document.getElementById('btn-mobile-coach-fab');
    const closeBtn = document.getElementById('btn-close-coach-drawer');

    const openDrawer = () => {
      this.coachPanelEl.classList.add('is-open');
      this.drawerBackdropEl.hidden = false;
    };
    const closeDrawer = () => {
      this.coachPanelEl.classList.remove('is-open');
      this.drawerBackdropEl.hidden = true;
    };

    this.openCoachDrawer = openDrawer;
    openBtn.addEventListener('click', openDrawer);
    closeBtn.addEventListener('click', closeDrawer);
    this.drawerBackdropEl.addEventListener('click', closeDrawer);
  }

  async loadLanNetworkInfo() {
    const listEl = document.getElementById('lan-url-list');
    try {
      const res = await fetch('./api/network-info');
      if (!res.ok) throw new Error('static');
      const data = await res.json();
      if (!data.urls || data.urls.length === 0) {
        listEl.innerHTML = `<div class="muted-text">LAN IPが検出できませんでした（Wi-Fi接続をご確認ください）</div>`;
        return;
      }
      listEl.innerHTML = data.urls
        .map(
          (u) => `
          <div class="lan-url-pill">
            <span>${this.escapeHtml(u)}</span>
            <button type="button" class="btn btn-gold btn-xs" data-copy-url="${this.escapeHtml(u)}">コピー</button>
          </div>
        `
        )
        .join('');
      listEl.querySelectorAll('[data-copy-url]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(btn.dataset.copyUrl);
            this.showToast('URLをコピーしました！スマホに送って開けます');
          } catch {
            this.showToast(btn.dataset.copyUrl);
          }
        });
      });
    } catch {
      // GitHub Pages / Netlify等の静的公開環境で開いている場合
      const curUrl = window.location.href;
      listEl.innerHTML = `
        <div class="lan-url-pill">
          <span>${this.escapeHtml(curUrl)}</span>
          <button type="button" class="btn btn-gold btn-xs" id="btn-copy-cur-url">コピー</button>
        </div>
        <div class="muted-text" style="font-size:11.5px;">すでにWeb公開URLで動作中です！そのままスマホ・タブレットから開けます。</div>
      `;
      const btn = document.getElementById('btn-copy-cur-url');
      if (btn) {
        btn.addEventListener('click', async () => {
          await navigator.clipboard.writeText(curUrl).catch(() => {});
          this.showToast('URLをコピーしました！');
        });
      }
    }
  }

  initFullscreen() {
    const toggleBtn = document.getElementById('btn-toggle-fullscreen');
    const exitFloatBtn = document.getElementById('btn-exit-fullscreen-float');

    const getNativeFsEl = () =>
      document.fullscreenElement || document.webkitFullscreenElement || null;

    const syncUi = () => {
      const isFs = Boolean(getNativeFsEl()) || document.body.classList.contains('is-fullscreen-mode');
      toggleBtn.textContent = isFs ? '全画面解除' : '全画面';
      toggleBtn.classList.toggle('is-active', isFs);
      exitFloatBtn.hidden = !isFs;
    };

    const enterFullscreen = async () => {
      document.body.classList.add('is-fullscreen-mode');
      const root = document.documentElement;
      const req = root.requestFullscreen || root.webkitRequestFullscreen;
      if (req) {
        try {
          await req.call(root);
        } catch {
          // Fullscreen API が制限される端末（iOS Safari等）はアプリ内拡大モードで継続
        }
      }
      syncUi();
    };

    const exitFullscreen = async () => {
      document.body.classList.remove('is-fullscreen-mode');
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (getNativeFsEl() && exit) {
        try {
          await exit.call(document);
        } catch {
          // ignore
        }
      }
      syncUi();
    };

    toggleBtn.addEventListener('click', () => {
      const isFs = Boolean(getNativeFsEl()) || document.body.classList.contains('is-fullscreen-mode');
      if (isFs) exitFullscreen();
      else enterFullscreen();
    });

    exitFloatBtn.addEventListener('click', exitFullscreen);

    // ESCキー等でブラウザ側から全画面が解除されたときにUIを同期
    const onFsChange = () => {
      if (!getNativeFsEl()) {
        document.body.classList.remove('is-fullscreen-mode');
      }
      syncUi();
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) return;
        const key = 'janri_sw_reloaded_v35';
        try {
          if (sessionStorage.getItem(key)) return;
          sessionStorage.setItem(key, '1');
        } catch {
          // ignore
        }
        window.location.reload();
      });
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }
  }

  updateCoachContext(ctx) {
    this.coachState = ctx;
    const isStudy = ctx.source === 'study' || Boolean(ctx.context?.study);
    this.contextBarEl.textContent = isStudy ? `対象：${ctx.label}` : `対象局面：${ctx.label}`;
    const copyBtn = document.getElementById('btn-copy-gemini');
    if (copyBtn) {
      copyBtn.textContent = isStudy ? '内容コピー' : '局面コピー';
      copyBtn.title = isStudy
        ? '現在開いている座学コンテンツをコピーしてGemini等に貼り付けできます'
        : '現在の手牌と計算データをコピーしてGemini等に貼り付けできます';
    }
    if (this.inputEl) {
      this.inputEl.placeholder = isStudy
        ? '例：STEP 2を詳しく / なぜ3・7が最強？ / 中ぶくれ形とは？'
        : '例：何で西がだめなの？ / 3pと7sの違いは？';
    }
    if (isStudy) {
      this.renderQuickChips('study', ctx.context?.study);
    }
    if (ctx.announce) {
      const autoText = explainAnalysis(ctx.analysis, ctx.chosenDiscardId, ctx.context);
      this.appendMessage('ai', `【局面解説：${ctx.label}】\n${autoText}`);
    }
    if (ctx.openDrawer && window.innerWidth <= 1120 && this.openCoachDrawer) {
      this.openCoachDrawer();
    }
    if (ctx.autoAsk) {
      this.handleUserQuestion(ctx.autoAsk);
    }
  }

  computeContextKey(coachState, question = '') {
    if (!coachState) return 'none';
    if (coachState.source === 'study' || coachState.context?.study) {
      const st = coachState.context?.study || {};
      return `study:${st.chapterId || 'top'}:${st.dojoTab || ''}`;
    }
    const ctx = coachState.context || {};
    const sigTiles = (tiles) =>
      (tiles || [])
        .map((t) => (typeof t === 'number' ? t : `${t.id}${t.isRed ? 'r' : ''}`))
        .join(',');
    const isPrevEval = Boolean(
      ctx.lastDiscard &&
        /(1つ前|一つ前|直前|さっき|前の打牌|この1打|振り返)/.test(String(question || ''))
    );
    if (isPrevEval) {
      const ld = ctx.lastDiscard;
      return `prev:${coachState.source || 'game'}:${ld.turn}:${ld.tileId}:${sigTiles(ld.context?.handTiles)}`;
    }
    const m4 = ctx.match4;
    return `hand:${coachState.source || 'game'}:${m4?.roundTitle || ''}:${ctx.turn || ''}:${m4?.phase || ''}:${sigTiles(ctx.handTiles)}`;
  }

  async handleUserQuestion(question) {
    if (this.isSending) return;
    const currentScope = this.coachState?.source === 'study' || this.coachState?.context?.study ? 'study' : 'game';
    const contextKey = this.computeContextKey(this.coachState, question);
    this.appendMessage('user', question, true, currentScope, contextKey);

    if (!this.coachState) {
      this.appendMessage(
        'ai',
        'まずは「一人麻雀」「何切るドリル」「座学・役・点数」などのタブを開いてみてください！',
        true,
        currentScope,
        contextKey
      );
      return;
    }

    // APIキーが設定されていればGemini API（無料枠・マルチターン会話＋自動検算ガード）に送信、未設定なら無料内蔵会話コーチが即答
    if (this.settings.apiKey) {
      this.isSending = true;
      const loadingMsg =
        currentScope === 'study'
          ? 'Geminiコーチが座学コンテンツをもとに回答を作成中...'
          : 'Geminiコーチが局面データをもとに回答を作成中...';
      const loadingEl = this.appendMessage('ai', loadingMsg, false, currentScope, contextKey);
      try {
        const systemContext = buildSituationContextText(
          this.coachState.analysis,
          this.coachState.chosenDiscardId,
          this.coachState.context
        );
        // 別の局・別巡目・別問題・別タブの過去会話で誤誘導されないよう、同一局面キーの履歴のみ渡す
        const scopedHistory = this.chatHistory
          .slice(0, -1)
          .filter((m) => m.contextKey === contextKey);
        const reply = await askGeminiApi({
          apiKey: this.settings.apiKey,
          model: this.settings.model,
          systemContext,
          history: scopedHistory,
          userQuestion: question,
          auditContext: {
            analysis: this.coachState.analysis,
            context: this.coachState.context,
            userQuestion: question,
          },
        });
        loadingEl.innerHTML = this.formatMarkdownLight(reply);
        this.chatHistory.push({ role: 'ai', text: reply, scope: currentScope, contextKey });
      } catch (err) {
        const fallback = answerLocalQuestion(
          question,
          this.coachState.analysis,
          this.coachState.chosenDiscardId,
          this.coachState.context
        );
        const msg = `⚠️ ${err.message}\n（代わりに無料内蔵コーチが回答します）\n\n${fallback}`;
        loadingEl.innerHTML = this.formatMarkdownLight(msg);
        this.chatHistory.push({ role: 'ai', text: msg, scope: currentScope, contextKey });
      } finally {
        this.isSending = false;
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      }
    } else {
      const reply = answerLocalQuestion(
        question,
        this.coachState.analysis,
        this.coachState.chosenDiscardId,
        this.coachState.context
      );
      this.appendMessage('ai', reply, true, currentScope, contextKey);
    }
  }

  escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  formatMarkdownLight(text) {
    const escaped = this.escapeHtml(text);
    return escaped
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`(.+?)`/g, '<code>$1</code>');
  }

  appendMessage(role, text, recordHistory = true, scope = 'game', contextKey = 'none') {
    const div = document.createElement('div');
    div.className = `chat-msg chat-msg--${role}`;
    div.innerHTML = this.formatMarkdownLight(text);
    this.messagesEl.appendChild(div);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    if (recordHistory) {
      this.chatHistory.push({ role, text, scope, contextKey });
      if (this.chatHistory.length > 24) this.chatHistory.shift();
    }
    return div;
  }

  showToast(msg) {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 3200);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new MahjongTrainerApp();
});
