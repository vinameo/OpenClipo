import { useTranslation } from "react-i18next";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useSettings, type Language } from "@/store/settings";

/** Reusable EN | VI language switcher bound directly to the settings store. */
export function LanguageSwitch() {
  const { t } = useTranslation();
  const language = useSettings((s) => s.language);
  const setLanguage = useSettings((s) => s.setLanguage);

  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={language}
      onValueChange={(v) => {
        if (v) setLanguage(v as Language);
      }}
      aria-label={t("settings.language")}
    >
      <ToggleGroupItem value="en">EN</ToggleGroupItem>
      <ToggleGroupItem value="vi">VI</ToggleGroupItem>
    </ToggleGroup>
  );
}
