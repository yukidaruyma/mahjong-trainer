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
    this.study = new StudyView(document.getElementById('tab-study'));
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
      const model = !raw.model || deprecated.has(raw.model) ? 'gemini-3.5-flash-lite' : raw.model;
      return {
        apiKey: raw.apiKey || '',
        model,
      };
    } catch {
      return { apiKey: '', model: 'gemini-3.5-flash-lite' };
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
        this.match4.setActive(target === 'match4');
        this.renderQuickChips(target);
      });
    });
  }

  renderQuickChips(tabName) {
    const container = document.getElementById('coach-quick-chips');
    const chips = tabName === 'match4' ? QUICK_CHIPS_MATCH4 : QUICK_CHIPS_EFFICIENCY;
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
      const prompt = buildGeminiPrompt(
        typed || 'ここで何を切るのが一番良いですか？理由と今後の手組みのコツを教えてください。',
        this.coachState.analysis,
        this.coachState.chosenDiscardId,
        this.coachState.context
      );
      try {
        await navigator.clipboard.writeText(prompt);
        this.showToast('📋 正確な局面データをコピーしました！Geminiに貼り付けて質問できます');
      } catch {
        // clipboard API非対応時のフォールバック
        const ta = document.createElement('textarea');
        ta.value = prompt;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        this.showToast('📋 コピーしました！Geminiに貼り付けて質問できます');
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
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  updateCoachContext(ctx) {
    this.coachState = ctx;
    this.contextBarEl.textContent = `対象局面：${ctx.label}`;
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

  async handleUserQuestion(question) {
    if (this.isSending) return;
    this.appendMessage('user', question);

    if (!this.coachState) {
      this.appendMessage('ai', 'まずは「一人麻雀」か「何切るドリル」で手牌を開いてみてください！');
      return;
    }

    // APIキーが設定されていればGemini API（無料枠・マルチターン会話）に送信、未設定なら無料内蔵会話コーチが即答
    if (this.settings.apiKey) {
      this.isSending = true;
      const loadingEl = this.appendMessage('ai', '⏳ Geminiコーチが局面データをもとに回答を作成中...', false);
      try {
        const systemContext = buildSituationContextText(
          this.coachState.analysis,
          this.coachState.chosenDiscardId,
          this.coachState.context
        );
        const reply = await askGeminiApi({
          apiKey: this.settings.apiKey,
          model: this.settings.model,
          systemContext,
          history: this.chatHistory.slice(0, -1),
          userQuestion: question,
        });
        loadingEl.innerHTML = this.formatMarkdownLight(reply);
        this.chatHistory.push({ role: 'ai', text: reply });
      } catch (err) {
        const fallback = answerLocalQuestion(
          question,
          this.coachState.analysis,
          this.coachState.chosenDiscardId,
          this.coachState.context
        );
        const msg = `⚠️ ${err.message}\n（代わりに無料内蔵コーチが回答します）\n\n${fallback}`;
        loadingEl.innerHTML = this.formatMarkdownLight(msg);
        this.chatHistory.push({ role: 'ai', text: msg });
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
      this.appendMessage('ai', reply);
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

  appendMessage(role, text, recordHistory = true) {
    const div = document.createElement('div');
    div.className = `chat-msg chat-msg--${role}`;
    div.innerHTML = this.formatMarkdownLight(text);
    this.messagesEl.appendChild(div);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    if (recordHistory) {
      this.chatHistory.push({ role, text });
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
