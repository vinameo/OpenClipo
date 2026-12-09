import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Language = "en" | "vi";

export function normalizeLanguage(value: unknown): Language {
  return value === "en" || value === "vi" ? value : "en";
}

export type ThemeMode = "system" | "light" | "dark";

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

/** App-wide settings (not per project). API keys are NOT here: they live in the OS keychain. */
interface SettingsState {
  baseUrls: Record<string, string>;
  setBaseUrl(providerId: string, url: string): void;
  language: Language;
  setLanguage(language: Language): void;
  theme: ThemeMode;
  setTheme(mode: ThemeMode): void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      baseUrls: {},
      language: "en",
      theme: "system",
      setBaseUrl: (id, url) => set((s) => ({ baseUrls: { ...s.baseUrls, [id]: url } })),
      setLanguage: (language) => set({ language: normalizeLanguage(language) }),
      setTheme: (theme) => set({ theme: normalizeThemeMode(theme) }),
    }),
    {
      name: "openclipo.settings",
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
