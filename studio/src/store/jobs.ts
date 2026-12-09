import { create } from "zustand";
import { i18n } from "@/i18n";
import { uid } from "@/lib/utils";

export type JobState = "running" | "done" | "error" | "cancelled";

export interface Job {
  id: string;
  label: string;
  providerId: string;
  state: JobState;
  message: string;
  ratio?: number;
  startedAt: number;
  controller: AbortController;
}

interface JobsState {
  jobs: Job[];
  start(label: string, providerId: string): Job;
  update(id: string, patch: Partial<Job>): void;
  cancel(id: string): void;
  clearFinished(): void;
}

export const useJobs = create<JobsState>((set, get) => ({
  jobs: [],
  start(label, providerId) {
    const job: Job = { id: uid("job"), label, providerId, state: "running", message: i18n.t("jobs.submitting"), startedAt: Date.now(), controller: new AbortController() };
    set((s) => ({ jobs: [job, ...s.jobs].slice(0, 50) }));
    return job;
  },
  update: (id, patch) => set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) })),
  cancel(id) {
    get().jobs.find((j) => j.id === id)?.controller.abort();
    get().update(id, { state: "cancelled", message: i18n.t("jobs.cancelled") });
  },
  clearFinished: () => set((s) => ({ jobs: s.jobs.filter((j) => j.state === "running") })),
}));
