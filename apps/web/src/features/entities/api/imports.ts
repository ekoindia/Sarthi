import { apiRequest, apiUpload } from './http';
import type {
  ImportBatch,
  ImportCommitResult,
  ImportRow,
  ImportEntityType,
  ListResponse,
} from '../types';

/**
 * Shared bulk-upload / import-batch mechanics (docs/specs/api-contract.md §6).
 * One mechanism for all five importable entities — collection-specific modules
 * call `uploadFile` with their own `/bulk-upload` path, then share everything
 * below it (status polling, per-row results, commit, discard).
 */

export function uploadFile(
  collectionPath: string,
  file: File,
  businessId: string | undefined,
): Promise<{ import_batch: ImportBatch }> {
  return apiUpload(`${collectionPath}/bulk-upload`, file, { business_id: businessId });
}

export function getImportBatch(batchId: string): Promise<ImportBatch> {
  return apiRequest(`/imports/${batchId}`);
}

export function getImportRows(
  batchId: string,
  rowStatus?: ImportRow['row_status'],
  cursor?: string,
): Promise<ListResponse<ImportRow>> {
  return apiRequest(`/imports/${batchId}/rows`, { query: { row_status: rowStatus, cursor } });
}

export function commitImportBatch(
  batchId: string,
  rowNumbers?: number[],
): Promise<{ job: { id: string; status: string } }> {
  return apiRequest(`/imports/${batchId}/commit`, {
    method: 'POST',
    body: rowNumbers ? { row_numbers: rowNumbers } : {},
  });
}

export function discardImportBatch(batchId: string): Promise<void> {
  return apiRequest(`/imports/${batchId}`, { method: 'DELETE' });
}

export function getJob(jobId: string): Promise<{
  id: string;
  type: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'partially_succeeded';
  result: ImportCommitResult | Record<string, unknown> | null;
  error: string | null;
}> {
  return apiRequest(`/jobs/${jobId}`);
}

export const ENTITY_LABEL: Record<ImportEntityType, string> = {
  business: 'Business',
  micro_entrepreneur: 'Micro-entrepreneur',
  product_activity: 'Product / Activity',
  goal: 'Goal',
  achievement: 'Achievement',
};
