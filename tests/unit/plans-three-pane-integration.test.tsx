import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PlansApp } from '../../web/src/features/plans';
import type { AgentPlanSummary, AgentPlanDetail, Page } from '../../web/src/features/plans/types';

// Acceptance criterion under test (requester ask #1, docs/product/changes/DESIGN-CHANGE.md §5/§6.3):
//   "Three panel design like professional UI" -> a persistent rail + plan-list +
//   reading-pane inbox on the Plans hero surface. The defining, testable behaviour
//   (per DESIGN-CHANGE §6.3 and the pre-written tests/e2e/layout-logo-redesign.spec.ts
//   which cannot be run in this worktree) is: selecting a plan fills a reading pane
//   WITHOUT unmounting the list behind it — an operator triaging plans never loses
//   their place in the list.
//
// The three-pane primitive itself (apps/web/src/shell/ThreePaneLayout.tsx) is built and
// unit-tested in isolation (apps/web/src/shell/__tests__/ThreePaneLayout.test.tsx). This
// file tests the actual `PlansApp` component (apps/web/src/features/plans/PlansApp.tsx)
// that the real app mounts at /plans, with the plans API mocked so plan data is
// deterministic and no network/server is needed.

vi.mock('../../web/src/features/plans/api', () => ({
  listAgentPlans: vi.fn(),
  getAgentPlan: vi.fn(),
  getAgentPlanVersions: vi.fn(),
  listAgentFeedback: vi.fn(),
  acknowledgePlan: vi.fn(),
  approveGuardrail: vi.fn(),
}));

const api = await import('../../web/src/features/plans/api');

function summary(overrides: Partial<AgentPlanSummary> = {}): AgentPlanSummary {
  return {
    id: 'plan-1',
    business_id: 'biz-1',
    business_name: 'Acme Traders',
    goal_id: 'goal-1',
    micro_entrepreneur_id: 'me-1',
    micro_entrepreneur_name: 'Asha Devi',
    version: 1,
    status: 'running',
    planned_for: '2026-08-01',
    rationale: 'Nudge toward the monthly savings goal.',
    recommended_channel: 'sms',
    nudge_count_in_window: 1,
    is_new_since_review: true,
    last_planned_at: '2026-07-30T00:00:00.000Z',
    nudge_count: 1,
    ...overrides,
  };
}

function detail(id: string, overrides: Partial<AgentPlanDetail> = {}): AgentPlanDetail {
  return { ...summary({ id }), nudges: [], applied_feedback: [], ...overrides };
}

function page(items: AgentPlanSummary[]): Page<AgentPlanSummary> {
  return { data: items, page: { limit: 50, next_cursor: null, total_count: items.length } };
}

beforeEach(() => {
  vi.mocked(api.listAgentPlans).mockReset();
  vi.mocked(api.getAgentPlan).mockReset();
  vi.mocked(api.getAgentPlanVersions).mockReset();
  vi.mocked(api.listAgentFeedback).mockReset();
  vi.mocked(api.getAgentPlanVersions).mockResolvedValue({ data: [], page: { limit: 50, next_cursor: null, total_count: 0 } });
  vi.mocked(api.listAgentFeedback).mockResolvedValue({ items: [] } as never);
});

describe('AC3 — selecting a plan must not remove the plan list from the screen', () => {
  it('keeps the plan-card visible in the document after opening its detail (three-pane), instead of replacing the whole queue', async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(page([summary({ id: 'plan-1' })]));
    vi.mocked(api.getAgentPlan).mockResolvedValue(detail('plan-1'));

    const user = userEvent.setup();
    render(
      <PlansApp
        viewer={{ role: 'operator', actorName: 'Operator One' }}
        businesses={[{ id: 'biz-1', name: 'Acme Traders' }]}
      />,
    );

    const card = await screen.findByTestId('plan-card-plan-1');
    await user.click(card);

    await waitFor(() => expect(screen.getByTestId('plan-detail')).toBeInTheDocument());

    expect(
      screen.queryByTestId('plan-card-plan-1'),
      'FAIL: apps/web/src/features/plans/PlansApp.tsx still toggles between a "queue" view ' +
        'and a "detail" view (`view.name === "queue" ? <ReviewQueue/> : <PlanDetail/>"), ' +
        'a full replace, not a composition inside apps/web/src/shell/ThreePaneLayout.tsx. ' +
        'Opening a plan unmounts the list entirely instead of filling a reading pane ' +
        'alongside it — see test-report.md.',
    ).not.toBeNull();
  });
});
