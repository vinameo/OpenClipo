import { Download, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/misc";
import { formatSeconds } from "@/lib/utils";
import { useRun } from "@/lib/useRun";
import { exportFilm } from "@/services/assets";
import { useProject } from "@/store/project";
import { SceneThumb } from "../storyboard/SceneThumb";
import { StageFrame } from "../workflow/StageFrame";

/** Simple sequential preview: each scene plays its video, or shows its still for durationSec. */
export function FilmStage() {
  const { t } = useTranslation();
  const { project, selectedSceneId, selectScene } = useProject();
  const scenes = project.scenes;
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const exp = useRun();

  const idx = Math.max(0, scenes.findIndex((s) => s.id === selectedSceneId));
  const current = scenes[idx];
  const total = scenes.reduce((t, s) => t + s.durationSec, 0);

  useEffect(() => {
    clearTimeout(timer.current);
    if (!playing || !current) return;
    timer.current = setTimeout(() => {
      const next = scenes[idx + 1];
      if (next) selectScene(next.id);
      else setPlaying(false);
    }, current.durationSec * 1000);
    return () => clearTimeout(timer.current);
  }, [playing, idx, current, scenes, selectScene]);

  const onExport = () =>
    exp.run(async () => {
      try {
        const out = await exportFilm(setStatus);
        setStatus(t("film.exportedStatus", { path: out }));
        await revealItemInDir(out);
      } catch (e) {
        setStatus(e instanceof Error ? e.message : String(e));
        throw e;
      }
    });

  return (
    <StageFrame
      id="production"
      actions={
        <>
          <span className="text-[12px] text-muted-foreground">{t("film.scenesSummary", { count: scenes.length, duration: formatSeconds(total) })}</span>
          <Button variant="default" disabled={exp.busy || scenes.length === 0} onClick={onExport}>
            <Download /> {exp.busy ? t("film.exporting") : t("film.exportMp4")}
          </Button>
        </>
      }
    >
      {!current ? (
        <Empty title={t("film.emptyTitle")} hint={t("film.emptyHint")} />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-4">
          <SceneThumb key={current.id} scene={current} ar={project.aspectRatio} preferVideo className="max-h-[60vh] w-auto max-w-full" />
          <div className="flex items-center gap-3">
            <Button size="icon" onClick={() => setPlaying((p) => !p)} aria-label={playing ? t("film.pause") : t("film.play")}>
              {playing ? <Pause /> : <Play />}
            </Button>
            <span className="text-[12px] text-muted-foreground">
              {t("film.sceneCounter", { current: idx + 1, total: scenes.length, title: current.title })}
            </span>
          </div>
          {current.narration && <p className="max-w-2xl text-center text-[13px] italic text-muted-foreground">“{current.narration}”</p>}
          {status && <p className="text-[12px] text-muted-foreground">{status}</p>}
        </div>
      )}
    </StageFrame>
  );
}
