import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Save, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { isTauri } from "@/lib/tauri";
import { useProject } from "@/store/project";
import { STAGES } from "@/features/workflow/stages";

/** Top bar: brand, the five-step stepper, open/save, settings. */
export function TopBar({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const { project, stage, setStage, dirty, save, open: openProject, createOnDisk } = useProject();

  const onOpen = async () => {
    const dir = await open({ directory: true, title: t("topbar.openProjectDialog") });
    if (typeof dir === "string") await openProject(dir);
  };
  const onSave = async () => {
    if (project.root || !isTauri()) return save();
    const parent = await open({ directory: true, title: t("topbar.saveProjectDialog") });
    if (typeof parent === "string") await createOnDisk(parent, project.name);
  };

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-card px-3" data-tauri-drag-region>
      <div className="flex items-center gap-2 pr-2 font-semibold">
        <BrandLogo className="size-5" />
        OpenClipo
      </div>
      <nav className="flex flex-1 items-center justify-center gap-1">
        {STAGES.map((s, i) => {
          const Icon = s.icon;
          return (
            <button
              key={s.id}
              onClick={() => setStage(s.id)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]",
                stage === s.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />
              {t(`stages.${s.id}.label`)}
              {i < STAGES.length - 1 && <span className="sr-only">{t("topbar.nextStepSr")}</span>}
            </button>
          );
        })}
      </nav>
      <div className="flex items-center gap-1">
        {isTauri() && (
          <Button variant="ghost" size="sm" onClick={onOpen}><FolderOpen /> {t("topbar.open")}</Button>
        )}
        <Button variant="ghost" size="sm" onClick={onSave} title={project.root || t("topbar.saveFolderTitle")}>
          <Save /> {project.root || !isTauri() ? (dirty ? t("topbar.saveDirty") : t("topbar.saved")) : t("topbar.saveFolderTitle")}
        </Button>
        <Button variant="ghost" size="icon" onClick={onSettings} aria-label={t("topbar.settings")}><Settings /></Button>
      </div>
    </header>
  );
}
