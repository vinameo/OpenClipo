/**
 * OpenClipo — Sub-extension registry & shared badge/version utilities.
 */

const subs = new Map();

export function getExtensionVersion() {
  const m = chrome.runtime.getManifest();
  return m.version_name || m.version;
}

export function registerSubExtension(sub) {
  if (!sub?.id) throw new Error('Sub-extension must define an id');
  subs.set(sub.id, sub);
}

export function getSubExtension(id) {
  return subs.get(id) || null;
}

export function listSubExtensions() {
  return Array.from(subs.values());
}

export function refreshGlobalBadge() {
  const activeStates = listSubExtensions()
    .map((s) => (typeof s.getState === 'function' ? s.getState() : 'off'));
  let overall = 'off';
  if (activeStates.includes('running')) overall = 'running';
  else if (activeStates.includes('idle')) overall = 'idle';

  const badges = { idle: '●', running: '▶', off: '○' };
  const colors = { idle: '#22c55e', running: '#f59e0b', off: '#6b7280' };
  chrome.action.setBadgeText({ text: badges[overall] || '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: colors[overall] || '#6b7280' }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'STATUS_PUSH' }).catch(() => {});
}

export async function initAllSubExtensions() {
  for (const sub of listSubExtensions()) {
    await sub.ensureInitialized();
  }
  refreshGlobalBadge();
}

export async function getOverviewPayload() {
  const items = [];
  for (const sub of listSubExtensions()) {
    await sub.ensureInitialized();
    items.push(await sub.getStatus());
  }
  return {
    name: chrome.runtime.getManifest().name,
    version: getExtensionVersion(),
    subs: items,
  };
}
