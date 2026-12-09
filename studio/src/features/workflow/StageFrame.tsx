import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { STAGES } from "./stages";
import type { StageId } from "@/store/types";

/** Common header for each step: title, hint, and the step's AI pickers/actions. */
export function StageFrame({ id, actions, children }: { id: StageId; actions?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  const s = STAGES.find((x) => x.id === id)!;
  const Icon = s.icon;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Icon className="size-4 text-primary" />
          <div>
            <div className="text-sm font-semibold">{t(`stages.${id}.label`)}</div>
            <div className="text-[11px] text-muted-foreground">{t(`stages.${id}.hint`)}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}
