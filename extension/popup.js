import {
  DEFAULT_UI_LANG,
  UI_LANG_STORAGE_KEY,
  UI_STRINGS,
  escapeHtml,
  formatLogTime,
  loadUiLang,
  logTimestampMs,
  normalizeLang,
  saveUiLang,
} from './i18n.js';

const subsEl = document.getElementById('subs');
const recentLogsEl = document.getElementById('recentLogs');
const recentCountEl = document.getElementById('recentCount');
const recentTitleEl = document.getElementById('recentTitle');
const connectionsTitleEl = document.getElementById('connectionsTitle');
const settingsSubsEl = document.getElementById('settingsSubs');
const verEl = document.getElementById('ver');
const homeViewEl = document.getElementById('homeView');
const settingsViewEl = document.getElementById('settingsView');
const homeHeaderActionsEl = document.getElementById('homeHeaderActions');
const settingsHeaderActionsEl = document.getElementById('settingsHeaderActions');
const openPanelBtn = document.getElementById('openPanel');
const openSettingsBtn = document.getElementById('openSettings');
const backHomeBtn = document.getElementById('backHome');
const langLabelEl = document.getElementById('langLabel');
const langHintEl = document.getElementById('langHint');
const langSelectEl = document.getElementById('langSelect');
const portsTitleEl = document.getElementById('portsTitle');

let activeView = 'home';
let currentLang = DEFAULT_UI_LANG;

function t() {
  return UI_STRINGS[currentLang] || UI_STRINGS.en;
}

function pillClass(sub) {
  if (!sub.enabled || !sub.connected) return 'off';
  return sub.state === 'running' ? 'run' : 'ok';
}

function pillText(sub) {
  const s = t();
  if (!sub.enabled) return s.statusDisabled;
  if (!sub.connected) return s.statusOffline;
  return sub.state === 'running' ? s.statusRunning : s.statusConnected;
}

function statusPillInfo(status) {
  const s = t();
  const norm = String(status || '').toLowerCase();
  if (norm === 'done' || norm === 'success') return { cls: 'ok', text: s.reqDone };
  if (norm === 'failed' || norm === 'error') return { cls: 'err', text: s.reqFailed };
  return { cls: 'run', text: s.reqPending };
}

function applyStaticLabels() {
  const s = t();
  document.documentElement.lang = currentLang;
  openPanelBtn.textContent = s.sidePanel;
  openSettingsBtn.title = s.settingsTooltip;
  openSettingsBtn.setAttribute('aria-label', s.settingsTooltip);
  backHomeBtn.textContent = s.back;
  recentTitleEl.textContent = s.recentRequestsTitle;
  connectionsTitleEl.textContent = s.connectionsTitle;
  langLabelEl.textContent = s.languageLabel;
  langHintEl.textContent = s.languageHint;
  portsTitleEl.textContent = s.portsSectionTitle;
  langSelectEl.value = currentLang;
}

function setView(view) {
  activeView = view;
  const isSettings = view === 'settings';
  homeViewEl.classList.toggle('hidden', isSettings);
  homeHeaderActionsEl.classList.toggle('hidden', isSettings);
  settingsViewEl.classList.toggle('hidden', !isSettings);
  settingsHeaderActionsEl.classList.toggle('hidden', !isSettings);
}

function renderHome(overview) {
  const s = t();
  const merged = [];
  for (const sub of overview.subs || []) {
    for (const entry of sub.log || []) {
      merged.push({
        subId: sub.id,
        subName: sub.name,
        entry,
        tsMs: logTimestampMs(entry),
      });
    }
  }
  merged.sort((a, b) => b.tsMs - a.tsMs);
  const recent = merged.slice(0, 5);
  recentCountEl.textContent = `${recent.length}/5`;

  if (!recent.length) {
    recentLogsEl.innerHTML = `<div class="empty">${escapeHtml(s.noRequests)}</div>`;
  } else {
    recentLogsEl.innerHTML = recent
      .map(({ subName, entry }) => {
        const pill = statusPillInfo(entry.status);
        const timeStr = formatLogTime(entry);
        const durStr =
          typeof entry.durationMs === 'number' && entry.durationMs >= 0
            ? `${(entry.durationMs / 1000).toFixed(1)}s`
            : '';
        const subParts = [timeStr, durStr, entry.prompt || '', entry.error || ''].filter(Boolean);
        const hasErr = Boolean(entry.error);
        return `
          <div class="log-item">
            <div class="log-main">
              <div class="log-kind">
                <span class="sub-tag">${escapeHtml(subName)}</span>
                <span class="log-type">${escapeHtml(entry.type || 'API')}</span>
              </div>
              <span class="pill ${pill.cls}">${escapeHtml(pill.text)}</span>
            </div>
            <div class="log-detail ${hasErr ? 'log-err' : ''}">${escapeHtml(subParts.join(' · ') || '-')}</div>
          </div>
        `;
      })
      .join('');
  }

  subsEl.innerHTML = '';
  for (const sub of overview.subs || []) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="row">
        <div class="row" style="gap:6px; min-width:0;">
          <span class="sub-name">${escapeHtml(sub.name)}</span>
          <span class="pill ${pillClass(sub)}">${escapeHtml(pillText(sub))}</span>
        </div>
        <div class="sub-actions">
          <button class="btn-sm" data-action="open_tab" data-sub="${escapeHtml(sub.id)}">${escapeHtml(s.openTab)}</button>
          <button class="btn-sm" data-action="reconnect" data-sub="${escapeHtml(sub.id)}">${escapeHtml(s.reconnect)}</button>
          <button class="btn-sm" data-toggle="${escapeHtml(sub.id)}">${escapeHtml(sub.enabled ? s.toggleDisable : s.toggleEnable)}</button>
        </div>
      </div>
      <div class="sub-foot">
        <span class="meta">:${sub.httpPort} / WS :${sub.wsPort} · ${escapeHtml(s.tabs)}: ${sub.tabs?.length || 0}</span>
        <span class="meta">${escapeHtml(s.okCount)}: ${sub.metrics?.successCount || 0} · ${escapeHtml(s.errCount)}: ${sub.metrics?.failedCount || 0}</span>
      </div>
    `;
    subsEl.appendChild(card);
  }
}

function renderSettings(overview, savedSubId = null) {
  const s = t();
  settingsSubsEl.innerHTML = '';
  for (const sub of overview.subs || []) {
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <div class="row">
        <div>
          <span class="sub-name">${escapeHtml(sub.name)}</span>
          <span class="pill ${pillClass(sub)}">${escapeHtml(pillText(sub))}</span>
        </div>
        <span class="meta" style="margin:0;">${escapeHtml(sub.host || '127.0.0.1')}</span>
      </div>
      <div class="ports">
        <div>
          <label>${escapeHtml(s.httpPort)}</label>
          <input type="number" min="1" max="65535" data-http="${escapeHtml(sub.id)}" value="${sub.httpPort}" />
        </div>
        <div>
          <label>${escapeHtml(s.wsPort)}</label>
          <input type="number" min="1" max="65535" data-ws="${escapeHtml(sub.id)}" value="${sub.wsPort}" />
        </div>
        <button data-save-ports="${escapeHtml(sub.id)}">${escapeHtml(savedSubId === sub.id ? s.saved : s.save)}</button>
      </div>
    `;
    settingsSubsEl.appendChild(card);
  }
}

async function render(options = {}) {
  const overview = await chrome.runtime.sendMessage({ type: 'GET_OVERVIEW' });
  if (!overview || overview.error) return;
  verEl.textContent = `v${overview.version}`;
  applyStaticLabels();
  if (activeView === 'home' || options.forceHome) {
    renderHome(overview);
  }
  if (activeView === 'settings' && !options.skipSettings) {
    renderSettings(overview, options.savedSubId || null);
  }
}

subsEl.addEventListener('click', async (e) => {
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;

  const toggleId = target.getAttribute('data-toggle');
  if (toggleId) {
    const overview = await chrome.runtime.sendMessage({ type: 'GET_OVERVIEW' });
    const sub = overview?.subs?.find((s) => s.id === toggleId);
    await chrome.runtime.sendMessage({ type: 'TOGGLE_SUB', subId: toggleId, enabled: !sub?.enabled });
    await render();
    return;
  }

  const action = target.getAttribute('data-action');
  const subId = target.getAttribute('data-sub');
  if (action && subId) {
    await chrome.runtime.sendMessage({ type: 'SUB_ACTION', subId, action });
    await render();
  }
});

settingsSubsEl.addEventListener('click', async (e) => {
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  const saveId = target.getAttribute('data-save-ports');
  if (!saveId) return;

  const httpInput = settingsSubsEl.querySelector(`input[data-http="${saveId}"]`);
  const wsInput = settingsSubsEl.querySelector(`input[data-ws="${saveId}"]`);
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SUB_PORTS',
    subId: saveId,
    httpPort: Number(httpInput?.value || 8775),
    wsPort: Number(wsInput?.value || 9775),
  });
  await render({ savedSubId: saveId });
});

langSelectEl.addEventListener('change', async () => {
  currentLang = await saveUiLang(langSelectEl.value);
  await render();
});

openPanelBtn.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.windowId && chrome.sidePanel?.open) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    window.close();
  }
});

openSettingsBtn.addEventListener('click', async () => {
  setView('settings');
  await render();
});

backHomeBtn.addEventListener('click', async () => {
  setView('home');
  await render({ forceHome: true });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATUS_PUSH' || msg?.type === 'REQUEST_LOG_UPDATE') {
    void render({ skipSettings: true });
  }
});

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes[UI_LANG_STORAGE_KEY]) {
    currentLang = normalizeLang(changes[UI_LANG_STORAGE_KEY].newValue);
    void render({ skipSettings: true });
  }
});

async function init() {
  currentLang = await loadUiLang();
  setView('home');
  await render({ forceHome: true });
}

void init();
