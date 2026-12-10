// Thin resource functions over the shared `apiRequest` wrapper — same
// pattern as features/jobs/api/jobs.ts.
import { apiRequest } from '../../entities/api/http';
import type { SheetSync, SheetSyncInput, SheetSyncRun, SheetSyncRunDetail, SheetSyncRunResult } from '../types';

const BASE = '/sheet-syncs';

export function listSheetSyncs(filters: { business_id?: string }): Promise<{ data: SheetSync[] }> {
  return apiRequest(BASE, { query: filters });
}

export function getSheetSync(id: string): Promise<SheetSync> {
  return apiRequest(`${BASE}/${id}`);
}

export function createSheetSync(input: SheetSyncInput): Promise<SheetSync> {
  return apiRequest(BASE, { method: 'POST', body: input });
}

export function updateSheetSync(id: string, patch: Partial<SheetSyncInput>): Promise<SheetSync> {
  return apiRequest(`${BASE}/${id}`, { method: 'PATCH', body: patch });
}

export function deleteSheetSync(id: string): Promise<SheetSync> {
  return apiRequest(`${BASE}/${id}`, { method: 'DELETE' });
}

export function runSheetSync(id: string): Promise<SheetSyncRunResult> {
  return apiRequest(`${BASE}/${id}/run`, { method: 'POST' });
}

export function listSheetSyncRuns(id: string): Promise<{ data: SheetSyncRun[] }> {
  return apiRequest(`${BASE}/${id}/runs`);
}

export function listSheetSyncRunDetails(id: string, runId: string): Promise<{ data: SheetSyncRunDetail[] }> {
  return apiRequest(`${BASE}/${id}/runs/${runId}/details`);
}
