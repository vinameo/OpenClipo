export const LEGACY_STORAGE_PREFIX = "openstudiony.";
export const CURRENT_STORAGE_PREFIX = "openclipo.";

/**
 * Copies any legacy `openstudiony.<key>` entries into `openclipo.<key>` if not already present,
 * then removes the legacy entry so migration runs cleanly once without overwriting newer data.
 */
export function migrateLegacyStorage(storage: Storage): void {
  try {
    const legacyKeys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(LEGACY_STORAGE_PREFIX)) {
        legacyKeys.push(key);
      }
    }

    for (const oldKey of legacyKeys) {
      const newKey = `${CURRENT_STORAGE_PREFIX}${oldKey.slice(LEGACY_STORAGE_PREFIX.length)}`;
      if (storage.getItem(newKey) === null) {
        const value = storage.getItem(oldKey);
        if (value !== null) {
          storage.setItem(newKey, value);
        }
      }
      storage.removeItem(oldKey);
    }
  } catch {
    /* Never block startup if storage is unavailable or restricted */
  }
}
