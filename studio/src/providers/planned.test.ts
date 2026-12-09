// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { useSettings } from "@/store/settings";
import { flux } from "./planned";

describe("planned provider health", () => {
  beforeEach(async () => {
    localStorage.clear();
    useSettings.setState({ baseUrls: {}, language: "en", theme: "system" });
    await i18n.changeLanguage("en");
  });

  it("returns localized health detail based on active language", async () => {
    const enResult = await flux.health({ baseUrl: flux.info.defaultBaseUrl });
    expect(enResult.ok).toBe(false);
    expect(enResult.detail).toBe("Not supported yet (planned)");

    useSettings.getState().setLanguage("vi");
    const viResult = await flux.health({ baseUrl: flux.info.defaultBaseUrl });
    expect(viResult.ok).toBe(false);
    expect(viResult.detail).toBe("Chưa hỗ trợ (đang lên kế hoạch)");
  });
});
