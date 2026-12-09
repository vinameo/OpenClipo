import { getJson, postJson } from "@/lib/http";
import type { AiProvider, AspectRatio, ProviderContext } from "./types";

const auth = (ctx: ProviderContext) => ({ authorization: `Bearer ${ctx.apiKey ?? ""}` });

const SIZE: Record<AspectRatio, string> = {
  "16:9": "1536x1024",
  "4:3": "1536x1024",
  "1:1": "1024x1024",
  "9:16": "1024x1536",
  "3:4": "1024x1536",
};

export const openai: AiProvider = {
  info: {
    id: "openai",
    name: "OpenAI",
    kind: "cloud",
    needsKey: true,
    defaultBaseUrl: "https://api.openai.com/v1",
    docsUrl: "https://platform.openai.com/docs/models",
    status: "ready",
    models: { text: ["gpt-5", "gpt-5-mini"], image: ["gpt-image-2", "gpt-image-1.5"], speech: ["gpt-4o-mini-tts"] },
  },
  async health(ctx) {
    const r = await getJson<{ data: unknown[] }>(`${ctx.baseUrl}/models`, auth(ctx), ctx.signal);
    return { ok: true, detail: `${r.data.length} models` };
  },
  async listModels(ctx) {
    const r = await getJson<{ data: { id: string }[] }>(`${ctx.baseUrl}/models`, auth(ctx), ctx.signal);
    return r.data.map((m) => m.id).sort();
  },
  async text(req, ctx) {
    const r = await postJson<{ choices: { message: { content: string } }[] }>(
      `${ctx.baseUrl}/chat/completions`,
      {
        model: req.model,
        messages: [...(req.system ? [{ role: "system", content: req.system }] : []), { role: "user", content: req.prompt }],
        ...(req.temperature != null ? { temperature: req.temperature } : {}),
      },
      auth(ctx),
      ctx.signal,
    );
    return { text: r.choices[0]?.message.content ?? "" };
  },
  async image(req, ctx) {
    const r = await postJson<{ data: { b64_json?: string; url?: string }[] }>(
      `${ctx.baseUrl}/images/generations`,
      { model: req.model, prompt: req.prompt, size: SIZE[req.aspectRatio], n: req.count ?? 1 },
      auth(ctx),
      ctx.signal,
    );
    return { items: r.data.map((d) => ({ mime: "image/png", base64: d.b64_json, url: d.url })) };
  },
};
