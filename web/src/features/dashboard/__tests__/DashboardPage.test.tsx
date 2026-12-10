import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { DashboardPage } from '../DashboardPage';
import * as dashboardApi from '../api/dashboard';
import * as businessesHook from '../../entities/hooks/useBusinesses';
import * as http from '../../entities/api/http';
import type { DashboardFilters } from '../types';

// AC-COV9b (functional-spec §7.5 AC1, client half): every data fetch the
// Dashboard issues must include the caller's own business_id and must never
// let a foreign business scope reach the request — even if the URL is
// manipulated directly (the operator-only `business_ids` multi-select param),
// since the client's `fixed` filter is the only thing standing between a
// crafted URL and an outgoing request before the server's own scope check runs.
// docs/acceptance-and-coverage.md T-COV-09.

vi.mock('../api/dashboard', () => ({
  getDashboardSummary: vi.fn(),
  listDashboardGoals: vi.fn(),
  listDashboardPlans: vi.fn(),
  getDashboardTrend: vi.fn(),
  listDashboardSegments: vi.fn(),
  createDashboardSegment: vi.fn(),
  deleteDashboardSegment: vi.fn(),
  getAgentActivity: vi.fn(),
  getOperationalBrief: vi.fn(),
}));

vi.mock('../../entities/hooks/useBusinesses', () => ({
  useBusinesses: vi.fn(),
}));

function summary() {
  return {
    as_of: '2026-07-28',
    entrepreneurs_nudged_count: 0,
    coverage_pct: 0,
    channel_mix: { sms: 0, whatsapp: 0, email: 0, call: 0 },
    plans_generated_count: 0,
    plans_executed_count: 0,
    plans_pending_ack_count: 0,
    export_status: null,
    fatigue_pct: 0,
    trust_signal_rate: 0,
  };
}

function trend() {
  return { metric: 'earnings_mom' as const, granularity: 'month', series: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(dashboardApi.getDashboardSummary).mockResolvedValue(summary());
  vi.mocked(dashboardApi.listDashboardGoals).mockResolvedValue({ data: [], page: { limit: 10, next_cursor: null, total_count: 0 } });
  vi.mocked(dashboardApi.listDashboardPlans).mockResolvedValue({
    data: [],
    totals: { verified: 0, running: 0, parked: 0, failed: 0 },
    page: { limit: 20, next_cursor: null, total_count: 0 },
  });
  vi.mocked(dashboardApi.getDashboardTrend).mockResolvedValue(trend());
  vi.mocked(dashboardApi.listDashboardSegments).mockResolvedValue({ data: [], page: { limit: 100, next_cursor: null, total_count: 0 } });
  vi.mocked(dashboardApi.getAgentActivity).mockResolvedValue({
    as_of: '2026-07-28',
    summary: { messages_sent_total: 0, messages_by_channel: [], csps_messaged: 0, achievement_after_send: { achieved: 0, on_track: 0, at_risk: 0, missed: 0 } },
    csps: [],
    page: { limit: 50, next_cursor: null, total_count: 0 },
  });
  vi.mocked(dashboardApi.getOperationalBrief).mockResolvedValue({
    generated_at: '2026-07-28T00:00:00.000Z',
    scheme_gaps: [],
    structural_blockers: {},
    tier_breakdown: [],
    rm_breakdown: [],
    agent_effectiveness: [],
    priorities: [],
  });
  vi.mocked(businessesHook.useBusinesses).mockReturnValue({
    businesses: [
      { id: 'biz-A', external_ref: 'A', name: 'Business A' } as any,
      { id: 'biz-evil', external_ref: 'E', name: 'Evil Business' } as any,
    ],
    loading: false,
    error: null,
  });
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

function firstCallFilters(mockFn: { mock: { calls: unknown[][] } }): DashboardFilters {
  return mockFn.mock.calls[0]?.[0] as DashboardFilters;
}

describe('DashboardPage — business scoping (AC-COV9b)', () => {
  it('always includes the business_admin viewer\'s own business_id in every fetch', async () => {
    render(<DashboardPage viewer={{ role: 'business_admin', businessId: 'biz-A', userName: 'Priya' }} />);

    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());

    expect(firstCallFilters(dashboardApi.getDashboardSummary).business_id).toBe('biz-A');
    expect(firstCallFilters(dashboardApi.listDashboardGoals).business_id).toBe('biz-A');
    expect(firstCallFilters(dashboardApi.listDashboardPlans).business_id).toBe('biz-A');
  });

  it('strips a foreign business_ids param injected via the URL for a business_admin viewer', async () => {
    window.history.pushState({}, '', '/dashboard?business_ids=biz-evil');

    render(<DashboardPage viewer={{ role: 'business_admin', businessId: 'biz-A', userName: 'Priya' }} />);

    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());

    const filters = firstCallFilters(dashboardApi.getDashboardSummary);
    expect(filters.business_id).toBe('biz-A');
    expect(filters.business_ids).toBeUndefined();
  });

  it('never omits business_id even if the URL tries to clear it', async () => {
    window.history.pushState({}, '', '/dashboard?business_id=');

    render(<DashboardPage viewer={{ role: 'business_admin', businessId: 'biz-A', userName: 'Priya' }} />);

    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());

    expect(firstCallFilters(dashboardApi.getDashboardSummary).business_id).toBe('biz-A');
  });

  it('shows a loading state (not an implicit Operator/all-businesses view) before the session resolves', () => {
    // No `viewer` prop and no session-fetch mock wired here — the hook's fetch
    // will reject in this harness's default fetch, so the page must stay in the
    // loading state rather than falling back to some default identity.
    const { getByTestId } = render(<DashboardPage />);
    expect(getByTestId('dashboard-loading')).toBeInTheDocument();
    expect(dashboardApi.getDashboardSummary).not.toHaveBeenCalled();
  });

  it('does not constrain business_ids for an operator viewer (platform-wide by default)', async () => {
    render(<DashboardPage viewer={{ role: 'operator', businessId: null, userName: 'Ops' }} />);

    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());

    const filters = firstCallFilters(dashboardApi.getDashboardSummary);
    expect(filters.business_id).toBeUndefined();
  });

  it('issues no data fetch (summary/plans/goals/trends) while the self-fetched session is still in flight, then scopes every one of them once it resolves', async () => {
    let resolveSession: (value: { actor: { role: string; businessId: string; userId: string } }) => void;
    const sessionPromise = new Promise<{ actor: { role: string; businessId: string; userId: string } }>((resolve) => {
      resolveSession = resolve;
    });
    const apiRequestSpy = vi.spyOn(http, 'apiRequest').mockReturnValue(sessionPromise as any);

    render(<DashboardPage />);

    // Session hasn't resolved yet — no request may fire, including one carrying
    // an unscoped filter, per AC-COV9b's "in-flight unscoped request is itself
    // the leak" guarantee.
    expect(dashboardApi.getDashboardSummary).not.toHaveBeenCalled();
    expect(dashboardApi.listDashboardPlans).not.toHaveBeenCalled();
    expect(dashboardApi.listDashboardGoals).not.toHaveBeenCalled();
    expect(dashboardApi.getDashboardTrend).not.toHaveBeenCalled();

    resolveSession!({ actor: { role: 'business_admin', businessId: 'biz-A', userId: 'priya' } });

    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());
    await waitFor(() => expect(dashboardApi.listDashboardPlans).toHaveBeenCalled());
    await waitFor(() => expect(dashboardApi.listDashboardGoals).toHaveBeenCalled());
    await waitFor(() => expect(dashboardApi.getDashboardTrend).toHaveBeenCalledTimes(3));

    expect(firstCallFilters(dashboardApi.getDashboardSummary).business_id).toBe('biz-A');
    expect(firstCallFilters(dashboardApi.listDashboardPlans).business_id).toBe('biz-A');
    expect(firstCallFilters(dashboardApi.listDashboardGoals).business_id).toBe('biz-A');

    apiRequestSpy.mockRestore();
  });
});
