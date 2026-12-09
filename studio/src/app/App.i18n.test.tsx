// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { useJobs } from "@/store/jobs";
import { useProject } from "@/store/project";
import { useSettings } from "@/store/settings";
import { newProject } from "@/store/types";
import { App } from "./App";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock("react-konva", () => ({
  Stage: ({ children }: { children?: React.ReactNode }) => <div data-testid="konva-stage">{children}</div>,
  Layer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Group: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  Rect: () => null,
  Text: ({ text }: { text?: string }) => <span>{text}</span>,
}));

describe("App localization integration", () => {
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
    document.documentElement.lang = "en";
    useJobs.setState({ jobs: [] });
    useProject.setState({
      project: newProject(i18n.t("defaults.untitledFilm")),
      stage: "idea",
      selectedSceneId: null,
      dirty: false,
    });
  });

  afterEach(cleanup);

  it("renders English by default, switches all regions to Vietnamese immediately, and preserves unsaved idea draft", () => {
    render(<App />);

    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByText("Workflow")).toBeTruthy();
    expect(screen.getByText("Inspector")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.getByText("Voice")).toBeTruthy();

    // Type an unsaved idea draft before changing language
    const briefInput = screen.getByPlaceholderText(/Example: A little fox/i) as HTMLTextAreaElement;
    fireEvent.change(briefInput, { target: { value: "A brave little star" } });
    expect(useProject.getState().dirty).toBe(true);

    // Open Settings and switch to VI
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("radio", { name: "EN" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "VI" }));

    // Settings stays open and all regions switch to Vietnamese immediately
    expect(screen.getByText("Cài đặt")).toBeTruthy();
    expect(screen.getByText("Quy trình")).toBeTruthy();
    expect(screen.getByText("Thuộc tính")).toBeTruthy();
    expect(screen.getByText("Sẵn sàng")).toBeTruthy();
    expect(screen.getByText("Giọng")).toBeTruthy();
    expect(document.documentElement.lang).toBe("vi");

    // Unsaved idea draft and dirty state are preserved
    expect((screen.getByPlaceholderText(/Ví dụ: Một chú cáo nhỏ/i) as HTMLTextAreaElement).value).toBe(
      "A brave little star",
    );
    expect(useProject.getState().dirty).toBe(true);
  });
});
