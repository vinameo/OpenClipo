import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { create } from "zustand";
import { isTauri } from "./tauri";
import { normalizeThemeMode, useSettings, type ThemeMode } from "@/store/settings";

export type ResolvedTheme = "light" | "dark";

const MEDIA_QUERY = "(prefers-color-scheme: dark)";

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): ResolvedTheme {
  if (mode === "light" || mode === "dark") return mode;
  return systemPrefersDark ? "dark" : "light";
}

export function readStoredMode(raw: string | null): ThemeMode {
  if (!raw) return "system";
  try {
    const parsed = JSON.parse(raw) as { state?: { theme?: unknown } } | null;
    return normalizeThemeMode(parsed?.state?.theme);
  } catch {
    return "system";
  }
}

export const useResolvedTheme = create<{ resolved: ResolvedTheme }>(() => ({
  resolved: typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
}));

export function applyTheme(resolved: ResolvedTheme): void {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }
  useResolvedTheme.setState({ resolved });
}

/** Sync `<html class="dark">`, `useResolvedTheme`, and Tauri native window theme with `useSettings.theme` and OS changes. */
export function useThemeSync(): void {
  const mode = useSettings((s) => s.theme);

  useEffect(() => {
    const mq = typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(MEDIA_QUERY)
      : null;

    let cancelled = false;

    const syncFromMedia = (prefersDark: boolean) => {
      if (!cancelled) applyTheme(resolveTheme(mode, prefersDark));
    };

    const onChange = (e: MediaQueryListEvent) => {
      const prefersDark = typeof e.matches === "boolean" ? e.matches : (mq?.matches ?? false);
      syncFromMedia(prefersDark);
    };

    mq?.addEventListener("change", onChange);

    if (isTauri()) {
      const target = mode === "system" ? null : mode;
      if (mode !== "system") {
        applyTheme(mode);
      }
      void getCurrentWindow()
        .setTheme(target)
        .catch(() => undefined)
        .then(() => {
          syncFromMedia(mq?.matches ?? false);
        });
    } else {
      syncFromMedia(mq?.matches ?? false);
    }

    return () => {
      cancelled = true;
      mq?.removeEventListener("change", onChange);
    };
  }, [mode]);
}
