import { i18n } from "@/i18n";
import type { AiProvider } from "./types";

/** Listed in Settings so the roadmap is visible; not callable yet. */
const planned = (id: string, name: string, models: AiProvider["info"]["models"], defaultBaseUrl: string, docsUrl: string): AiProvider => ({
  info: { id, name, kind: "cloud", needsKey: true, defaultBaseUrl, docsUrl, status: "planned", models },
  async health() {
    return { ok: false, detail: i18n.t("providers.planned.detail") };
  },
});

export const flux = planned("flux", "Black Forest Labs Flux", { image: ["flux-pro"] }, "https://api.bfl.ai/v1", "https://docs.bfl.ai");
export const kling = planned("kling", "Kling AI", { video: ["kling-v2"] }, "https://api-singapore.klingai.com", "https://app.klingai.com/global/dev/document-api");
