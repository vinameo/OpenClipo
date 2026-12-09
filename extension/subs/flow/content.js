/**
 * OpenClipo Sub-Extension: Flow ISOLATED world content bridge.
 *
 * Relays `FLOW_PAGE_CMD` messages from `subs/flow/background.js` to
 * `subs/flow/page_runner.js` in the MAIN world and forwards passive
 * `FLOW_MEDIA_CAPTURE` discoveries back to the service worker.
 */
(function () {
  'use strict';

  const BRIDGE_VERSION =
    chrome?.runtime?.getManifest?.()?.version_name ||
    chrome?.runtime?.getManifest?.()?.version ||
    '0.1.047';

  if (window.__openclipoFlowContentBridgeVersion === BRIDGE_VERSION && chrome?.runtime?.id) return;
  if (typeof window.__openclipoFlowContentBridgeCleanup === 'function') {
    try { window.__openclipoFlowContentBridgeCleanup(); } catch {}
  }
  window.__openclipoFlowContentBridgeVersion = BRIDGE_VERSION;
  const _abortCtrl = new AbortController();
  window.__openclipoFlowContentBridgeCleanup = () => _abortCtrl.abort();

  function safeSendMessage(message) {
    try {
      if (!chrome?.runtime?.id) return;
      const p = chrome.runtime.sendMessage(message);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Ignore invalidated extension context after reload
    }
  }

  window.addEventListener(
    'FLOW_MEDIA_CAPTURE',
    (e) => {
      const urls = e.detail?.urls;
      if (!Array.isArray(urls) || !urls.length) return;
      safeSendMessage({
        type: 'FLOW_MEDIA_REFRESH',
        subId: 'flow',
        urls,
      });
    },
    { signal: _abortCtrl.signal },
  );

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'FLOW_PAGE_CMD') return false;

    const { requestId, action, params, timeoutMs = 30000 } = msg;

    const onResponse = (e) => {
      if (e.detail?.requestId !== requestId) return;
      window.removeEventListener('FLOW_PAGE_RES', onResponse);
      clearTimeout(timer);
      reply(e.detail.result);
    };

    const timer = setTimeout(() => {
      window.removeEventListener('FLOW_PAGE_RES', onResponse);
      reply({ error: 'FLOW_CONTENT_TIMEOUT' });
    }, timeoutMs);

    window.addEventListener('FLOW_PAGE_RES', onResponse);
    window.dispatchEvent(
      new CustomEvent('FLOW_PAGE_CMD', {
        detail: { requestId, action, params },
      }),
    );

    return true;
  });
})();
