import { CheckCircle2, ExternalLink, KeyRound, Loader2, Monitor, Moon, Sun, X, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { core, isTauri, secrets, type FfmpegInfo, type FlowServerInfo, type GeminiServerInfo, type VoiceServerInfo } from "@/lib/tauri";
import { PROVIDERS } from "@/providers/registry";
import type { AiProvider, HealthResult } from "@/providers/types";
import { useSettings, type ThemeMode } from "@/store/settings";

const PROVIDER_NOTE_KEYS = {
  flowkit: "providers.flowkit.note",
  "gemini-kit": "providers.geminiKit.note",
  "voice-kit": "providers.voiceKit.note",
  gemini: "providers.gemini.note",
} as const;

type ServerCheck<T> = { kind: "loading" } | { kind: "desktopOnly" } | { kind: "ok"; data: T } | { kind: "error"; error: string };

function ProviderRow({ p }: { p: AiProvider }) {
  const { t } = useTranslation();
  const { baseUrls, setBaseUrl } = useSettings();
  const [key, setKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [health, setHealth] = useState<HealthResult | "checking" | null>(null);
  const planned = p.info.status === "planned";
  const noteKey = PROVIDER_NOTE_KEYS[p.info.id as keyof typeof PROVIDER_NOTE_KEYS];

  useEffect(() => {
    if (p.info.needsKey) void secrets.get(p.info.id).then((k) => setHasKey(!!k));
  }, [p.info.id, p.info.needsKey]);

  const check = async () => {
    setHealth("checking");
    try {
      const apiKey = p.info.needsKey ? await secrets.get(p.info.id) : null;
      setHealth(await p.health({ baseUrl: baseUrls[p.info.id] || p.info.defaultBaseUrl, apiKey }));
    } catch (e) {
      setHealth({ ok: false, detail: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="rounded-lg border border-border bg-background/40 p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="font-medium">{p.info.name}</span>
        <Badge variant={p.info.kind === "local-kit" ? "primary" : "soft"}>{p.info.kind === "local-kit" ? t("settings.kindLocalKit") : t("settings.kindCloud")}</Badge>
        {planned && <Badge variant="warning">{t("settings.plannedBadge")}</Badge>}
        <span className="flex-1 text-[11px] text-muted-foreground">{Object.keys(p.info.models).join(" · ")}</span>
        {p.info.docsUrl && (
          <a href={p.info.docsUrl} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground" aria-label={t("settings.docsAria")}>
            <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      {noteKey && <p className="mb-2 text-[11px] text-muted-foreground">{t(noteKey)}</p>}
      {!planned && (
        <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          <div>
            <Label>{t("settings.apiBaseUrl")}</Label>
            <Input value={baseUrls[p.info.id] ?? ""} placeholder={p.info.defaultBaseUrl} onChange={(e) => setBaseUrl(p.info.id, e.target.value)} />
          </div>
          {p.info.needsKey ? (
            <div>
              <Label>{t("settings.apiKeyLabel")} {hasKey && <span className="text-success">{t("settings.apiKeySaved")}</span>}</Label>
              <div className="flex gap-1">
                <Input type="password" value={key} placeholder={hasKey ? "••••••••" : t("settings.apiKeyPlaceholder")} onChange={(e) => setKey(e.target.value)} />
                <Button size="icon" disabled={!key} title={t("settings.saveKeychainTitle")} onClick={async () => { await secrets.set(p.info.id, key.trim()); setKey(""); setHasKey(true); }}>
                  <KeyRound />
                </Button>
              </div>
            </div>
          ) : (
            <div className="pb-2 text-[11px] text-muted-foreground">{t("settings.noKeyNeeded")}</div>
          )}
          <Button onClick={check} disabled={health === "checking"}>
            {health === "checking" ? <Loader2 className="animate-spin" /> : t("settings.check")}
          </Button>
        </div>
      )}
      {health && health !== "checking" && (
        <div className={`mt-2 flex items-center gap-1.5 text-[12px] ${health.ok ? "text-success" : "text-destructive"}`}>
          {health.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />} {health.detail}
        </div>
      )}
    </div>
  );
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { theme, setTheme } = useSettings();
  const [ffmpegState, setFfmpegState] = useState<ServerCheck<FfmpegInfo>>({ kind: "loading" });
  const [voiceState, setVoiceState] = useState<ServerCheck<VoiceServerInfo>>({ kind: "loading" });
  const [geminiState, setGeminiState] = useState<ServerCheck<GeminiServerInfo>>({ kind: "loading" });
  const [flowState, setFlowState] = useState<ServerCheck<FlowServerInfo>>({ kind: "loading" });

  useEffect(() => {
    if (!isTauri()) {
      setFfmpegState({ kind: "desktopOnly" });
      setVoiceState({ kind: "desktopOnly" });
      setGeminiState({ kind: "desktopOnly" });
      setFlowState({ kind: "desktopOnly" });
      return;
    }
    core.ffmpegInfo().then(
      (data) => setFfmpegState({ kind: "ok", data }),
      (e) => setFfmpegState({ kind: "error", error: String(e) }),
    );
    core.voiceServerInfo().then(
      (data) => setVoiceState({ kind: "ok", data }),
      (e) => setVoiceState({ kind: "error", error: String(e) }),
    );
    core.geminiServerInfo().then(
      (data) => setGeminiState({ kind: "ok", data }),
      (e) => setGeminiState({ kind: "error", error: String(e) }),
    );
    core.flowServerInfo().then(
      (data) => setFlowState({ kind: "ok", data }),
      (e) => setFlowState({ kind: "error", error: String(e) }),
    );
  }, []);

  const formatCommon = <T,>(state: ServerCheck<T>, format: (data: T) => string): string => {
    if (state.kind === "loading") return "…";
    if (state.kind === "desktopOnly") return t("settings.desktopOnly");
    if (state.kind === "error") return state.error;
    return format(state.data);
  };

  const ffmpeg = formatCommon(ffmpegState, (i) => `${i.version} (${i.path})`);
  const voiceSrv = formatCommon(voiceState, (v) =>
    t("settings.voiceServerDetail", {
      status: v.running ? t("settings.serverRunning") : t("settings.serverStopped"),
      baseUrl: v.baseUrl,
      engine: v.engine,
      envSource: v.envSource,
    }),
  );
  const geminiSrv = formatCommon(geminiState, (g) =>
    t("settings.geminiServerDetail", {
      status: g.running ? t("settings.serverRunning") : t("settings.serverStopped"),
      baseUrl: g.baseUrl,
      wsPort: g.wsPort,
      ext: g.extensionConnected ? t("settings.extConnected") : t("settings.extDisconnected"),
      engine: g.engine,
    }),
  );
  const flowSrv = formatCommon(flowState, (f) =>
    t("settings.flowServerDetail", {
      status: f.running ? t("settings.serverRunning") : t("settings.serverStopped"),
      baseUrl: f.baseUrl,
      wsPort: f.wsPort,
      ext: f.extensionConnected ? t("settings.extConnected") : t("settings.extDisconnected"),
      flowType: f.flowType,
      engine: f.engine,
    }),
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-3xl flex-col rounded-xl border border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="text-sm font-semibold">{t("settings.title")}</div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t("settings.closeAria")}><X /></Button>
        </div>
        <div className="space-y-2 overflow-auto p-4">
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/40 p-3">
            <div>
              <Label className="mb-0">{t("settings.theme")}</Label>
            </div>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={theme}
              onValueChange={(v) => {
                if (v) setTheme(v as ThemeMode);
              }}
              aria-label={t("settings.theme")}
            >
              <ToggleGroupItem value="light"><Sun className="size-3.5" /> {t("settings.themeLight")}</ToggleGroupItem>
              <ToggleGroupItem value="dark"><Moon className="size-3.5" /> {t("settings.themeDark")}</ToggleGroupItem>
              <ToggleGroupItem value="system"><Monitor className="size-3.5" /> {t("settings.themeSystem")}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/40 p-3">
            <div>
              <Label className="mb-0">{t("settings.language")}</Label>
            </div>
            <LanguageSwitch />
          </div>
          <p className="text-[12px] text-muted-foreground">{t("settings.keychainNote")}</p>
          {PROVIDERS.map((p) => <ProviderRow key={p.info.id} p={p} />)}
          <div className="rounded-lg border border-border p-3 text-[12px] space-y-1">
            <div><span className="font-medium">ffmpeg:</span> <span className="text-muted-foreground">{ffmpeg}</span></div>
            <div><span className="font-medium">voice-colab (Python sidecar):</span> <span className="text-muted-foreground">{voiceSrv}</span></div>
            <div><span className="font-medium">gemini (Python sidecar):</span> <span className="text-muted-foreground">{geminiSrv}</span></div>
            <div><span className="font-medium">flow (Python sidecar):</span> <span className="text-muted-foreground">{flowSrv}</span></div>
          </div>
        </div>
      </div>
    </div>
  );
}
