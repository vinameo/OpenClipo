/**
 * Gemini Kit — ISOLATED world content script bridge on gemini.google.com.
 *
 * Relays:
 * 1. One-shot commands (`PAGE_CMD`) between background.js and page_runner.js.
 * 2. Streaming sessions over a persistent `chrome.runtime.Port` (`gemini-stream`)
 *    so `page_runner.js` can push incremental chunks from `reader.read()`.
 */
(function () {
  'use strict';

  const BRIDGE_VERSION =
    chrome?.runtime?.getManifest?.()?.version_name ||
    chrome?.runtime?.getManifest?.()?.version ||
    '0.1.047';

  if (window.__geminiKitContentBridgeVersion === BRIDGE_VERSION && chrome?.runtime?.id) return;
  window.__geminiKitContentBridgeVersion = BRIDGE_VERSION;
  window.__geminiKitContentBridge = true;

  const streamPorts = new Map();

  function safeSendMessage(message, callback) {
    try {
      if (!chrome?.runtime?.id) return;
      const p = callback
        ? chrome.runtime.sendMessage(message, callback)
        : chrome.runtime.sendMessage(message);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Extension was reloaded while this tab stayed open; ignore stale content script
    }
  }

  safeSendMessage({ type: 'GET_CAPTURE_MODE' }, (res) => {
    if (chrome.runtime?.lastError) return;
    if (res && typeof res.captureMode === 'boolean') {
      window.dispatchEvent(new CustomEvent('GEMINI_SET_CAPTURE_MODE', {
        detail: { enabled: res.captureMode },
      }));
    }
  });

  window.addEventListener('GEMINI_CAPTURE_EVENT', (e) => {
    if (!e.detail) return;
    safeSendMessage({ type: 'NETLOG_CAPTURE', payload: e.detail });
  });

  chrome.runtime.onMessage.addListener((msg, _, reply) => {
    if (msg?.type === 'SET_CAPTURE_MODE') {
      window.dispatchEvent(new CustomEvent('GEMINI_SET_CAPTURE_MODE', {
        detail: { enabled: Boolean(msg.enabled) },
      }));
      reply({ ok: true });
      return false;
    }
    if (msg?.type !== 'PAGE_CMD') return;

    const { requestId, action, params, timeoutMs = 30000 } = msg;

    const onResponse = (e) => {
      if (e.detail?.requestId !== requestId) return;
      window.removeEventListener('GEMINI_PAGE_RES', onResponse);
      clearTimeout(timer);
      reply(e.detail.result);
    };

    const timer = setTimeout(() => {
      window.removeEventListener('GEMINI_PAGE_RES', onResponse);
      reply({ error: 'CONTENT_TIMEOUT' });
    }, timeoutMs);

    window.addEventListener('GEMINI_PAGE_RES', onResponse);
    window.dispatchEvent(new CustomEvent('GEMINI_PAGE_CMD', {
      detail: { requestId, action, params },
    }));

    return true;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'gemini-stream') return;

    let activeStreamId = null;

    port.onMessage.addListener((msg) => {
      if (msg?.type === 'STREAM_START' && msg.id) {
        activeStreamId = msg.id;
        streamPorts.set(msg.id, port);
        window.dispatchEvent(new CustomEvent('GEMINI_STREAM_START', {
          detail: { id: msg.id, params: msg.params },
        }));
      } else if (msg?.type === 'RUN_TURN_START' && msg.id) {
        activeStreamId = msg.id;
        streamPorts.set(msg.id, port);
        window.dispatchEvent(new CustomEvent('GEMINI_RUN_TURN_START', {
          detail: { id: msg.id, params: msg.params },
        }));
      } else if (msg?.type === 'STREAM_ABORT' && msg.id) {
        window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ABORT', {
          detail: { id: msg.id },
        }));
      }
    });

    port.onDisconnect.addListener(() => {
      if (activeStreamId) {
        streamPorts.delete(activeStreamId);
        window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ABORT', {
          detail: { id: activeStreamId },
        }));
      }
    });
  });

  window.addEventListener('GEMINI_STREAM_CHUNK', (e) => {
    const { id, seq, chunk } = e.detail || {};
    const port = id ? streamPorts.get(id) : null;
    if (!port) return;
    try {
      port.postMessage({ type: 'STREAM_CHUNK', id, seq, chunk });
    } catch {
      streamPorts.delete(id);
    }
  });

  window.addEventListener('GEMINI_STREAM_DONE', (e) => {
    const { id, status, totalChunks, data } = e.detail || {};
    const port = id ? streamPorts.get(id) : null;
    if (!port) return;
    streamPorts.delete(id);
    try {
      port.postMessage({ type: 'STREAM_DONE', id, status, totalChunks, data: data || null });
    } catch { /* port closed */ }
  });

  window.addEventListener('GEMINI_STREAM_ERROR', (e) => {
    const { id, status, error } = e.detail || {};
    const port = id ? streamPorts.get(id) : null;
    if (!port) return;
    streamPorts.delete(id);
    try {
      port.postMessage({ type: 'STREAM_ERROR', id, status, error });
    } catch { /* port closed */ }
  });
})();
