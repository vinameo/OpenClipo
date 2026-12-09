// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { SettingsDialog } from "@/features/settings/SettingsDialog";
import { useSettings } from "@/store/settings";
import { LanguageSwitch } from "./LanguageSwitch";

describe("LanguageSwitch", () => {
  beforeEach(async () => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
  });

  afterEach(cleanup);

  it("switches SettingsDialog from English to Vietnamese when clicking VI and ignores re-clicking active option", () => {
    render(<SettingsDialog onClose={() => {}} />);

    expect(screen.getByText("Settings")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "EN" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: "VI" }));
    expect(useSettings.getState().language).toBe("vi");
    expect(screen.getByText("Cài đặt")).toBeTruthy();
    expect(document.documentElement.lang).toBe("vi");

    // Clicking the already active option must keep it selected
    fireEvent.click(screen.getByRole("radio", { name: "VI" }));
    expect(useSettings.getState().language).toBe("vi");
    expect(screen.getByRole("radio", { name: "VI" }).getAttribute("aria-checked")).toBe("true");
  });

  it("keeps two mounted LanguageSwitch instances synchronized", () => {
    render(
      <>
        <LanguageSwitch />
        <LanguageSwitch />
      </>,
    );

    const enButtons = screen.getAllByRole("radio", { name: "EN" });
    const viButtons = screen.getAllByRole("radio", { name: "VI" });
    expect(enButtons).toHaveLength(2);
    expect(viButtons).toHaveLength(2);
    expect(enButtons.every((b) => b.getAttribute("aria-checked") === "true")).toBe(true);

    fireEvent.click(viButtons[0]);
    expect(useSettings.getState().language).toBe("vi");
    expect(viButtons.every((b) => b.getAttribute("aria-checked") === "true")).toBe(true);
    expect(enButtons.every((b) => b.getAttribute("aria-checked") === "false")).toBe(true);
  });
});
