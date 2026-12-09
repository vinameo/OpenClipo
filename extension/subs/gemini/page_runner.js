/**
 * Gemini Kit — MAIN world page runner on gemini.google.com.
 *
 * Runs directly in the page's JavaScript context to read WIZ_global_data
 * (`SNlM0e` CSRF `at`, `FdrFJe` `f.sid`, `cfb2h` `bl`) and execute
 * same-origin `fetch()` calls with browser session cookies.
 */
(function () {
  'use strict';

  const RUNNER_VERSION = document.documentElement?.dataset?.openclipoExtVersion || '0.1.047';

  if (window.__geminiKitPageRunnerVersion === RUNNER_VERSION) return;
  if (typeof window.__geminiKitPageRunnerCleanup === 'function') {
    try { window.__geminiKitPageRunnerCleanup(); } catch {}
  }
  window.__geminiKitPageRunnerVersion = RUNNER_VERSION;
  const _runnerListenerAbort = new AbortController();
  window.__geminiKitPageRunnerCleanup = () => _runnerListenerAbort.abort();

  const activeStreams = new Map();
  let captureEnabled = Boolean(window.__geminiKitCaptureEnabled);

  const _SAFE_REQ_HEADER = (name) => {
    const low = String(name || '').toLowerCase();
    return low === 'content-type' || low.startsWith('x-goog-ext-') || low.startsWith('x-goog-upload-');
  };

  function _headersToSafeObj(headers) {
    const out = {};
    if (!headers) return out;
    if (headers instanceof Headers) {
      headers.forEach((v, k) => { if (_SAFE_REQ_HEADER(k)) out[k] = v; });
    } else if (Array.isArray(headers)) {
      for (const [k, v] of headers) { if (_SAFE_REQ_HEADER(k)) out[k] = v; }
    } else if (typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers)) { if (_SAFE_REQ_HEADER(k)) out[k] = String(v); }
    }
    return out;
  }

  function _bodyToString(body) {
    if (body == null) return null;
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      try { return new TextDecoder('utf-8').decode(body); } catch { return null; }
    }
    return null;
  }

  function _emitCapture(entry) {
    window.dispatchEvent(new CustomEvent('GEMINI_CAPTURE_EVENT', { detail: entry }));
  }

  if (!window.__geminiKitNetworkHooksInstalled) {
    window.__geminiKitNetworkHooksInstalled = true;

    // Hook fetch() in MAIN world for Capture Mode (catches StreamGenerate, XHR/fetch + response preview)
    const _origFetch = window.fetch;
    window.fetch = async function (...args) {
      let capMeta = null;
      if (window.__geminiKitCaptureEnabled) {
        try {
          const input = args[0];
          const init = args[1] || {};
          const isReq = typeof Request !== 'undefined' && input instanceof Request;
          const url = typeof input === 'string' ? input : (input?.url || '');
          const method = (init.method || (isReq ? input.method : 'GET') || 'GET').toUpperCase();
          if (method === 'POST' && url && !url.includes('127.0.0.1:') && !url.includes('/log')) {
            let bodyPromise = Promise.resolve(_bodyToString(init.body));
            if (init.body == null && isReq) {
              try {
                bodyPromise = input.clone().text().catch(() => null);
              } catch { /* ignore */ }
            }
            capMeta = {
              url: url.startsWith('http') ? url : new URL(url, location.origin).href,
              method,
              headers: _headersToSafeObj(init.headers || (isReq ? input.headers : null)),
              bodyPromise,
            };
          }
        } catch { /* ignore */ }
      }

      const resp = await _origFetch.apply(this, args);
      if (capMeta) {
        try {
          const clone = resp.clone();
          Promise.all([capMeta.bodyPromise, clone.text().catch(() => null)]).then(([body, text]) => {
            _emitCapture({
              ts: new Date().toISOString(),
              source: 'fetch',
              url: capMeta.url,
              method: capMeta.method,
              statusCode: resp.status,
              headers: capMeta.headers,
              body,
              responsePreview: text ? text.slice(0, 8000) : null,
            });
          }).catch(() => {});
        } catch { /* ignore */ }
      }
      return resp;
    };

    // Hook XMLHttpRequest in MAIN world
    const _origXhrOpen = XMLHttpRequest.prototype.open;
    const _origXhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const _origXhrSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__gkMeta = {
        method: String(method || 'GET').toUpperCase(),
        url: String(url || ''),
        headers: {},
      };
      return _origXhrOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (this.__gkMeta && _SAFE_REQ_HEADER(name)) {
        this.__gkMeta.headers[name] = String(value);
      }
      return _origXhrSetHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function (body) {
      const meta = this.__gkMeta;
      if (window.__geminiKitCaptureEnabled && meta && meta.method === 'POST' && !meta.url.includes('127.0.0.1:')) {
        const bodyStr = _bodyToString(body);
        this.addEventListener('loadend', () => {
          if (!window.__geminiKitCaptureEnabled) return;
          let preview = null;
          try {
            if (typeof this.responseText === 'string') preview = this.responseText.slice(0, 8000);
          } catch { /* non-text responseType */ }
          _emitCapture({
            ts: new Date().toISOString(),
            source: 'xhr',
            url: meta.url.startsWith('http') ? meta.url : new URL(meta.url, location.origin).href,
            method: meta.method,
            statusCode: this.status,
            headers: meta.headers,
            body: bodyStr,
            responsePreview: preview,
          });
        });
      }
      return _origXhrSend.call(this, body);
    };
  }

  window.addEventListener('GEMINI_SET_CAPTURE_MODE', (e) => {
    captureEnabled = Boolean(e.detail?.enabled);
    window.__geminiKitCaptureEnabled = captureEnabled;
  }, { signal: _runnerListenerAbort.signal });

  function getAccountPrefix() {
    const match = location.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
    return match ? match[1] : '';
  }

  function getWizContext() {
    const wiz = globalThis.WIZ_global_data || {};
    const at = wiz.SNlM0e || '';
    const sid = wiz.FdrFJe || '';
    const bl = wiz.cfb2h || '';
    const hl = (document.documentElement.lang || navigator.language || 'en').split('-')[0];
    const accountPrefix = getAccountPrefix();
    return { wiz, at, sid, bl, hl, accountPrefix };
  }

  function buildWizUrl(endpointPath, extraQuery = {}) {
    const ctx = getWizContext();
    if (!ctx.at) {
      return { error: 'NO_AT_TOKEN', ctx };
    }
    const reqid = Math.floor(Math.random() * 900000) + 100000;
    const params = new URLSearchParams({
      ...extraQuery,
      bl: ctx.bl,
      'f.sid': ctx.sid,
      hl: ctx.hl,
      _reqid: String(reqid),
      rt: 'c',
    });
    const url = `${ctx.accountPrefix}${endpointPath}?${params.toString()}`;
    return { url, ctx };
  }

  async function handleProbeWiz() {
    const ctx = getWizContext();
    const imgQuota = _detectImageQuotaInUi();
    return {
      ok: true,
      runnerVersion: RUNNER_VERSION,
      hasAt: Boolean(ctx.at),
      bl: ctx.bl || null,
      sidPresent: Boolean(ctx.sid),
      hl: ctx.hl,
      accountPrefix: ctx.accountPrefix || '/u/0',
      pathname: location.pathname,
      userHint: ctx.wiz.oPEP7c || null,
      composerReady: Boolean(_findComposerRoot({ allowContainer: true })),
      imageQuotaExhausted: Boolean(imgQuota),
      imageQuotaReason: imgQuota ? imgQuota.message : null,
    };
  }

  async function handleBatchRpc(params) {
    const { rpcid, freq, sourcePath, match } = params || {};
    if (!rpcid || !freq) {
      return { error: 'INVALID_BATCH_RPC' };
    }
    const built = buildWizUrl('/_/BardChatUi/data/batchexecute', {
      rpcids: rpcid,
      'source-path': sourcePath || location.pathname || '/app',
    });
    if (built.error) return { error: built.error };

    const resp = await fetch(built.url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'x-same-domain': '1',
      },
      body: new URLSearchParams({ 'f.req': freq, at: built.ctx.at }),
    });
    const text = await resp.text();
    if (match) {
      const idx = text.indexOf(match);
      return {
        status: resp.status,
        matched: idx !== -1,
        text: idx === -1 ? '' : text.slice(idx, idx + 1200),
      };
    }
    return { status: resp.status, text };
  }

  async function handleScanImages() {
    const imgs = Array.from(document.querySelectorAll('img'));
    const seen = new Set();
    const results = [];
    for (const img of imgs) {
      const src = img.currentSrc || img.src || '';
      if (!src || seen.has(src)) continue;
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!src.includes('googleusercontent.com') && !src.startsWith('blob:')) continue;
      if (w > 0 && w < 128 && h > 0 && h < 128) continue; // skip tiny avatars/icons
      seen.add(src);
      results.push({
        src,
        alt: img.alt || '',
        width: w,
        height: h,
      });
    }
    return { ok: true, count: results.length, images: results };
  }

  function extractImageViaCanvas(img) {
    if (!img || !img.complete || !img.naturalWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    const comma = dataUrl.indexOf(',');
    return {
      src: img.currentSrc || img.src || '',
      mimeType: 'image/png',
      width: img.naturalWidth,
      height: img.naturalHeight,
      base64: dataUrl.slice(comma + 1),
    };
  }

  function _isVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  const _CHAT_SAFE_ANCESTOR =
    'chat-window, input-area-v2, input-container, .input-area-container, top-bar-actions';
  const _STRICT_SIDEBAR_ANCESTOR =
    'side-navigation-content, mat-sidenav, mat-drawer, [data-test-id="side-nav"], [data-test-id="overflow-container"], [data-test-id="chats-expandable-section"], infinite-scroller.chat-history, conversations-list, .conversations-container, .conversation-items-container, .conversation-actions-container, [data-test-id="conversation"], [data-test-id="actions-menu-button"], chat-app-side-nav-menu-button, [data-test-id="side-nav-sparkle-button"]';

  function _isInSidebar(el) {
    if (!el || typeof el.closest !== 'function') return false;
    if (el.closest(_STRICT_SIDEBAR_ANCESTOR)) return true;
    if (el.closest(_CHAT_SAFE_ANCESTOR)) return false;
    if (el.closest('.cdk-overlay-container')) return false;
    return Boolean(
      el.closest('bard-sidenav, side-navigation-v2, side-navigation, [data-test-id*="sidenav"], [data-test-id*="sidebar"]'),
    );
  }

  function _isConversationActionTrigger(el) {
    const aria = _norm(el?.getAttribute?.('aria-label'));
    const testId = _norm(el?.getAttribute?.('data-test-id'));
    if (
      aria.startsWith('lựa chọn khác') ||
      aria.startsWith('more options') ||
      aria.includes('actions for ') ||
      testId === 'actions-menu-button' ||
      testId.includes('conversation')
    ) {
      return true;
    }
    return Boolean(
      el?.closest?.(
        'conversations-list, .conversation-items-container, .conversation-actions-container, [data-test-id="conversation"], [data-test-id="actions-menu-button"]',
      ),
    );
  }

  function _ancestorsSummary(el, maxDepth = 6, includeDetails = false) {
    const parts = [];
    let cur = el?.parentElement;
    for (let i = 0; cur && i < maxDepth; i += 1, cur = cur.parentElement) {
      const tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      const tid = cur.getAttribute?.('data-test-id');
      const id = includeDetails && cur.id ? `#${cur.id}` : '';
      const cls = includeDetails && typeof cur.className === 'string' && cur.className.trim()
        ? `.${cur.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
      parts.push(tid ? `${tag}${id}[${tid}]${cls}` : `${tag}${id}${cls}`);
    }
    return parts.join(' < ');
  }

  async function handleProbeUi(params = {}) {
    const rawButtonEls = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], mat-option'));
    const summarizeEl = (el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || '').trim().slice(0, 60),
        aria: el.getAttribute('aria-label'),
        pressed: el.getAttribute('aria-pressed'),
        testId: el.getAttribute('data-test-id'),
        role: el.getAttribute('role'),
        hasShadow: Boolean(el.shadowRoot),
        inSidebar: _isInSidebar(el),
        convTrig: _isConversationActionTrigger(el),
        vis: _isVisible(el),
        display: st.display,
        visibility: st.visibility,
        w: Math.round(r.width),
        h: Math.round(r.height),
        x: Math.round(r.left),
        y: Math.round(r.top),
        ancestors: _ancestorsSummary(el),
      };
    };
    const snapshotOverlay = (trigger = null) => {
      const roots = [];
      const ctrlId = trigger?.getAttribute?.('aria-controls');
      if (ctrlId) {
        const controlled = document.getElementById(ctrlId);
        if (controlled) roots.push(controlled);
      }
      for (const pane of document.querySelectorAll('.cdk-overlay-container .cdk-overlay-pane')) {
        if (_isVisible(pane)) roots.push(pane);
      }
      if (!roots.length) {
        const ov = document.querySelector('.cdk-overlay-container');
        if (ov) roots.push(ov);
      }
      const seen = new Set();
      const out = [];
      for (const root of roots) {
        for (const el of root.querySelectorAll('gem-menu, gem-menu-item, button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="button"], mat-option, mat-list-item, [tabindex="0"]')) {
          if (seen.has(el) || !_isVisible(el)) continue;
          seen.add(el);
          out.push(summarizeEl(el));
          if (out.length >= 40) return out;
        }
      }
      return out;
    };
    const buttons = rawButtonEls
      .filter((el) => !_isInSidebar(el) && _isVisible(el))
      .slice(0, 80)
      .map(summarizeEl);
    const hiddenOrSidebar = rawButtonEls
      .filter((el) => _isInSidebar(el) || !_isVisible(el))
      .slice(0, 30)
      .map(summarizeEl);
    const composerHost = _findComposerRoot({ allowContainer: true }) || document.querySelector('chat-window');
    const composerButtons = composerHost
      ? Array.from(composerHost.querySelectorAll('button, [role="button"], [role="menuitem"], mat-option'))
          .slice(0, 40)
          .map(summarizeEl)
      : [];
    const overlayButtons = snapshotOverlay();

    let inspectedMenus = null;
    if (params?.inspect_menus && composerHost) {
      inspectedMenus = {
        modeOverlay: [],
        modeOverlayHtml: null,
        modeSwitcherHtml: null,
        toolsOverlay: [],
        afterCreateImageComposer: [],
        afterCreateImageOverlay: [],
        ratioOverlay: [],
        ratioOverlayHtml: null,
      };
      await _dismissOpenMenus();
      const modeTrigger = composerHost.querySelector('[data-test-id="bard-mode-menu-button"]');
      if (modeTrigger && _isVisible(modeTrigger)) {
        modeTrigger.click();
        await _waitFor(() => snapshotOverlay(modeTrigger).length > 0, 2000, 50);
        await _sleep(150);
        inspectedMenus.modeOverlay = snapshotOverlay(modeTrigger);
        if (!inspectedMenus.modeOverlay.length) {
          const ctrlId = modeTrigger.getAttribute('aria-controls');
          const ctrlEl = ctrlId ? document.getElementById(ctrlId) : null;
          const ov = document.querySelector('.cdk-overlay-container');
          inspectedMenus.modeOverlayHtml = ctrlEl ? ctrlEl.outerHTML.slice(0, 1200) : (ov ? ov.innerHTML.slice(0, 1200) : null);
          inspectedMenus.modeSwitcherHtml = modeTrigger.closest('bard-mode-switcher')?.innerHTML?.slice(0, 1200) || null;
        }
        await _dismissOpenMenus();
      }
      const toolsTrigger = _findToolsButton(composerHost);
      if (toolsTrigger && _isVisible(toolsTrigger)) {
        toolsTrigger.click();
        await _waitFor(() => snapshotOverlay(toolsTrigger).length > 0, 2000, 50);
        await _sleep(150);
        inspectedMenus.toolsOverlay = snapshotOverlay(toolsTrigger);
        const createOpt = _findOverlayMenuOption(['tạo hình ảnh', 'tạo ảnh', 'create image'], toolsTrigger);
        if (createOpt) {
          _activateControl(createOpt);
          await _waitFor(() => _findCreateImageChip(composerHost) && !_hasOpenOverlay(), 2000, 50);
          await _sleep(150);
          inspectedMenus.afterCreateImageComposer = Array.from(
            composerHost.querySelectorAll('button, [role="button"], [role="menuitem"], mat-option, gem-menu-item'),
          )
            .filter(_isVisible)
            .slice(0, 40)
            .map(summarizeEl);
          inspectedMenus.afterCreateImageOverlay = snapshotOverlay();

          const ratioTrigger = _findAspectRatioButton(composerHost);
          if (ratioTrigger) {
            ratioTrigger.click();
            await _waitFor(() => snapshotOverlay(ratioTrigger).length > 0, 2000, 50);
            await _sleep(150);
            inspectedMenus.ratioOverlay = snapshotOverlay(ratioTrigger);
            if (!inspectedMenus.ratioOverlay.length) {
              const ctrlId = ratioTrigger.getAttribute('aria-controls');
              const ctrlEl = ctrlId ? document.getElementById(ctrlId) : null;
              const ov = document.querySelector('.cdk-overlay-container');
              inspectedMenus.ratioOverlayHtml = ctrlEl ? ctrlEl.outerHTML.slice(0, 1200) : (ov ? ov.innerHTML.slice(0, 1200) : null);
            }
            await _dismissOpenMenus();
          }

          const deselectBtn = _findCreateImageChip(composerHost);
          if (deselectBtn && _isChipActive(deselectBtn)) {
            _activateControl(deselectBtn);
            await _waitFor(() => !_findCreateImageChip(composerHost), 1000, 50);
          }
        }
        await _dismissOpenMenus();
      }
    }

    const inputEl = _findInputBox();
    const newChatEls = Array.from(document.querySelectorAll('a[href="/app"], a[href$="/app"], [data-test-id="new-chat-button"], button[aria-label*="mới"], button[aria-label*="New chat"]'))
      .slice(0, 10)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || '').trim().slice(0, 50),
        aria: el.getAttribute('aria-label'),
        visible: _isVisible(el),
      }));
    const inputs = Array.from(document.querySelectorAll('[contenteditable="true"], textarea, rich-textarea'))
      .slice(0, 10)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        aria: el.getAttribute('aria-label'),
        visible: _isVisible(el),
      }));
    return {
      ok: true,
      runnerVersion: RUNNER_VERSION,
      pathname: location.pathname,
      totalButtonEls: rawButtonEls.length,
      inputAncestors: inputEl ? _ancestorsSummary(inputEl, 28, true) : null,
      buttons,
      hiddenOrSidebar,
      composerButtons,
      overlayButtons,
      inspectedMenus,
      newChatEls,
      inputs,
      responsesCount: document.querySelectorAll('model-response').length,
    };
  }

  async function handleFetchMedia(params) {
    const { url } = params || {};
    if (!url || (!url.startsWith('https://') && !url.startsWith('blob:'))) {
      return { error: 'INVALID_MEDIA_URL' };
    }
    // gemini.google.com's connect-src CSP blocks fetch('blob:...').
    // Extract decoded pixels directly from the rendered <img> via <canvas>.
    if (url.startsWith('blob:')) {
      const img = Array.from(document.querySelectorAll('img')).find(
        (el) => (el.currentSrc || el.src) === url && el.complete && el.naturalWidth > 0,
      );
      const extracted = extractImageViaCanvas(img);
      if (!extracted) {
        return { error: 'BLOB_IMG_NOT_FOUND_IN_DOM' };
      }
      return {
        status: 200,
        mimeType: extracted.mimeType,
        size: Math.floor(extracted.base64.length * 0.75),
        base64: extracted.base64,
        extractedFromCanvas: true,
      };
    }

    try {
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) {
        return { status: resp.status, error: `MEDIA_HTTP_${resp.status}` };
      }
      const blob = await resp.blob();
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const res = String(reader.result || '');
          const comma = res.indexOf(',');
          resolve(comma >= 0 ? res.slice(comma + 1) : res);
        };
        reader.onerror = () => reject(new Error('FILE_READER_ERROR'));
        reader.readAsDataURL(blob);
      });
      return {
        status: resp.status,
        mimeType: blob.type || resp.headers.get('content-type') || 'image/png',
        size: blob.size,
        base64,
      };
    } catch (fetchErr) {
      return { error: fetchErr?.message || 'FETCH_MEDIA_ERROR' };
    }
  }

  async function handleStreamStart(detail) {
    const { id, params } = detail || {};
    const { endpointPath, freq, extraHeaders = {}, sourcePath } = params || {};
    if (!id || !freq) {
      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ERROR', {
        detail: { id, error: 'INVALID_STREAM_REQUEST' },
      }));
      return;
    }

    const path = endpointPath || '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';
    const extraQuery = sourcePath ? { 'source-path': sourcePath } : {};
    const built = buildWizUrl(path, extraQuery);
    if (built.error) {
      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ERROR', {
        detail: { id, error: built.error },
      }));
      return;
    }

    const controller = new AbortController();
    activeStreams.set(id, controller);

    try {
      const headers = {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'x-same-domain': '1',
        ...extraHeaders,
      };
      const resp = await fetch(built.url, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: new URLSearchParams({ 'f.req': freq, at: built.ctx.at }),
        signal: controller.signal,
      });

      if (!resp.ok || !resp.body) {
        const errText = await resp.text().catch(() => '');
        window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ERROR', {
          detail: { id, status: resp.status, error: `HTTP_${resp.status}: ${errText.slice(0, 300)}` },
        }));
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let seq = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (chunk) {
          seq += 1;
          window.dispatchEvent(new CustomEvent('GEMINI_STREAM_CHUNK', {
            detail: { id, seq, chunk },
          }));
        }
      }
      const tail = decoder.decode();
      if (tail) {
        seq += 1;
        window.dispatchEvent(new CustomEvent('GEMINI_STREAM_CHUNK', {
          detail: { id, seq, chunk: tail },
        }));
      }

      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_DONE', {
        detail: { id, status: resp.status, totalChunks: seq },
      }));
    } catch (e) {
      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ERROR', {
        detail: { id, error: e?.name === 'AbortError' ? 'STREAM_ABORTED' : (e?.message || 'STREAM_FAILED') },
      }));
    } finally {
      activeStreams.delete(id);
    }
  }

  window.addEventListener('GEMINI_PAGE_CMD', async (e) => {
    const { requestId, action, params } = e.detail || {};
    if (!requestId) return;
    try {
      let result;
      if (action === 'probe_wiz') result = await handleProbeWiz();
      else if (action === 'probe_ui') result = await handleProbeUi(params);
      else if (action === 'batch_rpc') result = await handleBatchRpc(params);
      else if (action === 'scan_images') result = await handleScanImages();
      else if (action === 'fetch_media') result = await handleFetchMedia(params);
      else result = { error: `UNKNOWN_ACTION: ${action}` };

      window.dispatchEvent(new CustomEvent('GEMINI_PAGE_RES', {
        detail: { requestId, result },
      }));
    } catch (err) {
      window.dispatchEvent(new CustomEvent('GEMINI_PAGE_RES', {
        detail: { requestId, result: { error: err?.message || 'PAGE_RUNNER_ERROR' } },
      }));
    }
  }, { signal: _runnerListenerAbort.signal });

  const _QUOTA_PATTERNS = [
    /đã đạt đến hạn mức/i,
    /đạt đến hạn mức/i,
    /hạn mức sẽ được đặt lại/i,
    /đặt lại vào(?:\s+lúc)?\s+\d{1,2}\s*[:h]\s*\d{2}/i,
    /đạt đến giới hạn/i,
    /vượt quá giới hạn/i,
    /hết lượt/i,
    /reached (?:your|the) (?:image )?(?:creation|generation|usage )?limit/i,
    /usage limit/i,
    /limit (?:will )?resets? at/i,
    /quota exceeded/i,
    /too many requests/i,
    /rate limit/i,
    /try again later/i,
    /thử lại sau/i,
  ];
  const _IMAGE_QUOTA_PATTERNS = [
    /hạn mức tạo (?:hình )?ảnh/i,
    /đã đạt đến hạn mức\s*[·•\-–]?\s*đặt lại vào/i,
    /hạn mức sẽ được đặt lại vào lúc/i,
    /tiếp tục trò chuyện cho đến khi hạn mức/i,
    /image (?:creation|generation) limit/i,
    /limit (?:will )?resets? at/i,
    /you can keep chatting until/i,
  ];
  const _UNUSUAL_PATTERNS = [
    /unusual activity/i,
    /hoạt động bất thường/i,
  ];

  function _collectComposerAndOverlayQuotaText() {
    const parts = [];
    const seen = new Set();
    const composer = _findComposerRoot({ allowContainer: true });
    if (composer) {
      for (const el of Array.from(composer.querySelectorAll('div, span, p, button, a'))) {
        if (!_isVisible(el)) continue;
        if (el.closest?.('rich-textarea, .ql-editor, [contenteditable="true"], bard-mode-switcher, simplified-input-menu')) continue;
        const txt = (el.innerText || '').trim();
        if (txt && txt.length <= 240 && !seen.has(txt)) {
          seen.add(txt);
          parts.push(txt);
        }
      }
    }
    for (const sel of ['.cdk-overlay-container .cdk-overlay-pane', '.cdk-overlay-container .cdk-overlay-pane gem-menu-item', '.cdk-overlay-container .cdk-overlay-pane [role="menuitem"]', '.cdk-overlay-container .cdk-overlay-pane div', '.cdk-overlay-container .cdk-overlay-pane span', 'zero-state', '.zero-state', '[data-test-id*="limit"]', '[data-test-id*="quota"]']) {
      for (const el of Array.from(document.querySelectorAll(sel))) {
        if (!_isVisible(el)) continue;
        const txt = (el.innerText || '').trim();
        if (txt && !seen.has(txt)) {
          seen.add(txt);
          parts.push(txt.slice(0, 400));
        }
      }
    }
    return parts.filter(Boolean).join('\n').trim();
  }

  function _detectImageQuotaInUi({ openToolsMenu = false } = {}) {
    const composer = _findComposerRoot({ allowContainer: true });
    const uiBlob = _collectComposerAndOverlayQuotaText();
    if (uiBlob) {
      for (const re of _IMAGE_QUOTA_PATTERNS) {
        if (re.test(uiBlob)) {
          const line = uiBlob
            .split(/\n+/)
            .map((s) => s.trim())
            .find((s) => _IMAGE_QUOTA_PATTERNS.some((p) => p.test(s)) || /đặt lại|reset|hạn mức|limit/i.test(s));
          return { code: 'IMAGE_QUOTA_REACHED', message: (line || uiBlob).slice(0, 240) };
        }
      }
      if (composer) {
        const hasUsageBtn = Array.from(composer.querySelectorAll('button, [role="button"], a')).some((b) => {
          if (!_isVisible(b) || _isInSidebar(b)) return false;
          const t = _norm(b.innerText || b.getAttribute?.('aria-label'));
          return t.includes('xem mức sử dụng') || t.includes('view usage');
        });
        if (hasUsageBtn) {
          const limitLine = uiBlob
            .split(/\n+/)
            .map((s) => s.trim())
            .find((s) => /hạn mức|đặt lại|giới hạn|limit|reset/i.test(s));
          return {
            code: 'IMAGE_QUOTA_REACHED',
            message: (limitLine || 'Đã đạt đến hạn mức tạo hình ảnh (Xem mức sử dụng)').slice(0, 240),
          };
        }
      }
    }

    if (openToolsMenu) {
      const disabledCreateOpt = _findOverlayMenuOption(['tạo hình ảnh', 'tạo ảnh', 'create image'], null, { skipDisabled: false });
      if (disabledCreateOpt && !_isEnabledControl(disabledCreateOpt)) {
        const limitLine = (uiBlob || '')
          .split(/\n+/)
          .map((s) => s.trim())
          .find((s) => /hạn mức|đặt lại|nâng cấp|limit|reset|upgrade/i.test(s));
        return {
          code: 'IMAGE_QUOTA_REACHED',
          message: (limitLine || 'Tạo hình ảnh đang bị khóa do hết hạn mức').slice(0, 240),
        };
      }
    }
    return null;
  }

  function _detectQuotaOrAbuse(extraText = '', { createImage = false } = {}) {
    const snippets = [extraText];
    for (const el of document.querySelectorAll('[role="alert"], mat-snack-bar-container, .error-container, .rate-limit-banner')) {
      if (_isVisible(el)) {
        snippets.push(el.innerText || '');
      }
    }
    const blob = snippets.filter(Boolean).join('\n').trim();
    if (blob) {
      for (const re of _UNUSUAL_PATTERNS) {
        if (re.test(blob)) return { code: 'UNUSUAL_ACTIVITY', message: blob.slice(0, 240) };
      }
      if (createImage && _IMAGE_QUOTA_PATTERNS.some((re) => re.test(blob))) {
        return { code: 'IMAGE_QUOTA_REACHED', message: blob.slice(0, 240) };
      }
      for (const re of _QUOTA_PATTERNS) {
        if (re.test(blob)) {
          // If Gemini says image limit was reached while allowing chat to continue, classify strictly as image quota
          if (/hạn mức tạo (?:hình )?ảnh|image (?:creation|generation) limit|tiếp tục trò chuyện/i.test(blob)) {
            if (createImage) return { code: 'IMAGE_QUOTA_REACHED', message: blob.slice(0, 240) };
            continue;
          }
          return { code: 'QUOTA_REACHED', message: blob.slice(0, 240) };
        }
      }
    }
    if (createImage) {
      const imgQuota = _detectImageQuotaInUi();
      if (imgQuota) return imgQuota;
    }
    return null;
  }

  function _sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function _norm(str) {
    return String(str || '').trim().toLowerCase();
  }

  const _CLICKABLE_SELECTOR =
    'gem-menu-item, button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], mat-option, [mat-menu-item], [role="button"]';
  const _OVERLAY_OPTION_SELECTOR = `${_CLICKABLE_SELECTOR}, mat-list-item, [tabindex="0"]`;
  const _MENU_CONTAINER_SELECTOR =
    'gem-menu, [role="menu"], [role="listbox"], .mat-mdc-menu-panel, .mat-mdc-select-panel';

  function _isEnabledControl(el) {
    if (!el) return false;
    if (el.disabled) return false;
    const disabledAttr = el.getAttribute?.('disabled');
    if (disabledAttr !== null && disabledAttr !== undefined && disabledAttr !== 'false') return false;
    if (el.getAttribute?.('aria-disabled') === 'true') return false;
    if (el.classList?.contains?.('disabled') || el.classList?.contains?.('mat-mdc-menu-item-disabled')) return false;
    const innerDisabled = Array.from(el.querySelectorAll?.('button, [disabled], [aria-disabled="true"]') || [])
      .find((ch) => ch.disabled || (ch.getAttribute?.('disabled') !== null && ch.getAttribute?.('disabled') !== 'false') || ch.getAttribute?.('aria-disabled') === 'true');
    if (innerDisabled) return false;
    if (typeof getComputedStyle === 'function') {
      try {
        if (getComputedStyle(el).pointerEvents === 'none') return false;
      } catch {}
    }
    return true;
  }

  function _activateControl(el) {
    if (!el) return;
    let target = el;
    if (el.tagName && el.tagName.includes('-')) {
      const root = el.shadowRoot || el;
      const inner =
        root.querySelector?.(
          'button, a, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="button"]',
        ) ||
        Array.from(root.querySelectorAll?.('div, span') || []).find(
          (c) => _isVisible(c) && (c.innerText || '').trim().length > 0,
        );
      if (inner) target = inner;
    }
    try {
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true }));
      }
      if (typeof MouseEvent === 'function') {
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true }));
      }
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true }));
      }
      if (typeof MouseEvent === 'function') {
        target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true }));
      }
    } catch { /* ignore in constrained environments */ }
    if (typeof target.click === 'function') {
      target.click();
    } else if (typeof MouseEvent === 'function') {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
    }
  }

  function _isMenuContainer(el) {
    return Boolean(
      el?.matches?.(_MENU_CONTAINER_SELECTOR) &&
      !el.matches?.('gem-menu-item, button, [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], mat-option, [mat-menu-item]'),
    );
  }

  function _findClickableByLabels(
    labels,
    root = document,
    { excludeSidebar = true, includeLinks = false, excludeSelector = '', selector = '', skipDisabled = true } = {},
  ) {
    const want = (labels || []).map(_norm).filter(Boolean);
    if (!want.length || !root) return null;
    const baseSel = selector || _CLICKABLE_SELECTOR;
    const fullSel = includeLinks ? `${baseSel}, a` : baseSel;
    const rawEls = Array.from(root.querySelectorAll(fullSel)).filter((el) => {
      if (_isMenuContainer(el)) return false;
      if (!_isVisible(el)) return false;
      if (skipDisabled && !_isEnabledControl(el)) return false;
      if (excludeSidebar && (_isInSidebar(el) || _isConversationActionTrigger(el))) return false;
      if (excludeSelector && (el.matches?.(excludeSelector) || el.closest?.(excludeSelector))) return false;
      return true;
    });
    // Prefer leaf-most controls so a wrapper never shadows its inner menu item/button
    const els = rawEls.filter((el) => !rawEls.some((other) => other !== el && el.contains?.(other)));
    for (const label of want) {
      const exact = els.find((el) => _norm(el.innerText) === label || _norm(el.getAttribute('aria-label')) === label);
      if (exact) return exact;
    }
    for (const label of want) {
      const firstLine = els.find((el) => _norm((el.innerText || '').split('\n')[0]) === label);
      if (firstLine) return firstLine;
    }
    for (const label of want) {
      const partial = els.find((el) => _norm(el.innerText).includes(label) || _norm(el.getAttribute('aria-label')).includes(label));
      if (partial) return partial;
    }
    return null;
  }

  function _findComposerRoot({ allowContainer = true } = {}) {
    if (allowContainer) {
      return document.querySelector('input-container, input-area-v2, .input-area-container');
    }
    return document.querySelector('input-area-v2, input-container, .input-area-container');
  }

  function _hasOpenOverlay() {
    if (document.querySelector('.cdk-overlay-backdrop')) return true;
    if (
      Array.from(
        document.querySelectorAll(
          '.cdk-overlay-pane gem-menu, .cdk-overlay-pane [role="menu"], .cdk-overlay-pane [role="listbox"], .cdk-overlay-pane .mat-mdc-menu-panel, .cdk-overlay-pane .mat-mdc-select-panel, .cdk-overlay-pane mat-action-list',
        ),
      ).some(_isVisible)
    ) {
      return true;
    }
    return Array.from(document.querySelectorAll('[aria-expanded="true"][aria-controls]')).some((el) => {
      if (_isInSidebar(el)) return false;
      const target = document.getElementById?.(el.getAttribute('aria-controls'));
      return Boolean(target && _isVisible(target));
    });
  }

  function _findOverlayMenuOption(labels, trigger = null, { skipDisabled = true } = {}) {
    const containers = [];
    const ctrlId = trigger?.getAttribute?.('aria-controls');
    if (ctrlId && typeof document.getElementById === 'function') {
      const controlled = document.getElementById(ctrlId);
      if (controlled && _isVisible(controlled)) containers.push(controlled);
    }
    for (const pane of document.querySelectorAll('.cdk-overlay-container .cdk-overlay-pane')) {
      if (_isVisible(pane)) containers.push(pane);
    }
    if (!containers.length) {
      const ov = document.querySelector('.cdk-overlay-container');
      if (ov) containers.push(ov);
    }
    for (const container of containers) {
      const hit =
        _findClickableByLabels(labels, container, { selector: _CLICKABLE_SELECTOR, skipDisabled }) ||
        _findClickableByLabels(labels, container, { selector: 'mat-list-item, [tabindex="0"]', skipDisabled });
      if (hit) return hit;
    }
    return null;
  }

  async function _dismissOpenMenus() {
    for (let i = 0; i < 3; i += 1) {
      const backdrop = document.querySelector('.cdk-overlay-backdrop');
      if (!backdrop && !_hasOpenOverlay()) break;
      if (backdrop) {
        backdrop.click();
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      }
      await _waitFor(() => !_hasOpenOverlay(), 450, 50);
    }
  }

  function _waitFor(fn, timeoutMs = 15000, intervalMs = 100) {
    try {
      const immediate = fn();
      if (immediate) return Promise.resolve(immediate);
    } catch (err) {
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let observer = null;
      let pollTimer = null;
      let deadlineTimer = null;

      const cleanup = () => {
        if (observer) {
          try { observer.disconnect(); } catch {}
          observer = null;
        }
        if (pollTimer != null) clearInterval(pollTimer);
        if (deadlineTimer != null) clearTimeout(deadlineTimer);
      };

      const check = () => {
        if (settled) return;
        try {
          const val = fn();
          if (val) {
            settled = true;
            cleanup();
            resolve(val);
          }
        } catch (err) {
          settled = true;
          cleanup();
          reject(err);
        }
      };

      const observeRoot = document.body || document.documentElement;
      if (typeof MutationObserver === 'function' && observeRoot) {
        try {
          observer = new MutationObserver(() => check());
          observer.observe(observeRoot, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
        } catch {
          observer = null;
        }
      }

      pollTimer = setInterval(check, Math.max(25, intervalMs));
      deadlineTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      }, timeoutMs);
    });
  }

  function _findInputBox() {
    return document.querySelector(
      'rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]',
    );
  }

  async function _ensureChatContext(conversationId) {
    if (!conversationId) {
      const onThreadUrl = location.pathname.match(/^\/(?:u\/\d+\/)?app\/([a-zA-Z0-9_-]+)/);
      if (onThreadUrl || document.querySelectorAll('model-response').length > 0) {
        const findNewChatBtn = () => {
          const direct = Array.from(
            document.querySelectorAll(
              '[data-test-id="new-chat-button"] a, [data-test-id="new-chat-button"] button, a[href]',
            ),
          ).find((el) => {
            if (!_isVisible(el) || _isConversationActionTrigger(el)) return false;
            if (el.tagName === 'A') {
              const href = el.getAttribute('href') || '';
              return /^\/(?:u\/\d+\/)?app(?:\?.*)?$/.test(href);
            }
            return true;
          });
          if (direct) return direct;
          const host = Array.from(document.querySelectorAll('[data-test-id="new-chat-button"]'))
            .find((el) => _isVisible(el) && !_isConversationActionTrigger(el));
          return host || _findClickableByLabels(['cuộc trò chuyện mới', 'new chat', 'trò chuyện mới'], document, { excludeSidebar: false, includeLinks: true });
        };
        let newBtn = findNewChatBtn();
        if (!newBtn) {
          const openSideNavBtn = Array.from(
            document.querySelectorAll('[data-test-id="side-nav-sparkle-button"], chat-app-side-nav-menu-button button'),
          ).find(_isVisible);
          if (openSideNavBtn) {
            openSideNavBtn.click();
            newBtn = await _waitFor(findNewChatBtn, 2000, 50);
          }
        }
        if (!newBtn) throw new Error('NEW_CHAT_BUTTON_NOT_FOUND');
        _activateControl(newBtn);
        const navWaitMs = onThreadUrl ? 6000 : 2500;
        const cleared = await _waitFor(
          () => !location.pathname.match(/\/app\/[a-zA-Z0-9_-]+/) && document.querySelectorAll('model-response').length === 0,
          navWaitMs,
        );
        if (!cleared) throw new Error('NEW_CHAT_NAVIGATION_TIMEOUT');
        await _waitFor(() => _findComposerRoot({ allowContainer: true }), 2000, 50);
      }
    }
  }

  async function _selectMenuOption(triggerSelectors, targetLabels, root = null) {
    const want = (targetLabels || []).map(_norm).filter(Boolean);
    if (!want.length) return false;
    const searchRoots = [
      root,
      _findComposerRoot({ allowContainer: true }),
      document.querySelector('chat-window'),
      document.querySelector('top-bar-actions'),
    ].filter(Boolean);
    let trigger = null;
    for (const searchRoot of searchRoots) {
      for (const sel of triggerSelectors) {
        const cands = Array.from(searchRoot.querySelectorAll(sel));
        const cand = cands.find((c) => !_isInSidebar(c) && !_isConversationActionTrigger(c) && _isVisible(c));
        if (cand) { trigger = cand; break; }
      }
      if (trigger) break;
    }
    if (!trigger) return false;
    const currentText = _norm(trigger.innerText);
    const currentAria = _norm(trigger.getAttribute?.('aria-label'));
    if (want.some((w) => currentText.includes(w) || currentAria.includes(`hiện tại là ${w}`) || currentAria.includes(`currently ${w}`))) {
      return true;
    }

    trigger.click();
    const rawOpt = await _waitFor(() => _findOverlayMenuOption(targetLabels, trigger, { skipDisabled: false }), 2500, 50);
    if (rawOpt && !_isEnabledControl(rawOpt)) {
      const ovText = _collectComposerAndOverlayQuotaText();
      await _dismissOpenMenus();
      throw new Error(`QUOTA_REACHED: ${(ovText || 'Selected model option is disabled').slice(0, 240)}`);
    }
    const option = rawOpt && _isEnabledControl(rawOpt) ? rawOpt : null;
    if (!option) {
      const ovText = _collectComposerAndOverlayQuotaText();
      if (/hạn mức sẽ được đặt lại|đã đạt đến hạn mức|limit will reset|reached (?:your|the) limit/i.test(ovText)) {
        await _dismissOpenMenus();
        throw new Error(`QUOTA_REACHED: ${ovText.slice(0, 240)}`);
      }
    }
    if (option) {
      await _sleep(120);
      _activateControl(option);
      await _waitFor(() => !_hasOpenOverlay(), 600, 50);
      await _dismissOpenMenus();
      return true;
    }
    await _dismissOpenMenus();
    return false;
  }

  function _findToolsButton(composerRoot) {
    if (!composerRoot) return null;
    const direct = Array.from(
      composerRoot.querySelectorAll(
        'simplified-input-menu gem-icon-button button, [data-test-id="tools-button"] button, [data-test-id="tools-button"], button[aria-label*="tải lên và công cụ"], button[aria-label*="upload and tools"]',
      ),
    ).find(
      (el) =>
        !_isInSidebar(el) &&
        !_isConversationActionTrigger(el) &&
        !el.closest?.('toolbox-drawer, [data-test-id="deselect-drawer-item-gem-button"], bard-mode-switcher, chat-spark-toggle, input-companion') &&
        _isVisible(el),
    );
    if (direct) return direct;
    return _findClickableByLabels(['nội dung tải lên và công cụ', 'upload and tools', 'công cụ', 'tools'], composerRoot, {
      excludeSelector:
        'toolbox-drawer, [data-test-id="deselect-drawer-item-gem-button"], bard-mode-switcher, [data-test-id="bard-mode-menu-button"], chat-spark-toggle, input-companion',
    });
  }

  function _findCreateImageChip(composerRoot) {
    if (!composerRoot) return null;
    const drawerHit = _findClickableByLabels(
      ['bỏ chọn hình ảnh', 'bỏ chọn tạo hình ảnh', 'deselect image', 'deselect create image', 'hình ảnh', 'tạo hình ảnh', 'tạo ảnh', 'create image', 'image'],
      composerRoot,
      {
        selector: '[data-test-id="deselect-drawer-item-gem-button"] button, toolbox-drawer button',
      },
    );
    if (drawerHit) return drawerHit;
    return _findClickableByLabels(
      ['bỏ chọn hình ảnh', 'bỏ chọn tạo hình ảnh', 'deselect image', 'deselect create image', 'tạo hình ảnh', 'tạo ảnh', 'create image'],
      composerRoot,
      {
        excludeSelector:
          'bard-mode-switcher, [data-test-id="bard-mode-menu-button"], chat-spark-toggle, input-companion, gem-icon-button',
      },
    );
  }

  function _findAspectRatioButton(composerRoot) {
    if (!composerRoot) return null;
    const chipHit = _findClickableByLabels(
      ['tỷ lệ khung hình', 'aspect ratio', 'tỷ lệ', 'aspect', 'ratio', 'khung hình'],
      composerRoot,
      {
        excludeSelector:
          'bard-mode-switcher, [data-test-id="bard-mode-menu-button"], simplified-input-menu, chat-spark-toggle',
      },
    );
    if (chipHit) return chipHit;
    return (
      Array.from(
        composerRoot.querySelectorAll(
          'input-companion-chip button, button[aria-label*="tỷ lệ"], button[aria-label*="aspect"], button[aria-label*="ratio"], button[aria-label*="khung hình"], button[aria-haspopup]',
        ),
      ).find((el) => {
        if (_isInSidebar(el) || _isConversationActionTrigger(el) || !_isVisible(el)) return false;
        if (el.closest('bard-mode-switcher, simplified-input-menu, chat-spark-toggle')) return false;
        const aria = _norm(el.getAttribute('aria-label'));
        const txt = _norm(el.innerText);
        return (
          aria.includes('tỷ lệ') ||
          aria.includes('aspect') ||
          aria.includes('ratio') ||
          aria.includes('khung hình') ||
          /\b\d+:\d+\b/.test(txt)
        );
      }) || null
    );
  }

  function _isChipActive(el) {
    if (!el) return false;
    const pressed = el.getAttribute('aria-pressed');
    if (pressed === 'true') return true;
    if (pressed === 'false') return false;
    const aria = _norm(el.getAttribute('aria-label'));
    if (aria.includes('bỏ chọn') || aria.includes('deselect') || aria.includes('remove') || aria.includes('xóa')) {
      return true;
    }
    const cls = _norm(el.className);
    return (
      cls.includes('selected') ||
      cls.includes('active') ||
      Boolean(el.closest?.('toolbox-drawer, [data-test-id="deselect-drawer-item-gem-button"], toolbox-drawer-item, .toolbox-drawer-chip, .selected-tool-chip'))
    );
  }

  async function _configureComposer(params) {
    // Dismiss any stray open menu overlay before configuring composer
    await _dismissOpenMenus();
    const composerRoot = await _waitFor(() => _findComposerRoot({ allowContainer: true }), 8000, 50);
    if (!composerRoot) throw new Error('COMPOSER_ROOT_NOT_FOUND');

    // 1. Model selector
    if (params.modelLabels?.length) {
      await _selectMenuOption(
        ['[data-test-id="bard-mode-menu-button"]', 'button.logo-pill-btn', 'button[aria-haspopup="menu"][class*="mode"]'],
        params.modelLabels,
        composerRoot,
      );
    }
    // 2. Thinking level selector
    if (params.thinkingLabels?.length) {
      await _selectMenuOption(
        ['[data-test-id="thinking-level-selector"]', 'button[aria-label*="tư duy"]', 'button[aria-label*="Thinking"]'],
        params.thinkingLabels,
        composerRoot,
      );
    }
    // 3. Create Image tool + Aspect Ratio
    if (params.createImage) {
      const preImgQuota = _detectImageQuotaInUi();
      if (preImgQuota) {
        throw new Error(`${preImgQuota.code}: ${preImgQuota.message}`);
      }
      const activeChip = _findCreateImageChip(composerRoot);
      if (activeChip && _isChipActive(activeChip)) {
        // Already enabled
      } else if (activeChip && activeChip.getAttribute('aria-pressed') === 'false') {
        _activateControl(activeChip);
        await _sleep(300);
      } else {
        const toolsBtn = _findToolsButton(composerRoot);
        if (toolsBtn) {
          toolsBtn.click();
          const anyCreateOpt = await _waitFor(
            () =>
              _findOverlayMenuOption(['tạo hình ảnh', 'tạo ảnh', 'create image'], toolsBtn, { skipDisabled: false }) ||
              _findClickableByLabels(['tạo hình ảnh', 'tạo ảnh', 'create image'], composerRoot.querySelector('simplified-input-menu'), { skipDisabled: false }),
            3000,
            50,
          );
          const menuQuota = _detectImageQuotaInUi({ openToolsMenu: true });
          if (menuQuota || (anyCreateOpt && !_isEnabledControl(anyCreateOpt))) {
            await _dismissOpenMenus();
            throw new Error(`IMAGE_QUOTA_REACHED: ${menuQuota?.message || 'Tạo hình ảnh đang bị khóa vì hết hạn mức'}`);
          }
          const createBtn = anyCreateOpt && _isEnabledControl(anyCreateOpt) ? anyCreateOpt : null;
          if (createBtn) {
            await _sleep(120);
            _activateControl(createBtn);
            const activated = await _waitFor(() => _findCreateImageChip(composerRoot) && !_hasOpenOverlay(), 2000, 50);
            if (!activated) {
              const postMenuQuota = _detectImageQuotaInUi({ openToolsMenu: true });
              if (postMenuQuota) {
                await _dismissOpenMenus();
                throw new Error(`${postMenuQuota.code}: ${postMenuQuota.message}`);
              }
            }
          } else {
            await _dismissOpenMenus();
          }
        }
      }

      if (params.aspectRatio) {
        const ratioControl = await _waitFor(() => {
          const overlayOpt = _findOverlayMenuOption([params.aspectRatio]);
          if (overlayOpt) return { kind: 'overlay_opt', el: overlayOpt };

          const ratioMenu = _findAspectRatioButton(composerRoot);
          if (ratioMenu) return { kind: 'menu', el: ratioMenu };

          const ratioToggle = _findClickableByLabels([params.aspectRatio], composerRoot, {
            excludeSelector: 'bard-mode-switcher, [data-test-id="bard-mode-menu-button"], simplified-input-menu, chat-spark-toggle',
          });
          if (ratioToggle) return { kind: 'toggle', el: ratioToggle };
          return null;
        }, 2000, 50);

        if (ratioControl?.kind === 'overlay_opt') {
          _activateControl(ratioControl.el);
          await _waitFor(() => !_hasOpenOverlay(), 500, 50);
        } else if (ratioControl?.kind === 'toggle') {
          if (ratioControl.el.getAttribute('aria-pressed') !== 'true' && !ratioControl.el.getAttribute('aria-haspopup')) {
            _activateControl(ratioControl.el);
            await _sleep(100);
          }
        } else if (ratioControl?.kind === 'menu') {
          const curTxt = _norm(ratioControl.el.innerText);
          const curAria = _norm(ratioControl.el.getAttribute('aria-label'));
          const wantRatio = _norm(params.aspectRatio);
          if (!curTxt.includes(wantRatio) && !curAria.includes(wantRatio)) {
            ratioControl.el.click();
            const opt = await _waitFor(() => _findOverlayMenuOption([params.aspectRatio], ratioControl.el), 2500, 50);
            if (opt) {
              await _sleep(120);
              _activateControl(opt);
              await _waitFor(() => !_hasOpenOverlay(), 500, 50);
            }
          }
        }
      }
      await _dismissOpenMenus();
    }
  }

  async function _attachImages(inputBox, attachments, composerRoot = null) {
    if (!attachments?.length || !inputBox) return;
    const dt = new DataTransfer();
    for (const att of attachments) {
      const bin = atob(att.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], att.filename || 'image.png', { type: att.mimeType || 'image/png' });
      dt.items.add(file);
    }
    inputBox.focus();
    inputBox.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));

    const root = composerRoot || _findComposerRoot({ allowContainer: true }) || document;
    const previewSel = 'uploader-file-preview img, [data-test-id*="image-preview"] img, img[alt*="preview" i], img[alt*="xem trước" i]';
    const progressSel =
      'uploader-file-preview [role="progressbar"], uploader-file-preview mat-progress-spinner, uploader-file-preview mat-spinner, uploader-file-preview mat-progress-bar, input-area-v2 [role="progressbar"], input-area-v2 mat-progress-spinner, input-area-v2 mat-spinner, input-area-v2 mat-progress-bar';

    // Wait briefly for preview chips or upload progress indicators to mount
    await _sleep(500);
    await _waitFor(
      () =>
        (root.querySelectorAll?.(previewSel)?.length || 0) >= attachments.length ||
        Boolean(root.querySelector?.(progressSel)),
      3500,
      100,
    );

    // If Gemini is actively uploading attachment(s), wait for upload spinners to finish before sending
    if (root.querySelector?.(progressSel)) {
      await _waitFor(() => !root.querySelector?.(progressSel), 30000, 150);
    }
    await _sleep(400);
  }

  async function handleRunTurn(detail) {
    const { id, params } = detail || {};
    if (!id || !params?.prompt) {
      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ERROR', { detail: { id, error: 'INVALID_RUN_TURN' } }));
      return;
    }

    const ctrl = new AbortController();
    activeStreams.set(id, ctrl);

    try {
      const earlyQuota = _detectQuotaOrAbuse('', { createImage: Boolean(params.createImage) });
      if (earlyQuota) throw new Error(`${earlyQuota.code}: ${earlyQuota.message}`);

      await _ensureChatContext(params.conversationId);
      const preQuota = _detectQuotaOrAbuse('', { createImage: Boolean(params.createImage) });
      if (preQuota) throw new Error(`${preQuota.code}: ${preQuota.message}`);

      await _configureComposer(params);

      const inputBox = await _waitFor(_findInputBox, 10000);
      if (!inputBox) throw new Error('COMPOSER_INPUT_NOT_FOUND');

      if (!params.conversationId) {
        const dirtyPreviews = document.querySelectorAll('uploader-file-preview').length;
        const dirtyText = (inputBox.textContent || '').trim().length;
        if (dirtyPreviews > 0 || dirtyText > 0) {
          throw new Error('DIRTY_COMPOSER_NEEDS_RESET');
        }
      }

      if (params.attachments?.length) {
        await _attachImages(inputBox, params.attachments);
      }

      inputBox.focus();
      inputBox.textContent = params.prompt;
      inputBox.dispatchEvent(new InputEvent('input', { bubbles: true, data: params.prompt, inputType: 'insertText' }));
      await _sleep(250);

      const beforeCount = document.querySelectorAll('model-response').length;
      const beforeQueryCount = document.querySelectorAll('user-query').length;
      const sendWaitMs = params.attachments?.length ? 25000 : 6000;
      const findActiveSendBtn = () => {
        const root = _findComposerRoot({ allowContainer: true }) || document.querySelector('chat-window');
        if (!root) return null;
        const cands = Array.from(
          root.querySelectorAll(
            'button.send-button, [data-test-id="send-button"] button, [data-test-id="send-button"], button[aria-label*="Gửi"], button[aria-label*="Send"]',
          ),
        );
        return cands.find(
          (btn) =>
            !_isInSidebar(btn) &&
            !_isConversationActionTrigger(btn) &&
            _isVisible(btn) &&
            _isEnabledControl(btn),
        ) || null;
      };
      const sendBtn = await _waitFor(findActiveSendBtn, sendWaitMs);
      if (!sendBtn) throw new Error('SEND_BUTTON_NOT_READY');
      _activateControl(sendBtn);

      // Ensure a new user-query actually appeared before watching model-response
      const isSubmitted = () =>
        document.querySelectorAll('user-query').length > beforeQueryCount ||
        document.querySelectorAll('model-response').length > beforeCount;
      const submitWaitMs = params.attachments?.length ? 30000 : 8000;
      let submitted = await _waitFor(isSubmitted, Math.min(8000, submitWaitMs));
      if (!submitted && submitWaitMs > 8000) {
        const retryBtn = findActiveSendBtn();
        if (retryBtn) _activateControl(retryBtn);
        submitted = await _waitFor(isSubmitted, submitWaitMs - 8000);
      }
      if (!submitted) throw new Error('PROMPT_SUBMIT_NOT_CONFIRMED');

      const targetResp = await _waitFor(() => {
        const qErr = _detectQuotaOrAbuse('', { createImage: Boolean(params.createImage) });
        if (qErr) throw new Error(`${qErr.code}: ${qErr.message}`);
        const list = document.querySelectorAll('model-response');
        return list.length > beforeCount ? list[list.length - 1] : null;
      }, 20000);
      if (!targetResp) {
        const qErr = _detectQuotaOrAbuse('', { createImage: Boolean(params.createImage) });
        if (qErr) throw new Error(`${qErr.code}: ${qErr.message}`);
        throw new Error('MODEL_RESPONSE_TIMEOUT');
      }

      let seq = 0;
      let lastText = '';
      const emitDelta = () => {
        const msgEl = targetResp.querySelector('message-content, .model-response-text, .markdown');
        const full = (msgEl?.innerText || '').trim();
        if (full.length > lastText.length && full.startsWith(lastText)) {
          const delta = full.slice(lastText.length);
          lastText = full;
          if (delta) {
            seq += 1;
            window.dispatchEvent(new CustomEvent('GEMINI_STREAM_CHUNK', { detail: { id, seq, chunk: delta } }));
          }
        } else if (full && full !== lastText) {
          lastText = full;
          seq += 1;
          window.dispatchEvent(new CustomEvent('GEMINI_STREAM_CHUNK', { detail: { id, seq, chunk: full } }));
        }
      };

      let wakeResolve = null;
      const wake = () => {
        if (wakeResolve) {
          const r = wakeResolve;
          wakeResolve = null;
          r();
        }
      };
      const attachedImgs = new WeakSet();
      const watchImages = () => {
        for (const im of Array.from(targetResp.querySelectorAll('img'))) {
          if (!attachedImgs.has(im)) {
            attachedImgs.add(im);
            im.addEventListener?.('load', wake, { once: true });
            im.addEventListener?.('error', wake, { once: true });
          }
        }
      };

      const observer = new MutationObserver(() => {
        emitDelta();
        watchImages();
        wake();
      });
      observer.observe(targetResp, { childList: true, subtree: true, characterData: true, attributes: true });
      watchImages();

      const deadline = Date.now() + (params.createImage ? 105000 : 85000);
      try {
        while (Date.now() < deadline) {
          if (ctrl.signal.aborted) throw new Error('STREAM_ABORTED');
          emitDelta();
          watchImages();

          const stopRoot = _findComposerRoot({ allowContainer: true }) || document.querySelector('chat-window');
          const stopBtn = stopRoot
            ? Array.from(
                stopRoot.querySelectorAll(
                  'button.stop-button, [data-test-id="stop-button"], button[aria-label*="Dừng"], button[aria-label*="Stop"]',
                ),
              ).find((b) => !_isInSidebar(b) && !_isConversationActionTrigger(b) && _isVisible(b))
            : null;
          const isStopping = Boolean(stopBtn);
          const actionBar = targetResp.querySelector('message-actions, [data-test-id="copy-button"], button[aria-label*="Sao chép"], button[aria-label*="Copy"]');
          const imgsReady = !params.createImage || Array.from(targetResp.querySelectorAll('img')).some(
            (im) => ((im.currentSrc || im.src || '').startsWith('blob:') || (im.currentSrc || im.src || '').includes('googleusercontent.com/gg/')) && im.complete && im.naturalWidth >= 256,
          );

          if (!isStopping && actionBar && imgsReady) {
            emitDelta();
            break;
          }
          if (!isStopping && actionBar) {
            const loopQuota = _detectQuotaOrAbuse(lastText, { createImage: Boolean(params.createImage) });
            if (loopQuota) throw new Error(`${loopQuota.code}: ${loopQuota.message}`);
          }
          await new Promise((r) => {
            const done = () => {
              clearTimeout(t);
              r();
            };
            const t = setTimeout(() => {
              if (wakeResolve === done) wakeResolve = null;
              r();
            }, 300);
            wakeResolve = done;
          });
        }
      } finally {
        observer.disconnect();
      }

      const postQuota = _detectQuotaOrAbuse(lastText, { createImage: Boolean(params.createImage) });
      if (postQuota && (!params.createImage || !(targetResp.querySelector('img[src^="blob:"], img[src*="googleusercontent.com/gg/"]')))) {
        throw new Error(`${postQuota.code}: ${postQuota.message}`);
      }

      const thoughtsEl = targetResp.querySelector('model-thoughts');
      const thoughts = thoughtsEl ? (thoughtsEl.innerText || '').trim() : null;
      const images = [];
      for (const img of Array.from(targetResp.querySelectorAll('img'))) {
        const s = img.currentSrc || img.src || '';
        if (!s.startsWith('blob:') && !s.includes('googleusercontent.com/gg/')) continue;
        if (img.naturalWidth > 0 && img.naturalWidth < 128) continue;
        const ext = extractImageViaCanvas(img);
        if (ext) images.push(ext);
      }

      if (!params.conversationId) {
        await _waitFor(() => location.pathname.match(/^\/(?:u\/\d+\/)?app\/([a-zA-Z0-9_-]+)/), 4000);
      }
      const m = location.pathname.match(/^\/(?:u\/\d+\/)?app\/([a-zA-Z0-9_-]+)/);
      const conversationId = m ? `c_${m[1]}` : null;

      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_DONE', {
        detail: {
          id,
          status: 200,
          totalChunks: seq,
          data: { conversationId, text: lastText, thoughts, images },
        },
      }));
    } catch (err) {
      window.dispatchEvent(new CustomEvent('GEMINI_STREAM_ERROR', {
        detail: { id, status: 502, error: err?.message || 'RUN_TURN_FAILED' },
      }));
    } finally {
      activeStreams.delete(id);
    }
  }

  window.addEventListener('GEMINI_STREAM_START', (e) => {
    void handleStreamStart(e.detail);
  }, { signal: _runnerListenerAbort.signal });

  window.addEventListener('GEMINI_RUN_TURN_START', (e) => {
    void handleRunTurn(e.detail);
  }, { signal: _runnerListenerAbort.signal });

  window.addEventListener('GEMINI_STREAM_ABORT', (e) => {
    const id = e.detail?.id;
    const ctrl = id ? activeStreams.get(id) : null;
    if (ctrl) ctrl.abort();
  }, { signal: _runnerListenerAbort.signal });
})();
