import { apiRequest } from './http';
import type { ListResponse, ProductActivity, ProductActivityInput, ProductKind } from '../types';

export interface ProductActivityFilters {
  business_id?: string;
  business_ids?: string[];
  kind?: ProductKind;
  is_active?: boolean;
  q?: string;
  cursor?: string;
  limit?: number;
}

const PATH = '/products-activities';

export function listProductsActivities(
  filters: ProductActivityFilters = {},
): Promise<ListResponse<ProductActivity>> {
  return apiRequest(PATH, { query: filters as Record<string, string> });
}

export function getProductActivity(id: string): Promise<ProductActivity> {
  return apiRequest(`${PATH}/${id}`);
}

export function createProductActivity(input: ProductActivityInput): Promise<ProductActivity> {
  return apiRequest(PATH, { method: 'POST', body: input });
}

export function updateProductActivity(
  id: string,
  patch: Partial<ProductActivityInput>,
): Promise<ProductActivity> {
  return apiRequest(`${PATH}/${id}`, { method: 'PATCH', body: patch });
}

/** Soft-delete: `is_active -> false`. Existing Goals keep functioning (api-contract §3). */
export function deactivateProductActivity(id: string): Promise<void> {
  return apiRequest(`${PATH}/${id}`, { method: 'DELETE' });
}

export const productsActivitiesBulkUploadPath = PATH;
