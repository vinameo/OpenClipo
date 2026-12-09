import { useTranslation } from "react-i18next";
import { Select } from "@/components/ui/field";
import { getProvider, providersFor } from "@/providers/registry";
import type { Capability } from "@/providers/types";
import { useProject } from "@/store/project";

const CAP_LABEL_KEYS = {
  text: "settings.capText",
  image: "settings.capImage",
  video: "settings.capVideo",
  speech: "settings.capSpeech",
  music: "settings.capMusic",
} as const satisfies Record<Capability, string>;

/** "Which AI does this step use?" Provider + model, saved per project. */
export function ProviderPicker({ cap }: { cap: Capability }) {
  const { t } = useTranslation();
  const choice = useProject((s) => s.project.providers[cap]);
  const setProvider = useProject((s) => s.setProvider);
  const options = providersFor(cap);
  const current = choice ? getProvider(choice.providerId) : options[0];
  const models = current?.info.models[cap] ?? [];

  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[11px] text-muted-foreground">{t(CAP_LABEL_KEYS[cap])}:</span>
      <Select
        className="h-7 w-44"
        value={choice?.providerId ?? ""}
        onChange={(e) => {
          const p = getProvider(e.target.value);
          setProvider(cap, { providerId: p.info.id, model: p.info.models[cap]?.[0] ?? "" });
        }}
      >
        {options.map((p) => (
          <option key={p.info.id} value={p.info.id}>
            {p.info.name}
          </option>
        ))}
      </Select>
      <input
        className="h-7 w-40 rounded-md border border-border bg-background px-2 text-[12px]"
        list={`models-${cap}-${choice?.providerId}`}
        value={choice?.model ?? ""}
        onChange={(e) => choice && setProvider(cap, { ...choice, model: e.target.value })}
        title={t("settings.modelInputTitle")}
      />
      <datalist id={`models-${cap}-${choice?.providerId}`}>
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
    </div>
  );
}
