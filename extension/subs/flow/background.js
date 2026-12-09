/**
 * OpenClipo Sub-Extension: Flow (`flow.google.com` & `labs.google/fx/tools/flow`)
 *
 * Connects to Studio's embedded Rust Flow server (`http://127.0.0.1:FLOW_PORT`
 * and `ws://127.0.0.1:EX_FLOW_PORT`), submits prompts via Flow's own UI/DOM
 * (`run_flow_turn`), runs non-captcha status lookups (`batch_rpc`), and streams
 * passively captured media CDN URLs back to Studio's Rust SQLite cache.
 */
import { getExtensionVersion, refreshGlobalBadge } from '../../core/registry.js';

const FLOW_TAB_URLS = [
  'https://flow.google.com/*',
  'https://labs.google/fx/tools/flow*',
  'https://labs.google/fx/*/tools/flow*',
];
const FLOW_HOME_URL = 'https://flow.google.com/';
const STORAGE_KEY = 'openclipo.sub.flow';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let enabled = true;
let httpPort = 8776;
let wsPort = 9776;
let host = '127.0.0.1';

let ws = null;
let profileId = null;
let callbackSecret = null;
let manualDisconnect = false;
let state = 'off'; // off | idle | running
let initPromise = null;
let connectInFlight = null;
let heartbeatTimer = null;

const metrics = {
  requestCount: 0,
  successCount: 0,
  failedCount: 0,
  lastError: null,
};

const requestLog = [];

function httpBase() {
  return `http://${host}:${httpPort}`;
}

function wsUrl() {
  return `ws://${host}:${wsPort}`;
}

function persistState() {
  chrome.storage.local
    .set({
      [STORAGE_KEY]: {
        schemaVersion: 1,
        enabled,
        host,
        httpPort,
        wsPort,
        profileId,
        callbackSecret,
        metrics,
      },
    })
    .catch(() => {});
}

function setState(next) {
  state = next;
  refreshGlobalBadge();
}

function addLog(entry) {
  requestLog.unshift(entry);
  if (requestLog.length > 100) requestLog.pop();
  chrome.runtime
    .sendMessage({ type: 'REQUEST_LOG_UPDATE', subId: 'flow', log: requestLog })
    .catch(() => {});
}

function updateLog(id, updates) {
  const row = requestLog.find((r) => r.id === id);
  if (row) Object.assign(row, updates);
  chrome.runtime
    .sendMessage({ type: 'REQUEST_LOG_UPDATE', subId: 'flow', log: requestLog })
    .catch(() => {});
}

async function getTabSummary() {
  const tabs = await chrome.tabs.query({ url: FLOW_TAB_URLS });
  return tabs.map((t) => {
    const m = (t.url || '').match(/\/project\/([a-zA-Z0-9_-]+)/);
    return {
      tabId: t.id,
      url: t.url,
      discarded: Boolean(t.discarded),
      active: Boolean(t.active),
      projectId: m ? m[1] : null,
    };
  });
}

async function waitForTabLoad(tabId, timeoutMs = 15000) {
  const cur = await chrome.tabs.get(tabId).catch(() => null);
  if (cur && cur.status === 'complete') return true;
  return await new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve(false);
    }, timeoutMs);
    const onUpd = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve(true);
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

async function reviveTabIfNeeded(tab) {
  if (!tab?.discarded) return tab;
  try {
    await chrome.tabs.reload(tab.id);
    await sleep(3000);
    return await chrome.tabs.get(tab.id);
  } catch {
    return null;
  }
}

async function ensureScriptsInjected(tabId) {
  const m = chrome.runtime.getManifest();
  const extVer = m.version_name || m.version;
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (v) => {
      document.documentElement.dataset.openclipoExtVersion = v;
    },
    args: [extVer],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    files: ['subs/flow/page_runner.js'],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['subs/flow/content.js'],
  });
  await sleep(150);
}

async function resolveFlowTab({ createIfMissing = true } = {}) {
  const tabs = await chrome.tabs.query({ url: FLOW_TAB_URLS });
  let candidate =
    tabs.find((t) => t.active && !t.discarded && (t.url || '').includes('/project/')) ||
    tabs.find((t) => !t.discarded && (t.url || '').includes('/project/')) ||
    tabs.find((t) => t.active && !t.discarded) ||
    tabs.find((t) => !t.discarded) ||
    tabs[0];

  if (!candidate) {
    if (!createIfMissing) return { error: 'NO_FLOW_TAB' };
    try {
      const opened = await chrome.tabs.create({ url: FLOW_HOME_URL, active: false });
      await waitForTabLoad(opened.id, 15000);
      await sleep(2500);
      candidate = opened?.id ? await chrome.tabs.get(opened.id).catch(() => null) : null;
    } catch (e) {
      return { error: e?.message || 'NO_FLOW_TAB' };
    }
  }
  if (!candidate) return { error: 'NO_FLOW_TAB' };
  const revived = await reviveTabIfNeeded(candidate);
  if (!revived) return { error: 'FLOW_TAB_DISCARDED' };
  return { tab: revived };
}

async function sendPageCommand(tabId, action, params = {}, timeoutMs = 30000) {
  const requestId = crypto.randomUUID();
  try {
    return await chrome.tabs.sendMessage(tabId, {
      type: 'FLOW_PAGE_CMD',
      requestId,
      action,
      params,
      timeoutMs,
    });
  } catch (err) {
    const msg = err?.message || '';
    const needInject =
      msg.includes('Receiving end does not exist') ||
      msg.includes('Could not establish connection');
    if (!needInject) throw err;

    await ensureScriptsInjected(tabId);
    return await chrome.tabs.sendMessage(tabId, {
      type: 'FLOW_PAGE_CMD',
      requestId,
      action,
      params,
      timeoutMs,
    });
  }
}

async function probeActiveTabStatus() {
  const tabs = await getTabSummary();
  const resolved = await resolveFlowTab({ createIfMissing: false });
  if (resolved.error) {
    return { tabReady: false, tabError: resolved.error, tabs };
  }
  try {
    const wiz = await sendPageCommand(resolved.tab.id, 'probe_wiz', {}, 5000);
    return {
      tabReady: Boolean(wiz && !wiz.error && wiz.atPresent),
      tabError: wiz?.error || null,
      projectId: wiz?.projectId || null,
      composerReady: Boolean(wiz?.composerReady),
      tabs,
    };
  } catch (e) {
    return { tabReady: false, tabError: e?.message || 'PROBE_FAILED', tabs };
  }
}

async function pushTabStatus() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const snap = await probeActiveTabStatus();
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(
      JSON.stringify({
        type: 'extension_ready',
        profileId,
        extensionVersion: getExtensionVersion(),
        subExtension: 'flow',
        ...snap,
      }),
    );
  }
}

function stopHeartbeat() {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ping' }));
    } else {
      stopHeartbeat();
    }
  }, 20000);
}

function scheduleReconnect() {
  if (!enabled || manualDisconnect) return;
  chrome.alarms.create('flow:reconnect', { delayInMinutes: 0.083 });
}

async function isServerReachable() {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 1500) : null;
  try {
    const resp = await fetch(`${httpBase()}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl?.signal,
    });
    return Boolean(resp?.ok);
  } catch {
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function sendCallback(msg) {
  const headers = { 'Content-Type': 'application/json' };
  if (callbackSecret) headers['X-Callback-Secret'] = callbackSecret;
  try {
    const resp = await fetch(`${httpBase()}/api/ext/callback`, {
      method: 'POST',
      headers,
      body: JSON.stringify(msg),
    });
    if (resp.ok) return;
  } catch {
    /* fallback to WS below */
  }
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function handleProbeTab(msg) {
  const resolved = await resolveFlowTab({ createIfMissing: false });
  if (resolved.error) {
    await sendCallback({ id: msg.id, status: 503, error: resolved.error });
    return;
  }
  try {
    const res = await sendPageCommand(resolved.tab.id, 'probe_wiz', {}, 10000);
    if (res?.error) await sendCallback({ id: msg.id, status: 502, error: res.error });
    else await sendCallback({ id: msg.id, status: 200, data: res });
  } catch (e) {
    await sendCallback({ id: msg.id, status: 500, error: e?.message || 'PROBE_FAILED' });
  }
}

async function handleProbeUi(msg) {
  const resolved = await resolveFlowTab({ createIfMissing: false });
  if (resolved.error) {
    await sendCallback({ id: msg.id, status: 503, error: resolved.error });
    return;
  }
  try {
    const res = await sendPageCommand(resolved.tab.id, 'probe_ui', {}, 10000);
    if (res?.error) await sendCallback({ id: msg.id, status: 502, error: res.error });
    else await sendCallback({ id: msg.id, status: 200, data: res });
  } catch (e) {
    await sendCallback({ id: msg.id, status: 500, error: e?.message || 'PROBE_UI_FAILED' });
  }
}

async function handleCheckAccountStatus(msg) {
  try {
    const tabs = await chrome.tabs.query({ url: FLOW_TAB_URLS });
    const candidate =
      tabs.find((t) => t.active && !t.discarded && (t.url || '').includes('/project/')) ||
      tabs.find((t) => !t.discarded && (t.url || '').includes('/project/')) ||
      tabs.find((t) => t.active && !t.discarded) ||
      tabs.find((t) => !t.discarded) ||
      tabs[0];

    if (!candidate) {
      const authTabs = await chrome.tabs
        .query({ url: ['https://accounts.google.com/*', 'https://myaccount.google.com/*'] })
        .catch(() => []);
      const lockedTab = authTabs.find((t) => /disabled|suspended|locked|restricted/i.test(t.url || ''));
      if (lockedTab) {
        await sendCallback({
          id: msg.id,
          status: 200,
          data: {
            tabPresent: true,
            url: lockedTab.url,
            status: 'locked',
            locked: true,
            usable: false,
            signedIn: false,
            reason: 'Google account disabled or locked page is open',
            signals: [`tab_url: ${lockedTab.url}`],
          },
        });
        return;
      }
      const flowLoginTab = authTabs.find((t) => /flow\.google|labs\.google/i.test(t.url || ''));
      if (flowLoginTab) {
        await sendCallback({
          id: msg.id,
          status: 200,
          data: {
            tabPresent: true,
            url: flowLoginTab.url,
            status: 'unauthenticated',
            locked: false,
            usable: false,
            signedIn: false,
            reason: 'Flow redirected to Google sign-in',
            signals: [`tab_url: ${flowLoginTab.url}`],
          },
        });
        return;
      }
      await sendCallback({
        id: msg.id,
        status: 200,
        data: {
          tabPresent: false,
          status: 'tab_missing',
          locked: false,
          usable: false,
          signedIn: null,
          reason: 'No flow.google.com tab is currently open',
          signals: [],
        },
      });
      return;
    }

    if (candidate.discarded) {
      await sendCallback({
        id: msg.id,
        status: 200,
        data: {
          tabPresent: true,
          tabDiscarded: true,
          url: candidate.url || null,
          status: 'tab_discarded',
          locked: false,
          usable: false,
          signedIn: null,
          reason: 'Flow tab is discarded/sleeping in Chrome',
          signals: [],
        },
      });
      return;
    }

    try {
      const res = await sendPageCommand(candidate.id, 'check_account_status', {}, 5000);
      await sendCallback({ id: msg.id, status: 200, data: res });
    } catch (e) {
      const fresh = await chrome.tabs.get(candidate.id).catch(() => candidate);
      const url = fresh?.url || candidate.url || '';
      const isLockedUrl = /disabled|suspended|locked|banned/i.test(url);
      const isSignInUrl = /accounts\.google\.com|\/signin\b/i.test(url);
      await sendCallback({
        id: msg.id,
        status: 200,
        data: {
          tabPresent: true,
          url,
          status: isLockedUrl ? 'locked' : isSignInUrl ? 'unauthenticated' : 'tab_not_ready',
          locked: isLockedUrl,
          usable: false,
          signedIn: isSignInUrl ? false : null,
          reason: isLockedUrl
            ? 'Google account disabled or locked'
            : isSignInUrl
              ? 'Google sign-in required'
              : e?.message || 'FLOW_TAB_NOT_READY',
          signals: url ? [`tab_url: ${url}`] : [],
        },
      });
    }
  } catch (e) {
    await sendCallback({ id: msg.id, status: 500, error: e?.message || 'CHECK_ACCOUNT_STATUS_FAILED' });
  }
}

async function handleBatchRpc(msg) {
  const { id, params } = msg;
  if (!params?.rpcid || !params?.freq) {
    await sendCallback({ id, status: 400, error: 'INVALID_BATCH_RPC' });
    return;
  }
  const resolved = await resolveFlowTab({ createIfMissing: false });
  if (resolved.error) {
    await sendCallback({ id, status: 503, error: resolved.error });
    return;
  }
  try {
    const res = await sendPageCommand(resolved.tab.id, 'batch_rpc', params, 25000);
    if (res?.error) {
      await sendCallback({ id, status: 502, error: res.error });
    } else {
      await sendCallback({ id, status: res?.status || 200, data: res?.text || '' });
    }
  } catch (e) {
    await sendCallback({ id, status: 502, error: e?.message || 'FLOW_BATCH_RPC_FAILED' });
  }
}

async function maybeNavigateProject(tab, targetProjectId) {
  if (!targetProjectId) return tab;
  const url = tab.url || '';
  const curMatch = url.match(/\/project\/([a-zA-Z0-9_-]+)/);
  if (curMatch && curMatch[1] === targetProjectId) return tab;
  if (!curMatch) {
    try {
      const parsed = new URL(url || FLOW_HOME_URL);
      const nextUrl = parsed.hostname.includes('labs.google')
        ? `${parsed.origin}/fx/tools/flow/project/${targetProjectId}`
        : `${parsed.origin}/project/${targetProjectId}`;
      await chrome.tabs.update(tab.id, { url: nextUrl });
      await waitForTabLoad(tab.id, 15000);
      await sleep(500);
      return await chrome.tabs.get(tab.id);
    } catch {
      return tab;
    }
  }
  const nextUrl = url.replace(`/project/${curMatch[1]}`, `/project/${targetProjectId}`);
  await chrome.tabs.update(tab.id, { url: nextUrl });
  await waitForTabLoad(tab.id, 15000);
  await sleep(500);
  return await chrome.tabs.get(tab.id);
}

function formatOpenClipoTitle() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `OpenClipo ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function resolveOrCreateProjectForTurn(tab, params) {
  const requestedId = String(params?.projectId || '').trim();
  const curMatch = (tab.url || '').match(/\/project\/([a-zA-Z0-9_-]+)/);
  const currentId = curMatch ? curMatch[1] : '';
  const shouldEnsure =
    params?.ensureProject === true || params?.mode === 'image' || !currentId;

  if (requestedId) {
    const chk = await sendPageCommand(
      tab.id,
      'check_project_exists',
      { projectId: requestedId },
      12000,
    ).catch(() => ({ exists: null }));

    if (chk?.exists === true || chk?.exists === null) {
      tab = await maybeNavigateProject(tab, requestedId);
      const readyRes = await sendPageCommand(
        tab.id,
        'wait_project_ready',
        { expectedProjectId: requestedId, timeoutMs: 9000 },
        12000,
      ).catch(() => null);
      if (readyRes?.ready) {
        return {
          tab,
          projectId: readyRes.projectId || requestedId,
          created: false,
        };
      }
      // The requested project exists (or could not be checked) but loads slowly: wait longer
      // instead of creating a new project for every slow load (one project per story).
      tab = await maybeNavigateProject(tab, requestedId);
      const retryRes = await sendPageCommand(
        tab.id,
        'wait_project_ready',
        { expectedProjectId: requestedId, timeoutMs: 25000 },
        30000,
      ).catch(() => null);
      if (retryRes?.ready) {
        return { tab, projectId: retryRes.projectId || requestedId, created: false };
      }
      if (chk?.exists === true) throw new Error('FLOW_PROJECT_NOT_READY');
    }
  }

  if (!shouldEnsure) {
    return { tab, projectId: currentId || requestedId || null, created: false };
  }

  const title = String(params?.projectTitle || '').trim() || formatOpenClipoTitle();
  const created = await sendPageCommand(
    tab.id,
    'create_flow_project',
    { title },
    15000,
  ).catch((e) => ({ ok: false, error: e?.message || 'FLOW_CREATE_PROJECT_FAILED' }));

  if (created?.ok && created?.projectId) {
    tab = await maybeNavigateProject(tab, created.projectId);
    const readyRes = await sendPageCommand(
      tab.id,
      'wait_project_ready',
      { expectedProjectId: created.projectId, timeoutMs: 12000 },
      15000,
    ).catch(() => null);
    if (!readyRes?.ready) {
      throw new Error('FLOW_CREATED_PROJECT_NOT_READY');
    }
    return {
      tab,
      projectId: readyRes.projectId || created.projectId,
      created: true,
      projectTitle: created.title || title,
    };
  }

  const uiClick = await sendPageCommand(tab.id, 'click_new_project_button', {}, 5000).catch(() => null);
  if (uiClick?.clicked) {
    const readyRes = await sendPageCommand(
      tab.id,
      'wait_project_ready',
      { timeoutMs: 12000 },
      15000,
    ).catch(() => null);
    if (readyRes?.ready && readyRes?.projectId) {
      tab = await chrome.tabs.get(tab.id).catch(() => tab);
      return {
        tab,
        projectId: readyRes.projectId,
        created: true,
        projectTitle: title,
      };
    }
  }

  throw new Error(created?.error || 'FLOW_CREATE_PROJECT_FAILED');
}

async function dispatchTrustedClick(target, rawX, rawY, zoom = 1) {
  const x = Math.round(rawX * zoom);
  const y = Math.round(rawY * zoom);
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
  });
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  await sleep(40);
  await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1,
  });
  return { x, y };
}

/**
 * Remove image chips a previous turn left in the composer, with trusted mouse events:
 * the page's synthetic click does not always remove them (FLOW_STALE_ATTACHMENTS_NOT_CLEARED).
 */
async function trustedClearStaleChips(tabId) {
  const first = await sendPageCommand(tabId, 'get_stale_chip_point', {}, 5000).catch(() => null);
  if (!first?.count) return { removed: 0 };
  const target = { tabId };
  let attached = false;
  let removed = 0;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    await sleep(220);
    const zoom = await chrome.tabs.getZoom(tabId).catch(() => 1);
    let misses = 0;
    for (let i = 0; i < 8 && misses < 2; i += 1) {
      const pt = await sendPageCommand(tabId, 'get_stale_chip_point', {}, 5000).catch(() => null);
      if (!pt?.count) break;
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(pt.hoverX * zoom),
        y: Math.round(pt.hoverY * zoom),
        button: 'none',
      });
      await sleep(250);
      const pt2 = await sendPageCommand(tabId, 'get_stale_chip_point', {}, 5000).catch(() => null);
      if (!pt2?.count) break;
      await dispatchTrustedClick(target, pt2.x, pt2.y, zoom);
      await sleep(450);
      const after = await sendPageCommand(tabId, 'get_stale_chip_point', {}, 5000).catch(() => null);
      if ((after?.count || 0) < pt2.count) removed += 1;
      else misses += 1;
    }
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
  return { removed };
}

async function trustedClickSubmit(tabId) {
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    // Wait for Chrome's debugging infobar to finish resizing viewport before reading coords!
    await sleep(220);

    const pt = await sendPageCommand(tabId, 'get_submit_point', {}, 5000);
    if (pt?.error || typeof pt?.x !== 'number' || typeof pt?.y !== 'number') {
      throw new Error(pt?.error || 'FLOW_SUBMIT_POINT_MISSING');
    }

    const zoom = await chrome.tabs.getZoom(tabId).catch(() => 1);
    const { x, y } = await dispatchTrustedClick(target, pt.x, pt.y, zoom);
    await sleep(450);

    // Fallback: if Flow still didn't clear composer after mouse click, send trusted Enter key via CDP
    const chk = await sendPageCommand(tabId, 'check_composer_submitted', { focus: true }, 3000).catch(() => null);
    if (chk && chk.submitted === false) {
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
      await sleep(30);
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
      await sleep(200);
    }
    return { ok: true, x, y, zoom };
  } finally {
    if (attached) {
      await chrome.debugger.detach(target).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Idle browsing between images and during long rests (Kai 2026-12-06).
// The skill waits 60–120 s between two generations and rests 10–20 min after every N of them.
// In both pauses the Flow tab should not sit frozen: scroll up/down, move the mouse, click an
// image to view it and exit again, with natural random pauses. Trusted CDP input only.
// It starts when no command came for IDLE_GAP_START_MS while a run is in progress (a turn finished
// less than IDLE_WINDOW_MS ago), and it stops at once — restoring the page — on any new command.
// ---------------------------------------------------------------------------------------------
const IDLE_GAP_START_MS = 10_000;
const IDLE_WINDOW_MS = 25 * 60_000;
let idleCheckTimer = null;

/** Look for a quiet tab shortly after a command finished (the keepAlive alarm is only every 24 s). */
function scheduleIdleCheck() {
  if (idleCheckTimer) clearTimeout(idleCheckTimer);
  idleCheckTimer = setTimeout(() => {
    idleCheckTimer = null;
    void maybeStartIdleBrowsing().catch(() => {});
  }, IDLE_GAP_START_MS + 300);
}
let lastCommandAt = 0;
let lastTurnAt = 0;
let idleSession = null;

const rand = (min, max) => min + Math.random() * (max - min);
const randInt = (min, max) => Math.floor(rand(min, max + 1));

async function idleSleep(s, ms) {
  const until = Date.now() + ms;
  while (!s.abort && Date.now() < until) await sleep(Math.min(400, until - Date.now()));
}

async function idlePageCmd(s, action, params = {}, timeoutMs = 5000) {
  let res = await sendPageCommand(s.tabId, action, params, timeoutMs).catch((e) => ({ error: e?.message || 'PAGE_CMD_FAILED' }));
  if (String(res?.error || '').startsWith('UNKNOWN_ACTION')) {
    // Tab still runs the page_runner of the previous extension version.
    await ensureScriptsInjected(s.tabId).catch(() => {});
    res = await sendPageCommand(s.tabId, action, params, timeoutMs).catch((e) => ({ error: e?.message || 'PAGE_CMD_FAILED' }));
  }
  return res || {};
}

async function withIdleDebugger(s, fn) {
  const target = { tabId: s.tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    await sleep(220); // debugging infobar resizes the viewport
    const zoom = await chrome.tabs.getZoom(s.tabId).catch(() => 1);
    return await fn(target, zoom);
  } catch (e) {
    s.lastError = e?.message || String(e);
    return null;
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
}

/** Move the mouse along a slightly curved, eased path (no teleporting). */
async function idleMoveMouse(s, target, zoom, toX, toY) {
  const from = s.mouse || { x: toX + rand(-300, 300), y: toY + rand(-200, 200) };
  const steps = randInt(8, 18);
  const bend = { x: rand(-60, 60), y: rand(-40, 40) };
  for (let i = 1; i <= steps; i += 1) {
    if (s.abort) return;
    const t = i / steps;
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; // ease in-out
    const arc = Math.sin(Math.PI * t);
    const x = from.x + (toX - from.x) * e + bend.x * arc + rand(-1.5, 1.5);
    const y = from.y + (toY - from.y) * e + bend.y * arc + rand(-1.5, 1.5);
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(x * zoom),
      y: Math.round(y * zoom),
      button: 'none',
    });
    await sleep(randInt(12, 34));
  }
  s.mouse = { x: toX, y: toY };
}

async function idleKey(target, key, code, vk) {
  await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
  await sleep(randInt(40, 110));
  await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
    type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
}

/**
 * Another tool (e.g. Flow Kit's own extension) or the user is working in the tab: stop at once and
 * do not restore anything, so we never fight over the composer or the page.
 */
function idleStepAside(s, probe) {
  if (!probe?.busy) return false;
  s.abort = true;
  s.external = true;
  s.lastError = `busy: ${probe.busyReason || 'page'}`;
  return true;
}

async function idleScrollBurst(s) {
  const probe = await idlePageCmd(s, 'idle_probe');
  if (idleStepAside(s, probe)) return;
  if (probe.error || !probe.scrollPoint) return;
  await withIdleDebugger(s, async (target, zoom) => {
    const px = probe.scrollPoint.x + rand(-80, 80);
    const py = probe.scrollPoint.y + rand(-50, 50);
    await idleMoveMouse(s, target, zoom, px, py);
    // Mostly downwards while there is room below, otherwise back up; sometimes a short back-scroll.
    const room = probe.scrollMax - probe.scrollTop;
    let dir = room > 200 && (probe.scrollTop < 100 || Math.random() < 0.65) ? 1 : -1;
    const ticks = randInt(2, 7);
    for (let i = 0; i < ticks && !s.abort; i += 1) {
      if (i > 1 && Math.random() < 0.18) dir = -dir;
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(px * zoom),
        y: Math.round(py * zoom),
        deltaX: 0,
        deltaY: Math.round(dir * rand(90, 380)),
      });
      await sleep(randInt(140, 900));
    }
    s.actions += 1;
    s.lastAction = 'scroll';
  });
}

async function idleWander(s) {
  const probe = await idlePageCmd(s, 'idle_probe');
  if (idleStepAside(s, probe)) return;
  if (probe.error || !probe.viewport) return;
  await withIdleDebugger(s, async (target, zoom) => {
    const moves = randInt(1, 3);
    for (let i = 0; i < moves && !s.abort; i += 1) {
      await idleMoveMouse(s, target, zoom, rand(260, probe.viewport.w - 60), rand(120, probe.viewport.h * 0.6));
      await sleep(randInt(300, 1800));
    }
    s.actions += 1;
    s.lastAction = 'wander';
  });
}

/** Close any viewer/dialog and come back to the project page the session started on. */
async function idleRestorePage(s) {
  if (s.external) return; // someone else owns the page now
  let st = await idlePageCmd(s, 'idle_probe', {}, 3000);
  if (st.dialogOpen) {
    await withIdleDebugger(s, async (target) => idleKey(target, 'Escape', 'Escape', 27));
    await sleep(500);
    st = await idlePageCmd(s, 'idle_probe', {}, 3000);
  }
  if (st.url && st.url !== s.startUrl) {
    await chrome.tabs.goBack(s.tabId).catch(() => {});
    await sleep(1200);
    st = await idlePageCmd(s, 'idle_probe', {}, 3000);
    if (st.url && st.url !== s.startUrl) {
      await chrome.tabs.update(s.tabId, { url: s.startUrl }).catch(() => {});
      await waitForTabLoad(s.tabId, 15000);
      await sleep(2000);
    }
  }
  await idlePageCmd(s, 'idle_restore_scroll', {}, 3000);
}

async function idleViewImage(s) {
  const probe = await idlePageCmd(s, 'idle_probe');
  if (idleStepAside(s, probe)) return;
  const imgs = Array.isArray(probe.images) ? probe.images : [];
  if (probe.error || !imgs.length) return idleScrollBurst(s);
  const pick = imgs[randInt(0, imgs.length - 1)];
  let clicked = false;
  await withIdleDebugger(s, async (target, zoom) => {
    await idleMoveMouse(s, target, zoom, pick.x, pick.y);
    await sleep(randInt(500, 2200)); // look before clicking
    if (s.abort) return;
    await dispatchTrustedClick(target, pick.x, pick.y, zoom);
    clicked = true;
    s.mouse = { x: pick.x, y: pick.y };
    s.actions += 1;
    s.lastAction = 'view_image';
  });
  if (!clicked) return;
  // Look at the image for a while, sometimes moving the mouse over it.
  await idleSleep(s, randInt(3000, 6000));
  if (!s.abort && Math.random() < 0.5) {
    await withIdleDebugger(s, async (target, zoom) =>
      idleMoveMouse(s, target, zoom, pick.x + rand(-120, 120), pick.y + rand(-80, 80)),
    );
  }
  await idleSleep(s, randInt(1500, 7000));
  await idleExitViewer(s);
}

/**
 * Exit the image viewer like a person: press Escape; if it is still open, click the viewer's own
 * close / back button; only then fall back to browser Back / reloading the project URL.
 * Runs even when the session was aborted, so a new command never finds the viewer open.
 */
async function idleExitViewer(s) {
  const isOpen = (st) => st.dialogOpen || (st.url && st.url !== s.startUrl);
  await withIdleDebugger(s, async (target) => idleKey(target, 'Escape', 'Escape', 27));
  await sleep(randInt(500, 900));
  let st = await idlePageCmd(s, 'idle_probe', {}, 3000);
  if (!isOpen(st)) {
    s.lastAction = 'view_image_exit_escape';
    return;
  }
  const close = await idlePageCmd(s, 'idle_close_point', {}, 3000);
  if (typeof close.x === 'number' && typeof close.y === 'number') {
    await withIdleDebugger(s, async (target, zoom) => {
      await idleMoveMouse({ ...s, abort: false }, target, zoom, close.x, close.y);
      await sleep(randInt(200, 600));
      await dispatchTrustedClick(target, close.x, close.y, zoom);
    });
    await sleep(randInt(700, 1100));
    st = await idlePageCmd(s, 'idle_probe', {}, 3000);
    if (!isOpen(st)) {
      s.lastAction = `view_image_exit_button:${close.label || ''}`;
      return;
    }
  }
  const external = s.external;
  s.external = false; // the viewer is ours: always put the page back
  await idleRestorePage(s);
  s.external = external;
  s.lastAction = 'view_image_exit_restore';
}

async function runIdleBrowsing(s) {
  const deadline = lastTurnAt + IDLE_WINDOW_MS;
  if (idleStepAside(s, await idlePageCmd(s, 'idle_probe', {}, 3000))) return;
  await idlePageCmd(s, 'idle_save_scroll', {}, 3000);
  addLog({ id: s.id, type: 'Idle browse', prompt: 'cuộn / xem ảnh trong lúc chờ', status: 'pending', ts: s.startedAt });
  // Pause between two images (60–120 s, often less once the turn and export are done): scroll a
  // little, open one image, look at it, exit, maybe scroll again.
  await idleScrollBurst(s);
  await idleSleep(s, randInt(1_200, 4_000));
  if (!s.abort) await idleViewImage(s);
  await idleSleep(s, randInt(2_000, 6_000));
  if (!s.abort && Math.random() < 0.5) await idleScrollBurst(s);
  // Still no command: this is a long rest (10–20 min). Keep browsing at a slower pace.
  while (!s.abort && Date.now() < deadline && ws?.readyState === WebSocket.OPEN) {
    await idleSleep(s, randInt(8_000, 30_000));
    if (s.abort) break;
    const roll = Math.random();
    if (roll < 0.45) await idleScrollBurst(s);
    else if (roll < 0.75) await idleViewImage(s);
    else await idleWander(s);
    if (Math.random() < 0.2) await idleSleep(s, randInt(40_000, 110_000)); // just sitting there
  }
  await idleRestorePage(s);
  updateLog(s.id, {
    status: 'done',
    durationMs: Date.now() - s.startedAt,
    error: `${s.actions} actions${s.lastError ? ` · last error: ${s.lastError}` : ''}`,
  });
}

async function maybeStartIdleBrowsing() {
  if (idleSession || !enabled || state !== 'idle' || ws?.readyState !== WebSocket.OPEN) return;
  const now = Date.now();
  if (!lastTurnAt || now - lastCommandAt < IDLE_GAP_START_MS || now - lastTurnAt > IDLE_WINDOW_MS) return;
  const resolved = await resolveFlowTab({ createIfMissing: false });
  const tab = resolved?.tab;
  // Only the tab the run uses, and only while it is the visible tab (never steal focus).
  if (!tab || !tab.active || !(tab.url || '').includes('/project/')) return;
  if (idleSession) return;
  const s = { id: `idle-${now}`, abort: false, tabId: tab.id, startUrl: tab.url, startedAt: now, actions: 0, mouse: null };
  idleSession = s;
  s.promise = runIdleBrowsing(s)
    .catch((e) => console.warn('[OpenClipo/Flow] idle browsing error:', e))
    .finally(() => {
      // Someone else was active in the tab: wait another full quiet period before trying again.
      if (s.external) lastCommandAt = Date.now();
      if (idleSession === s) idleSession = null;
    });
}

/** Stop idle browsing before a command; waits (bounded) until the page is restored. */
async function stopIdleBrowsing(maxWaitMs) {
  const s = idleSession;
  if (!s) return;
  s.abort = true;
  await Promise.race([s.promise, sleep(maxWaitMs)]);
}

async function handleRunFlowTurn(msg) {
  const { id, params } = msg;
  const startedAt = Date.now();
  metrics.requestCount += 1;
  persistState();

  const logType = `Flow (${params?.mode || 'turn'})`;
  addLog({
    id,
    type: logType,
    prompt: String(params?.prompt || '').slice(0, 80),
    status: 'pending',
    ts: startedAt,
  });
  setState('running');

  try {
    const resolved = await resolveFlowTab({ createIfMissing: true });
    if (resolved.error) throw new Error(resolved.error);
    let tab = resolved.tab;
    const projectInfo = await resolveOrCreateProjectForTurn(tab, params || {});
    tab = projectInfo.tab;
    if (!tab.active) {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      await sleep(150);
    }

    // Each attachment may take up to ~60s upload + 15s grace + one retry in the page, so a flat
    // 65s budget timed out on 2–3 reference images (FLOW_CONTENT_TIMEOUT). Must stay below the
    // Rust server's run_flow_turn timeout (flow_turn_timeout_s in http.rs).
    const attachmentCount = Array.isArray(params?.attachments) ? params.attachments.length : 0;
    const prepTimeoutMs = Math.min(400_000, 65_000 + attachmentCount * 90_000);
    await trustedClearStaleChips(tab.id).catch(() => null);
    const prep = await sendPageCommand(tab.id, 'prepare_flow_turn', params || {}, prepTimeoutMs);
    if (prep?.error) {
      throw new Error(prep.error);
    }

    await trustedClickSubmit(tab.id);

    const res = await sendPageCommand(
      tab.id,
      'wait_flow_turn_result',
      {
        mode: params?.mode || 'image',
        startedAt: prep.startedAt,
        baselineUrls: prep.baselineUrls || [],
        uploadedMediaIds: prep.uploadedMediaIds || [],
      },
      135000,
    );
    if (res?.error) {
      throw new Error(res.error);
    }
    if (!res.projectId && projectInfo.projectId) {
      res.projectId = projectInfo.projectId;
    }
    if (projectInfo.created) {
      res.createdProject = true;
      res.projectTitle = projectInfo.projectTitle;
    }

    metrics.successCount += 1;
    metrics.lastError = null;
    persistState();
    updateLog(id, { status: 'done', durationMs: Date.now() - startedAt });
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
    await sendCallback({ id, status: 200, data: res });
  } catch (e) {
    const err = e?.message || 'FLOW_TURN_FAILED';
    metrics.failedCount += 1;
    metrics.lastError = err;
    persistState();
    updateLog(id, { status: 'failed', error: err, durationMs: Date.now() - startedAt });
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
    await sendCallback({ id, status: 502, error: err });
  }
}

let activeApiExportCount = 0;
let suppressDownloadsUntil = 0;

async function handleExportFlowImage(msg) {
  const { id, params } = msg;
  const startedAt = Date.now();
  const quality = String(params?.quality || '2K').toUpperCase();
  metrics.requestCount += 1;
  persistState();

  addLog({
    id,
    type: `Flow (export ${quality})`,
    prompt: String(params?.mediaId || params?.imageUrl || 'latest image').slice(0, 80),
    status: 'pending',
    ts: startedAt,
  });
  setState('running');

  let attached = false;
  let target = null;
  activeApiExportCount += 1;
  try {
    const resolved = await resolveFlowTab({ createIfMissing: false });
    if (resolved.error) throw new Error(resolved.error);
    let tab = resolved.tab;
    if (params?.projectId) {
      tab = await maybeNavigateProject(tab, String(params.projectId).trim());
    }
    if (!tab.active) {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      await sleep(150);
    }

    target = { tabId: tab.id };
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    await sleep(220);

    const zoom = await chrome.tabs.getZoom(tab.id).catch(() => 1);
    const targetInfo = await sendPageCommand(tab.id, 'find_export_target', params || {}, 15000);
    if (targetInfo?.error) {
      const err = new Error(targetInfo.error);
      err.debug = targetInfo.debug || null;
      throw err;
    }

    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(targetInfo.point.x * zoom),
      y: Math.round(targetInfo.point.y * zoom),
      button: 'none',
    });
    await sleep(300);

    let openedDetail = false;
    let clickedDownload = false;
    let clickedMore = false;
    let clickedQuality = false;
    let downloadRechecks = 0;
    let lastDebug = null;
    const steps = [];

    for (let stepIdx = 0; stepIdx < 8; stepIdx++) {
      const ctrl = await sendPageCommand(
        tab.id,
        'inspect_export_controls',
        { cardRect: targetInfo.rect, quality, openedDetail },
        5000,
      );
      if (ctrl?.debug) lastDebug = ctrl.debug;
      if (!ctrl || ctrl.step === 'none') {
        const err = new Error('FLOW_EXPORT_CONTROLS_NOT_FOUND');
        err.debug = lastDebug;
        throw err;
      }

      if (ctrl.step === 'click_download' && clickedDownload) {
        // Quality submenu may still be animating in: look again before giving up.
        if (downloadRechecks < 3) {
          downloadRechecks += 1;
          steps.push('recheck_quality_menu');
          await sleep(450);
          continue;
        }
        break;
      }
      if (ctrl.step === 'click_more' && clickedMore) {
        if (!openedDetail && targetInfo.rect?.w > 0) {
          await dispatchTrustedClick(target, targetInfo.point.x, targetInfo.point.y, zoom);
          openedDetail = true;
          await sleep(800);
          continue;
        }
        break;
      }

      await dispatchTrustedClick(target, ctrl.x, ctrl.y, zoom);
      steps.push(`${ctrl.step}:${String(ctrl.label || '').slice(0, 40)}`);

      if (ctrl.step === 'click_card') {
        openedDetail = true;
        await sleep(850);
      } else if (ctrl.step === 'click_more') {
        clickedMore = true;
        await sleep(350);
      } else if (ctrl.step === 'click_download') {
        clickedDownload = true;
        await sleep(420);
      } else if (ctrl.step === 'click_quality') {
        clickedQuality = true;
        await sleep(200);
        break;
      }
    }

    if (!clickedQuality) {
      // Without the quality click no download starts: fail fast with the path we took.
      const err = new Error('FLOW_EXPORT_QUALITY_NOT_CLICKED');
      err.debug = { ...(lastDebug || {}), steps };
      throw err;
    }

    const res = await sendPageCommand(
      tab.id,
      'wait_export_result',
      {
        startedAt: targetInfo.startedAt,
        quality,
        mediaId: targetInfo.mediaId,
      },
      80000,
    );
    if (res?.error) {
      const err = new Error(res.error);
      err.debug = { ...(res.debug || lastDebug || {}), steps };
      throw err;
    }

    metrics.successCount += 1;
    metrics.lastError = null;
    persistState();
    updateLog(id, { status: 'done', durationMs: Date.now() - startedAt });
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
    await sendCallback({ id, status: 200, data: res });
  } catch (e) {
    const err = e?.message || 'FLOW_EXPORT_FAILED';
    metrics.failedCount += 1;
    metrics.lastError = err;
    persistState();
    updateLog(id, { status: 'failed', error: err, durationMs: Date.now() - startedAt });
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
    await sendCallback({ id, status: 502, error: err, debug: e?.debug || null });
  } finally {
    activeApiExportCount = Math.max(0, activeApiExportCount - 1);
    suppressDownloadsUntil = Date.now() + 2500;
    if (attached && target) {
      await chrome.debugger.detach(target).catch(() => {});
    }
  }
}

if (chrome.downloads?.onCreated) {
  chrome.downloads.onCreated.addListener((item) => {
    if (activeApiExportCount <= 0 && Date.now() > suppressDownloadsUntil) return;
    const srcUrl = String(item?.url || item?.finalUrl || '');
    const refUrl = String(item?.referrer || '');
    if (
      srcUrl.startsWith('blob:https://flow.google.com') ||
      srcUrl.startsWith('blob:https://labs.google') ||
      srcUrl.includes('flow.google.com') ||
      srcUrl.includes('flow-content.google') ||
      refUrl.includes('flow.google.com') ||
      refUrl.includes('labs.google')
    ) {
      chrome.downloads.cancel(item.id, () => {
        chrome.downloads.removeFile(item.id, () => {});
        chrome.downloads.erase({ id: item.id }, () => {});
      });
    }
  });
}

function connect() {
  if (!enabled || manualDisconnect) {
    setState('off');
    return Promise.resolve();
  }
  if (ws?.readyState === WebSocket.CONNECTING || ws?.readyState === WebSocket.OPEN) {
    return Promise.resolve();
  }
  if (connectInFlight) return connectInFlight;

  connectInFlight = (async () => {
    const reachable = await isServerReachable();
    if (!reachable || !enabled || manualDisconnect) {
      setState('off');
      scheduleReconnect();
      return;
    }
    if (ws?.readyState === WebSocket.CONNECTING || ws?.readyState === WebSocket.OPEN) return;

    try {
      ws = new WebSocket(wsUrl());
    } catch {
      setState('off');
      scheduleReconnect();
      return;
    }

    ws.onopen = async () => {
      chrome.alarms.clear('flow:reconnect');
      setState('idle');
      startHeartbeat();
      await pushTabStatus();
    };

    ws.onmessage = async ({ data }) => {
      try {
        const msg = JSON.parse(data);
        if (msg.type === 'callback_secret') {
          callbackSecret = msg.secret;
          persistState();
          return;
        }
        if (msg.type === 'pong') return;

        if (msg.method) {
          lastCommandAt = Date.now();
          // Any command ends a rest: stop idle browsing and put the page back first. Status RPCs
          // have short timeouts (check_account_status: 6s), so they wait less than a turn does.
          const heavy = msg.method === 'run_flow_turn' || msg.method === 'export_flow_image';
          await stopIdleBrowsing(heavy ? 12_000 : 2_500);
          lastCommandAt = Date.now();
        }

        if (msg.method === 'probe_tab') await handleProbeTab(msg);
        else if (msg.method === 'probe_ui') await handleProbeUi(msg);
        else if (msg.method === 'check_account_status') await handleCheckAccountStatus(msg);
        else if (msg.method === 'batch_rpc') await handleBatchRpc(msg);
        else if (msg.method === 'run_flow_turn') {
          await handleRunFlowTurn(msg);
          lastTurnAt = Date.now();
        } else if (msg.method === 'export_flow_image') await handleExportFlowImage(msg);
        else if (msg.method === 'reload_extension') {
          // Dev convenience: Studio asks the extension to load new code from disk.
          // Open Flow tabs get the new page_runner on the next command (version check re-injects).
          await sendCallback({ id: msg.id, status: 200, data: { reloading: true, version: chrome.runtime.getManifest().version_name } });
          setTimeout(() => chrome.runtime.reload(), 300);
        }
        if (msg.method && msg.method !== 'reload_extension') {
          // The quiet period counts from the END of the last command (a turn takes 30–90 s).
          lastCommandAt = Date.now();
          scheduleIdleCheck();
        }
      } catch (e) {
        console.error('[OpenClipo/Flow] Message error:', e);
      }
    };

    ws.onclose = () => {
      stopHeartbeat();
      setState('off');
      if (enabled && !manualDisconnect) scheduleReconnect();
    };

    ws.onerror = () => {
      metrics.lastError = 'WS_ERROR';
      persistState();
    };
  })().finally(() => {
    connectInFlight = null;
  });

  return connectInFlight;
}

function disconnect() {
  stopHeartbeat();
  chrome.alarms.clear('flow:reconnect');
  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
  setState('off');
}

async function initialize() {
  const data = await chrome.storage.local.get([STORAGE_KEY]);
  const saved = data[STORAGE_KEY] || {};
  if (typeof saved.enabled === 'boolean') enabled = saved.enabled;
  if (saved.host) host = saved.host;
  if (Number.isInteger(saved.httpPort)) httpPort = saved.httpPort;
  if (Number.isInteger(saved.wsPort)) wsPort = saved.wsPort;
  profileId = saved.profileId || crypto.randomUUID();
  if (saved.callbackSecret) callbackSecret = saved.callbackSecret;
  if (saved.metrics) Object.assign(metrics, saved.metrics);
  persistState();

  chrome.alarms.create('flow:keepAlive', { periodInMinutes: 0.4 });
  if (enabled) await connect();
}

export const flowSub = {
  id: 'flow',
  name: 'Flow',
  description: 'Kết nối Google Flow (flow.google.com) với server Rust trong Studio (UI/DOM, không bypass captcha).',
  getState: () => state,

  ensureInitialized() {
    if (!initPromise) {
      initPromise = initialize().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    return initPromise;
  },

  async onInstalled() {
    await this.ensureInitialized();
    const tabs = await chrome.tabs.query({ url: FLOW_TAB_URLS });
    for (const t of tabs) {
      if (!t.discarded) void ensureScriptsInjected(t.id).catch(() => {});
    }
  },

  async onAlarm(alarmName) {
    await this.ensureInitialized();
    if (!enabled) return;
    if (alarmName === 'flow:reconnect') await connect();
    if (alarmName === 'flow:keepAlive') {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
        if (state === 'idle') void pushTabStatus();
        if (state === 'idle') void maybeStartIdleBrowsing().catch(() => {});
      } else {
        await connect();
      }
    }
  },

  async setEnabled(nextEnabled) {
    await this.ensureInitialized();
    enabled = Boolean(nextEnabled);
    manualDisconnect = !enabled;
    persistState();
    if (enabled) await connect();
    else disconnect();
    return await this.getStatus();
  },

  async updatePorts({ host: nextHost, httpPort: nextHttp, wsPort: nextWs }) {
    await this.ensureInitialized();
    if (nextHost) host = String(nextHost).trim();
    if (Number.isInteger(Number(nextHttp)) && Number(nextHttp) > 0) httpPort = Number(nextHttp);
    if (Number.isInteger(Number(nextWs)) && Number(nextWs) > 0) wsPort = Number(nextWs);
    persistState();
    disconnect();
    if (enabled) {
      manualDisconnect = false;
      await connect();
    }
    return await this.getStatus();
  },

  async handleAction(action) {
    await this.ensureInitialized();
    if (action === 'reconnect') {
      manualDisconnect = false;
      enabled = true;
      persistState();
      await connect();
      return { ok: true };
    }
    if (action === 'disconnect') {
      manualDisconnect = true;
      disconnect();
      return { ok: true };
    }
    if (action === 'open_tab') {
      const tabs = await chrome.tabs.query({ url: FLOW_TAB_URLS });
      if (tabs.length) {
        await chrome.tabs.update(tabs[0].id, { active: true });
        return { ok: true, tabId: tabs[0].id };
      }
      const tab = await chrome.tabs.create({ url: FLOW_HOME_URL });
      return { ok: true, tabId: tab.id };
    }
    return { error: `Unknown action: ${action}` };
  },

  async handleContentMessage(msg) {
    await this.ensureInitialized();
    if (msg?.type === 'FLOW_MEDIA_REFRESH' && Array.isArray(msg.urls) && msg.urls.length) {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'media_urls_refresh', urls: msg.urls }));
      }
      return { ok: true, count: msg.urls.length };
    }
    return null;
  },

  async getStatus() {
    const tabs = await getTabSummary();
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      enabled,
      connected: ws?.readyState === WebSocket.OPEN,
      state,
      host,
      httpPort,
      wsPort,
      profileId,
      captureMode: false,
      metrics: { ...metrics },
      tabs,
      log: requestLog.slice(0, 30),
    };
  },
};
