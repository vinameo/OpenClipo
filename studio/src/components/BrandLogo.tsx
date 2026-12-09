import logoUrl from "../../src-tauri/icons/128x128.png";
import { cn } from "@/lib/utils";

/** OpenClipo brand logo. Decorative: always paired with the "OpenClipo" wordmark, so alt is empty. */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <img
      src={logoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("select-none", className)}
    />
  );
}
