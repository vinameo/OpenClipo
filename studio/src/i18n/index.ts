import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { normalizeLanguage, useSettings, type Language } from "@/store/settings";
import { en } from "./locales/en";
import { vi } from "./locales/vi";

export type { Language };
export { normalizeLanguage };

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, vi: { translation: vi } },
  lng: useSettings.getState().language,
  fallbackLng: "en",
  supportedLngs: ["en", "vi"],
  interpolation: { escapeValue: false },
  initAsync: false,
  returnNull: false,
});

function applyLanguage(lang: Language) {
  if (i18n.language !== lang) void i18n.changeLanguage(lang);
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
  }
}

applyLanguage(i18n.language as Language);
useSettings.subscribe((s) => applyLanguage(s.language));

export const t = i18n.t.bind(i18n);
export { i18n };
export default i18n;
