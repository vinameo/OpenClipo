import { CheckCircle2, Loader2, X, XCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useJobs } from "@/store/jobs";

/** Bottom status bar: running AI jobs, errors, cancel. */
export function JobsBar() {
  const { t } = useTranslation();
  const { jobs, cancel, clearFinished } = useJobs();
  const [open, setOpen] = useState(false);
  const running = jobs.filter((j) => j.state === "running");
  const last = jobs[0];

  return (
    <div className="relative flex h-7 shrink-0 items-center gap-3 border-t border-border bg-card px-3 text-[11px] text-muted-foreground">
      <button className="flex items-center gap-1.5 hover:text-foreground" onClick={() => setOpen((o) => !o)}>
        {running.length ? <Loader2 className="size-3 animate-spin text-primary" /> : <CheckCircle2 className="size-3" />}
        {running.length ? t("jobs.runningCount", { count: running.length }) : t("jobs.ready")}
      </button>
      {last && <span className={cn("truncate", last.state === "error" && "text-destructive")}>{last.label}: {last.message}</span>}
      {open && jobs.length > 0 && (
        <div className="absolute bottom-8 left-2 z-40 max-h-80 w-[28rem] overflow-auto rounded-lg border border-border bg-card p-2 shadow-2xl">
          <div className="mb-1 flex justify-between px-1">
            <span className="font-semibold">{t("jobs.title")}</span>
            <button className="hover:text-foreground" onClick={clearFinished}>{t("jobs.clearFinished")}</button>
          </div>
          {jobs.map((j) => (
            <div key={j.id} className="flex items-start gap-2 rounded px-1 py-1 hover:bg-secondary">
              {j.state === "running" ? <Loader2 className="mt-0.5 size-3 animate-spin" /> : j.state === "done" ? <CheckCircle2 className="mt-0.5 size-3 text-success" /> : <XCircle className="mt-0.5 size-3 text-destructive" />}
              <div className="min-w-0 flex-1">
                <div className="text-foreground">{j.label} <span className="text-muted-foreground">· {j.providerId}</span></div>
                <div className={cn("break-words", j.state === "error" && "text-destructive")}>{j.message}</div>
              </div>
              {j.state === "running" && <button onClick={() => cancel(j.id)} aria-label={t("jobs.cancelAria")}><X className="size-3" /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
