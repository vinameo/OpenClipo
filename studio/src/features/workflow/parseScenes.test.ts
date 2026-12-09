// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { useSettings } from "@/store/settings";
import { parseScenes } from "./parseScenes";
import { findMediaUrls } from "@/providers/localKits";

describe("parseScenes", () => {
  beforeEach(async () => {
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
  });

  it("reads JSON inside a fenced block with extra text", () => {
    const s = parseScenes('Đây là cảnh:\n```json\n[{"title":"Mở đầu","imagePrompt":"a fox","durationSec":6}]\n```');
    expect(s).toHaveLength(1);
    expect(s[0].title).toBe("Mở đầu");
    expect(s[0].durationSec).toBe(6);
  });

  it("fills defaults using active language and clamps duration", async () => {
    const enScenes = parseScenes('[{"durationSec": 99}, {}]');
    expect(enScenes[0].durationSec).toBe(20);
    expect(enScenes[1].title).toBe("Scene 2");
    expect(enScenes[1].durationSec).toBe(5);

    useSettings.getState().setLanguage("vi");
    await i18n.changeLanguage("vi");
    const viScenes = parseScenes('[{"durationSec": 99}, {}]');
    expect(viScenes[1].title).toBe("Cảnh 2");
  });

  it("throws localized error when there is no JSON", async () => {
    expect(() => parseScenes("sorry")).toThrow("AI did not return a JSON scene list");

    useSettings.getState().setLanguage("vi");
    await i18n.changeLanguage("vi");
    expect(() => parseScenes("xin lỗi")).toThrow("AI không trả về danh sách cảnh dạng JSON");
  });
});

describe("findMediaUrls", () => {
  it("finds video URLs deep in Flow payloads", () => {
    const urls = findMediaUrls({ a: [{ video: { fifeUrl: "https://x/y" } }, { thumb: "https://x/z.png" }] }, "video");
    expect(urls).toEqual(["https://x/y"]);
  });
});
