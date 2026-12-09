// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeLanguage, useSettings } from "./settings";

describe("useSettings theme persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
  });

  it("defaults to system when nothing is stored", async () => {
    localStorage.clear();
    await useSettings.persist.rehydrate();
    expect(useSettings.getState().theme).toBe("system");
  });

  it("persists and restores valid theme modes", async () => {
    useSettings.getState().setTheme("dark");
    const raw = localStorage.getItem("openclipo.settings");
    expect(raw).toContain('"theme":"dark"');

    useSettings.setState({ theme: "light" });
    localStorage.setItem("openclipo.settings", raw!);
    await useSettings.persist.rehydrate();
    expect(useSettings.getState().theme).toBe("dark");
  });

  it("falls back to system when stored theme is invalid or corrupted", async () => {
    useSettings.getState().setTheme("dark");
    localStorage.setItem("openclipo.settings", JSON.stringify({ state: { theme: "sepia" }, version: 0 }));
    await useSettings.persist.rehydrate();
    expect(useSettings.getState().theme).toBe("system");

    vi.resetModules();
    localStorage.setItem("openclipo.settings", "{bad json");
    const { useSettings: freshSettings } = await import("./settings");
    expect(freshSettings.getState().theme).toBe("system");
  });
});

describe("useSettings language persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
  });

  it("normalizes supported and invalid values to en", () => {
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage("vi")).toBe("vi");
    expect(normalizeLanguage("fr")).toBe("en");
    expect(normalizeLanguage("")).toBe("en");
    expect(normalizeLanguage(null)).toBe("en");
    expect(normalizeLanguage(42)).toBe("en");
  });

  it("defaults to en when nothing is stored", async () => {
    localStorage.clear();
    await useSettings.persist.rehydrate();
    expect(useSettings.getState().language).toBe("en");
  });

  it("preserves stored vi and normalizes invalid stored language values to en", async () => {
    localStorage.setItem("openclipo.settings", JSON.stringify({ state: { language: "vi" }, version: 0 }));
    await useSettings.persist.rehydrate();
    expect(useSettings.getState().language).toBe("vi");

    for (const bad of ["fr", "", null, 42]) {
      useSettings.getState().setLanguage("vi");
      localStorage.setItem("openclipo.settings", JSON.stringify({ state: { language: bad }, version: 0 }));
      await useSettings.persist.rehydrate();
      expect(useSettings.getState().language).toBe("en");
    }
  });
});
