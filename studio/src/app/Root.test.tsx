// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { useSettings } from "@/store/settings";
import { Root } from "./Root";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock("react-konva", () => ({
  Stage: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Layer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Group: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  Rect: () => null,
  Text: ({ text }: { text?: string }) => <span>{text}</span>,
}));

describe("Root standalone desktop launch", () => {
  beforeEach(async () => {
    globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
  });

  afterEach(cleanup);

  it("launches directly into the Studio editor without any login or splash gate", () => {
    render(<Root />);

    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByText(/Sign in/i)).toBeNull();
  });
});
