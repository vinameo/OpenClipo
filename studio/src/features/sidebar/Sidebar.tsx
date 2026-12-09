import { CheckCircle2, Circle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PanelHeader } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { useProject } from "@/store/project";
import type { Project, StageId } from "@/store/types";
import { STAGES } from "../workflow/stages";

function stageDone(id: StageId, p: Project): boolean {
  switch (id) {
    case "idea": return !!p.idea.expanded.trim();
    case "script": return !!p.script.trim();
    case "storyboard": return p.scenes.length > 0;
    case "images": return p.scenes.length > 0 && p.scenes.every((s) => s.image);
    case "motion": return p.scenes.length > 0 && p.scenes.every((s) => s.video);
    case "film": return false;
  }
}

/** Left panel: project name, the six steps with progress, and the scene list. */
export function Sidebar() {
  const { t } = useTranslation();
  const { project, stage, setStage, patch, selectedSceneId, selectScene } = useProject();
  return (
    <div className="flex h-full flex-col bg-card">
      <div className="border-b border-border p-3">
        <input
          className="w-full bg-transparent text-sm font-semibold focus:outline-none"
          value={project.name}
          onChange={(e) => patch({ name: e.target.value })}
          aria-label={t("sidebar.projectNameAria")}
        />
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={project.root}>
          {project.root || t("sidebar.notSavedToFolder")}
        </div>
      </div>
      <PanelHeader title={t("sidebar.workflow")} />
      <nav className="p-1.5">
        {STAGES.map((s, i) => {
          const done = stageDone(s.id, project);
          return (
            <button
              key={s.id}
              onClick={() => setStage(s.id)}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left",
                stage === s.id ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              {done ? <CheckCircle2 className="size-3.5 text-success" /> : <Circle className="size-3.5" />}
              <span className="text-[11px] tabular-nums">{i + 1}</span>
              <span className="flex-1">{t(`stages.${s.id}.label`)}</span>
            </button>
          );
        })}
      </nav>
      <PanelHeader title={t("sidebar.scenesCount", { count: project.scenes.length })} />
      <div className="min-h-0 flex-1 overflow-auto p-1.5">
        {project.scenes.map((s, i) => (
          <button
            key={s.id}
            onClick={() => selectScene(s.id)}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px]",
              selectedSceneId === s.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary",
            )}
          >
            <span className="w-5 text-right tabular-nums">{i + 1}</span>
            <span className="flex-1 truncate">{s.title}</span>
            <span className={cn("size-1.5 rounded-full", s.video ? "bg-success" : s.image ? "bg-primary" : "bg-border")} />
          </button>
        ))}
      </div>
    </div>
  );
}
