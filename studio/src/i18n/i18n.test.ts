// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { i18n, normalizeLanguage } from "./index";
import { en } from "./locales/en";
import { vi } from "./locales/vi";
import { useSettings } from "@/store/settings";

function flattenEntries(obj: Record<string, unknown>, prefix = ""): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      out.push([key, v]);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flattenEntries(v as Record<string, unknown>, key));
    } else {
      throw new Error(`Unexpected value at translation key "${key}"`);
    }
  }
  return out;
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)].map((m) => m[1]).sort();
}

describe("i18n resources and sync", () => {
  beforeEach(async () => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
  });

  it("has identical base keys (plus valid _one plurals in en) and non-empty values in both vi and en", () => {
    const viEntries = flattenEntries(vi as unknown as Record<string, unknown>);
    const enEntries = flattenEntries(en as unknown as Record<string, unknown>);
    const viMap = new Map(viEntries);
    const enMap = new Map(enEntries);

    for (const [key, val] of viEntries) {
      expect(enMap.has(key), `en is missing key "${key}"`).toBe(true);
      expect(val.trim(), `vi.${key} must not be empty`).not.toBe("");
    }
    for (const [key, val] of enEntries) {
      const baseKey = key.endsWith("_one") ? key.slice(0, -4) : key;
      expect(viMap.has(baseKey), `en has unexpected extra key "${key}"`).toBe(true);
      expect(val.trim(), `en.${key} must not be empty`).not.toBe("");
    }
  });

  it("matches interpolation placeholders between vi and en", () => {
    const viMap = new Map(flattenEntries(vi as unknown as Record<string, unknown>));
    const enEntries = flattenEntries(en as unknown as Record<string, unknown>);

    for (const [key, enVal] of enEntries) {
      const baseKey = key.endsWith("_one") ? key.slice(0, -4) : key;
      const viVal = viMap.get(baseKey) ?? "";
      expect(extractPlaceholders(enVal), `placeholders mismatch at "${key}"`).toEqual(
        extractPlaceholders(viVal),
      );
    }
  });

  it("uses singular _one and plural forms for English count keys", () => {
    expect(i18n.t("images.generateMissing", { count: 1 })).toBe("Generate 1 missing image");
    expect(i18n.t("images.generateMissing", { count: 2 })).toBe("Generate 2 missing images");
    expect(i18n.t("film.scenesSummary", { count: 1, duration: "0:05" })).toBe("1 scene · 0:05");
    expect(i18n.t("film.scenesSummary", { count: 2, duration: "0:10" })).toBe("2 scenes · 0:10");
    expect(i18n.t("sidebar.scenesCount", { count: 1 })).toBe("Scene (1)");
    expect(i18n.t("sidebar.scenesCount", { count: 2 })).toBe("Scenes (2)");
  });

  it("normalizes language values and defaults store language to en", () => {
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage("vi")).toBe("vi");
    expect(normalizeLanguage("fr")).toBe("en");
    expect(normalizeLanguage("")).toBe("en");
    expect(normalizeLanguage(null)).toBe("en");
    expect(normalizeLanguage(42)).toBe("en");
    expect(useSettings.getState().language).toBe("en");
  });

  it("updates i18n.language and html[lang] when settings language changes", () => {
    expect(i18n.language).toBe("en");
    expect(document.documentElement.lang).toBe("en");

    useSettings.getState().setLanguage("vi");
    expect(i18n.language).toBe("vi");
    expect(document.documentElement.lang).toBe("vi");

    useSettings.getState().setLanguage("en");
    expect(i18n.language).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });
});
