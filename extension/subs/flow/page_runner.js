/**
 * OpenClipo Sub-Extension: Flow MAIN-world page runner (`flow.google.com` & `labs.google/fx/tools/flow`).
 *
 * Pure UI/DOM + passive fetch observation + non-captcha batchexecute polling:
 * - Zero reCAPTCHA bypass or grecaptcha hijack.
 * - Submits prompts via Flow's own Angular/Slate DOM composer so Google Flow itself
 *   issues authentic browser requests naturally.
 * - Passively clones `window.fetch` responses from Flow (`batchexecute` / `/fx/api/trpc/` /
 *   `aisandbox-pa.googleapis.com`) to extract workflow/operation IDs and signed CDN URLs.
 */
(function () {
  'use strict';

  const RUNNER_VERSION = document.documentElement?.dataset?.openclipoExtVersion || '0.1.047';

  if (window.__openclipoFlowRunnerVersion === RUNNER_VERSION) return;
  if (typeof window.__openclipoFlowRunnerCleanup === 'function') {
    try {
      window.__openclipoFlowRunnerCleanup();
    } catch {}
  }
  window.__openclipoFlowRunnerVersion = RUNNER_VERSION;

  const _abortCtrl = new AbortController();
  window.__openclipoFlowRunnerCleanup = () => _abortCtrl.abort();

  const MAX_CAPTURES = 50;
  const MAX_RPC_TEXT = 32_000_000;
  const recentCaptures = (window.__openclipoFlowRecentCaptures ||= []);
  const recentBlobImages = (window.__openclipoFlowRecentBlobImages ||= []);

  function enforceCenterWorkspaceStorage() {
    try {
      window.localStorage.setItem('flow-agent-centric-layout-opted-out', 'true');
      window.localStorage.setItem('flow-sidenav-collapsed', 'false');
    } catch {}
  }
  enforceCenterWorkspaceStorage();

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // One prepare_flow_turn at a time per page. When the background gives up on a turn
  // (FLOW_CONTENT_TIMEOUT) the page keeps running it; without this guard the next turn would
  // fill/attach into the same composer concurrently and every following turn fails too.
  let activeTurn = null; // { token: { cancelled }, done: Promise }

  function throwIfCancelled(token) {
    if (token?.cancelled) throw new Error('FLOW_TURN_CANCELLED');
  }

  function currentProjectId() {
    const m = (location.pathname || '').match(/\/project\/([a-zA-Z0-9_-]+)/);
    return m ? m[1] : '';
  }

  function parseCaptureUrlInfo(rawUrl) {
    try {
      const u = new URL(rawUrl, location.origin);
      const isBatch = u.pathname.includes('/_/AiSandboxAngularFrontend/data/batchexecute');
      const isTrpc = u.pathname.includes('/fx/api/');
      const isGoogleApi =
        (u.hostname.endsWith('.google.com') || u.hostname.endsWith('.googleapis.com') || u.origin === location.origin) &&
        !/\.(js|css|png|jpg|jpeg|webp|gif|svg|woff2?|map|ico)$/i.test(u.pathname) &&
        !u.pathname.includes('/log') &&
        !u.hostname.includes('play.google.com');
      return {
        interesting: isBatch || isTrpc || isGoogleApi,
        isBatch,
        rpcids: u.searchParams.get('rpcids') || '',
        href: u.href,
      };
    } catch {
      return { interesting: false, isBatch: false, rpcids: '', href: String(rawUrl || '') };
    }
  }

  function extractMediaHitsFromText(rawText) {
    if (!rawText || typeof rawText !== 'string') return [];
    const cleaned = rawText
      .replace(/\\+u003d/g, '=')
      .replace(/\\+u0026/g, '&')
      .replace(/\\+\//g, '/');
    const hits = [];
    const seen = new Set();
    const re =
      /https:\/\/(?:flow-content\.google\/(image|video)\/([a-zA-Z0-9_-]+)|(?:flow\.google\.com|labs\.google|lh3\.googleusercontent\.com)\/asb\/([a-zA-Z0-9_-]+)|storage\.googleapis\.com\/[^"'\s\\]+)/g;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      const url = m[0];
      const mediaType = m[1] || (url.includes('/video') ? 'video' : 'image');
      const pathTail = url.split('?')[0].split('/').filter(Boolean).pop() || url;
      const mediaId = m[2] || m[3] || pathTail;
      if (!seen.has(mediaId)) {
        seen.add(mediaId);
        hits.push({ mediaId, mediaType, url });
      }
    }
    return hits;
  }

  function extractIdsFromCaptureText(rawText) {
    const workflows = [];
    const operations = [];
    if (!rawText || typeof rawText !== 'string') return { workflows, operations };

    const wfSeen = new Set();
    const opSeen = new Set();

    const tryInspectJson = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) tryInspectJson(item);
        return;
      }
      const wfName =
        typeof node.name === 'string' && node.name.includes('/workflows/')
          ? node.name
          : typeof node.workflowId === 'string'
            ? node.workflowId
            : null;
      const primaryMediaId =
        typeof node.primaryMediaId === 'string'
          ? node.primaryMediaId
          : typeof node.primary_media_id === 'string'
            ? node.primary_media_id
            : typeof node.mediaGenerationId?.mediaGenerationId === 'string'
              ? node.mediaGenerationId.mediaGenerationId
              : null;

      if ((wfName || primaryMediaId) && !wfSeen.has(wfName || primaryMediaId)) {
        const key = wfName || primaryMediaId;
        wfSeen.add(key);
        workflows.push({
          name: wfName || primaryMediaId,
          primaryMediaId: primaryMediaId || wfName,
          project_id: currentProjectId(),
        });
      }

      const opName =
        typeof node.operation?.name === 'string'
          ? node.operation.name
          : typeof node.operationName === 'string'
            ? node.operationName
            : null;
      if (opName && !opSeen.has(opName)) {
        opSeen.add(opName);
        operations.push({
          operation: { name: opName },
          status: node.status || 'MEDIA_GENERATION_STATUS_PENDING',
        });
      }

      for (const v of Object.values(node)) {
        if (v && typeof v === 'object') tryInspectJson(v);
      }
    };

    for (const line of rawText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue;
      try {
        const parsed = JSON.parse(trimmed);
        // If batchexecute wrb.fr array, also parse inner JSON strings
        const walkStrings = (val) => {
          if (typeof val === 'string' && (val.startsWith('{') || val.startsWith('['))) {
            try {
              tryInspectJson(JSON.parse(val));
            } catch {}
          } else if (Array.isArray(val)) {
            for (const x of val) walkStrings(x);
          } else if (val && typeof val === 'object') {
            tryInspectJson(val);
          }
        };
        walkStrings(parsed);
      } catch {}
    }

    return { workflows, operations };
  }

  function recordCapture(urlInfo, status, text) {
    if (!text) return;
    recentCaptures.push({
      ts: Date.now(),
      rpcids: urlInfo.rpcids,
      href: urlInfo.href,
      status,
      projectId: currentProjectId(),
      text,
    });
    if (recentCaptures.length > MAX_CAPTURES) {
      recentCaptures.splice(0, recentCaptures.length - MAX_CAPTURES);
    }

    const mediaHits = extractMediaHitsFromText(text);
    if (mediaHits.length) {
      window.dispatchEvent(
        new CustomEvent('FLOW_MEDIA_CAPTURE', {
          detail: { urls: mediaHits },
        }),
      );
    }
  }

  window.__openclipoFlowCaptureSink = (urlInfo, status, text) => recordCapture(urlInfo, status, text);
  window.__openclipoFlowParseUrl = parseCaptureUrlInfo;
  window.__openclipoFlowReqInspectSink = (info, init) => {
    try {
      if (!info?.rpcids || !/ogiZ0b|eb1hJf|nprQif|MZZa6b/.test(info.rpcids)) return;
      const body = init?.body;
      let fReq = null;
      if (body instanceof URLSearchParams) fReq = body.get('f.req');
      else if (typeof body === 'string') {
        const sp = new URLSearchParams(body);
        fReq = sp.get('f.req');
      }
      if (!fReq) return;
      const outer = JSON.parse(fReq);
      const innerStr = outer?.[0]?.[0]?.[1];
      if (typeof innerStr !== 'string') return;
      const inner = JSON.parse(innerStr);
      const refs = [];
      const walkForRefs = (node) => {
        if (!Array.isArray(node)) return;
        // Look for [[1|2, "<uuid>", ...]] reference tuples in ogiZ0b items[*][2]
        if ((node[0] === 1 || node[0] === 2) && typeof node[1] === 'string' && /^[0-9a-f-]{20,}$/i.test(node[1])) {
          refs.push({ type: node[0], mediaId: node[1] });
          return;
        }
        for (const x of node) walkForRefs(x);
      };
      walkForRefs(inner);
      window.__openclipoFlowLastReqRefs = {
        ts: Date.now(),
        rpcids: info.rpcids,
        refMediaIds: refs,
      };
      if (window.__openclipoFlowLastTurnDebug) {
        window.__openclipoFlowLastTurnDebug.submittedRefMediaIds = refs;
      }
    } catch {}
  };
  window.__openclipoFlowBlobSink = (blob, blobUrl) => {
    try {
      if (!blob || !(blob instanceof Blob)) return;
      const mime = String(blob.type || '');
      if (!mime.startsWith('image/') && blob.size < 50_000) return;
      const entry = {
        ts: Date.now(),
        mimeType: mime || 'image/jpeg',
        size: blob.size,
        blobUrl: String(blobUrl || ''),
        dataUrl: null,
        ready: false,
      };
      recentBlobImages.push(entry);
      if (recentBlobImages.length > 10) recentBlobImages.shift();
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          entry.dataUrl = reader.result;
          entry.ready = true;
        }
      };
      reader.onerror = () => {
        entry.ready = true;
      };
      reader.readAsDataURL(blob);
    } catch {}
  };

  if (!window.__openclipoFlowHooksInstalled) {
    window.__openclipoFlowHooksInstalled = true;
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (...args) {
      try {
        const suppress = Date.now() < (window.__openclipoFlowSuppressDownloadUntil || 0);
        const hasDl =
          this.hasAttribute('download') ||
          /^blob:|^data:image\//i.test(String(this.href || ''));
        if (suppress && hasDl) {
          return;
        }
      } catch {}
      return origAnchorClick.apply(this, args);
    };
    const origCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = function (obj, ...rest) {
      const url = origCreateObjectURL.call(this, obj, ...rest);
      try {
        window.__openclipoFlowBlobSink?.(obj, url);
      } catch {}
      return url;
    };
    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      try {
        const input = args[0];
        const rawUrl = typeof input === 'string' ? input : input?.url || '';
        const parser = window.__openclipoFlowParseUrl || parseCaptureUrlInfo;
        const preInfo = parser(rawUrl);
        if (preInfo.interesting) {
          window.__openclipoFlowReqInspectSink?.(preInfo, args[1]);
        }
      } catch {}
      const resp = await origFetch.apply(this, args);
      try {
        const input = args[0];
        const rawUrl = typeof input === 'string' ? input : input?.url || '';
        const parser = window.__openclipoFlowParseUrl || parseCaptureUrlInfo;
        const info = parser(rawUrl);
        if (info.interesting) {
          resp
            .clone()
            .text()
            .then((text) => window.__openclipoFlowCaptureSink?.(info, resp.status, text))
            .catch(() => {});
        }
      } catch {}
      return resp;
    };

    const origXhrOpen = XMLHttpRequest.prototype.open;
    const origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__flowCaptureUrl = url;
      return origXhrOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (...args) {
      try {
        const parser = window.__openclipoFlowParseUrl || parseCaptureUrlInfo;
        const info = parser(this.__flowCaptureUrl || '');
        if (info.interesting) {
          window.__openclipoFlowReqInspectSink?.(info, { body: args[0] });
          this.addEventListener('load', () => {
            try {
              if (typeof this.responseText === 'string') {
                window.__openclipoFlowCaptureSink?.(info, this.status || 200, this.responseText);
              }
            } catch {}
          });
        }
      } catch {}
      return origXhrSend.apply(this, args);
    };
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  function textOf(el) {
    return String(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function findComposer() {
    const selectors = [
      '[role="textbox"][aria-label*="Bạn muốn tạo những gì" i]',
      '[role="textbox"][aria-label*="What would you like to create" i]',
      'textarea[placeholder*="prompt" i]',
      'textarea[placeholder*="describe" i]',
      'textarea[placeholder*="Generate" i]',
      'textarea[placeholder*="Create" i]',
      'textarea',
      '[data-slate-editor="true"][contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"]',
    ];
    for (const sel of selectors) {
      const list = Array.from(document.querySelectorAll(sel)).filter(isVisible);
      if (list.length) {
        // Prefer center workspace composer (not narrow right-hand agent panel)
        list.sort((a, b) => {
          const ar = a.getBoundingClientRect();
          const br = b.getBoundingClientRect();
          const aCenter = ar.left < window.innerWidth * 0.5 ? 1 : 0;
          const bCenter = br.left < window.innerWidth * 0.5 ? 1 : 0;
          if (aCenter !== bCenter) return bCenter - aCenter;
          return br.top - ar.top;
        });
        return list[0];
      }
    }
    return null;
  }

  function readComposerText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      return String(el.value || '').trim();
    }
    return textOf(el);
  }

  async function setComposerText(el, prompt) {
    el.click();
    el.focus();
    await sleep(80);

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = Object.getPrototypeOf(el);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, '');
      else el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);

      if (setter) setter.call(el, prompt);
      else el.value = prompt;
      el.dispatchEvent(
        new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt }),
      );
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // ContentEditable / Slate / ProseMirror editor
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      await sleep(50);
      const ok = document.execCommand('insertText', false, prompt);
      await sleep(120);
      if (!ok || !readComposerText(el) || !findSubmitButton(el)) {
        // Fallback 1: synthetic ClipboardEvent paste (Slate natively handles onPaste)
        try {
          el.focus();
          document.execCommand('selectAll', false, null);
          document.execCommand('delete', false, null);
          await sleep(40);
          const dt = new DataTransfer();
          dt.setData('text/plain', prompt);
          el.dispatchEvent(
            new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            }),
          );
          await sleep(200);
        } catch {}
      }
      if (!findSubmitButton(el)) {
        // Fallback 2: Slate beforeinput insertText
        try {
          el.focus();
          document.execCommand('selectAll', false, null);
          document.execCommand('delete', false, null);
          await sleep(40);
          el.dispatchEvent(
            new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              inputType: 'insertText',
              data: prompt,
            }),
          );
          await sleep(160);
        } catch {}
      }
      if (!readComposerText(el)) {
        el.textContent = prompt;
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: prompt,
          }),
        );
      }
    } catch {
      el.textContent = prompt;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  async function clickMatchingControl(patterns) {
    const controls = Array.from(
      document.querySelectorAll('button, [role="tab"], [role="option"], [role="menuitem"], [role="radio"]'),
    ).filter(isVisible);
    for (const pat of patterns) {
      const target = controls.find((el) => {
        const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`.trim();
        return pat.test(label);
      });
      if (target) {
        target.click();
        await sleep(180);
        return true;
      }
    }
    return false;
  }

  function activateControl(el) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const opts = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy, buttons: 1 };
    try {
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse' }));
      }
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0, pointerId: 1, pointerType: 'mouse' }));
      }
      el.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }));
      el.click();
    } catch {
      el.click();
    }
  }

  function findSubmitButton(_composer) {
    const candidates = Array.from(document.querySelectorAll('button, [role="button"]')).filter((btn) => {
      if (!isVisible(btn)) return false;
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
      const aria = btn.getAttribute('aria-label') || '';
      const txt = textOf(btn);
      const combined = `${txt} ${aria}`.toLowerCase();
      if (
        /tác nhân flow|flow agent|spark_off|tạo bộ sưu tập|tạo công cụ|điều kiện kích hoạt cài đặt|thêm thành phần|add|attach|upload|settings|tune|home|search|help|more_vert|filter_list|favorite|thu gọn|mở rộng/i.test(
          combined,
        )
      ) {
        return false;
      }
      if (
        aria.toLowerCase().includes('bắt đầu tạo') ||
        aria.toLowerCase().includes('start creating') ||
        /\barrow_forward\b/i.test(txt) ||
        /\b(generate|submit|send)\b/i.test(combined) ||
        btn.getAttribute('type') === 'submit'
      ) {
        return btn.getBoundingClientRect().top > 250;
      }
      return false;
    });

    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const score = (el) => {
        const s = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
        if (s.includes('bắt đầu tạo') || s.includes('arrow_forward')) return 4;
        if (s.includes('generate') || s.includes('start creating')) return 3;
        if (el.getAttribute('type') === 'submit') return 2;
        return 1;
      };
      return score(b) - score(a);
    });
    return candidates[0];
  }

  async function ensureInProjectWorkspace() {
    if (location.pathname.includes('/edit/')) {
      const backBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
        if (!isVisible(el)) return false;
        const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
        return label.includes('arrow_back') || label.includes('quay lại') || label.includes('back');
      });
      if (backBtn) {
        backBtn.click();
        for (let i = 0; i < 12; i++) {
          await sleep(250);
          if (!location.pathname.includes('/edit/')) break;
        }
        await sleep(300);
      }
    }
    if (findComposer()) return true;
    const deadline = Date.now() + 18_000;
    let clickedCreate = false;
    while (Date.now() < deadline) {
      const comp = findComposer();
      if (comp) return true;
      if (!clickedCreate) {
        clickedCreate = await clickMatchingControl([
          /\bnew project\b/i,
          /\bcreate with flow\b/i,
          /\bdự án mới\b/i,
          /\bget started\b/i,
        ]);
      }
      await sleep(400);
    }
    return Boolean(findComposer());
  }

  function isControlSelected(el) {
    if (!el) return false;
    if (el.getAttribute('aria-pressed') === 'true') return true;
    if (el.getAttribute('aria-checked') === 'true') return true;
    if (el.getAttribute('aria-selected') === 'true') return true;
    const ds = el.getAttribute('data-state');
    if (ds === 'checked' || ds === 'on' || ds === 'active' || ds === 'selected') return true;
    if ('checked' in el && typeof el.checked === 'boolean' && el.checked) return true;
    const innerInput = el.querySelector('input[type="checkbox"], input[type="radio"]');
    if (innerInput?.checked) return true;
    return false;
  }

  /**
   * Click like a mouse: pointer/mouse down+up, then click. Flow's menus and the "Thêm thành phần"
   * drawer open on pointerdown since 2026-12-06; a bare el.click() no longer opens them.
   */
  function pressEl(el) {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, composed: true, view: window,
      clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2),
      button: 0, buttons: 1,
    };
    const ptr = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerover', ptr));
    el.dispatchEvent(new PointerEvent('pointerenter', { ...ptr, bubbles: false }));
    el.dispatchEvent(new MouseEvent('mouseover', base));
    el.dispatchEvent(new PointerEvent('pointerdown', ptr));
    el.dispatchEvent(new MouseEvent('mousedown', base));
    el.focus?.();
    el.dispatchEvent(new PointerEvent('pointerup', { ...ptr, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
    el.click();
  }

  function findControls(patterns) {
    const controls = Array.from(
      document.querySelectorAll(
        'button, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], [role="combobox"], input[type="checkbox"]',
      ),
    ).filter(isVisible);
    for (const pat of patterns) {
      const hits = controls.filter((el) => {
        const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.trim();
        return pat.test(label);
      });
      if (hits.length) return hits;
    }
    return [];
  }

  function findComposerSettingsTrigger(composer) {
    const all = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible);
    const compTop = composer ? composer.getBoundingClientRect().top : 300;
    return (
      all.find((el) => /điều kiện kích hoạt cài đặt|generation settings|settings trigger/i.test(el.getAttribute('aria-label') || '')) ||
      all.find((el) => {
        const r = el.getBoundingClientRect();
        if (r.top < Math.max(200, compTop - 160)) return false;
        const txt = textOf(el);
        return /nano banana|veo|crop_\d+_\d+|\bx[1-4]\b/i.test(txt);
      }) ||
      null
    );
  }

  function pillMatchesAll(pillText, params) {
    if (!pillText) return false;
    const mode = String(params?.mode || 'image');
    if (mode === 'image') {
      if (/\bveo\b|video/i.test(pillText) && !/nano banana|imagen/i.test(pillText)) return false;
    } else if (!/\bveo\b|video/i.test(pillText)) {
      return false;
    }

    const ar = String(params?.aspectRatio || '');
    if (ar === '16:9' && !/16_9|16:9/.test(pillText)) return false;
    if (ar === '9:16' && !/9_16|9:16/.test(pillText)) return false;
    if (ar === '1:1' && !/1_1|1:1/.test(pillText)) return false;
    if (ar === '3:4' && !/3_4|3:4/.test(pillText)) return false;
    if (ar === '4:3' && !/4_3|4:3/.test(pillText)) return false;

    const count = Number(params?.count);
    if (Number.isInteger(count) && count >= 1 && count <= 4) {
      if (!new RegExp(`\\bx${count}\\b`, 'i').test(pillText)) return false;
    }

    if (params?.imageModel) {
      const m = String(params.imageModel).trim();
      const normalized = m
        .replace(/^NANO_BANANA_PRO$/i, 'Nano Banana Pro')
        .replace(/^NANO_BANANA_2$/i, 'Nano Banana 2')
        .replace(/^NANO_BANANA_2_LITE$/i, 'Nano Banana 2 Lite');
      const esc = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(esc, 'i').test(pillText)) return false;
    }
    return true;
  }

  async function ensureOptionActive(patterns, composer) {
    let hits = findControls(patterns);
    if (hits.length) {
      const target = hits[hits.length - 1];
      if (isControlSelected(target)) return true;
      const role = target.getAttribute('role') || '';
      const hasPopup = target.getAttribute('aria-haspopup');
      if (!hasPopup || role === 'option' || role === 'menuitem' || role === 'menuitemradio' || role === 'tab' || role === 'radio') {
        target.click();
        await sleep(220);
        return true;
      }
    }

    const trigger = findComposerSettingsTrigger(composer);
    if (trigger) {
      trigger.click();
      await sleep(260);
      hits = findControls(patterns);
      if (hits.length) {
        const target = hits[hits.length - 1];
        if (!isControlSelected(target)) {
          target.click();
          await sleep(220);
        }
        return true;
      }
    }
    return false;
  }

  async function ensureSidebarImagesSelected() {
    const findSidebarImgBtn = () =>
      Array.from(document.querySelectorAll('button, [role="button"], a')).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.x > 300 || r.y > 450) return false;
        const t = textOf(el);
        const aria = el.getAttribute('aria-label') || '';
        return /^(?:image\s+)?(?:hình ảnh|images?)$/i.test(t) || /^(?:hình ảnh|images?)$/i.test(aria);
      });

    let btn = findSidebarImgBtn();
    if (!btn) {
      const expandBtn = Array.from(document.querySelectorAll('button')).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.x < 120 && /left_panel_open|mở rộng|expand/i.test(`${textOf(el)} ${el.getAttribute('aria-label') || ''}`);
      });
      if (expandBtn) {
        expandBtn.click();
        await sleep(250);
        btn = findSidebarImgBtn();
      }
    }
    if (btn) {
      btn.click();
      await sleep(350);
      return true;
    }
    return false;
  }

  async function ensureCenterPanelWorkspace() {
    enforceCenterWorkspaceStorage();
    const vw = window.innerWidth || 1400;
    const isRightPanelOpen = () => {
      const rightTextbox = Array.from(document.querySelectorAll('[role="textbox"], textarea')).find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        return r.left > vw * 0.52 || aria === 'bạn muốn tạo gì?';
      });
      if (rightTextbox) return true;
      return Array.from(document.querySelectorAll('h1, h2, h3, span, div, button')).some((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.left < vw * 0.5 || r.width > vw * 0.55) return false;
        return /phiên không có tiêu đề|untitled session|tạo bảng cảm hứng trực quan|dựng bảng phân cảnh/i.test(
          textOf(el),
        );
      });
    };

    if (!isRightPanelOpen()) return false;

    const headerBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((btn) => {
      if (!isVisible(btn)) return false;
      const r = btn.getBoundingClientRect();
      // Inside right-panel header bar (below the top navigation bar at y~18, right half of screen)
      return r.top >= 50 && r.top <= 165 && r.left >= vw * 0.55 && r.width <= 56 && r.height <= 56;
    });

    const explicitDockBtn = headerBtns.find((btn) =>
      /giữa|center|dock|panel|collapse|close|thu gọn|đóng|move|view_sidebar|right_panel/i.test(
        `${textOf(btn)} ${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''}`,
      ),
    );
    const rightmostBtn = headerBtns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0];
    const targetBtn = explicitDockBtn || rightmostBtn;
    if (targetBtn) {
      targetBtn.click();
      await sleep(350);
    }

    // Fallback: if right panel stayed open, also click "Tác nhân Flow" if it is ON
    if (isRightPanelOpen()) {
      const agentBtns = findControls([/tác nhân flow/i, /\bflow agent\b/i]);
      for (const ctrl of agentBtns) {
        if (ctrl.getAttribute('aria-pressed') === 'true' || !textOf(ctrl).toLowerCase().includes('spark_off')) {
          ctrl.click();
          await sleep(300);
        }
      }
    }
    return true;
  }

  async function applyModeAndRatio(params, composer) {
    // 0a. If Flow Agent right side-panel is open, dock/switch it back to the unified center panel first.
    await ensureCenterPanelWorkspace();

    // 0b. When generating images, always select the left sidebar "Hình ảnh" ("Images") tab first.
    if (String(params?.mode || 'image') === 'image') {
      await ensureSidebarImagesSelected();
    }

    // 1. Flow Agent toggle ("Tác nhân Flow" / "Flow Agent")
    // Default to OFF unless explicitly requested (`flowAgent === true`) so direct
    // Studio generation calls never spin up an interactive Flow Agent thread.
    const wantFlowAgent = params?.flowAgent === true;
    const agentControls = findControls([/tác nhân flow/i, /\bflow agent\b/i]);
    for (const ctrl of agentControls) {
      const iconText = textOf(ctrl).toLowerCase();
      const pressedAttr = ctrl.getAttribute('aria-pressed');
      const isOff = pressedAttr === 'false' || iconText.includes('spark_off');
      const isOn =
        pressedAttr === 'true' ||
        isControlSelected(ctrl) ||
        (!isOff && /\bspark\b|auto_awesome/i.test(iconText));
      if (isOn !== wantFlowAgent) {
        ctrl.click();
        await sleep(250);
      }
      if (!wantFlowAgent && (ctrl.getAttribute('aria-pressed') === 'true' || !textOf(ctrl).toLowerCase().includes('spark_off'))) {
        if (ctrl.getAttribute('aria-pressed') === 'true') {
          return { error: 'FLOW_AGENT_STILL_ENABLED' };
        }
      }
    }

    // Fast path: if the composer summary pill already displays the exact requested mode/model/ratio/count,
    // close any open settings popover and skip reopening it.
    const summaryTrigger = findComposerSettingsTrigger(composer);
    const summaryText = summaryTrigger ? textOf(summaryTrigger) : '';
    if (summaryText && pillMatchesAll(summaryText, params)) {
      if (findControls([/x1|x2|x3|x4/]).some((el) => el.getAttribute('role') === 'radio')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        composer.click();
        await sleep(150);
      }
      return;
    }

    // Open composer settings popover once if summary pill differs from target params
    if (summaryTrigger) {
      summaryTrigger.click();
      await sleep(260);
    }

    // 2. Mode ("Tạo hình ảnh" / Video modes)
    const mode = String(params?.mode || 'image');
    if (mode === 'image') {
      await ensureOptionActive([/^tạo hình ảnh$/i, /^create images?$/i, /^images?$/i], composer);
    } else {
      await ensureOptionActive([/^tạo video$/i, /^create videos?$/i, /^videos?$/i], composer);
      if (mode === 'text_to_video') {
        await ensureOptionActive([/text to video/i, /văn bản thành video/i], composer);
      } else if (mode === 'first_frame' || mode === 'first_last') {
        await ensureOptionActive([/frames to video/i, /khung hình thành video/i], composer);
      } else if (mode === 'ingredients') {
        await ensureOptionActive([/ingredients to video/i, /thành phần thành video/i], composer);
      }
    }

    // 3. Aspect ratio
    const ar = String(params?.aspectRatio || '');
    if (ar === '9:16') {
      await ensureOptionActive([/9:16/, /\bportrait\b/i, /\bdọc\b/i], composer);
    } else if (ar === '16:9') {
      await ensureOptionActive([/16:9/, /\blandscape\b/i, /\bngang\b/i], composer);
    } else if (ar === '1:1') {
      await ensureOptionActive([/1:1/, /\bsquare\b/i, /\bvuông\b/i], composer);
    } else if (ar === '3:4') {
      await ensureOptionActive([/3:4/], composer);
    } else if (ar === '4:3') {
      await ensureOptionActive([/4:3/], composer);
    }

    // 4. Image model (e.g. "Nano Banana 2.1")
    if (params?.imageModel) {
      const modelStr = String(params.imageModel).trim();
      const escaped = modelStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const modelPatterns = [new RegExp(escaped, 'i')];
      if (/^NANO_BANANA_PRO$/i.test(modelStr)) modelPatterns.push(/nano banana pro/i);
      if (/^NANO_BANANA_2$/i.test(modelStr)) modelPatterns.push(/nano banana 2(?!\.1| lite)/i);
      if (/^NANO_BANANA_2_LITE$/i.test(modelStr)) modelPatterns.push(/nano banana 2 lite/i);
      await ensureOptionActive(modelPatterns, composer);
    }

    // 5. Thinking level (e.g. "high" / "Cấp độ tư duy cao")
    if (params?.thinkingLevel) {
      const lvl = String(params.thinkingLevel).trim().toLowerCase();
      const thinkingTriggers = findControls([/cấp độ tư duy/i, /thinking level/i]);
      for (const trig of thinkingTriggers) {
        if (trig.getAttribute('aria-expanded') !== 'true') {
          trig.click();
          await sleep(200);
        }
      }
      if (lvl === 'high' || lvl === 'cao') {
        await ensureOptionActive([/^cao$/i, /tư duy cao/i, /\bhigh\b/i], composer);
      } else if (lvl === 'low' || lvl === 'thấp') {
        await ensureOptionActive([/^thấp$/i, /tư duy thấp/i, /\blow\b/i], composer);
      } else if (lvl === 'off' || lvl === 'tắt') {
        await ensureOptionActive([/^tắt$/i, /\boff\b/i], composer);
      }
    }

    // 6. Output count (e.g. x1..x4)
    const count = Number(params?.count);
    if (Number.isInteger(count) && count >= 1 && count <= 4) {
      await ensureOptionActive([new RegExp(`^x?${count}$`, 'i')], composer);
    }

    // Dismiss any lingering dropdown menu before focusing composer
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(120);
  }

  function canonicalMediaId(url) {
    const raw = String(url || '');
    const asbMatch = raw.match(/\/asb\/([a-zA-Z0-9_-]+)/);
    if (asbMatch) return asbMatch[1];
    const fcMatch = raw.match(/flow-content\.google\/(?:image|video)\/([a-zA-Z0-9_-]+)/);
    if (fcMatch) return fcMatch[1];
    return raw.split(/[=?]/)[0];
  }

  function findWorkspaceCardImages(requireLoaded = false) {
    return Array.from(document.querySelectorAll('img')).filter((img) => {
      if (!isVisible(img)) return false;
      const src = img.currentSrc || img.src || '';
      if (!src || src.includes('ssl.gstatic.com') || src.includes('/ogw/')) return false;
      if (img.closest('form, [role="menu"], [role="listbox"], .cdk-overlay-pane')) return false;
      const r = img.getBoundingClientRect();
      if (r.width < 160 || r.height < 90 || r.left < 200 || r.top < 60) return false;
      if (requireLoaded && (!img.complete || img.naturalWidth < 100)) return false;
      return true;
    });
  }

  function snapshotDomImages(excludeIds = null, requireLoaded = false) {
    const urls = new Set();
    for (const img of findWorkspaceCardImages(requireLoaded)) {
      const src = img.currentSrc || img.src || '';
      if (
        src.includes('flow.google.com/asb/') ||
        src.includes('labs.google/asb/') ||
        src.includes('flow-content.google/image/') ||
        src.includes('storage.googleapis.com/') ||
        src.includes('lh3.googleusercontent.com/asb/')
      ) {
        if (excludeIds && excludeIds.has(canonicalMediaId(src))) continue;
        urls.add(src);
      }
    }
    return urls;
  }

  const COMPOSER_ACTION_RE = /bắt đầu tạo|xoá câu lệnh|xóa câu lệnh|clear prompt|^create$|^generate$/i;
  const CLEAR_PROMPT_RE = /xoá câu lệnh|xóa câu lệnh|clear prompt/i;
  // Remove button on an attached image chip: aria-label "Thành phần" / "Ingredient", icon "cancel".
  const INGREDIENT_CHIP_RE = /^(thành phần|ingredients?)$/i;

  /**
   * The whole composer card (attached images + text box + toolbar). Flow renders attached
   * images as large previews (~448x250) above the text box, outside the old "shell"
   * heuristic, so we walk up until the element also holds the submit / clear buttons.
   */
  function findComposerBox(comp) {
    // With text/images in the composer Flow shows "Xoá câu lệnh" at the TOP of the card, next to
    // the attached previews, while "Bắt đầu tạo" stays in the bottom toolbar row. Require the box
    // to contain every visible clear button, so it spans the whole card, not just the toolbar.
    const clearBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(
      (b) => isVisible(b) && CLEAR_PROMPT_RE.test((b.getAttribute('aria-label') || '').trim()),
    );
    let cur = comp?.parentElement || null;
    for (let i = 0; i < 14 && cur && cur !== document.body; i += 1) {
      const hasAction = Array.from(cur.querySelectorAll('button, [role="button"]')).some((b) =>
        COMPOSER_ACTION_RE.test((b.getAttribute('aria-label') || '').trim()),
      );
      if (hasAction && clearBtns.every((b) => cur.contains(b))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function listIngredientChipButtons(comp) {
    const box = findComposerBox(comp);
    if (!box) return [];
    return Array.from(box.querySelectorAll('button, [role="button"]')).filter(
      (b) => isVisible(b) && INGREDIENT_CHIP_RE.test((b.getAttribute('aria-label') || '').trim()),
    );
  }

  /**
   * The composer's "Thêm thành phần" (+) button. Located relative to the composer, not at a
   * fixed height: Flow's newer layout (expanded left library panel) puts the composer in the
   * middle of the page (y≈431), and a fixed `top >= 450` missed it, so every upload fell back to
   * paste and timed out (FLOW_CONTENT_TIMEOUT, 2026-12-06). Skips the top-bar "add" media menu
   * and the left panel's "Tạo bộ sưu tập" / "Tạo công cụ" buttons.
   */
  function findComposerAddButton(fallbackComposer) {
    const comp = findComposer() || fallbackComposer;
    const box = findComposerBox(comp);
    const cands = findControls([/thêm thành phần/i, /add ingredients/i, /^add$/i]).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 120 && r.left >= 240;
    });
    const byLabel = (el) => /thêm thành phần|add ingredient/i.test(el.getAttribute('aria-label') || '');
    if (box) {
      const inBox = cands.filter((el) => box.contains(el));
      const hit = inBox.find(byLabel) || inBox[0];
      if (hit) return hit;
    }
    const cr = comp?.getBoundingClientRect();
    const near = cr && cr.height
      ? cands.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= cr.top - 220 && r.top <= cr.bottom + 220;
      })
      : cands.filter((el) => el.getBoundingClientRect().top >= 450);
    return near.find(byLabel) || near[0] || null;
  }

  /** Remove image chips left in the composer by an earlier failed/cancelled turn. */
  async function clearComposerIngredients(comp) {
    let removed = 0;
    for (let i = 0; i < 10; i += 1) {
      const chips = listIngredientChipButtons(findComposer() || comp);
      if (!chips.length) break;
      const before = chips.length;
      chips[0].click();
      await sleep(350);
      const after = listIngredientChipButtons(findComposer() || comp).length;
      if (after >= before) {
        // Click did not remove it (maybe opened a preview): close and stop, never loop blindly.
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        await sleep(200);
        break;
      }
      removed += 1;
    }
    return removed;
  }

  async function attachImagesToFlowComposer(composer, attachments, token = null) {
    if (!Array.isArray(attachments) || !attachments.length) return { ok: true, attached: 0 };

    const validFiles = [];
    for (const att of attachments) {
      if (!att?.base64) continue;
      const bin = atob(att.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const fname = att.filename || `upload_${validFiles.length + 1}.png`;
      validFiles.push({ fname, file: new File([bytes], fname, { type: att.mimeType || 'image/png' }) });
    }
    if (!validFiles.length) return { ok: true, attached: 0 };

    const getComposerShell = () => {
      const comp = findComposer() || composer;
      if (!comp) return null;
      return comp.closest('form') || comp.parentElement?.parentElement?.parentElement || comp.parentElement;
    };

    const isOverlayOrPopover = (el) =>
      Boolean(
        el?.closest?.(
          '[role="menu"], [role="listbox"], [role="dialog"], .cdk-overlay-pane, [data-radix-popper-content-wrapper], [aria-label*="Thêm thành phần" i], [aria-label*="add ingredients" i]',
        ),
      );

    const snapshotComposerChips = () => {
      const shell = getComposerShell();
      const comp = findComposer() || composer;
      const cr = comp ? comp.getBoundingClientRect() : { top: 450, bottom: 750, left: 200, right: 1100 };
      const hits = new Set();
      const box = findComposerBox(comp);
      if (box) {
        // Attached previews are big (448x250 seen on 2026-12-05), so no max size here.
        for (const img of box.querySelectorAll('img')) {
          if (!isVisible(img) || isOverlayOrPopover(img)) continue;
          const r = img.getBoundingClientRect();
          if (r.width < 24 || r.height < 24) continue;
          hits.add(img.currentSrc || img.src || `boximg:${Math.round(r.x)}:${Math.round(r.y)}`);
        }
        listIngredientChipButtons(comp).forEach((b, idx) => {
          const holder = b.parentElement?.parentElement || b.parentElement;
          const img = holder?.querySelector?.('img');
          hits.add(img ? img.currentSrc || img.src : `chip:${idx}`);
        });
      }
      if (shell) {
        for (const img of shell.querySelectorAll('img')) {
          if (!isVisible(img) || isOverlayOrPopover(img)) continue;
          const r = img.getBoundingClientRect();
          if (r.width <= 180 && r.height <= 180) {
            hits.add(img.currentSrc || img.src || `img:${Math.round(r.x)}:${Math.round(r.y)}`);
          }
        }
        for (const v of shell.querySelectorAll('[data-slate-void="true"], [data-media-id]')) {
          if (isVisible(v) && !isOverlayOrPopover(v)) {
            hits.add(`node:${v.getAttribute('data-media-id') || textOf(v).slice(0, 40) || Math.round(v.getBoundingClientRect().x)}`);
          }
        }
      }
      for (const img of document.querySelectorAll('img')) {
        if (!isVisible(img) || isOverlayOrPopover(img)) continue;
        const r = img.getBoundingClientRect();
        if (r.top >= cr.top - 140 && r.bottom <= cr.bottom + 80 && r.left >= cr.left - 80 && r.width <= 180 && r.height <= 180) {
          hits.add(img.currentSrc || img.src || `near:${Math.round(r.x)}:${Math.round(r.y)}`);
        }
      }
      return hits;
    };

    const baselineChips = snapshotComposerChips();
    const startedAttachAt = Date.now();
    const debug = {
      startedAttachAt,
      fileCount: validFiles.length,
      fileNames: validFiles.map((x) => x.fname),
      method: null,
      fileInputsFound: 0,
      openedMenuItems: [],
      uploadedMediaIds: [],
      sawUploadNetwork: false,
      sawComposerChip: false,
      clickedLibraryItem: null,
      uploadedConfirmed: false,
      captureUrls: [],
      chipsBefore: baselineChips.size,
      chipsAfter: baselineChips.size,
      perFileResults: [],
    };
    window.__openclipoFlowLastAttachDebug = debug;

    const findImageFileInput = () => {
      const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
      debug.fileInputsFound = inputs.length;
      return (
        inputs.find((inp) => !inp.accept || /image|\*/i.test(inp.accept)) ||
        inputs[0] ||
        null
      );
    };

    const ADD_TO_PROMPT_RE = /thêm vào câu lệnh|thêm vào lời nhắc|add to prompt|dùng trong câu lệnh|use in prompt|thêm làm thành phần|add as ingredient|thêm vào ô nhập/i;
    const attachFromGridTile = async (fname) => {
      const tiles = Array.from(document.querySelectorAll('flow-grid-tile-container, [role="group"][aria-label]'))
        .filter((t) => isVisible(t) && (t.getAttribute('aria-label') || '').trim() === fname)
        .sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return ra.top - rb.top || ra.left - rb.left;
        });
      const tile = tiles[0];
      const tileDebug = { fname, tiles: tiles.length, menuItems: [], clicked: null };
      (debug.gridTileAttempts = debug.gridTileAttempts || []).push(tileDebug);
      if (!tile) return false;
      for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']) {
        tile.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      }
      await sleep(250);
      const tileButtons = Array.from(tile.querySelectorAll('button, [role="button"]'));
      tileDebug.tileButtons = tileButtons.map((b) => `${textOf(b).slice(0, 20)}|${b.getAttribute('aria-label') || ''}`);
      const direct = tileButtons.find((b) => ADD_TO_PROMPT_RE.test(`${textOf(b)} ${b.getAttribute('aria-label') || ''}`));
      if (direct) {
        tileDebug.clicked = textOf(direct).slice(0, 40) || direct.getAttribute('aria-label');
        pressEl(direct);
        await sleep(500);
        return true;
      }
      const more = tileButtons.find((b) => /more_vert|lựa chọn khác|more options/i.test(`${textOf(b)} ${b.getAttribute('aria-label') || ''}`));
      if (!more) return false;
      const btnCountBefore = document.querySelectorAll('button').length;
      pressEl(more);
      await sleep(800);
      tileDebug.runner = RUNNER_VERSION;
      tileDebug.moreExpanded = more.getAttribute('aria-expanded');
      tileDebug.buttonsBeforeAfter = `${btnCountBefore}->${document.querySelectorAll('button').length}`;
      tileDebug.menus = document.querySelectorAll('[role="menu"], .cdk-overlay-pane, [data-radix-popper-content-wrapper], [popover]').length;
      tileDebug.newButtons = Array.from(document.querySelectorAll('button, [role="menuitem"]'))
        .filter((el) => isVisible(el))
        .map((el) => {
          const r = el.getBoundingClientRect();
          return `${textOf(el).slice(0, 30)}|${el.getAttribute('role') || ''}@${Math.round(r.x)},${Math.round(r.y)}`;
        })
        .filter((t) => /thêm|add_2|motion|download|tải/i.test(t))
        .slice(0, 15);
      // Flow's tile menu (2026-12-06) is plain buttons ("add_2 Thêm vào câu lệnh"), not
      // role=menuitem: search every visible button outside the composer card.
      const boxNow = findComposerBox(findComposer() || composer);
      const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button, [role="button"]'))
        .filter((el) => isVisible(el) && !tile.contains(el) && !(boxNow && boxNow.contains(el)));
      tileDebug.menuItems = items.map((el) => `${textOf(el).slice(0, 40)}|${el.getAttribute('aria-label') || ''}`).slice(0, 20);
      const addItem = items.find((el) => ADD_TO_PROMPT_RE.test(`${textOf(el)} ${el.getAttribute('aria-label') || ''}`));
      if (!addItem) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        await sleep(250);
        return false;
      }
      tileDebug.clicked = textOf(addItem).slice(0, 40);
      pressEl(addItem);
      await sleep(600);
      return true;
    };

    const attachSingleFile = async (entry, fileIdx) => {
      const dt = new DataTransfer();
      dt.items.add(entry.file);
      const stepStartAt = Date.now();
      const stepBaselineChips = snapshotComposerChips();
      let stepMethod = null;

      const assignFilesToInput = (inp) => {
        try {
          inp.files = dt.files;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        } catch {
          return false;
        }
      };

      let baselineDrawerKeys = new Set();
      const drawerItemSig = (el) => {
        const lbl = `${textOf(el)}|${el.getAttribute('aria-label') || ''}`;
        const img = el.querySelector?.('img');
        const src = img ? (img.currentSrc || img.src || '') : '';
        return `${lbl}::${src.slice(0, 120)}`;
      };
      // The "Thêm thành phần" drawer has its own left category list (Tất cả / Hình ảnh / Video /
      // Giọng nói / Nhân vật / ...). On "Tất cả" the list mixes media and the upload lands among
      // unrelated cards, so always switch to "Hình ảnh" before uploading or picking a card
      // (asked by Kai 2026-12-06). Located via the drawer's "Tìm kiếm thành phần" search box so the
      // project's own left sidebar "Hình ảnh" tab is never clicked by mistake.
      const DRAWER_IMAGES_RE = /^(?:image\s+)?(?:hình ảnh|images?)$/i;
      const isDrawerCategoryBtn = (el) =>
        DRAWER_IMAGES_RE.test(textOf(el)) || DRAWER_IMAGES_RE.test((el.getAttribute('aria-label') || '').trim());
      const findDrawerRoot = () => {
        const search = Array.from(document.querySelectorAll('input, [role="searchbox"], [role="combobox"]')).find(
          (el) =>
            isVisible(el) &&
            /tìm kiếm thành phần|search ingredients|search assets/i.test(
              `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`,
            ),
        );
        if (!search) return null;
        for (let e = search.parentElement; e && e !== document.body; e = e.parentElement) {
          const hasCategory = Array.from(e.querySelectorAll('button, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="radio"], a, li')).some(
            (c) => isVisible(c) && isDrawerCategoryBtn(c),
          );
          if (hasCategory) return e;
        }
        return null;
      };
      const ensureDrawerImagesCategory = async () => {
        let root = null;
        for (let i = 0; i < 6 && !root; i += 1) {
          root = findDrawerRoot();
          if (!root) await sleep(200);
        }
        if (!root) {
          debug.drawerImagesCategory = 'drawer_not_found';
          return false;
        }
        const cat = Array.from(
          root.querySelectorAll('button, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="radio"], a, li'),
        )
          .filter((c) => isVisible(c) && isDrawerCategoryBtn(c))
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
        if (!cat) {
          debug.drawerImagesCategory = 'category_not_found';
          return false;
        }
        const selected =
          cat.getAttribute('aria-selected') === 'true' ||
          cat.getAttribute('aria-pressed') === 'true' ||
          cat.getAttribute('aria-current') === 'true' ||
          cat.getAttribute('aria-checked') === 'true';
        if (!selected) {
          pressEl(cat);
          await sleep(450);
        }
        debug.drawerImagesCategory = selected ? 'already_selected' : 'clicked';
        return true;
      };

      const listDrawerButtons = () => {
        // Never pick a control inside the composer card: from the 2nd file on, the attached chip's
        // remove button ("Thành phần", icon "cancel") was taken as the uploaded card and clicking it
        // dropped the 1st attachment (seen 2026-12-05: clickedLibraryItem "cancel", UC,U-).
        const composerBox = findComposerBox(findComposer() || composer);
        return Array.from(
          document.querySelectorAll('button, [role="menuitem"], [role="option"], [role="button"]'),
        ).filter((el) => {
          if (!isVisible(el) || el.disabled) return false;
          // (the drawer itself may render inside the card: keep anything in an overlay/popover)
          if (composerBox && composerBox.contains(el) && !isOverlayOrPopover(el)) return false;
          if (INGREDIENT_CHIP_RE.test((el.getAttribute('aria-label') || '').trim())) return false;
          if (/^(cancel|close|đóng)$/i.test(textOf(el).trim())) return false;
          // The drawer's "Hình ảnh" category entry is not an uploaded card.
          if (isDrawerCategoryBtn(el)) return false;
          const r = el.getBoundingClientRect();
          if (r.top < 120 || r.left < 240) return false;
          const lbl = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`;
          if (/tải nội dung nghe nhìn lên|thêm vào câu lệnh|add to prompt|xoá câu lệnh|bắt đầu tạo|tác nhân flow/i.test(lbl)) {
            return false;
          }
          return true;
        });
      };

      // Close any menu left open (e.g. a grid tile's more_vert menu from an earlier fallback),
      // otherwise the "Thêm thành phần" click only closes that menu.
      if (document.querySelector('[role="menu"]')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        await sleep(250);
      }

      // The file is already in the project (uploaded by an earlier turn): attach its grid tile via
      // more_vert -> "Thêm vào câu lệnh". No re-upload, and it works when the composer's
      // "Thêm thành phần" drawer does not open on a synthetic click (Flow layout of 2026-12-06).
      const chipBtnCount = () => listIngredientChipButtons(findComposer() || composer).length;
      const chipBtnsBefore = chipBtnCount();
      if (await attachFromGridTile(entry.fname)) {
        for (let pw = 0; pw < 10; pw += 1) {
          await sleep(300);
          if (chipBtnCount() > chipBtnsBefore) {
            debug.method = 'grid_tile_first';
            debug.sawComposerChip = true;
            debug.perFileResults.push({
              fname: entry.fname,
              method: 'grid_tile_first',
              sawUpload: false,
              sawChip: true,
              verifiedChipPostEscape: true,
              chipsBefore: chipBtnsBefore,
              chipsAfter: chipBtnCount(),
            });
            return true;
          }
        }
      }

      let fileInput = findImageFileInput();
      if (fileInput && assignFilesToInput(fileInput)) {
        stepMethod = 'existing_file_input';
      }

      if (!stepMethod) {
        const addBtn = findComposerAddButton(composer);
        if (addBtn) {
          pressEl(addBtn);
          await sleep(350);
          await ensureDrawerImagesCategory();
          baselineDrawerKeys = new Set(listDrawerButtons().map(drawerItemSig));
          fileInput = findImageFileInput();
          if (fileInput && assignFilesToInput(fileInput)) {
            stepMethod = 'add_menu_file_input';
          } else {
            // Below the top bar only (its "add" media menu sits at y≈18). Not `top >= 150`: in
            // Flow's centred-composer layout the drawer opens upward and its upload entry can sit
            // above y=150 (missed on 2026-12-06 -> paste fallback -> FLOW_CONTENT_TIMEOUT).
            const menuButtons = Array.from(
              document.querySelectorAll('button, [role="menuitem"], [role="option"], [role="button"], label'),
            ).filter((el) => {
              if (!isVisible(el)) return false;
              const r = el.getBoundingClientRect();
              return r.top >= 64 && r.left >= 240;
            });
            if (fileIdx === 0) {
              debug.openedMenuItems = menuButtons
                .map((b) => {
                  const r = b.getBoundingClientRect();
                  return `${textOf(b)} | ${b.getAttribute('aria-label') || ''} @${Math.round(r.x)},${Math.round(r.y)}`;
                })
                .slice(0, 40);
            }
            const uploadTrigger = menuButtons.find((el) => {
              const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`;
              if (/drive_folder_upload|tệp tải lên/i.test(label)) return false;
              return /tải nội dung nghe nhìn lên|upload media|tải ảnh lên|upload image|tệp từ máy|from computer|\bupload\b/i.test(label);
            });
            if (uploadTrigger) {
              debug.uploadTriggerLabel = textOf(uploadTrigger);
              let interceptedInput = null;
              const origProtoClick = HTMLInputElement.prototype.click;
              HTMLInputElement.prototype.click = function (...args) {
                if (this.type === 'file') {
                  interceptedInput = this;
                  return;
                }
                return origProtoClick.apply(this, args);
              };
              try {
                pressEl(uploadTrigger);
                await sleep(300);
              } finally {
                HTMLInputElement.prototype.click = origProtoClick;
              }
              const resolvedInput = interceptedInput || findImageFileInput();
              debug.fileInputsAfterClick = document.querySelectorAll('input[type="file"]').length;
              if (resolvedInput && assignFilesToInput(resolvedInput)) {
                stepMethod = interceptedInput ? 'intercepted_dynamic_input' : 'upload_menu_file_input';
              }
            }
          }
        }
      }

      if (!stepMethod && composer) {
        composer.focus();
        await sleep(80);
        composer.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
        stepMethod = 'composer_paste';
      }

      debug.method = stepMethod;

      const stepUploadedIds = [];

      const findUploadedDrawerButton = () => {
        const candidates = listDrawerButtons();

        // 1. Exact mediaId match returned by maseQ upload during this step
        if (stepUploadedIds.length) {
          const byId = candidates.find((el) => {
            for (const id of stepUploadedIds) {
              if (!id) continue;
              if ((el.getAttribute('data-media-id') || '').includes(id)) return true;
              if (el.querySelector(`[data-media-id*="${id}"], img[src*="${id}"]`)) return true;
            }
            return false;
          });
          if (byId) return byId;
        }

        // 2. Brand-new drawer card that did not exist before uploadTrigger.click()
        const newCards = candidates.filter((el) => {
          if (baselineDrawerKeys.has(drawerItemSig(el))) return false;
          const lbl = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`;
          return /hình ảnh|image/i.test(lbl) || Boolean(el.querySelector('img'));
        });
        if (newCards.length) {
          newCards.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
          return newCards[0];
        }

        // 3. Topmost drawer item whose label matches this exact uploaded filename
        const bareName = entry.fname ? entry.fname.replace(/\.[^.]+$/, '') : '';
        const byName = candidates
          .filter((el) => {
            const lbl = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`;
            return (entry.fname && lbl.includes(entry.fname)) || (bareName && bareName.length >= 6 && lbl.includes(bareName));
          })
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        return byName[0] || null;
      };

      const selectAndCommitDrawerItem = async () => {
        await ensureDrawerImagesCategory();
        const uploadedBtn = findUploadedDrawerButton();
        if (!uploadedBtn) return false;
        debug.clickedLibraryItem = textOf(uploadedBtn).slice(0, 80);
        uploadedBtn.click();
        await sleep(450);

        // Some Flow UI builds select the card on click and commit when clicking "Thêm vào câu lệnh".
        if (snapshotComposerChips().size <= stepBaselineChips.size) {
          const addToPromptBtn = Array.from(
            document.querySelectorAll('button, [role="menuitem"], [role="button"]'),
          ).find((el) => {
            if (!isVisible(el) || el.disabled) return false;
            const lbl = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`;
            return /thêm vào câu lệnh|add to prompt/i.test(lbl);
          });
          if (addToPromptBtn) {
            debug.clickedAddToPrompt = textOf(addToPromptBtn).slice(0, 60);
            addToPromptBtn.click();
            await sleep(500);
          }
        }
        return true;
      };

      // Wait for BOTH upload RPC (maseQ) AND new chip inside composer. Scene PNGs are often
      // 2–7 MB, so a fixed 22s was too short: allow 22s + 5s per MB, capped at 60s.
      const sizeMb = (entry.file?.size || 0) / (1024 * 1024);
      const uploadBudgetMs = Math.min(60_000, 22_000 + Math.round(sizeMb * 5_000));
      const uploadDeadline = Date.now() + uploadBudgetMs;
      let stepUploadDoneAt = 0;
      let stepSawUpload = false;
      let stepSawChip = false;
      let triedSelectUploadedItem = false;
      const uploadSpinnerVisible = () =>
        Boolean(document.querySelector('[role="progressbar"], mat-progress-spinner, mat-spinner, mat-progress-bar'));

      while (Date.now() < uploadDeadline) {
        throwIfCancelled(token);
        const curChips = snapshotComposerChips();
        debug.chipsAfter = curChips.size;
        if (curChips.size > stepBaselineChips.size && Array.from(curChips).some((u) => !stepBaselineChips.has(u))) {
          stepSawChip = true;
          debug.sawComposerChip = true;
        }

        for (const cap of recentCaptures) {
          if (cap.ts < stepStartAt) continue;
          if (!debug.captureUrls.includes(cap.href)) debug.captureUrls.push(cap.href);
          if (/maseQ|uploadImage|media\.upload/i.test(cap.href)) {
            if (!stepSawUpload) {
              stepSawUpload = true;
              debug.sawUploadNetwork = true;
              stepUploadDoneAt = Date.now();
            }
            const wrb = parseWrbFrResult(cap.text, 'maseQ');
            const mid = Array.isArray(wrb?.data?.[0]) ? wrb.data[0][0] : null;
            if (typeof mid === 'string' && mid) {
              if (!stepUploadedIds.includes(mid)) stepUploadedIds.push(mid);
              if (!debug.uploadedMediaIds.includes(mid)) debug.uploadedMediaIds.push(mid);
            }
            for (const hit of extractMediaHitsFromText(cap.text)) {
              if (hit.mediaId) {
                if (!stepUploadedIds.includes(hit.mediaId)) stepUploadedIds.push(hit.mediaId);
                if (!debug.uploadedMediaIds.includes(hit.mediaId)) debug.uploadedMediaIds.push(hit.mediaId);
              }
            }
          }
        }

        const hasSpinner = uploadSpinnerVisible();

        if (stepSawUpload && !hasSpinner && !stepSawChip && !triedSelectUploadedItem && Date.now() - stepUploadDoneAt >= 1200) {
          triedSelectUploadedItem = true;
          const clicked = await selectAndCommitDrawerItem();
          if (clicked) continue;
        }

        if (stepSawChip && !hasSpinner && (stepSawUpload || Date.now() - stepStartAt > 2500)) {
          break;
        }
        if (stepSawUpload && !hasSpinner && triedSelectUploadedItem && Date.now() - stepUploadDoneAt >= 3200) {
          break;
        }
        await sleep(300);
      }

      // Deadline hit while Flow is still processing the upload: give it a bounded grace period
      // rather than declaring failure and leaving a half-finished upload for the next turn.
      if (!stepSawChip && uploadSpinnerVisible()) {
        const graceDeadline = Date.now() + 15_000;
        debug.usedUploadGrace = true;
        while (Date.now() < graceDeadline && uploadSpinnerVisible()) {
          throwIfCancelled(token);
          await sleep(400);
        }
        const graceChips = snapshotComposerChips();
        if (graceChips.size > stepBaselineChips.size && Array.from(graceChips).some((u) => !stepBaselineChips.has(u))) {
          stepSawChip = true;
          debug.sawComposerChip = true;
        }
      }

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      await sleep(300);
      let postEscapeChips = snapshotComposerChips();
      if (postEscapeChips.size <= stepBaselineChips.size && stepSawUpload) {
        const addBtnRetry = findComposerAddButton(composer);
        if (addBtnRetry) {
          pressEl(addBtnRetry);
          await sleep(450);
          // Debug: what the "Thêm thành phần" drawer contains (cards, their clickable parents).
          try {
            const boxEl = findComposerBox(findComposer() || composer);
            debug.drawerDump = Array.from(document.querySelectorAll('img'))
              .filter((im) => isVisible(im) && !(boxEl && boxEl.contains(im)))
              .map((im) => {
                const r = im.getBoundingClientRect();
                const clickable = im.closest('button, a, [role="button"], [role="option"], [role="menuitem"], [role="gridcell"], [tabindex]');
                const anc = [];
                for (let e = im.parentElement, k = 0; e && k < 6; e = e.parentElement, k += 1) {
                  anc.push(`${e.tagName.toLowerCase()}${e.getAttribute('role') ? `[${e.getAttribute('role')}]` : ''}${e.getAttribute('aria-label') ? `{${e.getAttribute('aria-label').slice(0, 30)}}` : ''}`);
                }
                return {
                  rect: `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`,
                  alt: (im.alt || '').slice(0, 40),
                  src: (im.currentSrc || im.src || '').slice(-16),
                  overlay: isOverlayOrPopover(im),
                  clickable: clickable
                    ? `${clickable.tagName.toLowerCase()}|${clickable.getAttribute('role') || ''}|${(clickable.getAttribute('aria-label') || '').slice(0, 40)}|${textOf(clickable).slice(0, 40)}`
                    : null,
                  anc: anc.join('<'),
                };
              })
              .slice(0, 30);
            debug.drawerButtons = Array.from(document.querySelectorAll('button, [role="button"], [role="option"], [role="menuitem"], [role="tab"]'))
              .filter((b) => isVisible(b) && !(boxEl && boxEl.contains(b)))
              .map((b) => {
                const r = b.getBoundingClientRect();
                return `${Math.round(r.x)},${Math.round(r.y)}|${b.getAttribute('role') || b.tagName.toLowerCase()}|${textOf(b).slice(0, 30)}|${(b.getAttribute('aria-label') || '').slice(0, 30)}`;
              })
              .slice(0, 60);
          } catch (e) {
            debug.drawerDump = String(e);
          }
          await selectAndCommitDrawerItem();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
          await sleep(300);
          postEscapeChips = snapshotComposerChips();
        }
      }
      if (postEscapeChips.size <= stepBaselineChips.size && stepSawUpload) {
        // Flow (2026-12-05) puts an upload into the project grid without adding it to the prompt
        // once the composer already holds an ingredient. The grid tile carries the file name as
        // aria-label: open its "more_vert" menu and use the add-to-prompt item.
        if (await attachFromGridTile(entry.fname)) {
          for (let pw = 0; pw < 10; pw += 1) {
            await sleep(300);
            postEscapeChips = snapshotComposerChips();
            if (postEscapeChips.size > stepBaselineChips.size) {
              stepMethod = 'grid_tile_menu';
              debug.method = stepMethod;
              break;
            }
          }
        }
      }
      if (postEscapeChips.size <= stepBaselineChips.size && composer) {
        // Direct paste fallback into Flow composer if drawer click did not insert a chip
        composer.focus();
        await sleep(100);
        composer.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
        for (let pw = 0; pw < 12; pw += 1) {
          await sleep(350);
          postEscapeChips = snapshotComposerChips();
          if (postEscapeChips.size > stepBaselineChips.size) {
            stepMethod = 'composer_paste_fallback';
            debug.method = stepMethod;
            break;
          }
        }
      }
      const verifiedChipPostEscape =
        postEscapeChips.size > stepBaselineChips.size &&
        Array.from(postEscapeChips).some((u) => !stepBaselineChips.has(u));
      if (verifiedChipPostEscape) {
        stepSawChip = true;
        debug.sawComposerChip = true;
      } else {
        stepSawChip = false;
      }
      const boxNow = findComposerBox(findComposer() || composer);
      const describeBox = () => {
        if (!boxNow) return null;
        return {
          imgs: Array.from(boxNow.querySelectorAll('img')).map((im) => {
            const r = im.getBoundingClientRect();
            return `${Math.round(r.width)}x${Math.round(r.height)}${isVisible(im) ? '' : ':hidden'}:${im.alt || ''}:${(im.currentSrc || im.src || '').slice(-12)}`;
          }),
          buttons: Array.from(boxNow.querySelectorAll('button, [role="button"]'))
            .filter((b) => isVisible(b))
            .map((b) => `${textOf(b).slice(0, 20)}|${b.getAttribute('aria-label') || ''}`),
          pageIngredientImgs: Array.from(document.querySelectorAll('img[alt*="thành phần" i], img[alt*="ingredient" i]')).map((im) => {
            const r = im.getBoundingClientRect();
            return `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}${boxNow.contains(im) ? ':inbox' : ''}`;
          }),
          dialogs: Array.from(document.querySelectorAll('[role="dialog"], [role="alert"], [role="status"]'))
            .filter((d) => isVisible(d))
            .map((d) => textOf(d).slice(0, 120)),
        };
      };
      debug.perFileResults.push({
        box: describeBox(),
        fname: entry.fname,
        method: stepMethod,
        sawUpload: stepSawUpload,
        sawChip: stepSawChip,
        verifiedChipPostEscape,
        chipsBefore: stepBaselineChips.size,
        chipsAfter: postEscapeChips.size,
        stepUploadedIds,
      });
      return verifiedChipPostEscape;
    };

    let attachedCount = 0;
    for (let i = 0; i < validFiles.length; i += 1) {
      throwIfCancelled(token);
      let ok = await attachSingleFile(validFiles[i], i);
      const last = debug.perFileResults[debug.perFileResults.length - 1];
      if (!ok && last && !last.sawUpload && !last.sawChip) {
        // Flow never received the file (menu closed early / input not wired yet): retry once.
        // Not retried when the upload was seen, so a slow upload is never sent twice.
        debug.retried = (debug.retried || 0) + 1;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        await sleep(800);
        throwIfCancelled(token);
        ok = await attachSingleFile(validFiles[i], i);
      }
      if (ok) attachedCount += 1;
    }

    await sleep(350);
    const finalChips = snapshotComposerChips();
    debug.chipsAfter = finalChips.size;
    if (Array.from(finalChips).some((u) => !baselineChips.has(u))) {
      debug.sawComposerChip = true;
    }
    debug.uploadedConfirmed = attachedCount === validFiles.length && (debug.sawComposerChip || debug.sawUploadNetwork);
    // Per attempt: U = upload RPC seen, C = chip verified in composer, '-' = missing. e.g. "UC,U-".
    const summary = debug.perFileResults
      .map((r) => `${r.sawUpload ? 'U' : '-'}${r.verifiedChipPostEscape ? 'C' : '-'}`)
      .join(',');

    return {
      ok: debug.uploadedConfirmed,
      attached: attachedCount,
      expected: validFiles.length,
      summary,
      debug,
    };
  }

  async function prepareFlowTurn(params) {
    if (activeTurn) {
      // A previous turn is still running in this page (its caller already timed out): stop it
      // and wait until it has really left the composer before touching it.
      activeTurn.token.cancelled = true;
      await Promise.race([activeTurn.done.catch(() => {}), sleep(90_000)]);
    }
    const token = { cancelled: false };
    const done = prepareFlowTurnInner(params, token);
    const entry = { token, done };
    activeTurn = entry;
    try {
      return await done;
    } catch (e) {
      return { error: e?.message || 'FLOW_PREPARE_FAILED' };
    } finally {
      if (activeTurn === entry) activeTurn = null;
    }
  }

  async function prepareFlowTurnInner(params, token) {
    const prompt = String(params?.prompt || '').trim();
    if (!prompt) return { error: 'EMPTY_PROMPT' };

    const ready = await ensureInProjectWorkspace();
    if (!ready) {
      return { error: 'FLOW_COMPOSER_NOT_FOUND' };
    }

    await ensureCenterPanelWorkspace();

    let composer = findComposer();
    if (!composer) return { error: 'FLOW_COMPOSER_NOT_FOUND' };

    const cfgRes = await applyModeAndRatio(params, composer);
    if (cfgRes?.error) return cfgRes;
    await sleep(600);
    throwIfCancelled(token);

    composer = findComposer();
    if (!composer) return { error: 'FLOW_COMPOSER_NOT_FOUND' };

    // A failed/cancelled turn can leave its image chips in the composer; they would silently
    // become references of this turn. Each turn attaches its own images, so start clean.
    const staleChipsRemoved = await clearComposerIngredients(composer);
    if (staleChipsRemoved) {
      composer = findComposer();
      if (!composer) return { error: 'FLOW_COMPOSER_NOT_FOUND' };
    }
    if (listIngredientChipButtons(composer).length) {
      // Fallback: Flow's own "clear prompt" button.
      const clearBtn = findControls([/xoá câu lệnh|xóa câu lệnh|clear prompt/i])[0];
      if (clearBtn) {
        clearBtn.click();
        await sleep(400);
        composer = findComposer();
        if (!composer) return { error: 'FLOW_COMPOSER_NOT_FOUND' };
      }
      if (listIngredientChipButtons(composer).length) {
        return { error: 'FLOW_STALE_ATTACHMENTS_NOT_CLEARED' };
      }
    }

    // Fill prompt FIRST so selectAll+delete never deletes newly attached inline reference chips!
    await setComposerText(composer, prompt);
    await sleep(250);

    if (!readComposerText(composer)) {
      return { error: 'PROMPT_FILL_FAILED' };
    }

    // Verify Flow holds the WHOLE prompt (style anchor first, nothing cut off) before submitting.
    // Whitespace is ignored because the editor turns blank lines into paragraphs.
    const squash = (t) => String(t || '').replace(/\s+/g, '');
    const want = squash(prompt);
    const fillComplete = () => {
      const got = squash(readComposerText(findComposer() || composer));
      return got.startsWith(want.slice(0, 80)) && got.length >= want.length * 0.98;
    };
    if (!fillComplete()) {
      await setComposerText(findComposer() || composer, prompt);
      await sleep(250);
      composer = findComposer() || composer;
      if (!fillComplete()) {
        const got = squash(readComposerText(composer)).length;
        return { error: `PROMPT_FILL_INCOMPLETE:${got}/${want.length}` };
      }
    }

    let uploadedMediaIds = [];
    if (Array.isArray(params?.attachments) && params.attachments.length > 0) {
      throwIfCancelled(token);
      const attRes = await attachImagesToFlowComposer(composer, params.attachments, token);
      if (!attRes?.ok) {
        return {
          error: `FLOW_ATTACHMENT_UPLOAD_FAILED:${attRes?.attached || 0}/${attRes?.expected || params.attachments.length}:${attRes?.debug?.method || 'no_method'}:${attRes?.summary || ''}`,
        };
      }
      throwIfCancelled(token);
      uploadedMediaIds = attRes?.debug?.uploadedMediaIds || [];
      composer = findComposer();
      if (!composer) return { error: 'FLOW_COMPOSER_NOT_FOUND' };

      // Ensure prompt text survived attachment insertion without clearing inline chip nodes
      if (!readComposerText(composer)) {
        composer.focus();
        await sleep(60);
        document.execCommand('insertText', false, prompt);
        await sleep(200);
      }
      await sleep(400);
    }

    const startedAt = Date.now();
    const baselineUrls = Array.from(snapshotDomImages());
    let submitBtn = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      submitBtn = findSubmitButton(composer);
      if (submitBtn) break;
      await sleep(200);
    }
    if (!submitBtn) {
      return { error: 'FLOW_SUBMIT_BUTTON_DISABLED', composerText: readComposerText(composer) };
    }

    submitBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await sleep(60);
    const rect = submitBtn.getBoundingClientRect();
    window.__openclipoFlowLastTurnDebug = {
      startedAt,
      baselineCount: baselineUrls.length,
      uploadedMediaIds,
      clickedAria: submitBtn.getAttribute('aria-label'),
      clickedText: textOf(submitBtn),
      clickedRect: rect.toJSON(),
      composerBeforeClick: readComposerText(composer).slice(0, 80),
      trustedClickPending: true,
    };

    return {
      startedAt,
      baselineUrls,
      uploadedMediaIds,
      submitPoint: {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      },
    };
  }

  /**
   * Point of the first image chip still attached to the composer, for a trusted (debugger)
   * click from background.js. Synthetic .click() does not always remove a chip, which left
   * FLOW_STALE_ATTACHMENTS_NOT_CLEARED on every following turn.
   */
  function handleGetStaleChipPoint() {
    const chips = listIngredientChipButtons(findComposer());
    if (!chips.length) return { count: 0 };
    const btn = chips[0];
    btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = btn.getBoundingClientRect();
    const host = btn.closest('div') || btn.parentElement || btn;
    const img = host.parentElement?.querySelector('img') || host.querySelector('img');
    const ir = (img || btn).getBoundingClientRect();
    return {
      count: chips.length,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      hoverX: Math.round(ir.left + ir.width / 2),
      hoverY: Math.round(ir.top + ir.height / 2),
    };
  }

  function handleGetSubmitPoint() {
    const composer = findComposer();
    const submitBtn = findSubmitButton(composer);
    if (!submitBtn) {
      return { error: 'FLOW_SUBMIT_BUTTON_DISABLED' };
    }
    submitBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = submitBtn.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const hitEl = document.elementFromPoint(cx, cy);
    return {
      x: cx,
      y: cy,
      ariaLabel: submitBtn.getAttribute('aria-label'),
      hitMatchesButton: Boolean(hitEl && (hitEl === submitBtn || submitBtn.contains(hitEl))),
    };
  }

  function handleCheckComposerSubmitted(params) {
    const composer = findComposer();
    const txt = readComposerText(composer);
    if (params?.focus && composer) {
      composer.focus();
    }
    return {
      submitted: txt.length === 0,
      remainingText: txt.slice(0, 80),
    };
  }

  async function waitForFlowTurnResult(params) {
    const mode = String(params?.mode || 'image');
    const startedAt = Number(params?.startedAt || Date.now());
    const baselineDomImages = new Set(Array.isArray(params?.baselineUrls) ? params.baselineUrls : []);
    const uploadedIds = new Set(
      (Array.isArray(params?.uploadedMediaIds) ? params.uploadedMediaIds : []).map(canonicalMediaId),
    );
    const excludedIds = new Set([...Array.from(baselineDomImages).map(canonicalMediaId), ...uploadedIds]);
    const waitDeadline = Date.now() + (mode === 'image' ? 90_000 : 30_000);
    const collectedWorkflows = [];
    const collectedOperations = [];
    const collectedTexts = [];
    const turnWorkflowIds = new Set();
    const seenCaptureIndices = new Set();
    const ignoredRpcRe = /^(Zzl0ze|maseQ|UpteDb|ngNC2|WuwhI|nzlxg|SPrCad)$/i;

    const collectNewCaptures = () => {
      for (let i = 0; i < recentCaptures.length; i++) {
        const cap = recentCaptures[i];
        if (cap.ts < startedAt) continue;
        if (seenCaptureIndices.has(i)) continue;
        seenCaptureIndices.add(i);
        if (ignoredRpcRe.test(cap.rpcids || '')) continue;
        const ids = extractIdsFromCaptureText(cap.text);
        if (/^(ogiZ0b|eb1hJf|nprQif|MZZa6b)$/i.test(cap.rpcids || '')) {
          for (const wf of ids.workflows) {
            if (wf?.name) turnWorkflowIds.add(String(wf.name).split('/').pop());
            if (wf?.primaryMediaId) turnWorkflowIds.add(String(wf.primaryMediaId));
          }
          for (const op of ids.operations) {
            if (op?.operation?.name) turnWorkflowIds.add(String(op.operation.name));
          }
        } else if (/^as29s$/i.test(cap.rpcids || '') && turnWorkflowIds.size > 0) {
          const matchesThisTurn = Array.from(turnWorkflowIds).some((id) => id && cap.text.includes(id));
          if (!matchesThisTurn) continue;
        }
        collectedTexts.push(cap.text);
        for (const wf of ids.workflows) collectedWorkflows.push(wf);
        for (const op of ids.operations) collectedOperations.push(op);
      }
    };

    while (Date.now() < waitDeadline) {
      collectNewCaptures();

      if (mode === 'image') {
        const currentImgs = snapshotDomImages(excludedIds, true);
        const freshImgs = Array.from(currentImgs).filter((u) => !excludedIds.has(canonicalMediaId(u)));
        const freshNetImgs = collectedTexts.some((t) =>
          extractMediaHitsFromText(t).some(
            (h) => h.mediaType === 'image' && !excludedIds.has(canonicalMediaId(h.url)) && !excludedIds.has(h.mediaId),
          ),
        );
        if (freshImgs.length > 0 || freshNetImgs) {
          // Wait briefly so sibling `ogiZ0b` / `as29s` responses and DOM card mount settle together
          await sleep(1000);
          collectNewCaptures();
          const finalImgs = Array.from(snapshotDomImages(excludedIds, true)).filter(
            (u) => !excludedIds.has(canonicalMediaId(u)),
          );
          const chosenUrls = finalImgs.length ? finalImgs : freshImgs;
          window.__openclipoFlowLastGenerated = {
            ts: Date.now(),
            projectId: currentProjectId(),
            urls: chosenUrls,
            mediaIds: chosenUrls.map(canonicalMediaId),
            workflowIds: Array.from(turnWorkflowIds),
          };
          return {
            projectId: currentProjectId(),
            rawText: collectedTexts.join('\n'),
            imageUrls: chosenUrls,
            workflows: collectedWorkflows,
            operations: collectedOperations,
          };
        }
      } else if (
        collectedWorkflows.length > 0 ||
        collectedOperations.length > 0 ||
        collectedTexts.some((t) => /ogiZ0b|eb1hJf|YhhmEf|nprQif|MZZa6b|flow-content\.google\/video\//.test(t))
      ) {
        await sleep(600);
        collectNewCaptures();
        return {
          projectId: currentProjectId(),
          rawText: collectedTexts.join('\n'),
          imageUrls: [],
          workflows: collectedWorkflows,
          operations: collectedOperations,
        };
      }

      await sleep(350);
    }

    if (!collectedTexts.length && mode !== 'image') {
      return { error: 'FLOW_SUBMIT_NO_RESPONSE_CAPTURED' };
    }

    const freshDomImgs = Array.from(snapshotDomImages(excludedIds, true)).filter(
      (u) => !excludedIds.has(canonicalMediaId(u)),
    );
    const hasValidNet = collectedTexts.some((t) =>
      extractMediaHitsFromText(t).some(
        (h) => h.mediaType === 'image' && !excludedIds.has(canonicalMediaId(h.url)) && !excludedIds.has(h.mediaId),
      ),
    );
    if (mode === 'image' && freshDomImgs.length === 0 && !hasValidNet) {
      return {
        error: 'FLOW_NO_IMAGE_CAPTURED',
        captureCount: collectedTexts.length,
        rawText: collectedTexts.join('\n').slice(0, 4000),
      };
    }
    window.__openclipoFlowLastGenerated = {
      ts: Date.now(),
      projectId: currentProjectId(),
      urls: freshDomImgs,
      mediaIds: freshDomImgs.map(canonicalMediaId),
      workflowIds: Array.from(turnWorkflowIds),
    };
    return {
      projectId: currentProjectId(),
      rawText: collectedTexts.join('\n'),
      imageUrls: freshDomImgs,
      workflows: collectedWorkflows,
      operations: collectedOperations,
    };
  }

  async function handleRunFlowTurn(params) {
    const prep = await prepareFlowTurn(params);
    if (prep?.error) return prep;

    const composer = findComposer();
    const submitBtn = findSubmitButton(composer);
    if (!submitBtn) {
      return { error: 'FLOW_SUBMIT_BUTTON_DISABLED', composerText: readComposerText(composer) };
    }
    activateControl(submitBtn);
    await sleep(900);
    if (readComposerText(composer)) {
      composer.focus();
      composer.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }),
      );
    }

    return await waitForFlowTurnResult({
      mode: params?.mode || 'image',
      startedAt: prep.startedAt,
      baselineUrls: prep.baselineUrls,
    });
  }

  async function findExportImageElement(params) {
    const reqUrl = String(params?.imageUrl || '').trim();
    const reqId = String(params?.mediaId || '').trim();
    const reqCanon = reqUrl ? canonicalMediaId(reqUrl) : '';
    const deadline = Date.now() + (reqUrl || reqId ? 6_000 : 1_200);

    const matchCard = (imgs) => {
      if (reqUrl) {
        const hit = imgs.find((img) => {
          const s = img.currentSrc || img.src || '';
          return s === reqUrl || canonicalMediaId(s) === reqCanon;
        });
        if (hit) return hit;
      }
      if (reqId) {
        const hit = imgs.find((img) => {
          const s = img.currentSrc || img.src || '';
          if (s.includes(reqId)) return true;
          let cur = img;
          for (let i = 0; i < 6 && cur; i++) {
            const dmid =
              cur.getAttribute?.('data-media-id') ||
              cur.getAttribute?.('data-id') ||
              cur.getAttribute?.('data-workflow-id') ||
              cur.getAttribute?.('href') ||
              '';
            if (dmid.includes(reqId)) return true;
            cur = cur.parentElement;
          }
          return false;
        });
        if (hit) return hit;

        const lg = window.__openclipoFlowLastGenerated;
        if (
          lg &&
          lg.projectId === currentProjectId() &&
          (lg.mediaIds?.includes(reqId) || lg.workflowIds?.includes(reqId)) &&
          Array.isArray(lg.urls) &&
          lg.urls.length
        ) {
          const lgCanons = new Set(lg.urls.map(canonicalMediaId));
          const hitLg = imgs.find((img) => lgCanons.has(canonicalMediaId(img.currentSrc || img.src || '')));
          if (hitLg) return hitLg;
        }
      }
      return null;
    };

    let imgs = [];
    let chosen = null;
    while (Date.now() < deadline) {
      imgs = findWorkspaceCardImages(false);
      if (imgs.length) {
        if (!reqUrl && !reqId) {
          chosen = imgs.find((img) => /hình ảnh|user|generated/i.test(img.alt || '')) || imgs[0];
          break;
        }
        chosen = matchCard(imgs);
        if (chosen) break;
      }
      await sleep(350);
    }

    if (!imgs.length) return { error: 'FLOW_EXPORT_IMAGE_NOT_FOUND' };
    if (!chosen) {
      return {
        error: 'FLOW_EXPORT_TARGET_NOT_FOUND',
        debug: {
          reqId,
          reqUrl,
          visibleCount: imgs.length,
          visibleUrls: imgs.slice(0, 8).map((img) => (img.currentSrc || img.src || '').slice(0, 140)),
        },
      };
    }

    chosen.scrollIntoView({ block: 'center', inline: 'center' });
    const r = chosen.getBoundingClientRect();
    const src = chosen.currentSrc || chosen.src || '';
    const resolvedId = reqId || canonicalMediaId(src) || 'flow-image';
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    window.__openclipoFlowSuppressDownloadUntil = Date.now() + 85_000;
    return {
      ok: true,
      startedAt: Date.now(),
      mediaId: resolvedId,
      src,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      point: { x: cx, y: cy },
    };
  }

  function inspectExportControls(params) {
    const cardRect = params?.cardRect || { x: 0, y: 0, w: 0, h: 0 };
    const openedDetail = Boolean(params?.openedDetail);
    const targetQuality = String(params?.quality || '2K').trim().toUpperCase() || '2K';
    const qEsc = targetQuality.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const pad = 28;
    const insideCard = (r) => {
      if (!cardRect || cardRect.w <= 0 || cardRect.h <= 0) return false;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return (
        cx >= cardRect.x &&
        cx <= cardRect.x + cardRect.w &&
        cy >= cardRect.y &&
        cy <= cardRect.y + cardRect.h
      );
    };
    const nearCard = (r) => {
      if (!cardRect || cardRect.w <= 0 || cardRect.h <= 0) return false;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return (
        cx >= cardRect.x - pad &&
        cx <= cardRect.x + cardRect.w + pad &&
        cy >= Math.max(64, cardRect.y - pad) &&
        cy <= cardRect.y + cardRect.h + pad
      );
    };

    const all = Array.from(
      document.querySelectorAll(
        'button, a, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="radio"], [data-radix-collection-item]',
      ),
    ).filter((el) => isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');

    const described = all.map((el) => {
      const r = el.getBoundingClientRect();
      const role = el.getAttribute('role') || '';
      const txt = textOf(el);
      const aria = el.getAttribute('aria-label') || '';
      const title = el.getAttribute('title') || '';
      const inMenu = Boolean(el.closest('[role="menu"], [role="listbox"], [data-radix-menu-content], [data-radix-popper-content-wrapper], .cdk-overlay-pane, [role="dialog"]'));
      return {
        el,
        role,
        txt,
        aria,
        label: `${txt} ${aria} ${title}`.replace(/\s+/g, ' ').trim(),
        inMenu,
        inside: insideCard(r),
        near: nearCard(r),
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });

    const isQualityCandidate = (c) => {
      if (!new RegExp(`\\b${qEsc}\\b`, 'i').test(c.label)) {
        if (targetQuality === '2K' && !/2752|upscal|nâng cấp/i.test(c.label)) return false;
        if (targetQuality !== '2K') return false;
      }
      if (/^close\b|đóng/i.test(c.label)) return false;
      return (
        c.inMenu ||
        c.role === 'menuitem' ||
        c.role === 'menuitemradio' ||
        c.role === 'option' ||
        new RegExp(`^(?:\\S+\\s+)?(?:tải\\s*xuống\\s*|download\\s*|upscale\\s*|nâng\\s*cấp\\s*)?${qEsc}(?:\\s|$|\\()`, 'i').test(c.txt || c.aria)
      );
    };

    // Prefer an item that names the quality explicitly ("2K Đã tăng độ phân giải"); only then fall
    // back to upscale wording. Never the plain "Nâng cấp"/"Upgrade" upsell button next to 4K.
    const explicitQuality = new RegExp(`\\b${qEsc}\\b`, 'i');
    const isUpsell = (c) => /^(nâng cấp|upgrade)$/i.test((c.txt || c.aria || '').trim());
    const qualityHit =
      described.find((c) => explicitQuality.test(c.label) && isQualityCandidate(c)) ||
      described.find((c) => !isUpsell(c) && isQualityCandidate(c));

    const downloadHits = described.filter((c) => {
      if (/tải.*lên|upload|drive_folder_upload/i.test(c.label)) return false;
      return /tải\s*xuống|\bdownload\b|file_download|save_alt|xuất\s*ảnh/i.test(c.label);
    });
    const scopedDownload =
      downloadHits.find((c) => c.inMenu) ||
      downloadHits.find((c) => c.inside) ||
      downloadHits.find((c) => c.near) ||
      (openedDetail ? downloadHits[0] : null);

    const cardMore = described.find((c) => {
      if (!/more_vert|tuỳ chọn khác|tùy chọn khác|more options/i.test(c.label)) return false;
      if (/cho dự án|project/i.test(c.label)) return false;
      if (c.rect.y < 64) return false;
      return c.inside || c.near || (openedDetail && c.rect.y >= 64);
    });

    const snapshotItem = (c) => ({
      role: c.role || null,
      txt: c.txt.slice(0, 80),
      aria: c.aria.slice(0, 80),
      inMenu: c.inMenu,
      near: c.near,
      rect: c.rect,
    });

    window.__openclipoFlowLastExportDebug = {
      ts: Date.now(),
      url: location.href,
      openedDetail,
      targetQuality,
      cardRect,
      menuControls: described.filter((c) => c.inMenu).slice(0, 25).map(snapshotItem),
      nearbyControls: described.filter((c) => c.near).slice(0, 20).map(snapshotItem),
      topOrActionControls: described
        .filter((c) => c.rect.y <= 140 || /tải|download|2k|4k|1k|upscal|more_vert/i.test(c.label))
        .slice(0, 25)
        .map(snapshotItem),
    };

    if (qualityHit) {
      return { step: 'click_quality', x: qualityHit.x, y: qualityHit.y, label: qualityHit.label };
    }
    if (scopedDownload) {
      return { step: 'click_download', x: scopedDownload.x, y: scopedDownload.y, label: scopedDownload.label };
    }
    if (cardMore) {
      return { step: 'click_more', x: cardMore.x, y: cardMore.y, label: cardMore.label };
    }
    if (!openedDetail && cardRect && cardRect.w > 0) {
      return {
        step: 'click_card',
        x: Math.round(cardRect.x + cardRect.w / 2),
        y: Math.round(cardRect.y + cardRect.h / 2),
        label: 'open_image_card',
      };
    }
    return { step: 'none', debug: window.__openclipoFlowLastExportDebug };
  }

  async function waitExportResult(params) {
    const startedAt = Number(params?.startedAt || Date.now());
    const quality = String(params?.quality || '2K').toUpperCase();
    const mediaId = String(params?.mediaId || 'flow-image');
    const deadline = Date.now() + 75_000;
    let firstBlobSeenAt = 0;

    try {
      while (Date.now() < deadline) {
        for (let i = recentCaptures.length - 1; i >= 0; i--) {
          const cap = recentCaptures[i];
          if (cap.ts < startedAt) continue;
          if (cap.rpcids.includes('SPrCad') || cap.text.includes('"SPrCad"')) {
            const wrb = parseWrbFrResult(cap.text, 'SPrCad');
            if (wrb && (wrb.ok === false || (wrb.errorSlot != null && !wrb.data))) {
              // Upscale RPC answered with an error: report it now instead of waiting out 75s.
              return {
                error: 'FLOW_EXPORT_UPSCALE_FAILED',
                debug: { errorSlot: wrb.errorSlot ?? null, rawHead: String(cap.text || '').slice(0, 400) },
              };
            }
            const b64Payload = wrb?.data?.[1];
            if (typeof b64Payload === 'string' && b64Payload.length >= 500) {
              await sleep(200);
              return {
                projectId: currentProjectId(),
                mediaId,
                quality,
                rawText: cap.text,
                mimeType: 'image/jpeg',
              };
            }
          }
        }

        const blobHit = [...recentBlobImages]
          .reverse()
          .find((b) => b.ts >= startedAt && b.size >= 50_000 && b.ready && typeof b.dataUrl === 'string');
        if (blobHit) {
          if (!firstBlobSeenAt) firstBlobSeenAt = Date.now();
          if (Date.now() - firstBlobSeenAt >= 1200) {
            return {
              projectId: currentProjectId(),
              mediaId,
              quality,
              encodedImage: blobHit.dataUrl,
              mimeType: blobHit.mimeType || 'image/jpeg',
            };
          }
        }

        await sleep(300);
      }

      const captureRpcids = recentCaptures.filter((c) => c.ts >= startedAt).map((c) => c.rpcids);
      return {
        error: 'FLOW_EXPORT_NO_CAPTURE',
        debug: {
          ...(window.__openclipoFlowLastExportDebug || {}),
          captureRpcids,
          blobsSeen: recentBlobImages.filter((b) => b.ts >= startedAt).map((b) => ({ size: b.size, ready: b.ready })),
        },
        captureRpcids,
      };
    } finally {
      window.__openclipoFlowSuppressDownloadUntil = 0;
    }
  }

  async function postBatchExecute(rpcid, freqStr) {
    const wiz = globalThis.WIZ_global_data || {};
    const at = wiz.SNlM0e;
    const sid = wiz.FdrFJe;
    const bl = wiz.cfb2h;
    if (!at) return { error: 'NO_AT_TOKEN' };

    const reqid = Math.floor(Math.random() * 900000) + 100000;
    const sourcePath = location.pathname || '/';
    const hl = (document.documentElement.lang || navigator.language || 'en').split('-')[0];
    const url =
      `/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${encodeURIComponent(rpcid)}` +
      `&source-path=${encodeURIComponent(sourcePath)}` +
      `&bl=${encodeURIComponent(bl || '')}&f.sid=${encodeURIComponent(sid || '')}` +
      `&hl=${encodeURIComponent(hl)}&_reqid=${reqid}&rt=c`;

    const resp = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'x-same-domain': '1',
      },
      body: new URLSearchParams({ 'f.req': freqStr, at }),
    });
    const text = await resp.text();
    return { status: resp.status, text };
  }

  function parseWrbFrResult(rawText, rpcid) {
    const findNode = (node) => {
      if (!Array.isArray(node)) return null;
      if (node[0] === 'wrb.fr' && node[1] === rpcid) {
        const inner = node[2];
        const errSlot = node[5];
        if (typeof inner === 'string') {
          try {
            return { ok: true, data: JSON.parse(inner), errorSlot: errSlot ?? null };
          } catch {
            return { ok: false, errorSlot: errSlot ?? null };
          }
        }
        return { ok: false, errorSlot: errSlot ?? null };
      }
      for (const child of node) {
        const hit = findNode(child);
        if (hit) return hit;
      }
      return null;
    };

    for (const line of String(rawText || '').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('[')) continue;
      try {
        const parsed = JSON.parse(trimmed);
        const hit = findNode(parsed);
        if (hit) return hit;
      } catch {}
    }
    return null;
  }

  function formatOpenClipoTitle() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `OpenClipo ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  async function checkProjectExists(params) {
    const projectId = String(params?.projectId || '').trim();
    if (!projectId) return { exists: false, reason: 'EMPTY_PROJECT_ID' };
    if (currentProjectId() === projectId && findComposer()) {
      return { exists: true, current: true };
    }
    const domLink = Array.from(document.querySelectorAll('a[href*="/project/"]')).find((a) =>
      String(a.getAttribute('href') || '').includes(`/project/${projectId}`),
    );
    if (domLink) {
      return { exists: true, inDom: true };
    }

    const freq = JSON.stringify([[['Zzl0ze', JSON.stringify([`projects/${projectId}`, null, null, null, [1]]), null, 'generic']]]);
    const res = await postBatchExecute('Zzl0ze', freq);
    if (res.error) return { exists: null, reason: res.error };
    if (res.status >= 400) return { exists: false, httpStatus: res.status };
    const wrb = parseWrbFrResult(res.text, 'Zzl0ze');
    if (!wrb || !wrb.ok || wrb.errorSlot) {
      return { exists: false, errorSlot: wrb?.errorSlot ?? null };
    }
    return { exists: true };
  }

  async function createFlowProject(params) {
    const title = String(params?.title || '').trim() || formatOpenClipoTitle();
    const cleanTitle = title.replace(/\s+/g, ' ').slice(0, 160) || formatOpenClipoTitle();
    const freq = JSON.stringify([
      [['jHPbke', JSON.stringify(['projects/*', [null, [cleanTitle]], [null, 22]]), null, 'generic']],
    ]);
    const res = await postBatchExecute('jHPbke', freq);
    if (res.error) return { ok: false, error: res.error };
    if (res.status >= 400) return { ok: false, error: `HTTP_${res.status}` };
    const wrb = parseWrbFrResult(res.text, 'jHPbke');
    const payload = wrb?.ok ? wrb.data : null;
    const pid = Array.isArray(payload) && typeof payload[0] === 'string' ? payload[0].trim() : '';
    if (!pid) {
      return {
        ok: false,
        error: 'FLOW_CREATE_PROJECT_NO_ID',
        preview: String(res.text || '').slice(0, 400),
      };
    }
    const returnedTitle =
      Array.isArray(payload?.[1]) && typeof payload[1][0] === 'string' ? payload[1][0] : cleanTitle;
    return { ok: true, projectId: pid, title: returnedTitle, via: 'jHPbke' };
  }

  function clickNewProjectButton() {
    const btn = Array.from(document.querySelectorAll('button, a, [role="button"]')).find((el) => {
      if (!isVisible(el) || el.disabled) return false;
      const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''}`.trim();
      return /dự án mới|new project|tạo dự án/i.test(label);
    });
    if (!btn) return { clicked: false };
    btn.click();
    return { clicked: true, label: textOf(btn) || btn.getAttribute('aria-label') || '' };
  }

  async function waitProjectReady(params) {
    const expectedId = String(params?.expectedProjectId || '').trim();
    const timeoutMs = Number(params?.timeoutMs || 10000);
    const started = Date.now();
    const deadline = started + timeoutMs;

    while (Date.now() < deadline) {
      const curId = currentProjectId();
      const bodySample = String(document.body?.innerText || '').slice(0, 1200);
      if (/project not found|không tìm thấy dự án|doesn['’]t exist|không tồn tại/i.test(bodySample)) {
        return { ready: false, notFound: true, projectId: curId || null, url: location.href };
      }
      if (Date.now() - started > 2500 && !curId) {
        return { ready: false, redirectedHome: true, projectId: null, url: location.href };
      }
      const composer = findComposer();
      if (curId && (!expectedId || curId === expectedId) && composer) {
        return { ready: true, projectId: curId, url: location.href };
      }
      await sleep(250);
    }
    return {
      ready: Boolean(currentProjectId() && findComposer()),
      projectId: currentProjectId() || null,
      url: location.href,
    };
  }

  async function handleBatchRpc(params) {
    const rpcid = params?.rpcid;
    const freqStr = params?.freq;
    const match = params?.match || null;
    if (!rpcid || !freqStr) return { error: 'INVALID_BATCH_RPC' };

    const res = await postBatchExecute(rpcid, freqStr);
    if (res.error) return res;
    const text = res.text || '';
    if (match) {
      const found = text.indexOf(match);
      return {
        status: res.status,
        matched: found !== -1,
        text: found === -1 ? '' : text.slice(found, found + 1000),
      };
    }
    return { status: res.status, text: text.slice(0, MAX_RPC_TEXT) };
  }

  function handleProbeUi() {
    const composer = findComposer();
    const controls = Array.from(
      document.querySelectorAll(
        'button, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="combobox"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="radio"], select, input[type="checkbox"]',
      ),
    )
      .filter(isVisible)
      .slice(0, 80)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || null,
          text: textOf(el).slice(0, 80),
          ariaLabel: el.getAttribute('aria-label') || null,
          ariaPressed: el.getAttribute('aria-pressed'),
          ariaChecked: el.getAttribute('aria-checked'),
          ariaSelected: el.getAttribute('aria-selected'),
          ariaExpanded: el.getAttribute('aria-expanded'),
          ariaHaspopup: el.getAttribute('aria-haspopup'),
          dataState: el.getAttribute('data-state'),
          selected: isControlSelected(el),
          disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        };
      });

    const visibleImages = Array.from(document.querySelectorAll('img'))
      .filter(isVisible)
      .slice(0, 15)
      .map((img) => ({
        src: (img.currentSrc || img.src || '').slice(0, 160),
        alt: (img.alt || '').slice(0, 60),
        w: Math.round(img.getBoundingClientRect().width),
        h: Math.round(img.getBoundingClientRect().height),
      }));

    const readStorageSafe = (store) => {
      const out = {};
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k) continue;
          if (/token|auth|secret|credential|session_?id|api_?key/i.test(k)) {
            out[k] = '<redacted>';
          } else {
            out[k] = String(store.getItem(k) || '').slice(0, 200);
          }
        }
      } catch {}
      return out;
    };

    const cookieNames = (() => {
      try {
        return document.cookie
          .split(';')
          .map((c) => c.trim().split('=')[0])
          .filter(Boolean);
      } catch {
        return [];
      }
    })();

    return {
      url: location.href,
      projectId: currentProjectId(),
      composer: composer
        ? {
            tag: composer.tagName.toLowerCase(),
            role: composer.getAttribute('role') || null,
            placeholder: composer.getAttribute('placeholder') || null,
            ariaLabel: composer.getAttribute('aria-label') || null,
            text: readComposerText(composer).slice(0, 120),
          }
        : null,
      composerChips: (() => {
        const box = composer ? findComposerBox(composer) : null;
        if (!box) return { boxFound: false };
        const br = box.getBoundingClientRect();
        return {
          boxFound: true,
          boxRect: { x: Math.round(br.x), y: Math.round(br.y), w: Math.round(br.width), h: Math.round(br.height) },
          ingredientButtons: listIngredientChipButtons(composer).length,
          images: Array.from(box.querySelectorAll('img'))
            .filter(isVisible)
            .map((img) => {
              const r = img.getBoundingClientRect();
              return { w: Math.round(r.width), h: Math.round(r.height), alt: (img.alt || '').slice(0, 60), src: (img.currentSrc || img.src || '').slice(0, 80) };
            }),
        };
      })(),
      storage: {
        localStorage: readStorageSafe(window.localStorage),
        sessionStorage: readStorageSafe(window.sessionStorage),
        cookieNames,
      },
      lastTurnDebug: window.__openclipoFlowLastTurnDebug || null,
      lastAttachDebug: window.__openclipoFlowLastAttachDebug || null,
      lastReqRefs: window.__openclipoFlowLastReqRefs || null,
      lastExportDebug: window.__openclipoFlowLastExportDebug || null,
      blobCaptureCount: recentBlobImages.length,
      recentCaptures: recentCaptures.slice(-12).map((c) => ({
        ts: c.ts,
        rpcids: c.rpcids,
        href: c.href.slice(0, 140),
        status: c.status,
        len: c.text.length,
        preview: c.text.slice(0, 220),
      })),
      visibleImages,
      controls,
    };
  }

  function checkAccountStatus() {
    const wiz = globalThis.WIZ_global_data || {};
    const atPresent = Boolean(wiz.SNlM0e);
    const composer = findComposer();
    const composerReady = Boolean(composer);
    const submitBtn = composer ? findSubmitButton(composer) : null;

    const acctEl = Array.from(
      document.querySelectorAll(
        'a[aria-label*="Tài khoản Google" i], button[aria-label*="Tài khoản Google" i], a[aria-label*="Google Account" i], button[aria-label*="Google Account" i]',
      ),
    ).find(isVisible);
    const accountLabel = acctEl
      ? String(acctEl.getAttribute('aria-label') || textOf(acctEl) || '')
          .replace(/\s+/g, ' ')
          .trim()
      : null;
    const emailMatch = accountLabel?.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const email = emailMatch ? emailMatch[0] : null;
    let tier = null;
    if (accountLabel) {
      const tierMatch = accountLabel.match(/(?:Gói thành viên[^,\n]*|Google\s+(?:AI\s+(?:Pro|Ultra|Plus)|One)[^,\n]*)/i);
      if (tierMatch) tier = tierMatch[0].trim();
    }

    const signInBtn = Array.from(document.querySelectorAll('a, button, [role="button"]')).find((el) => {
      if (!isVisible(el)) return false;
      const t = textOf(el);
      const a = el.getAttribute('aria-label') || '';
      return /^(?:sign\s*in|đăng\s*nhập)$/i.test(t) || /^(?:sign\s*in|đăng\s*nhập)$/i.test(a);
    });
    const isAuthUrl = /accounts\.google\.com|\/signin\b|\/ServiceLogin/i.test(location.href);
    const signedIn = isAuthUrl
      ? false
      : Boolean(email || acctEl || atPresent)
        ? true
        : signInBtn
          ? false
          : null;

    const captchaVisible = Array.from(document.querySelectorAll('iframe[src*="recaptcha"]')).some((f) => {
      if (!isVisible(f)) return false;
      const r = f.getBoundingClientRect();
      return /bframe|challenge/i.test(f.src || '') && r.width > 120 && r.height > 120;
    });

    const creditsHit = Array.from(
      document.querySelectorAll('span, div, button, a, [role="button"]'),
    )
      .filter((el) => isVisible(el) && el.children.length <= 2)
      .map((el) => textOf(el))
      .find((t) => /^\d[\d,.]*\s*(?:credits?|tín\s*dụng|điểm\s*tín\s*dụng)$/i.test(t));
    const credits = creditsHit
      ? Number(creditsHit.replace(/[^\d]/g, '')) || null
      : null;

    const alertTexts = Array.from(
      document.querySelectorAll(
        '[role="alert"], [role="dialog"], [role="status"], [aria-live], [data-sonner-toast], .cdk-overlay-pane',
      ),
    )
      .filter(isVisible)
      .map((el) => textOf(el))
      .filter((t) => t.length >= 4)
      .slice(0, 12);
    if (!composerReady) {
      for (const h of Array.from(document.querySelectorAll('h1, h2')).filter(isVisible).slice(0, 6)) {
        const t = textOf(h);
        if (t) alertTexts.push(t);
      }
      const bodySample = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
      if (bodySample) alertTexts.push(bodySample);
    }

    const LOCK_RE =
      /account\s+(?:has\s+been\s+)?(?:locked|suspended|disabled|banned|terminated)|your\s+account\s+(?:is|was)\s+(?:disabled|suspended|locked)|tài\s*khoản.*(?:bị\s*khóa|bị\s*khoá|tạm\s*ngưng|tạm\s*khóa|vô\s*hiệu\s*hóa|đình\s*chỉ)|violat(?:ed|ing)\s+(?:our\s+)?(?:terms|policies)|vi\s*phạm\s*(?:chính\s*sách|điều\s*khoản)|ACCOUNT_SUSPENDED|ACCOUNT_DISABLED|USER_DISABLED/i;
    const RESTRICT_RE =
      /not\s+available\s+in\s+your\s+(?:country|region)|chưa\s+khả\s+dụng\s+tại\s+(?:quốc\s+gia|khu\s+vực)|doesn['’]?t\s+have\s+access|don['’]?t\s+have\s+access|không\s+có\s+quyền\s+truy\s+cập|unable\s+to\s+access\s+this\s+service|admin\s+has\s+disabled|REGION_NOT_SUPPORTED|NOT_ELIGIBLE|PERMISSION_DENIED/i;
    const UNUSUAL_RE =
      /PUBLIC_ERROR_UNUSUAL_ACTIVITY|unusual\s+activity|hoạt\s*động\s+bất\s+thường|too\s+many\s+requests|quá\s+nhiều\s+yêu\s+cầu|extension_hijack_detected/i;
    const QUOTA_RE =
      /PUBLIC_ERROR_USER_QUOTA_REACHED|PUBLIC_ERROR_PER_MODEL_DAILY_QUOTA_REACHED|out\s+of\s+credits|no\s+credits\s+(?:left|remaining)|hết\s+(?:tín\s+dụng|credit|lượt)|daily\s+(?:limit|quota)\s+reached|đạt\s+giới\s+hạn\s+hằng\s+ngày|RESOURCE_EXHAUSTED/i;
    const UNAUTH_RE =
      /sign\s*in\s+to\s+continue|please\s+sign\s*in|đăng\s*nhập\s+để\s+tiếp\s+tục|session\s+expired|phiên\s+(?:đăng\s+nhập\s+)?đã\s+hết\s+hạn|UNAUTHENTICATED/i;

    const signals = [];
    const matchedStatuses = new Set();
    const classifyText = (srcLabel, txt) => {
      if (!txt) return;
      if (LOCK_RE.test(txt)) {
        matchedStatuses.add('locked');
        signals.push(`${srcLabel}: ${txt.slice(0, 180)}`);
      } else if (RESTRICT_RE.test(txt)) {
        matchedStatuses.add('restricted');
        signals.push(`${srcLabel}: ${txt.slice(0, 180)}`);
      } else if (UNUSUAL_RE.test(txt)) {
        matchedStatuses.add('unusual_activity');
        signals.push(`${srcLabel}: ${txt.slice(0, 180)}`);
      } else if (QUOTA_RE.test(txt)) {
        matchedStatuses.add('quota_exceeded');
        signals.push(`${srcLabel}: ${txt.slice(0, 180)}`);
      } else if (UNAUTH_RE.test(txt)) {
        matchedStatuses.add('unauthenticated');
        signals.push(`${srcLabel}: ${txt.slice(0, 180)}`);
      }
    };

    for (const t of alertTexts) {
      classifyText('dom', t);
    }

    const cutoff = Date.now() - 15 * 60 * 1000;
    for (let i = recentCaptures.length - 1; i >= 0; i--) {
      const cap = recentCaptures[i];
      if (cap.ts < cutoff) break;
      const isActionRpc = /^(?:ogiZ0b|eb1hJf|YhhmEf|nprQif|MZZa6b|maseQ|SPrCad)$/.test(cap.rpcids || '');
      const hasErr =
        cap.status >= 400 ||
        LOCK_RE.test(cap.text) ||
        RESTRICT_RE.test(cap.text) ||
        UNUSUAL_RE.test(cap.text) ||
        QUOTA_RE.test(cap.text) ||
        UNAUTH_RE.test(cap.text);
      if (!hasErr) {
        // Newer healthy RPC clears stale transient network errors
        if (isActionRpc && cap.status >= 200 && cap.status < 300) break;
        continue;
      }
      if (cap.status === 401) {
        matchedStatuses.add('unauthenticated');
        signals.push(`http_401(${cap.rpcids || 'fetch'})`);
      } else if (cap.status === 429) {
        matchedStatuses.add('unusual_activity');
        signals.push(`http_429(${cap.rpcids || 'fetch'})`);
      } else {
        classifyText(`rpc(${cap.rpcids || cap.status})`, cap.text);
        if (cap.status === 403 && !matchedStatuses.has('locked') && !matchedStatuses.has('restricted')) {
          matchedStatuses.add('restricted');
          signals.push(`http_403(${cap.rpcids || 'fetch'})`);
        }
      }
    }

    if (signedIn === false) matchedStatuses.add('unauthenticated');
    if (captchaVisible) {
      matchedStatuses.add('captcha_required');
      signals.push('dom: reCAPTCHA interactive challenge visible');
    }

    let status = 'active';
    let locked = false;
    let reason = null;
    if (matchedStatuses.has('locked')) {
      status = 'locked';
      locked = true;
      reason = 'Google account appears locked, suspended, or disabled';
    } else if (matchedStatuses.has('restricted')) {
      status = 'restricted';
      locked = true;
      reason = 'Google Flow access is restricted on this account or region';
    } else if (matchedStatuses.has('unauthenticated')) {
      status = 'unauthenticated';
      reason = 'Google account is signed out or session expired';
    } else if (matchedStatuses.has('captcha_required')) {
      status = 'captcha_required';
      reason = 'Interactive reCAPTCHA verification challenge is open on the Flow tab';
    } else if (matchedStatuses.has('unusual_activity')) {
      status = 'unusual_activity';
      reason = 'Google flagged unusual activity / rate limit (429)';
    } else if (matchedStatuses.has('quota_exceeded')) {
      status = 'quota_exceeded';
      reason = 'Flow credits exhausted or daily quota reached';
    } else if (!atPresent && !composerReady) {
      status = 'degraded';
      reason = 'Flow workspace or session token (SNlM0e) is not ready on current page';
    }

    return {
      tabPresent: true,
      url: location.href,
      projectId: currentProjectId() || null,
      status,
      locked,
      usable: status === 'active',
      signedIn,
      atPresent,
      composerReady,
      submitEnabled: Boolean(submitBtn),
      captchaRequired: captchaVisible,
      email,
      accountLabel,
      tier,
      credits,
      reason,
      signals: signals.slice(0, 8),
    };
  }

  function handleProbeWiz() {
    const wiz = globalThis.WIZ_global_data || {};
    return {
      atPresent: Boolean(wiz.SNlM0e),
      sidPresent: Boolean(wiz.FdrFJe),
      bl: wiz.cfb2h || null,
      projectId: currentProjectId(),
      url: location.href,
      composerReady: Boolean(findComposer()),
    };
  }

  // ---- Idle browsing helpers (background.js drives trusted input; these only read/restore) ----
  function findGridScroller() {
    const img = findWorkspaceCardImages(false)[0];
    for (let e = img?.parentElement; e && e !== document.body; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY;
      if (/(auto|scroll|overlay)/.test(oy) && e.scrollHeight > e.clientHeight + 20) return e;
    }
    return document.scrollingElement || document.documentElement;
  }

  function isDialogOpen() {
    return Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).some((d) => {
      if (!isVisible(d)) return false;
      const r = d.getBoundingClientRect();
      return r.width > 300 && r.height > 200;
    });
  }

  function handleIdleProbe() {
    const vw = window.innerWidth || 1400;
    const vh = window.innerHeight || 900;
    const comp = findComposer();
    const box = comp ? findComposerBox(comp) : null;
    const boxRect = box ? box.getBoundingClientRect() : null;
    const overlapsBox = (r) =>
      boxRect && r.left < boxRect.right && r.right > boxRect.left && r.top < boxRect.bottom && r.bottom > boxRect.top;
    const images = [];
    for (const img of findWorkspaceCardImages(true)) {
      const r = img.getBoundingClientRect();
      if (r.top < 80 || r.bottom > vh - 10 || r.left < 0 || r.right > vw - 4) continue;
      if ((box && box.contains(img)) || overlapsBox(r)) continue;
      // Click well inside the picture, away from the hover buttons in the tile corners.
      const x = r.left + r.width * (0.35 + Math.random() * 0.3);
      const y = r.top + r.height * (0.35 + Math.random() * 0.3);
      const topEl = document.elementFromPoint(x, y);
      const tile = img.closest('flow-grid-tile-container, [role="group"]') || img.parentElement;
      if (!topEl || !tile || !tile.contains(topEl)) continue;
      if (topEl.closest('button, [role="button"], a, input, [role="checkbox"]')) continue;
      images.push({ x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height) });
    }
    const scroller = findGridScroller();
    let scrollPoint = null;
    const anchor = images[0] || null;
    if (anchor) scrollPoint = { x: anchor.x, y: anchor.y };
    else {
      const x = Math.round(vw * 0.5);
      const y = Math.round(vh * 0.35);
      const el = document.elementFromPoint(x, y);
      if (el && !(box && box.contains(el))) scrollPoint = { x, y };
    }
    // Someone else is working in this tab (another tool preparing a turn, a generation running,
    // or the user typing): idle browsing must step aside and touch nothing.
    // Same reader the submit check uses; also drop a Slate placeholder if it is in the DOM text.
    let composerText = comp ? readComposerText(comp) : '';
    if (comp && composerText) {
      for (const ph of comp.querySelectorAll('[data-slate-placeholder], [contenteditable="false"]')) {
        const t = textOf(ph);
        if (t) composerText = composerText.replace(t, '').trim();
      }
    }
    const chips = comp ? listIngredientChipButtons(comp).length : 0;
    const progress = Array.from(
      document.querySelectorAll('[role="progressbar"], mat-progress-spinner, mat-spinner, mat-progress-bar'),
    ).some((el) => isVisible(el));
    const focusedInComposer = Boolean(box && document.activeElement && box.contains(document.activeElement) && composerText);
    const busy = Boolean(composerText || chips || progress || focusedInComposer);
    return {
      url: location.href,
      composerReady: Boolean(comp),
      busy,
      busyReason: busy ? [composerText && 'composer_text', chips && 'chips', progress && 'progress'].filter(Boolean).join(',') : '',
      dialogOpen: isDialogOpen(),
      viewport: { w: vw, h: vh },
      images: images.slice(0, 24),
      scrollPoint,
      scrollTop: Math.round(scroller?.scrollTop || 0),
      scrollMax: Math.round(Math.max(0, (scroller?.scrollHeight || 0) - (scroller?.clientHeight || 0))),
    };
  }

  /** The image viewer's own close / back button (used when Escape did not close it). */
  function handleIdleClosePoint() {
    const vw = window.innerWidth || 1400;
    const comp = findComposer();
    const box = comp ? findComposerBox(comp) : null;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).filter(isVisible);
    const CLOSE_RE = /^(close|đóng|arrow_back|quay lại|thoát|back|exit|close đóng|arrow_back quay lại)$|\b(close|đóng|thoát|quay lại|arrow_back)\b/i;
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], a')).filter((el) => {
      if (!isVisible(el) || el.disabled) return false;
      if (box && box.contains(el)) return false;
      const label = `${textOf(el)} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.trim();
      if (!CLOSE_RE.test(label)) return false;
      const r = el.getBoundingClientRect();
      if (r.width > 160 || r.height > 90) return false;
      // Inside the viewer dialog, or in the viewer's top bar.
      return dialogs.some((d) => d.contains(el)) || r.top < 140;
    });
    if (!candidates.length) return { found: false };
    // Prefer one inside a dialog, then the top-left back arrow / top-right close icon.
    candidates.sort((a, b) => {
      const da = dialogs.some((d) => d.contains(a)) ? 0 : 1;
      const db = dialogs.some((d) => d.contains(b)) ? 0 : 1;
      if (da !== db) return da - db;
      return a.getBoundingClientRect().top - b.getBoundingClientRect().top;
    });
    const el = candidates[0];
    const r = el.getBoundingClientRect();
    return {
      found: true,
      x: Math.round(Math.min(vw - 2, r.left + r.width / 2)),
      y: Math.round(r.top + r.height / 2),
      label: `${textOf(el)}|${el.getAttribute('aria-label') || ''}`.slice(0, 40),
    };
  }

  function handleIdleSaveScroll() {
    const scroller = findGridScroller();
    window.__openclipoIdleScrollTop = scroller?.scrollTop || 0;
    return { ok: true, scrollTop: window.__openclipoIdleScrollTop };
  }

  async function handleIdleRestoreScroll() {
    const scroller = findGridScroller();
    const top = Number(window.__openclipoIdleScrollTop || 0);
    if (scroller) scroller.scrollTo({ top, behavior: 'smooth' });
    await sleep(900);
    return { ok: true, scrollTop: Math.round(scroller?.scrollTop || 0), target: top };
  }

  window.addEventListener(
    'FLOW_PAGE_CMD',
    async (e) => {
      const { requestId, action, params } = e.detail || {};
      let result;
      try {
        if (action === 'probe_wiz') {
          result = handleProbeWiz();
        } else if (action === 'check_account_status') {
          result = checkAccountStatus();
        } else if (action === 'probe_ui') {
          result = handleProbeUi();
        } else if (action === 'batch_rpc') {
          result = await handleBatchRpc(params);
        } else if (action === 'check_project_exists') {
          result = await checkProjectExists(params);
        } else if (action === 'create_flow_project') {
          result = await createFlowProject(params);
        } else if (action === 'click_new_project_button') {
          result = clickNewProjectButton();
        } else if (action === 'wait_project_ready') {
          result = await waitProjectReady(params);
        } else if (action === 'prepare_flow_turn') {
          result = await prepareFlowTurn(params);
        } else if (action === 'get_stale_chip_point') {
          result = handleGetStaleChipPoint();
        } else if (action === 'get_submit_point') {
          result = handleGetSubmitPoint();
        } else if (action === 'check_composer_submitted') {
          result = handleCheckComposerSubmitted(params);
        } else if (action === 'wait_flow_turn_result') {
          result = await waitForFlowTurnResult(params);
        } else if (action === 'run_flow_turn') {
          result = await handleRunFlowTurn(params);
        } else if (action === 'find_export_target') {
          result = await findExportImageElement(params);
        } else if (action === 'inspect_export_controls') {
          result = inspectExportControls(params);
        } else if (action === 'wait_export_result') {
          result = await waitExportResult(params);
        } else if (action === 'idle_probe') {
          result = handleIdleProbe();
        } else if (action === 'idle_close_point') {
          result = handleIdleClosePoint();
        } else if (action === 'idle_save_scroll') {
          result = handleIdleSaveScroll();
        } else if (action === 'idle_restore_scroll') {
          result = await handleIdleRestoreScroll();
        } else {
          result = { error: `UNKNOWN_ACTION:${action}` };
        }
      } catch (err) {
        result = { error: err?.message || 'FLOW_PAGE_RUNNER_ERROR' };
      }

      window.dispatchEvent(
        new CustomEvent('FLOW_PAGE_RES', {
          detail: { requestId, result },
        }),
      );
    },
    { signal: _abortCtrl.signal },
  );
})();
