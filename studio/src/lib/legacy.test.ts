import { describe, expect, it } from "vitest";
import { CURRENT_STORAGE_PREFIX, LEGACY_STORAGE_PREFIX, migrateLegacyStorage } from "./legacy";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("migrateLegacyStorage", () => {
  it("migrates legacy settings and lastProject keys and removes old keys", () => {
    const oldSettingsKey = `${LEGACY_STORAGE_PREFIX}settings`;
    const newSettingsKey = `${CURRENT_STORAGE_PREFIX}settings`;
    const oldProjectKey = `${LEGACY_STORAGE_PREFIX}lastProject`;
    const newProjectKey = `${CURRENT_STORAGE_PREFIX}lastProject`;

    const storage = createMemoryStorage({
      [oldSettingsKey]: '{"state":{"language":"en"}}',
      [oldProjectKey]: '{"name":"Old Film"}',
      unrelated: "keep-me",
    });

    migrateLegacyStorage(storage);

    expect(storage.getItem(newSettingsKey)).toBe('{"state":{"language":"en"}}');
    expect(storage.getItem(newProjectKey)).toBe('{"name":"Old Film"}');
    expect(storage.getItem(oldSettingsKey)).toBeNull();
    expect(storage.getItem(oldProjectKey)).toBeNull();
    expect(storage.getItem("unrelated")).toBe("keep-me");
  });

  it("preserves existing new keys and removes old keys without overwriting", () => {
    const oldSettingsKey = `${LEGACY_STORAGE_PREFIX}settings`;
    const newSettingsKey = `${CURRENT_STORAGE_PREFIX}settings`;

    const storage = createMemoryStorage({
      [oldSettingsKey]: '{"state":{"language":"vi"}}',
      [newSettingsKey]: '{"state":{"language":"en"}}',
    });

    migrateLegacyStorage(storage);

    expect(storage.getItem(newSettingsKey)).toBe('{"state":{"language":"en"}}');
    expect(storage.getItem(oldSettingsKey)).toBeNull();
  });

  it("does nothing when neither old nor new keys exist", () => {
    const storage = createMemoryStorage({ other: "123" });

    migrateLegacyStorage(storage);

    expect(storage.length).toBe(1);
    expect(storage.getItem("other")).toBe("123");
  });

  it("migrates browser-mode legacy secret keys", () => {
    const oldSecretKey = `${LEGACY_STORAGE_PREFIX}secret.gemini`;
    const newSecretKey = `${CURRENT_STORAGE_PREFIX}secret.gemini`;

    const storage = createMemoryStorage({
      [oldSecretKey]: "secret-abc",
    });

    migrateLegacyStorage(storage);

    expect(storage.getItem(newSecretKey)).toBe("secret-abc");
    expect(storage.getItem(oldSecretKey)).toBeNull();
  });
});
