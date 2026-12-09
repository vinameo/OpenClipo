import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Group, Layer, Line, Rect, Stage, Text } from "react-konva";
import { PanelHeader } from "@/components/ui/misc";
import { useResolvedTheme } from "@/lib/theme";
import { formatSeconds } from "@/lib/utils";
import { useProject } from "@/store/project";

const PX_PER_SEC = 24;
const TRACK_H = 34;
const RULER_H = 18;
const LABEL_W = 70;

/** Timeline drawn with Konva: scenes as clips, width = duration. Click to select. */
export function Timeline() {
  const { t } = useTranslation();
  useResolvedTheme((s) => s.resolved);
  const { project, selectedSceneId, selectScene } = useProject();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const tracks = [t("timeline.trackVideo"), t("timeline.trackVoice"), t("timeline.trackMusic")] as const;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const total = project.scenes.reduce((t, s) => t + s.durationSec, 0);
  const contentW = Math.max(width, LABEL_W + (total + 10) * PX_PER_SEC);
  const height = RULER_H + tracks.length * (TRACK_H + 4) + 6;
  const css = getComputedStyle(document.documentElement);
  const color = (v: string) => css.getPropertyValue(v).trim();

  let tOffset = 0;
  const clips = project.scenes.map((s, i) => {
    const x = LABEL_W + tOffset * PX_PER_SEC;
    tOffset += s.durationSec;
    return { s, i, x, w: s.durationSec * PX_PER_SEC - 2 };
  });

  return (
    <div className="flex h-full flex-col bg-card">
      <PanelHeader title={t("timeline.header", { duration: formatSeconds(total) })} />
      <div ref={box} className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
        <Stage width={contentW} height={height}>
          <Layer>
            {Array.from({ length: Math.ceil(total + 10) }, (_, sec) => (
              <Group key={sec} x={LABEL_W + sec * PX_PER_SEC}>
                <Line points={[0, sec % 5 ? 12 : 6, 0, RULER_H]} stroke={color("--border")} strokeWidth={1} />
                {sec % 5 === 0 && <Text text={formatSeconds(sec)} x={3} y={2} fontSize={10} fill={color("--muted-foreground")} />}
              </Group>
            ))}
            {tracks.map((name, ti) => (
              <Text key={ti} text={name} x={8} y={RULER_H + ti * (TRACK_H + 4) + 11} fontSize={11} fill={color("--muted-foreground")} />
            ))}
            {clips.map(({ s, i, x, w }) => {
              const sel = s.id === selectedSceneId;
              return (
                <Group key={s.id} onClick={() => selectScene(s.id)} onTap={() => selectScene(s.id)}>
                  <Rect x={x} y={RULER_H + 2} width={w} height={TRACK_H} cornerRadius={4}
                    fill={s.video ? color("--primary") : s.image ? color("--secondary") : color("--background")}
                    opacity={s.video ? 0.55 : 1}
                    stroke={sel ? color("--foreground") : color("--border")} strokeWidth={sel ? 2 : 1} />
                  <Text text={`${i + 1}. ${s.title}`} x={x + 6} y={RULER_H + 13} width={w - 10} fontSize={11} wrap="none" ellipsis fill={color("--foreground")} />
                  {s.voice && (
                    <Rect x={x} y={RULER_H + TRACK_H + 6} width={w} height={TRACK_H} cornerRadius={4} fill={color("--success")} opacity={0.35} />
                  )}
                </Group>
              );
            })}
          </Layer>
        </Stage>
      </div>
    </div>
  );
}
