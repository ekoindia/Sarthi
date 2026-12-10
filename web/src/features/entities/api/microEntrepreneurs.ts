import { apiRequest } from './http';
import type { Channel, ListResponse, MEStatus, MicroEntrepreneur, MicroEntrepreneurInput } from '../types';

export interface MicroEntrepreneurFilters {
  business_id?: string;
  business_ids?: string[];
  status?: MEStatus;
  tier?: string;
  geo_state?: string;
  geo_city?: string;
  tag?: string[];
  preferred_channel?: Channel;
  q?: string;
  cursor?: string;
  limit?: number;
}

const PATH = '/micro-entrepreneurs';

export function listMicroEntrepreneurs(
  filters: MicroEntrepreneurFilters = {},
): Promise<ListResponse<MicroEntrepreneur>> {
  return apiRequest(PATH, { query: filters as Record<string, string> });
}

export function getMicroEntrepreneur(id: string): Promise<MicroEntrepreneur> {
  return apiRequest(`${PATH}/${id}`);
}

export function createMicroEntrepreneur(input: MicroEntrepreneurInput): Promise<MicroEntrepreneur> {
  return apiRequest(PATH, { method: 'POST', body: input });
}

export function updateMicroEntrepreneur(
  id: string,
  patch: Partial<MicroEntrepreneurInput>,
): Promise<MicroEntrepreneur> {
  return apiRequest(`${PATH}/${id}`, { method: 'PATCH', body: patch });
}

/**
 * Soft-delete: `deleted_at` set, `status -> inactive` (functional-spec §2).
 * With active dependent Goals, the server's DELETE only PREVIEWS the
 * dependent count unless `?confirm=true` is sent — without it, this call
 * silently no-ops (200 OK, nothing deactivated) whenever the partner has
 * any active Goal. The UI already gets its own confirmation via
 * `window.confirm()` before calling this, so that gate is always satisfied.
 */
export function deactivateMicroEntrepreneur(id: string): Promise<void> {
  return apiRequest(`${PATH}/${id}`, { method: 'DELETE', query: { confirm: true } });
}

export const microEntrepreneursBulkUploadPath = PATH;
