import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DashboardPage } from '../DashboardPage';
import * as dashboardApi from '../api/dashboard';
import * as businessesHook from '../../entities/hooks/useBusinesses';

// Tests for the "Restyle Dashboard on efd tokens" track (visual-only
// redesign — no change to data, metrics or logic). Numbered criteria are
// documented in docs/product/tracks/dashboard-efd-redesign/test-report.md; there is
// no separate docs/acceptance-criteria.md for this track, so the criteria
// below were derived from the requirement text and the shipped commit
// (5adbe4a) description.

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
    entrepreneurs_nudged_count: 42,
    coverage_pct: 87.5,
    channel_mix: { sms: 1, whatsapp: 2, email: 0, call: 0 },
    goals_in_progress_count: 10,
    goals_achieved_count: 3,
    goals_in_progress_by_type: { monthly_recurring: 6, one_time: 4 },
    plans_generated_count: 15,
    plans_executed_count: 9,
    plans_pending_ack_count: 2,
    export_status: null,
    fatigue_pct: 1.2,
    trust_signal_rate: 5,
    activity_completion_pct: 61.4,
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
  vi.mocked(dashboardApi.getAgentActivity).mockResolvedValue({
    as_of: '2026-07-28',
    summary: { messages_sent_total: 0, messages_by_channel: [], csps_messaged: 0, achievement_after_send: { achieved: 0, on_track: 0, at_risk: 0, missed: 0 } },
    csps: [],
    page: { limit: 50, next_cursor: null, total_count: 0 },
  } as any);
  vi.mocked(dashboardApi.getOperationalBrief).mockResolvedValue({
    generated_at: '2026-07-28T00:00:00.000Z', scheme_gaps: [], structural_blockers: {}, tier_breakdown: [], rm_breakdown: [], agent_effectiveness: [], priorities: [],
  } as any);
  vi.mocked(dashboardApi.listDashboardSegments).mockResolvedValue({ data: [], page: { limit: 100, next_cursor: null, total_count: 0 } });
  vi.mocked(businessesHook.useBusinesses).mockReturnValue({
    businesses: [{ id: 'biz-A', external_ref: 'A', name: 'Business A' } as any],
    loading: false,
    error: null,
  });
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

const viewer = { role: 'business_admin' as const, businessId: 'biz-A', userName: 'Priya' };

// AC1: the restyled screen is gated under an `.efd-dashboard` wrapper so the
// new stylesheet refines only this screen and never leaks into Entities/Plans.
describe('AC1 — root is scoped under .efd-dashboard', () => {
  it('renders the dashboard root with the efd-dashboard wrapper class', async () => {
    const { container } = render(<DashboardPage viewer={viewer} />);
    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());
    const root = container.querySelector('.efd-dashboard');
    expect(root).toBeInTheDocument();
    expect(root).toHaveClass('efd-root');
  });
});

// AC2: the redesign is visual-only — same data/metrics, all 6 KPI tiles
// still render with their existing labels and values unchanged.
describe('AC2 — same data and metrics, all 6 KPI tiles present', () => {
  it('renders all six KPI tiles with unchanged labels and values', async () => {
    const { getByText, container } = render(<DashboardPage viewer={viewer} />);
    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelectorAll('.efd-kpi').length).toBeGreaterThanOrEqual(7));

    expect(getByText('Partners messaged today')).toBeInTheDocument();
    expect(getByText('Targets: still working / done')).toBeInTheDocument();
    expect(getByText('Messages planned today')).toBeInTheDocument();
    expect(getByText('Too-many-messages limit')).toBeInTheDocument();
    expect(getByText('How often staff step in')).toBeInTheDocument();
    expect(getByText('Other tasks completed')).toBeInTheDocument();

    // Spot-check underlying values are unchanged (not restyled away).
    const tiles = within(container.querySelector('.efd-kpis') as HTMLElement);
    expect(tiles.getByText('42')).toBeInTheDocument(); // entrepreneurs_nudged_count
    expect(tiles.getByText('15')).toBeInTheDocument(); // plans_generated_count
  });
});

// AC3: KPI cards are built from the canonical efd design-system classes
// (.efd-kpis/.efd-kpi), not one-off ad hoc markup.
describe('AC3 — KPI cards use canonical efd component classes', () => {
  it('wraps the KPI tiles in .efd-kpis and each tile carries .efd-kpi', async () => {
    const { container } = render(<DashboardPage viewer={viewer} />);
    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());
    const row = container.querySelector('.efd-kpis');
    expect(row).toBeInTheDocument();
    expect(row?.querySelectorAll(':scope > .efd-kpi').length).toBe(7);
  });
});

// AC4: restyling the KPI tile must not break its existing click-to-filter
// behaviour (the "Messages planned today" tile clears the plan_status filter).
describe('AC4 — interactive KPI tile keeps its click behaviour after restyle', () => {
  it('the Messages planned tile is a focusable button that clears plan_status on click', async () => {
    window.history.pushState({}, '', '/dashboard?plan_status=running');
    const { getByText } = render(<DashboardPage viewer={viewer} />);
    await waitFor(() => expect(dashboardApi.getDashboardSummary).toHaveBeenCalled());

    const tile = getByText('Messages planned today').closest('.efd-kpi') as HTMLElement;
    expect(tile).toHaveAttribute('role', 'button');
    expect(tile).toHaveAttribute('tabindex', '0');

    fireEvent.click(tile);

    await waitFor(() => expect(window.location.search).not.toContain('plan_status'));
  });
});

// AC5/AC6: the new dashboard-scoped stylesheet uses design tokens only (no
// hard-coded colours) and every rule is scoped under .efd-dashboard so it
// cannot leak into the shared Entities/Plans styling that reuses the same
// base .efd-* classes.
describe('AC5/AC6 — dashboard.css is token-only and scoped to .efd-dashboard', () => {
  const cssPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dashboard.css');
  const css = fs.readFileSync(cssPath, 'utf-8');

  it('contains no hard-coded hex colours (tokens only, so light/dark stay in sync)', () => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const hexMatches = withoutComments.match(/#[0-9a-fA-F]{3,8}\b/g);
    expect(hexMatches).toBeNull();
  });

  it('scopes every selector under .efd-dashboard so styles cannot leak to other screens', () => {
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleHeaders = withoutComments
      .split('{')
      .slice(0, -1)
      .map((chunk) => chunk.trim().split('}').pop()?.trim())
      .filter((selector): selector is string => !!selector && !selector.startsWith('@'));

    for (const selector of ruleHeaders) {
      for (const part of selector.split(',')) {
        expect(part.trim()).toMatch(/^\.efd-dashboard\b/);
      }
    }
  });
});

describe('Dashboard view switch', () => {
  it('opens as the full dashboard and switches to the Today cards for an operator', async () => {
    const { getByTestId, queryByTestId } = render(<MemoryRouter><DashboardPage viewer={viewer} /></MemoryRouter>);
    await waitFor(() => expect(getByTestId('view-select')).toBeInTheDocument());
    expect(getByTestId('mission-control')).toBeInTheDocument();
    fireEvent.change(getByTestId('view-select'), { target: { value: 'today' } });
    await waitFor(() => expect(getByTestId('today-page')).toBeInTheDocument());
    expect(queryByTestId('mission-control')).toBeNull();
    fireEvent.change(getByTestId('view-select'), { target: { value: 'full' } });
    expect(getByTestId('mission-control')).toBeInTheDocument();
  });
});

describe('Live clock', () => {
  it('shows seconds and ticks every second', async () => {
    vi.useFakeTimers();
    const { getByTestId, unmount } = render(<MemoryRouter><DashboardPage viewer={viewer} /></MemoryRouter>);
    const read = () => getByTestId('live-clock').textContent ?? '';
    expect(read()).toMatch(/\d{2}:\d{2}:\d{2} IST/);
    const first = read();
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(read()).not.toBe(first);
    unmount();
    vi.useRealTimers();
  });
});

describe('Dashboard customize', () => {
  it('lets a person hide a part, says how many are hidden, and can show everything again', async () => {
    const { getByTestId, getByLabelText, getByText, queryByTestId } = render(<MemoryRouter><DashboardPage viewer={viewer} /></MemoryRouter>);
    await waitFor(() => expect(getByTestId('customize-btn')).toBeInTheDocument());
    expect(getByTestId('mc-more')).toBeInTheDocument();
    fireEvent.click(getByTestId('customize-btn'));
    fireEvent.click(getByLabelText(/More detail/));
    expect(queryByTestId('mc-more')).toBeNull();
    expect(getByTestId('customize-btn').textContent).toContain('1 hidden');
    fireEvent.click(getByText('Show everything'));
    expect(getByTestId('mc-more')).toBeInTheDocument();
  });
});
