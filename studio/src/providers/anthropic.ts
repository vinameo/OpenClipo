import { postJson } from "@/lib/http";
import type { AiProvider, ProviderContext } from "./types";

const headers = (ctx: ProviderContext) => ({ "x-api-key": ctx.apiKey ?? "", "anthropic-version": "2023-06-01" });

export const anthropic: AiProvider = {
  info: {
    id: "anthropic",
    name: "Anthropic Claude",
    kind: "cloud",
    needsKey: true,
    defaultBaseUrl: "https://api.anthropic.com/v1",
    docsUrl: "https://docs.claude.com/en/docs/about-claude/models",
    status: "ready",
    models: { text: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] },
  },
  async health(ctx) {
    await this.text!({ model: "claude-haiku-5-5", prompt: "ping" }, ctx);
    return { ok: true, detail: "OK" };
  },
  async text(req, ctx) {
    const r = await postJson<{ content: { type: string; text?: string }[] }>(
      `${ctx.baseUrl}/messages`,
      {
        model: req.model,
        max_tokens: 8192,
        ...(req.system ? { system: req.system } : {}),
        ...(req.temperature != null ? { temperature: req.temperature } : {}),
        messages: [{ role: "user", content: req.prompt }],
      },
      headers(ctx),
      ctx.signal,
    );
    return { text: r.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
  },
};
