/**
 * OpenClipo — Unified Chrome MV3 Service Worker.
 *
 * Registers modular sub-extensions (`subs/*`) and routes lifecycle events,
 * alarms, content-script messages, and popup/side-panel actions.
 */
import {
  getOverviewPayload,
  getSubExtension,
  initAllSubExtensions,
  listSubExtensions,
  registerSubExtension,
} from './core/registry.js';
import { geminiSub } from './subs/gemini/background.js';
import { flowSub } from './subs/flow/background.js';

registerSubExtension(geminiSub);
registerSubExtension(flowSub);

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await initAllSubExtensions();
    for (const sub of listSubExtensions()) {
      if (typeof sub.onInstalled === 'function') await sub.onInstalled();
    }
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void initAllSubExtensions();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  void (async () => {
    for (const sub of listSubExtensions()) {
      if (typeof sub.onAlarm === 'function') await sub.onAlarm(alarm.name);
    }
  })();
});

void initAllSubExtensions();

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'GET_OVERVIEW') {
    getOverviewPayload()
      .then((res) => reply(res))
      .catch((e) => reply({ error: e?.message || 'OVERVIEW_ERROR' }));
    return true;
  }

  if (msg?.type === 'TOGGLE_SUB') {
    const sub = getSubExtension(msg.subId);
    if (!sub) {
      reply({ error: 'SUB_NOT_FOUND' });
      return false;
    }
    sub
      .setEnabled(msg.enabled)
      .then((st) => reply(st))
      .catch((e) => reply({ error: e?.message || 'TOGGLE_FAILED' }));
    return true;
  }

  if (msg?.type === 'UPDATE_SUB_PORTS') {
    const sub = getSubExtension(msg.subId);
    if (!sub || typeof sub.updatePorts !== 'function') {
      reply({ error: 'SUB_NOT_FOUND' });
      return false;
    }
    sub
      .updatePorts({ host: msg.host, httpPort: msg.httpPort, wsPort: msg.wsPort })
      .then((st) => reply(st))
      .catch((e) => reply({ error: e?.message || 'UPDATE_PORTS_FAILED' }));
    return true;
  }

  if (msg?.type === 'SUB_ACTION') {
    const sub = getSubExtension(msg.subId);
    if (!sub) {
      reply({ error: 'SUB_NOT_FOUND' });
      return false;
    }
    sub
      .handleAction(msg.action)
      .then((res) => reply(res))
      .catch((e) => reply({ error: e?.message || 'SUB_ACTION_FAILED' }));
    return true;
  }

  if (
    msg?.type === 'GET_CAPTURE_MODE' ||
    msg?.type === 'NETLOG_CAPTURE' ||
    msg?.type === 'FLOW_MEDIA_REFRESH'
  ) {
    const defaultSub = msg.type === 'FLOW_MEDIA_REFRESH' ? 'flow' : 'gemini';
    const sub = getSubExtension(msg.subId || defaultSub);
    if (!sub) return false;
    sub
      .handleContentMessage(msg)
      .then((res) => reply(res))
      .catch(() => reply(null));
    return true;
  }

  return false;
});
