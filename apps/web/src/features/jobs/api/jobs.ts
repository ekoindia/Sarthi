// Thin resource functions over the shared `apiRequest` wrapper (already
// generic — reused as-is rather than duplicating a second fetch client).
import { apiRequest } from '../../entities/api/http';
import type { ApiFieldError } from '../../entities/types';
import type { Job, JobInput, JobRun, JobRunAlert, RunResult } from '../types';

const BASE = '/playbooks';

export function listJobs(filters: { business_id?: string }): Promise<{ data: Job[] }> {
  return apiRequest(BASE, { query: filters });
}

export function getJob(id: string): Promise<Job> {
  return apiRequest(`${BASE}/${id}`);
}

export function createJob(input: JobInput): Promise<Job> {
  return apiRequest(BASE, { method: 'POST', body: input });
}

export function updateJob(id: string, patch: Partial<JobInput>): Promise<Job> {
  return apiRequest(`${BASE}/${id}`, { method: 'PATCH', body: patch });
}

export function deleteJob(id: string): Promise<Job> {
  return apiRequest(`${BASE}/${id}`, { method: 'DELETE' });
}

export function runJob(id: string): Promise<RunResult> {
  return apiRequest(`${BASE}/${id}/run`, { method: 'POST' });
}

export function listJobRuns(id: string): Promise<{ data: JobRun[] }> {
  return apiRequest(`${BASE}/${id}/runs`);
}

export function listJobRunAlerts(id: string, runId: string): Promise<{ data: JobRunAlert[] }> {
  return apiRequest(`${BASE}/${id}/runs/${runId}/alerts`);
}

// Turns a free-text description into a Job draft via whatever LLM provider is
// already configured under Settings → LLM Provider — never persists anything.
// `field_errors` may come back alongside `draft` if the model's output didn't
// fully pass validation; the draft is still returned so the form can show it
// with those errors for the user to fix, rather than failing outright.
export function draftJob(description: string): Promise<{ draft: JobInput; field_errors?: ApiFieldError[] }> {
  return apiRequest(`${BASE}/draft`, { method: 'POST', body: { description } });
}
