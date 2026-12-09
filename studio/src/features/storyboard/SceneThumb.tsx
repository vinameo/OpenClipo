import { ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AspectRatio } from "@/providers/types";
import type { Scene } from "@/store/types";

const AR: Record<AspectRatio, string> = { "16:9": "aspect-video", "9:16": "aspect-[9/16]", "1:1": "aspect-square", "4:3": "aspect-[4/3]", "3:4": "aspect-[3/4]" };

export function SceneThumb({ scene, ar, preferVideo = false, className }: { scene: Scene; ar: AspectRatio; preferVideo?: boolean; className?: string }) {
  return (
    <div className={cn("relative overflow-hidden rounded-md bg-background", AR[ar], className)}>
      {preferVideo && scene.video?.url ? (
        <video src={scene.video.url} className="size-full object-cover" controls preload="metadata" />
      ) : scene.image?.url ? (
        <img src={scene.image.url} className="size-full object-cover" alt={scene.title} />
      ) : (
        <div className="flex size-full items-center justify-center text-muted-foreground/50">
          <ImageIcon className="size-8" />
        </div>
      )}
    </div>
  );
}
