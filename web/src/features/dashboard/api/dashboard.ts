import { apiRequest } from '../../entities/api/http';
import type { ListResponse } from '../../entities/types';
import type {
  AgentActivityResponse,
  AgentEffectivenessResponse,
  OperationalHeadBrief,
  AgentPipelineOverview,
  AgentPipelineActivityResponse,
  AgentMapResponse,
  CspJourneyResponse,
  InsightRunDetail,
  InsightsOverviewResponse,
  DashboardFilters,
  DashboardGoalRow,
  DashboardSegment,
  DashboardSegmentInput,
  DashboardSummary,
  AgentPlanSummary,
  MessageLogDetail,
  MessageLogResponse,
  SaraDigestSummary,
  SaraDigestLogResponse,
  EricCommissionSummary,
  EricCommissionLogResponse,
  EyesInactivitySummary,
  EyesInactivityLogResponse,
  PlanStatusTotals,
  TrendMetric,
  TrendResponse,
} from '../types';

/**
 * Client for `docs/api-contract.md` §9 (Dashboards). Every list/summary/trend
 * endpoint shares the same filter vocabulary (functional-spec §7.2) — filters
 * are AND-combined server-side (§7.5 AC6), this client just forwards them.
 */

function toQuery(filters: DashboardFilters): Record<string, string | string[] | undefined> {
  return {
    business_id: filters.business_id,
    business_ids: filters.business_ids,
    product_activity_id: filters.product_activity_id,
    goal_type: filters.goal_type,
    pace_status: filters.pace_status,
    plan_status: filters.plan_status,
    channel: filters.channel,
    tag: filters.tag,
    tier: filters.tier,
    geo_state: filters.geo_state,
    period_from: filters.period_from,
    period_to: filters.period_to,
    segment_id: filters.segment_id,
  };
}

export function getDashboardSummary(filters: DashboardFilters): Promise<DashboardSummary> {
  return apiRequest('/dashboard/summary', { query: toQuery(filters) });
}

export function getAgentActivity(
  filters: DashboardFilters & { q?: string; cursor?: string; limit?: number },
): Promise<AgentActivityResponse> {
  return apiRequest('/dashboard/agent-activity', { query: { ...toQuery(filters), q: filters.q, cursor: filters.cursor, limit: filters.limit } });
}

export function getAgentEffectiveness(filters: DashboardFilters): Promise<AgentEffectivenessResponse> {
  return apiRequest('/dashboard/agent-effectiveness', { query: toQuery(filters) });
}

export function getOperationalBrief(filters: DashboardFilters): Promise<OperationalHeadBrief> {
  return apiRequest('/dashboard/operational-brief', { query: toQuery(filters) });
}

export function getAgentPipelineOverview(filters: DashboardFilters): Promise<AgentPipelineOverview> {
  return apiRequest('/dashboard/agent-pipeline-overview', { query: toQuery(filters) });
}

export function getAgentPipelineActivity(
  filters: DashboardFilters & { limit?: number },
): Promise<AgentPipelineActivityResponse> {
  return apiRequest('/dashboard/agent-pipeline-activity', { query: { ...toQuery(filters), limit: filters.limit } });
}

export function getAgentMap(filters: DashboardFilters): Promise<AgentMapResponse> {
  return apiRequest('/dashboard/agent-map', { query: toQuery(filters) });
}

export function getMessageLog(
  filters: DashboardFilters & {
    channel?: string;
    q?: string;
    status?: 'sent' | 'send_failed';
    source?: string;
    date?: string;
    cursor?: string;
    limit?: number;
  },
): Promise<MessageLogResponse> {
  return apiRequest('/dashboard/message-log', {
    query: {
      ...toQuery(filters),
      channel: filters.channel,
      q: filters.q,
      status: filters.status,
      source: filters.source,
      date: filters.date,
      cursor: filters.cursor,
      limit: filters.limit,
    },
  });
}

export function getMessageLogDetail(id: string, filters: DashboardFilters): Promise<MessageLogDetail> {
  return apiRequest(`/dashboard/message-log/${encodeURIComponent(id)}`, { query: toQuery(filters) });
}

export function getSaraDigestSummary(filters: DashboardFilters & { date?: string }): Promise<SaraDigestSummary> {
  return apiRequest('/dashboard/sara-digest-summary', { query: { ...toQuery(filters), date: filters.date } });
}

export function getSaraDigestLog(
  filters: DashboardFilters & { date?: string; status?: string; q?: string; cursor?: string; limit?: number },
): Promise<SaraDigestLogResponse> {
  return apiRequest('/dashboard/sara-digest-log', {
    query: { ...toQuery(filters), date: filters.date, status: filters.status, q: filters.q, cursor: filters.cursor, limit: filters.limit },
  });
}

export function getEricCommissionSummary(filters: DashboardFilters & { month?: string }): Promise<EricCommissionSummary> {
  return apiRequest('/dashboard/eric-commission-summary', { query: { ...toQuery(filters), month: filters.month } });
}

export function getEricCommissionLog(
  filters: DashboardFilters & { month?: string; status?: string; phase?: string; q?: string; cursor?: string; limit?: number },
): Promise<EricCommissionLogResponse> {
  return apiRequest('/dashboard/eric-commission-log', {
    query: {
      ...toQuery(filters),
      month: filters.month,
      status: filters.status,
      phase: filters.phase,
      q: filters.q,
      cursor: filters.cursor,
      limit: filters.limit,
    },
  });
}

export function getEyesInactivitySummary(filters: DashboardFilters & { date?: string }): Promise<EyesInactivitySummary> {
  return apiRequest('/dashboard/eyes-inactivity-summary', { query: { ...toQuery(filters), date: filters.date } });
}

export function getEyesInactivityLog(
  filters: DashboardFilters & { date?: string; status?: string; checkpoint?: number; q?: string; cursor?: string; limit?: number },
): Promise<EyesInactivityLogResponse> {
  return apiRequest('/dashboard/eyes-inactivity-log', {
    query: {
      ...toQuery(filters),
      date: filters.date,
      status: filters.status,
      checkpoint: filters.checkpoint != null ? String(filters.checkpoint) : undefined,
      q: filters.q,
      cursor: filters.cursor,
      limit: filters.limit,
    },
  });
}

export function getCspJourney(
  microEntrepreneurId: string,
  filters: DashboardFilters,
): Promise<CspJourneyResponse> {
  return apiRequest('/dashboard/csp-journey', { query: { ...toQuery(filters), micro_entrepreneur_id: microEntrepreneurId } });
}

export function getInsightRunDetail(id: string, filters: DashboardFilters): Promise<InsightRunDetail> {
  return apiRequest(`/dashboard/insight-run/${encodeURIComponent(id)}`, { query: toQuery(filters) });
}

export function getInsightsOverview(
  filters: DashboardFilters & { q?: string; cursor?: string; limit?: number },
): Promise<InsightsOverviewResponse> {
  return apiRequest('/dashboard/insights-overview', { query: { ...toQuery(filters), q: filters.q, cursor: filters.cursor, limit: filters.limit } });
}

export function listDashboardGoals(
  filters: DashboardFilters & { cursor?: string; limit?: number },
): Promise<ListResponse<DashboardGoalRow>> {
  return apiRequest('/dashboard/goals', { query: { ...toQuery(filters), cursor: filters.cursor, limit: filters.limit } });
}

export interface DashboardPlansResponse {
  data: AgentPlanSummary[];
  totals: PlanStatusTotals;
  page: { limit: number; next_cursor: string | null; total_count: number };
}

export function listDashboardPlans(
  filters: DashboardFilters & { cursor?: string; limit?: number; sort?: string },
): Promise<DashboardPlansResponse> {
  return apiRequest('/dashboard/plans', {
    query: { ...toQuery(filters), cursor: filters.cursor, limit: filters.limit, sort: filters.sort },
  });
}

export function getDashboardTrend(
  filters: DashboardFilters,
  metric: TrendMetric,
  granularity: string = 'month',
): Promise<TrendResponse> {
  return apiRequest('/dashboard/trends', { query: { ...toQuery(filters), metric, granularity } });
}

// ---------------------------------------------------------------------------
// 9.5 Saved segments
// ---------------------------------------------------------------------------

export function listDashboardSegments(): Promise<ListResponse<DashboardSegment>> {
  return apiRequest('/dashboard-segments', { query: { limit: 100 } });
}

export function createDashboardSegment(input: DashboardSegmentInput): Promise<DashboardSegment> {
  return apiRequest('/dashboard-segments', { method: 'POST', body: input });
}

export function deleteDashboardSegment(id: string): Promise<void> {
  return apiRequest(`/dashboard-segments/${id}`, { method: 'DELETE' });
}
