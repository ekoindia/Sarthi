import { apiRequest } from './http';
import type { Goal, GoalInput, GoalStatus, GoalType, ListResponse, Metric, PaceStatus, Priority } from '../types';

export interface GoalFilters {
  business_id?: string;
  business_ids?: string[];
  micro_entrepreneur_id?: string;
  product_activity_id?: string;
  goal_type?: GoalType;
  status?: GoalStatus;
  pace_status?: PaceStatus;
  metric?: Metric;
  priority?: Priority;
  due_before?: string;
  due_after?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

const PATH = '/goals';

export function listGoals(filters: GoalFilters = {}): Promise<ListResponse<Goal>> {
  return apiRequest(PATH, { query: filters as Record<string, string> });
}

export function getGoal(id: string): Promise<Goal> {
  return apiRequest(`${PATH}/${id}`);
}

export function createGoal(input: GoalInput): Promise<Goal> {
  return apiRequest(PATH, { method: 'POST', body: input });
}

export function updateGoal(id: string, patch: Partial<GoalInput>): Promise<Goal> {
  return apiRequest(`${PATH}/${id}`, { method: 'PATCH', body: patch });
}

/** Soft-delete: `status -> cancelled` (functional-spec §4.6 — terminal). */
export function cancelGoal(id: string): Promise<void> {
  return apiRequest(`${PATH}/${id}`, { method: 'DELETE' });
}

export const goalsBulkUploadPath = PATH;
