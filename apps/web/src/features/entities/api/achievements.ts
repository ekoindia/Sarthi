import { apiRequest } from './http';
import type {
  Achievement,
  AchievementCorrectionInput,
  AchievementInput,
  AchievementProductCsp,
  AchievementsSummary,
  EventSource,
  ListResponse,
} from '../types';

export interface AchievementFilters {
  business_id?: string;
  business_ids?: string[];
  goal_id?: string;
  micro_entrepreneur_id?: string;
  occurred_on_from?: string;
  occurred_on_to?: string;
  source?: EventSource;
  cursor?: string;
  limit?: number;
}

const PATH = '/achievements';

export function listAchievements(filters: AchievementFilters = {}): Promise<ListResponse<Achievement>> {
  return apiRequest(PATH, { query: filters as Record<string, string> });
}

export function getAchievement(id: string): Promise<Achievement> {
  return apiRequest(`${PATH}/${id}`);
}

export interface AchievementSummaryFilters {
  business_id?: string;
  business_ids?: string[] | 'all';
}

export function getAchievementsSummary(filters: AchievementSummaryFilters = {}): Promise<AchievementsSummary> {
  return apiRequest(`${PATH}/summary`, { query: filters as Record<string, string> });
}

export function getAchievementsProductCsps(
  productActivityId: string,
  filters: AchievementSummaryFilters = {},
): Promise<{ data: AchievementProductCsp[] }> {
  return apiRequest(`${PATH}/summary/${productActivityId}`, { query: filters as Record<string, string> });
}

/** Upserts on (goal_id, occurred_on) — see functional-spec §5.4 dedupe rule. */
export function recordAchievement(input: AchievementInput): Promise<Achievement> {
  return apiRequest(PATH, { method: 'POST', body: input });
}

/** Only while the goal's current period is open; otherwise 409 period_closed. */
export function updateAchievement(id: string, patch: Partial<AchievementInput>): Promise<Achievement> {
  return apiRequest(`${PATH}/${id}`, { method: 'PATCH', body: patch });
}

/** Operator-only historical correction for a closed period / terminal Goal (functional-spec §5.6). */
export function correctAchievement(
  id: string,
  input: AchievementCorrectionInput,
): Promise<{ superseded_event: { id: string; superseded_at: string }; new_event: Achievement; correction_log_id: string }> {
  return apiRequest(`${PATH}/${id}/corrections`, { method: 'POST', body: input });
}

export const achievementsBulkUploadPath = PATH;
