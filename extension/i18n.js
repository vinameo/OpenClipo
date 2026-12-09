export const UI_LANG_STORAGE_KEY = 'openclipo:uiLang';
export const DEFAULT_UI_LANG = 'en';

export const UI_STRINGS = {
  en: {
    sidePanel: 'Side Panel',
    settingsTooltip: 'Settings',
    back: '← Back',
    recentRequestsTitle: '5 Recent API Requests',
    noRequests: 'No API requests yet.',
    connectionsTitle: 'Connections',
    settingsTitle: 'Settings',
    languageLabel: 'Language',
    languageHint: 'Default: English',
    portsSectionTitle: 'HTTP & WebSocket Ports',
    httpPort: 'HTTP Port',
    wsPort: 'WS Port',
    save: 'Save',
    saved: 'Saved ✓',
    statusDisabled: 'Disabled',
    statusOffline: 'Offline',
    statusRunning: 'Running',
    statusConnected: 'Connected',
    reqDone: 'Done',
    reqFailed: 'Error',
    reqPending: 'Pending',
    toggleDisable: 'Disable',
    toggleEnable: 'Enable',
    openTab: 'Open tab',
    reconnect: 'Reconnect',
    tabs: 'Tabs',
    okCount: 'OK',
    errCount: 'Err',
    profile: 'Profile',
  },
  vi: {
    sidePanel: 'Side Panel',
    settingsTooltip: 'Cài đặt',
    back: '← Quay lại',
    recentRequestsTitle: '5 request API gần nhất',
    noRequests: 'Chưa có request nào từ API.',
    connectionsTitle: 'Kết nối',
    settingsTitle: 'Cài đặt',
    languageLabel: 'Ngôn ngữ',
    languageHint: 'Mặc định: Tiếng Anh',
    portsSectionTitle: 'Cấu hình HTTP & WebSocket Port',
    httpPort: 'HTTP Port',
    wsPort: 'WS Port',
    save: 'Lưu',
    saved: 'Đã lưu ✓',
    statusDisabled: 'Đang tắt',
    statusOffline: 'Chưa nối server',
    statusRunning: 'Đang chạy',
    statusConnected: 'Đã kết nối',
    reqDone: 'Thành công',
    reqFailed: 'Lỗi',
    reqPending: 'Đang xử lý',
    toggleDisable: 'Tắt',
    toggleEnable: 'Bật',
    openTab: 'Mở tab',
    reconnect: 'Kết nối lại',
    tabs: 'Tab',
    okCount: 'OK',
    errCount: 'Lỗi',
    profile: 'Profile',
  },
};

export function normalizeLang(raw) {
  return raw === 'vi' ? 'vi' : 'en';
}

export async function loadUiLang() {
  try {
    const res = await chrome.storage.local.get([UI_LANG_STORAGE_KEY]);
    return normalizeLang(res?.[UI_LANG_STORAGE_KEY] || DEFAULT_UI_LANG);
  } catch {
    return DEFAULT_UI_LANG;
  }
}

export async function saveUiLang(lang) {
  const normalized = normalizeLang(lang);
  try {
    await chrome.storage.local.set({ [UI_LANG_STORAGE_KEY]: normalized });
  } catch {}
  return normalized;
}

export function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function logTimestampMs(entry) {
  if (typeof entry?.ts === 'number' && Number.isFinite(entry.ts)) return entry.ts;
  if (entry?.time) {
    const parsed = Date.parse(entry.time);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function formatLogTime(entry) {
  const ms = logTimestampMs(entry);
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleTimeString('en-GB', { hour12: false });
  } catch {
    return '';
  }
}
