import { apiRequest } from './http';
import type { Business, BusinessInput, ListResponse } from '../types';

export type { Business } from '../types';

export interface BusinessFilters {
  status?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

const PATH = '/businesses';

export function listBusinesses(filters: BusinessFilters = {}): Promise<ListResponse<Business>> {
  return apiRequest(PATH, { query: filters as Record<string, string> });
}

export function getBusiness(id: string): Promise<Business> {
  return apiRequest(`${PATH}/${id}`);
}

export function createBusiness(input: BusinessInput, idempotencyKey?: string): Promise<Business> {
  return apiRequest(PATH, { method: 'POST', body: input, idempotencyKey });
}

export function updateBusiness(id: string, patch: Partial<BusinessInput>): Promise<Business> {
  return apiRequest(`${PATH}/${id}`, { method: 'PATCH', body: patch });
}

/**
 * Archive (soft-delete) — Businesses are never hard-deleted (functional-spec §1.5).
 * The server's DELETE only PREVIEWS dependent counts unless `?confirm=true` is
 * sent — without it, this call is a silent no-op (200 OK, nothing archived).
 * The UI already gets its own confirmation via `window.confirm()` before calling
 * this, so that server-side confirmation gate is always satisfied here.
 */
export function archiveBusiness(id: string): Promise<void> {
  return apiRequest(`${PATH}/${id}`, { method: 'DELETE', query: { confirm: true } });
}

export const businessesBulkUploadPath = PATH;
