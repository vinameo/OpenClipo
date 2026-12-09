/**
 * OpenClipo Sub-Extension: Gemini (`gemini.google.com`)
 *
 * Connects to Studio's embedded Rust Gemini server (`http://127.0.0.1:GEMINI_PORT`
 * and `ws://127.0.0.1:GEMINI_WS_PORT`), executes UI/DOM turns + RPCs inside a
 * signed-in Gemini tab, and relays results back over authenticated HTTP callback / WS.
 */
import { getExtensionVersion, refreshGlobalBadge } from '../../core/registry.js';

const GEMINI_URLS = ['https://gemini.google.com/*'];
const GEMINI_APP_URL = 'https://gemini.google.com/app';
const STORAGE_KEY = 'openclipo.sub.gemini';

const RECOVERABLE_TURN_ERRORS = new Set([
  'NEW_CHAT_NAVIGATION_TIMEOUT',
  'PROMPT_SUBMIT_NOT_CONFIRMED',
  'SEND_BUTTON_NOT_READY',
  'DIRTY_COMPOSER_NEEDS_RESET',
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

let enabled = true;
let httpPort = 8775;
let wsPort = 9775;
let host = '127.0.0.1';

let ws = null;
let profileId = null;
let callbackSecret = null;
let captureMode = false;
let manualDisconnect = false;
let state = 'off'; // off | idle | running
let initPromise = null;
let connectInFlight = null;
let heartbeatTimer = null;

const metrics = {
  requestCount: 0,
  successCount: 0,
  failedCount: 0,
  captureCount: 0,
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
        schemaVersion: 2,
        enabled,
        host,
        httpPort,
        wsPort,
        profileId,
        callbackSecret,
        captureMode,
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
    .sendMessage({ type: 'REQUEST_LOG_UPDATE', subId: 'gemini', log: requestLog })
    .catch(() => {});
}

function updateLog(id, updates) {
  const row = requestLog.find((r) => r.id === id);
  if (row) Object.assign(row, updates);
  chrome.runtime
    .sendMessage({ type: 'REQUEST_LOG_UPDATE', subId: 'gemini', log: requestLog })
    .catch(() => {});
}

async function getTabSummary() {
  const tabs = await chrome.tabs.query({ url: GEMINI_URLS });
  return tabs.map((t) => {
    const m = (t.url || '').match(/\/u\/(\d+)(?:\/|$)/);
    return {
      tabId: t.id,
      url: t.url,
      discarded: Boolean(t.discarded),
      active: Boolean(t.active),
      accountIndex: m ? Number(m[1]) : 0,
    };
  });
}

async function reviveTabIfNeeded(tab) {
  if (!tab?.discarded) return tab;
  try {
    await chrome.tabs.reload(tab.id);
    await sleep(2500);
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
    files: ['subs/gemini/page_runner.js'],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['subs/gemini/content.js'],
  });
  await sleep(150);
}

async function resolveGeminiTab({ createIfMissing = true } = {}) {
  const tabs = await chrome.tabs.query({ url: GEMINI_URLS });
  let candidate =
    tabs.find((t) => t.active && !t.discarded) ||
    tabs.find((t) => !t.discarded) ||
    tabs[0];

  if (!candidate) {
    if (!createIfMissing) return { error: 'NO_GEMINI_TAB' };
    try {
      const opened = await chrome.tabs.create({ url: GEMINI_APP_URL, active: false });
      await sleep(4000);
      candidate = opened?.id ? await chrome.tabs.get(opened.id).catch(() => null) : null;
    } catch (e) {
      return { error: e?.message || 'NO_GEMINI_TAB' };
    }
  }
  if (!candidate) return { error: 'NO_GEMINI_TAB' };
  const revived = await reviveTabIfNeeded(candidate);
  if (!revived) return { error: 'TAB_DISCARDED' };
  return { tab: revived };
}

async function sendPageCommand(tabId, action, params = {}, timeoutMs = 30000) {
  const requestId = crypto.randomUUID();
  try {
    return await chrome.tabs.sendMessage(tabId, {
      type: 'PAGE_CMD',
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
      type: 'PAGE_CMD',
      requestId,
      action,
      params,
      timeoutMs,
    });
  }
}

async function probeActiveTabStatus() {
  const tabs = await getTabSummary();
  const resolved = await resolveGeminiTab({ createIfMissing: false });
  if (resolved.error) {
    return { tabReady: false, tabError: resolved.error, tabs };
  }
  try {
    const wiz = await sendPageCommand(resolved.tab.id, 'probe_wiz', {}, 5000);
    return {
      tabReady: Boolean(wiz && !wiz.error && wiz.atPresent),
      tabError: wiz?.error || null,
      accountIndex: wiz?.accountIndex ?? 0,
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
        subExtension: 'gemini',
        captureMode,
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
  chrome.alarms.create('gemini:reconnect', { delayInMinutes: 0.083 });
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
  const resolved = await resolveGeminiTab({ createIfMissing: false });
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
  const resolved = await resolveGeminiTab({ createIfMissing: false });
  if (resolved.error) {
    await sendCallback({ id: msg.id, status: 503, error: resolved.error });
    return;
  }
  try {
    const res = await sendPageCommand(resolved.tab.id, 'probe_ui', msg.params || {}, 15000);
    if (res?.error) await sendCallback({ id: msg.id, status: 502, error: res.error });
    else await sendCallback({ id: msg.id, status: 200, data: res });
  } catch (e) {
    await sendCallback({ id: msg.id, status: 500, error: e?.message || 'PROBE_UI_FAILED' });
  }
}

async function handleScanImages(msg) {
  const resolved = await resolveGeminiTab({ createIfMissing: false });
  if (resolved.error) {
    await sendCallback({ id: msg.id, status: 503, error: resolved.error });
    return;
  }
  try {
    const res = await sendPageCommand(resolved.tab.id, 'scan_images', {}, 10000);
    if (res?.error) await sendCallback({ id: msg.id, status: 502, error: res.error });
    else await sendCallback({ id: msg.id, status: 200, data: res });
  } catch (e) {
    await sendCallback({ id: msg.id, status: 500, error: e?.message || 'SCAN_IMAGES_FAILED' });
  }
}

async function handleBatchRpc(msg) {
  const { id, params } = msg;
  setState('running');
  metrics.requestCount += 1;
  addLog({
    id,
    type: `RPC:${params?.rpcid || '?'}`,
    time: new Date().toISOString(),
    status: 'processing',
    error: null,
  });

  try {
    const resolved = await resolveGeminiTab({ createIfMissing: true });
    if (resolved.error) throw new Error(resolved.error);
    const out = await sendPageCommand(resolved.tab.id, 'batch_rpc', params, 60000);
    if (out?.error) throw new Error(out.error);

    metrics.successCount += 1;
    metrics.lastError = null;
    updateLog(id, { status: 'success', httpStatus: out.status });
    await sendCallback({ id, status: out.status, data: out.text });
  } catch (e) {
    const err = e?.message || 'BATCH_RPC_FAILED';
    metrics.failedCount += 1;
    metrics.lastError = err;
    updateLog(id, { status: 'failed', error: err });
    await sendCallback({ id, status: 502, error: err });
  } finally {
    persistState();
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
  }
}

async function handleFetchMedia(msg) {
  const { id, params } = msg;
  const url = params?.url;
  setState('running');
  try {
    if (!url || (!url.startsWith('https://') && !url.startsWith('blob:'))) {
      throw new Error('INVALID_MEDIA_URL');
    }
    if (url.startsWith('https://')) {
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) throw new Error(`MEDIA_HTTP_${resp.status}`);
      const buf = await resp.arrayBuffer();
      const mimeType = resp.headers.get('content-type') || 'image/png';
      await sendCallback({
        id,
        status: resp.status,
        data: {
          status: resp.status,
          mimeType,
          size: buf.byteLength,
          base64: arrayBufferToBase64(buf),
        },
      });
      return;
    }
    const resolved = await resolveGeminiTab({ createIfMissing: false });
    if (resolved.error) throw new Error(resolved.error);
    const out = await sendPageCommand(resolved.tab.id, 'fetch_media', params, 60000);
    if (out?.error) throw new Error(out.error);
    await sendCallback({ id, status: out.status, data: out });
  } catch (e) {
    await sendCallback({ id: msg.id, status: 502, error: e?.message || 'FETCH_MEDIA_FAILED' });
  } finally {
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
  }
}

async function waitForTabLoad(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === 'complete') return true;
    await sleep(250);
  }
  return false;
}

async function resetTabToFreshApp(tab) {
  const prefixMatch = (tab.url || '').match(/(\/u\/\d+)/);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  const cleanAppUrl = `https://gemini.google.com${prefix}/app`;
  const curBase = (tab.url || '').split('?')[0];
  if (curBase === cleanAppUrl) {
    await chrome.tabs.reload(tab.id);
  } else {
    await chrome.tabs.update(tab.id, { url: cleanAppUrl });
  }
  await waitForTabLoad(tab.id, 15000);
  await sleep(800);
}

async function handleStreamTurn(msg) {
  const { id, method, params } = msg;
  const isRunTurn = method === 'run_turn';
  setState('running');
  metrics.requestCount += 1;
  addLog({
    id,
    type: isRunTurn ? (params?.createImage ? 'GEN_IMAGE' : 'CHAT_TURN') : 'STREAM_GENERATE',
    time: new Date().toISOString(),
    status: 'processing',
    error: null,
  });

  const runAttempt = async (tab, allowNavRecover) => {
    let port = null;
    let finished = false;
    const openPort = async () => chrome.tabs.connect(tab.id, { name: 'gemini-stream' });
    try {
      port = await openPort();
    } catch {
      await ensureScriptsInjected(tab.id);
      port = await openPort();
    }

    return await new Promise((resolve) => {
      port.onMessage.addListener(async (pMsg) => {
        if (pMsg.type === 'STREAM_CHUNK') {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'stream_chunk',
                id,
                seq: pMsg.seq,
                chunk: pMsg.chunk,
              }),
            );
          }
        } else if (pMsg.type === 'STREAM_DONE') {
          finished = true;
          metrics.successCount += 1;
          metrics.lastError = null;
          persistState();
          updateLog(id, { status: 'success', httpStatus: pMsg.status });
          setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
          await sendCallback({
            id,
            done: true,
            status: pMsg.status,
            totalChunks: pMsg.totalChunks,
            data: pMsg.data || null,
          });
          try { port?.disconnect(); } catch {}
          resolve({ recover: false });
        } else if (pMsg.type === 'STREAM_ERROR') {
          finished = true;
          try { port?.disconnect(); } catch {}
          if (allowNavRecover && isRunTurn && RECOVERABLE_TURN_ERRORS.has(pMsg.error)) {
            resolve({ recover: true });
            return;
          }
          if (isRunTurn && !params?.conversationId && RECOVERABLE_TURN_ERRORS.has(pMsg.error)) {
            await resetTabToFreshApp(tab).catch(() => {});
          }
          metrics.failedCount += 1;
          metrics.lastError = pMsg.error;
          persistState();
          updateLog(id, { status: 'failed', error: pMsg.error });
          setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
          await sendCallback({ id, done: true, status: pMsg.status || 502, error: pMsg.error });
          resolve({ recover: false });
        }
      });

      port.onDisconnect.addListener(async () => {
        if (finished) return;
        finished = true;
        const err = 'TAB_STREAM_PORT_DISCONNECTED';
        metrics.failedCount += 1;
        metrics.lastError = err;
        persistState();
        updateLog(id, { status: 'failed', error: err });
        setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
        await sendCallback({ id, done: true, status: 502, error: err });
        resolve({ recover: false });
      });

      port.postMessage({
        type: isRunTurn ? 'RUN_TURN_START' : 'STREAM_START',
        id,
        params,
      });
    });
  };

  try {
    const resolved = await resolveGeminiTab({ createIfMissing: true });
    if (resolved.error) throw new Error(resolved.error);
    const tab = resolved.tab;

    if (isRunTurn && params?.conversationId) {
      const bare = String(params.conversationId).replace(/^c_/, '');
      if (!(tab.url || '').includes(`/app/${bare}`)) {
        const prefixMatch = (tab.url || '').match(/(\/u\/\d+)/);
        const prefix = prefixMatch ? prefixMatch[1] : '';
        await chrome.tabs.update(tab.id, { url: `https://gemini.google.com${prefix}/app/${bare}` });
        await waitForTabLoad(tab.id, 15000);
        await sleep(800);
      }
    }

    const first = await runAttempt(tab, !params?.conversationId);
    if (first?.recover) {
      await resetTabToFreshApp(tab);
      await runAttempt(tab, false);
    }
  } catch (e) {
    const err = e?.message || 'STREAM_START_FAILED';
    metrics.failedCount += 1;
    metrics.lastError = err;
    persistState();
    updateLog(id, { status: 'failed', error: err });
    setState(ws?.readyState === WebSocket.OPEN ? 'idle' : 'off');
    await sendCallback({ id, done: true, status: 502, error: err });
  }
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
      chrome.alarms.clear('gemini:reconnect');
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
        if (msg.type === 'set_capture_mode') {
          captureMode = Boolean(msg.enabled);
          persistState();
          const tabs = await chrome.tabs.query({ url: GEMINI_URLS });
          for (const t of tabs) {
            chrome.tabs.sendMessage(t.id, { type: 'SET_CAPTURE_MODE', enabled: captureMode }).catch(() => {});
          }
          refreshGlobalBadge();
          return;
        }
        if (msg.type === 'pong') return;

        if (msg.method === 'probe_tab') await handleProbeTab(msg);
        else if (msg.method === 'probe_ui') await handleProbeUi(msg);
        else if (msg.method === 'scan_images') await handleScanImages(msg);
        else if (msg.method === 'batch_rpc') await handleBatchRpc(msg);
        else if (msg.method === 'fetch_media') await handleFetchMedia(msg);
        else if (msg.method === 'stream_generate' || msg.method === 'run_turn') {
          await handleStreamTurn(msg);
        }
      } catch (e) {
        console.error('[OpenClipo/Gemini] Message error:', e);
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
  chrome.alarms.clear('gemini:reconnect');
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
  if ((saved.schemaVersion || 1) >= 2) {
    if (Number.isInteger(saved.httpPort)) httpPort = saved.httpPort;
    if (Number.isInteger(saved.wsPort)) wsPort = saved.wsPort;
  }
  profileId = saved.profileId || crypto.randomUUID();
  if (saved.callbackSecret) callbackSecret = saved.callbackSecret;
  if (typeof saved.captureMode === 'boolean') captureMode = saved.captureMode;
  if (saved.metrics) Object.assign(metrics, saved.metrics);
  persistState();

  chrome.alarms.create('gemini:keepAlive', { periodInMinutes: 0.4 });
  if (enabled) await connect();
}

export const geminiSub = {
  id: 'gemini',
  name: 'Gemini',
  description: 'Kết nối gemini.google.com với server Rust trong Studio.',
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
    const tabs = await chrome.tabs.query({ url: GEMINI_URLS });
    for (const t of tabs) {
      if (!t.discarded) void ensureScriptsInjected(t.id).catch(() => {});
    }
  },

  async onAlarm(alarmName) {
    await this.ensureInitialized();
    if (!enabled) return;
    if (alarmName === 'gemini:reconnect') await connect();
    if (alarmName === 'gemini:keepAlive') {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
        if (state === 'idle') void pushTabStatus();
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
      const tabs = await chrome.tabs.query({ url: GEMINI_URLS });
      if (tabs.length) {
        await chrome.tabs.update(tabs[0].id, { active: true });
        return { ok: true, tabId: tabs[0].id };
      }
      const tab = await chrome.tabs.create({ url: GEMINI_APP_URL });
      return { ok: true, tabId: tab.id };
    }
    return { error: `Unknown action: ${action}` };
  },

  async handleContentMessage(msg) {
    await this.ensureInitialized();
    if (msg?.type === 'GET_CAPTURE_MODE') {
      return { captureMode };
    }
    if (msg?.type === 'NETLOG_CAPTURE' && captureMode && msg.payload) {
      metrics.captureCount += 1;
      persistState();
      fetch(`${httpBase()}/api/ext/netlog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg.payload),
      }).catch(() => {});
      return { ok: true };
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
      captureMode,
      metrics: { ...metrics },
      tabs,
      log: requestLog.slice(0, 30),
    };
  },
};
