import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  core,
  defaultAppSettings,
  isTauri,
  type AppSettings,
} from "@/lib/tauri";

export type Language = "en" | "vi";

export function normalizeLanguage(value: unknown): Language {
  return value === "en" || value === "vi" ? value : "en";
}

export type ThemeMode = "system" | "light" | "dark";

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export const LEGACY_SETTINGS_KEY = "openclipo.settings";
export const LEGACY_LAST_PROJECT_KEY = "openclipo.lastProject";
/** Set once the legacy localStorage settings have been imported into Rust. */
export const SETTINGS_MIGRATED_KEY = "openclipo.settingsMigratedToRust";

/** The slice of the Rust settings IPC the store needs (injectable for tests). */
export interface SettingsBackend {
  getAppSettings(): Promise<AppSettings>;
  updateAppSettings(settings: AppSettings): Promise<AppSettings>;
}

let backend: SettingsBackend = core;
let backendInjected = false;

/**
 * True when `settings` is exactly what Rust returns for a missing
 * settings.json (every field at its default; `defaultProjectsDir` is
 * machine-specific, so it is not compared). Such an install has not been
 * customized yet and may receive the one-time legacy migration.
 */
export function isDefaultAppSettings(settings: AppSettings): boolean {
  const d = defaultAppSettings(settings.defaultProjectsDir);
  return (
    settings.lastActiveProjectRoot === d.lastActiveProjectRoot &&
    settings.language === d.language &&
    settings.theme === d.theme &&
    settings.defaultAspectRatio === d.defaultAspectRatio &&
    settings.historyLimit === d.historyLimit &&
    settings.mcpPort === d.mcpPort &&
    JSON.stringify(settings.mediaKitPorts) === JSON.stringify(d.mediaKitPorts) &&
    JSON.stringify(settings.exportPrefs) === JSON.stringify(d.exportPrefs)
  );
}

export interface LegacySettings {
  language?: Language;
  theme?: ThemeMode;
  baseUrls?: Record<string, string>;
  lastActiveProjectRoot?: string;
}

/** Read legacy localStorage settings (zustand-persist shape or plain object). */
export function readLegacySettings(storage: Pick<Storage, "getItem">): LegacySettings {
  const legacy: LegacySettings = {};
  try {
    const raw = storage.getItem(LEGACY_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const state = (
        parsed && typeof parsed === "object" && parsed.state && typeof parsed.state === "object"
          ? parsed.state
          : parsed
      ) as Record<string, unknown>;
      if (state.language === "en" || state.language === "vi") legacy.language = state.language;
      if (state.theme === "system" || state.theme === "light" || state.theme === "dark") {
        legacy.theme = state.theme;
      }
      if (state.baseUrls && typeof state.baseUrls === "object") {
        legacy.baseUrls = state.baseUrls as Record<string, string>;
      }
    }
  } catch {
    /* corrupted legacy settings are ignored, never fatal */
  }
  try {
    const rawProject = storage.getItem(LEGACY_LAST_PROJECT_KEY);
    if (rawProject) {
      const parsed = JSON.parse(rawProject) as unknown;
      const root =
        typeof parsed === "string"
          ? parsed
          : parsed && typeof parsed === "object"
            ? (parsed as { root?: unknown }).root
            : null;
      if (typeof root === "string" && root) legacy.lastActiveProjectRoot = root;
    }
  } catch {
    /* ignore */
  }
  return legacy;
}

/**
 * Decide the one-time migration: returns the settings to write to Rust, or
 * null when migration must not run (already migrated, settings.json already
 * customized, or nothing legacy to import). Never overwrites a customized
 * settings.json with stale localStorage values.
 */
export function planSettingsMigration(
  current: AppSettings,
  legacy: LegacySettings,
  alreadyMigrated: boolean,
): AppSettings | null {
  if (alreadyMigrated || !isDefaultAppSettings(current)) return null;
  const migrated: AppSettings = {
    ...current,
    language: legacy.language ?? current.language,
    theme: legacy.theme ?? current.theme,
    lastActiveProjectRoot: legacy.lastActiveProjectRoot ?? current.lastActiveProjectRoot,
  };
  const changed =
    migrated.language !== current.language ||
    migrated.theme !== current.theme ||
    migrated.lastActiveProjectRoot !== current.lastActiveProjectRoot;
  return changed ? migrated : null;
}

/** App-wide settings (not per project). API keys are NOT here: they live in the OS keychain. */
interface SettingsState {
  baseUrls: Record<string, string>;
  setBaseUrl(providerId: string, url: string): void;
  language: Language;
  setLanguage(language: Language): void;
  theme: ThemeMode;
  setTheme(mode: ThemeMode): void;
  /** Rust-owned settings.json contents; null until hydrated (or in browser dev). */
  appSettings: AppSettings | null;
  hydrated: boolean;
  /**
   * Load settings from studio-rust, running the one-time non-destructive
   * legacy localStorage migration when settings.json is uninitialized.
   * No-op in a plain browser (localStorage persist stays the fallback).
   */
  hydrate(backendOverride?: SettingsBackend): Promise<void>;
  /** Merge a patch into appSettings and persist it through Rust. */
  updateAppSettings(patch: Partial<AppSettings>): Promise<void>;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => {
      const pushToRust = (patch: Partial<AppSettings>) => {
        if (isTauri() || backendInjected) {
          void get()
            .updateAppSettings(patch)
            .catch(console.error);
        }
      };
      return {
        baseUrls: {},
        language: "en",
        theme: "system",
        appSettings: null,
        hydrated: false,
        setBaseUrl: (id, url) => set((s) => ({ baseUrls: { ...s.baseUrls, [id]: url } })),
        setLanguage: (language) => {
          const normalized = normalizeLanguage(language);
          set({ language: normalized });
          pushToRust({ language: normalized });
        },
        setTheme: (theme) => {
          const normalized = normalizeThemeMode(theme);
          set({ theme: normalized });
          pushToRust({ theme: normalized });
        },

        async hydrate(backendOverride) {
          if (backendOverride) {
            backend = backendOverride;
            backendInjected = true;
          } else if (!isTauri()) {
            return; // Browser dev: zustand persist/localStorage is the fallback.
          }
          const current = await backend.getAppSettings();
          const alreadyMigrated = localStorage.getItem(SETTINGS_MIGRATED_KEY) === "1";
          const legacy = readLegacySettings(localStorage);
          const planned = planSettingsMigration(current, legacy, alreadyMigrated);
          const effective = planned ? await backend.updateAppSettings(planned) : current;
          // One-time: mark migrated even when there was nothing to import or
          // settings.json was already customized, so stale localStorage can
          // never overwrite Rust settings on a later launch. Legacy keys are
          // left intact (non-destructive).
          localStorage.setItem(SETTINGS_MIGRATED_KEY, "1");
          set((s) => ({
            appSettings: effective,
            hydrated: true,
            language: normalizeLanguage(effective.language),
            theme: normalizeThemeMode(effective.theme),
            baseUrls:
              Object.keys(s.baseUrls).length > 0 ? s.baseUrls : (legacy.baseUrls ?? s.baseUrls),
          }));
        },

        async updateAppSettings(patch) {
          const base =
            get().appSettings ??
            (isTauri() || backendInjected
              ? await backend.getAppSettings()
              : defaultAppSettings());
          const next: AppSettings = {
            ...base,
            ...patch,
            mediaKitPorts: { ...base.mediaKitPorts, ...(patch.mediaKitPorts ?? {}) },
            exportPrefs: { ...base.exportPrefs, ...(patch.exportPrefs ?? {}) },
          };
          set({
            appSettings: next,
            language: normalizeLanguage(next.language),
            theme: normalizeThemeMode(next.theme),
          });
          if (isTauri() || backendInjected) {
            const saved = await backend.updateAppSettings(next);
            set({ appSettings: saved });
          }
        },
      };
    },
    {
      name: LEGACY_SETTINGS_KEY,
      // In Tauri mode settings.json (Rust) is the source of truth for
      // language/theme; localStorage only keeps provider baseUrls. In a
      // plain browser, persist keeps working exactly as before.
      partialize: (state) =>
        isTauri()
          ? { baseUrls: state.baseUrls }
          : { baseUrls: state.baseUrls, language: state.language, theme: state.theme },
      merge: (persistedState, currentState) => {
        const persisted = (persistedState && typeof persistedState === "object"
          ? persistedState
          : {}) as Partial<SettingsState>;
        return {
          ...currentState,
          ...persisted,
          baseUrls:
            persisted.baseUrls && typeof persisted.baseUrls === "object"
              ? persisted.baseUrls
              : currentState.baseUrls,
          language: normalizeLanguage(persisted.language),
          theme: normalizeThemeMode(persisted.theme),
        };
      },
    },
  ),
);
