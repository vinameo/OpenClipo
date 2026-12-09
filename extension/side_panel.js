import {
  DEFAULT_UI_LANG,
  UI_LANG_STORAGE_KEY,
  UI_STRINGS,
  escapeHtml,
  formatLogTime,
  loadUiLang,
  normalizeLang,
} from './i18n.js';

const contentEl = document.getElementById('content');
const verEl = document.getElementById('ver');

let currentLang = DEFAULT_UI_LANG;

function t() {
  return UI_STRINGS[currentLang] || UI_STRINGS.en;
}

async function render() {
  const overview = await chrome.runtime.sendMessage({ type: 'GET_OVERVIEW' });
  if (!overview || overview.error) return;
  const s = t();
  verEl.textContent = `v${overview.version}`;
  contentEl.innerHTML = '';

  for (const sub of overview.subs || []) {
    const card = document.createElement('div');
    card.className = 'card';
    const logsHtml = (sub.log || [])
      .slice(0, 20)
      .map((l) => {
        const st = String(l.status || '').toLowerCase();
        const cls = st === 'success' || st === 'done' ? 'ok' : st === 'failed' || st === 'error' ? 'err' : 'muted';
        const statusText =
          st === 'success' || st === 'done' ? s.reqDone : st === 'failed' || st === 'error' ? s.reqFailed : s.reqPending;
        const timeStr = formatLogTime(l);
        const extra = [timeStr, l.prompt || '', l.error || ''].filter(Boolean).join(' · ');
        return `
        <div class="log-item">
          <div class="row">
            <strong>${escapeHtml(l.type)}</strong>
            <span class="${cls}">${escapeHtml(statusText)}</span>
          </div>
          <div class="muted">${escapeHtml(extra)}</div>
        </div>`;
      })
      .join('');

    const statusBadge = !sub.enabled
      ? s.statusDisabled
      : sub.connected
        ? `${s.statusConnected} (:${sub.httpPort} / WS :${sub.wsPort})`
        : s.statusOffline;

    card.innerHTML = `
      <div class="row">
        <strong>${escapeHtml(sub.name)}</strong>
        <span class="${sub.enabled && sub.connected ? 'ok' : 'muted'}">${escapeHtml(statusBadge)}</span>
      </div>
      <div class="muted" style="margin:6px 0">${escapeHtml(s.profile)}: ${escapeHtml(sub.profileId || '-')} · ${escapeHtml(s.tabs)}: ${sub.tabs?.length || 0}</div>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <button data-act="open_tab" data-sub="${escapeHtml(sub.id)}">${escapeHtml(s.openTab)}</button>
        <button data-act="reconnect" data-sub="${escapeHtml(sub.id)}">${escapeHtml(s.reconnect)}</button>
      </div>
      ${logsHtml || `<div class="muted">${escapeHtml(s.noRequests)}</div>`}
    `;
    contentEl.appendChild(card);
  }
}

contentEl.addEventListener('click', async (e) => {
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  const act = target.getAttribute('data-act');
  const subId = target.getAttribute('data-sub');
  if (act && subId) {
    await chrome.runtime.sendMessage({ type: 'SUB_ACTION', subId, action: act });
    await render();
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATUS_PUSH' || msg?.type === 'REQUEST_LOG_UPDATE') void render();
});

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes[UI_LANG_STORAGE_KEY]) {
    currentLang = normalizeLang(changes[UI_LANG_STORAGE_KEY].newValue);
    void render();
  }
});

async function init() {
  currentLang = await loadUiLang();
  await render();
}

void init();
