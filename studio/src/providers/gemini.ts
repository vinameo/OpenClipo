import { i18n } from "@/i18n";
import { getJson, postJson } from "@/lib/http";
import type { AiProvider, ProviderContext } from "./types";

const key = (ctx: ProviderContext) => ({ "x-goog-api-key": ctx.apiKey ?? "" });

interface GenResponse {
  candidates?: { content?: { parts?: { text?: string; inlineData?: { mimeType: string; data: string } }[] } }[];
}

export const gemini: AiProvider = {
  info: {
    id: "gemini",
    name: "Google Gemini API",
    kind: "cloud",
    needsKey: true,
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    docsUrl: "https://ai.google.dev/gemini-api/docs/models",
    status: "ready",
    models: { text: ["gemini-2.5-pro", "gemini-2.5-flash"], image: ["gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-2.5-flash-image"] },
  },
  async health(ctx) {
    const r = await getJson<{ models: unknown[] }>(`${ctx.baseUrl}/models`, key(ctx), ctx.signal);
    return { ok: true, detail: i18n.t("providers.modelCount", { count: r.models.length }) };
  },
  async listModels(ctx) {
    const r = await getJson<{ models: { name: string }[] }>(`${ctx.baseUrl}/models?pageSize=200`, key(ctx), ctx.signal);
    return r.models.map((m) => m.name.replace(/^models\//, "")).sort();
  },
  async text(req, ctx) {
    const r = await postJson<GenResponse>(
      `${ctx.baseUrl}/models/${req.model}:generateContent`,
      {
        ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
        contents: [{ role: "user", parts: [{ text: req.prompt }] }],
        ...(req.temperature != null ? { generationConfig: { temperature: req.temperature } } : {}),
      },
      key(ctx),
      ctx.signal,
    );
    const parts = r.candidates?.[0]?.content?.parts ?? [];
    return { text: parts.map((p) => p.text ?? "").join("") };
  },
  async image(req, ctx) {
    const r = await postJson<GenResponse>(
      `${ctx.baseUrl}/models/${req.model}:generateContent`,
      {
        contents: [{ role: "user", parts: [{ text: req.prompt }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: req.aspectRatio } },
      },
      key(ctx),
      ctx.signal,
    );
    const parts = r.candidates?.[0]?.content?.parts ?? [];
    return {
      items: parts.filter((p) => p.inlineData).map((p) => ({ mime: p.inlineData!.mimeType, base64: p.inlineData!.data })),
    };
  },
};
