// Client for the two schedulers that actually produce/adjust Agent Plans —
// Agent Sweep and Insights (apps/server/src/entities/systemJobs). Same
// apiRequest wrapper every other entity API uses.
import { apiRequest } from '../../entities/api/http';

const BASE = '/system-jobs';

export type SystemJobCadence = 'daily' | 'manual';

export interface SystemJob {
  job_name: string;
  label: string;
  description: string;
  enabled: boolean;
  cadence: SystemJobCadence;
  time_of_day: string | null;
  last_run_started_at: string | null;
  // Real per-run outcome (db/migrations/0032) — populated by both the
  // scheduler's own tick and a manual "Run now" as of 2026-08-31. `null`
  // means no outcome has been recorded yet (e.g. never run since this
  // wiring shipped). `false` means the run resolved but was NOT healthy —
  // for Insights specifically, that includes a resolved run whose failure
  // RATIO crossed the alert threshold, not just a thrown exception.
  last_run_ok: boolean | null;
  last_run_error: string | null;
  last_run_finished_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

export interface SystemJobPatch {
  enabled?: boolean;
  cadence?: SystemJobCadence;
  time_of_day?: string | null;
}

export function listSystemJobs(): Promise<{ data: SystemJob[] }> {
  return apiRequest(BASE);
}

export function updateSystemJob(jobName: string, patch: SystemJobPatch): Promise<SystemJob> {
  return apiRequest(`${BASE}/${jobName}`, { method: 'PATCH', body: patch });
}

export function runSystemJob(jobName: string): Promise<Record<string, unknown>> {
  return apiRequest(`${BASE}/${jobName}/run`, { method: 'POST' });
}
