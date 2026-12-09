import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { GripVertical, LayoutGrid, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { useProject } from "@/store/project";
import type { Scene } from "@/store/types";
import { StageFrame } from "../workflow/StageFrame";
import { SceneThumb } from "./SceneThumb";

function SceneCard({ scene, index }: { scene: Scene; index: number }) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: scene.id });
  const { project, selectedSceneId, selectScene, removeScene } = useProject();
  const style = { transform: transform ? `translate(${transform.x}px, ${transform.y}px)` : undefined, transition };
  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={() => selectScene(scene.id)}
      className={cn(
        "group cursor-pointer rounded-lg border bg-card p-2 transition-shadow",
        selectedSceneId === scene.id ? "border-primary" : "border-border hover:border-muted-foreground/50",
        isDragging && "z-10 shadow-2xl",
      )}
    >
      <div className="mb-1.5 flex items-center gap-1">
        <button className="cursor-grab text-muted-foreground active:cursor-grabbing" {...attributes} {...listeners} aria-label={t("storyboard.dragToReorder")}>
          <GripVertical className="size-4" />
        </button>
        <span className="text-[11px] font-semibold text-muted-foreground">#{index + 1}</span>
        <span className="flex-1 truncate font-medium">{scene.title}</span>
        <span className="text-[11px] text-muted-foreground">{scene.durationSec}s</span>
        <button
          className="text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            if (confirm(t("storyboard.confirmDeleteScene", { title: scene.title }))) removeScene(scene.id);
          }}
          aria-label={t("storyboard.deleteScene")}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
      <SceneThumb scene={scene} ar={project.aspectRatio} />
      <p className="mt-1.5 line-clamp-3 text-[12px] text-muted-foreground">{scene.description || t("storyboard.noDescription")}</p>
    </div>
  );
}

export function StoryboardStage() {
  const { t } = useTranslation();
  const { project, addScene, moveScene } = useProject();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = project.scenes.map((s) => s.id);
    moveScene(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
  };

  return (
    <StageFrame id="storyboard" actions={<Button onClick={() => addScene()}><Plus /> {t("storyboard.addScene")}</Button>}>
      {project.scenes.length === 0 ? (
        <Empty icon={<LayoutGrid className="size-8" />} title={t("storyboard.emptyTitle")} hint={t("storyboard.emptyHint")} />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={project.scenes.map((s) => s.id)} strategy={rectSortingStrategy}>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 p-4">
              {project.scenes.map((s, i) => (
                <SceneCard key={s.id} scene={s} index={i} />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}
    </StageFrame>
  );
}
