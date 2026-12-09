// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { useSettings } from "@/store/settings";
import { applyTheme, readStoredMode, resolveTheme, useResolvedTheme, useThemeSync } from "./theme";

const setThemeMock = vi.fn<() => Promise<void>>(() => Promise.resolve());

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ setTheme: setThemeMock }),
}));

function installMockMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<(e: MediaQueryListEvent) => void>();

  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
      if (typeof cb === "function") listeners.add(cb as (e: MediaQueryListEvent) => void);
    },
    removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
      if (typeof cb === "function") listeners.delete(cb as (e: MediaQueryListEvent) => void);
    },
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  } as unknown as MediaQueryList;

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn(() => mql),
  });

  return {
    emit(nextDark: boolean) {
      matches = nextDark;
      const ev = { matches: nextDark } as MediaQueryListEvent;
      for (const cb of listeners) cb(ev);
    },
  };
}

function ThemeSyncHost() {
  useThemeSync();
  return null;
}

describe("theme helpers", () => {
  it("resolveTheme handles all 6 mode × OS combinations", () => {
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("system", true)).toBe("dark");
  });

  it("readStoredMode parses valid JSON and falls back to system otherwise", () => {
    expect(readStoredMode(JSON.stringify({ state: { theme: "light" } }))).toBe("light");
    expect(readStoredMode(JSON.stringify({ state: { theme: "dark" } }))).toBe("dark");
    expect(readStoredMode(JSON.stringify({ state: { theme: "system" } }))).toBe("system");
    expect(readStoredMode(JSON.stringify({ state: { theme: "neon" } }))).toBe("system");
    expect(readStoredMode(JSON.stringify({ state: {} }))).toBe("system");
    expect(readStoredMode("{broken")).toBe("system");
    expect(readStoredMode(null)).toBe("system");
  });
});

describe("useThemeSync", () => {
  beforeEach(async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "vi", theme: "system" });
    await i18n.changeLanguage("vi");
    setThemeMock.mockClear();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("updates html.dark and useResolvedTheme on OS change when mode is system", () => {
    const mm = installMockMatchMedia(false);
    render(createElement(ThemeSyncHost));

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(useResolvedTheme.getState().resolved).toBe("light");

    act(() => mm.emit(true));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(useResolvedTheme.getState().resolved).toBe("dark");

    act(() => mm.emit(false));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(useResolvedTheme.getState().resolved).toBe("light");
  });

  it("ignores OS change when mode is fixed to light", () => {
    const mm = installMockMatchMedia(false);
    useSettings.setState({ theme: "light" });
    render(createElement(ThemeSyncHost));

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    act(() => mm.emit(true));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(useResolvedTheme.getState().resolved).toBe("light");
  });

  it("applies class and calls Tauri setTheme(null) before re-reading matchMedia when returning to system", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    let currentMatches = false;
    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn(() => ({
        get matches() {
          return currentMatches;
        },
        addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.add(cb),
        removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.delete(cb),
      })),
    });

    setThemeMock.mockImplementationOnce(async () => {
      // Simulate Tauri restoring OS dark preference once window theme is cleared
      currentMatches = true;
    });

    applyTheme("light");
    useSettings.setState({ theme: "system" });
    render(createElement(ThemeSyncHost));

    expect(setThemeMock).toHaveBeenCalledWith(null);
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(useResolvedTheme.getState().resolved).toBe("dark");
  });
});

describe("index.html inline anti-flash script", () => {
  const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);

  it("removes hardcoded dark class on html and contains an inline script in head", () => {
    expect(html).not.toMatch(/<html[^>]*class="dark"/i);
    expect(scriptMatch).not.toBeNull();
  });

  it("matches resolveTheme(readStoredMode(...)) for every stored value and OS preference", () => {
    const scriptBody = scriptMatch![1];
    const storedCases: Array<string | null> = [
      JSON.stringify({ state: { theme: "light" } }),
      JSON.stringify({ state: { theme: "dark" } }),
      JSON.stringify({ state: { theme: "system" } }),
      JSON.stringify({ state: { theme: "neon" } }),
      JSON.stringify({ state: {} }),
      "{broken",
      null,
    ];

    for (const raw of storedCases) {
      for (const systemPrefersDark of [false, true]) {
        localStorage.clear();
        if (raw !== null) localStorage.setItem("openclipo.settings", raw);
        document.documentElement.classList.remove("dark");
        installMockMatchMedia(systemPrefersDark);

        new Function(scriptBody)();

        const expected = resolveTheme(readStoredMode(raw), systemPrefersDark);
        expect(document.documentElement.classList.contains("dark")).toBe(expected === "dark");
      }
    }
  });
});
