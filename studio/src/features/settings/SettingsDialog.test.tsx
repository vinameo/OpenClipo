// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { useThemeSync } from "@/lib/theme";
import { useSettings } from "@/store/settings";
import { SettingsDialog } from "./SettingsDialog";

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  useThemeSync();
  return <SettingsDialog onClose={onClose} />;
}

describe("SettingsDialog standalone desktop settings", () => {
  beforeEach(async () => {
    document.documentElement.classList.remove("dark");
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "vi", theme: "system" });
    await i18n.changeLanguage("vi");
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(cleanup);

  it("updates settings store and html.dark when selecting Tối", () => {
    render(<Harness />);
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: /Tối/i }));
    expect(useSettings.getState().theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    // Clicking the already active option must keep it selected
    fireEvent.click(screen.getByRole("radio", { name: /Tối/i }));
    expect(useSettings.getState().theme).toBe("dark");

    fireEvent.click(screen.getByRole("radio", { name: /Sáng/i }));
    expect(useSettings.getState().theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("renders Python sidecar diagnostics and no account sign-out block", () => {
    render(<Harness />);
    expect(screen.getByText(/gemini \(Python sidecar\):/)).toBeTruthy();
    expect(screen.getByText(/flow \(Python sidecar\):/)).toBeTruthy();
    expect(screen.getByText(/voice-colab \(Python sidecar\):/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Đăng xuất|Sign out/i })).toBeNull();
  });
});
