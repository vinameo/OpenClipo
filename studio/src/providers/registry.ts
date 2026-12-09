import { i18n } from "@/i18n";
import { anthropic } from "./anthropic";
import { gemini } from "./gemini";
import { flowkit, geminiKit, voiceKit } from "./localKits";
import { openai } from "./openai";
import { flux, kling } from "./planned";
import { supports, type AiProvider, type Capability } from "./types";

/** Add a provider here after writing its file. Order = order in pickers. */
export const PROVIDERS: AiProvider[] = [geminiKit, flowkit, voiceKit, openai, gemini, anthropic, flux, kling];

export function getProvider(id: string): AiProvider {
  const p = PROVIDERS.find((x) => x.info.id === id);
  if (!p) throw new Error(i18n.t("errors.providerNotFound", { id }));
  return p;
}

export function providersFor(cap: Capability): AiProvider[] {
  return PROVIDERS.filter((p) => supports(p, cap));
}
