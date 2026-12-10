import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, waitFor, screen, fireEvent } from "@testing-library/react";
import { ReviewQueue } from "../components/ReviewQueue";
import * as api from "../api";
import type { AgentPlanListParams } from "../api";
import type { Page } from "../types";
import type { AgentPlanSummary } from "../types";

// AC-COV6 (functional-spec §6.7 AC1, default-view half): the review queue must
// default-filter to unacknowledged plans on first mount, not require an operator
// to opt in — docs/acceptance-and-coverage.md T-COV-06.

vi.mock("../api", () => ({
  listAgentPlans: vi.fn(),
  acknowledgePlan: vi.fn(),
}));

function emptyPage(): Page<AgentPlanSummary> {
  return { data: [], page: { limit: 50, next_cursor: null, total_count: 0 } };
}

describe("ReviewQueue — default filter", () => {
  beforeEach(() => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(emptyPage());
  });

  it("requests acknowledged:false on first load, with no user interaction", async () => {
    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={() => {}} />);

    await waitFor(() => expect(api.listAgentPlans).toHaveBeenCalled());

    const calls = vi.mocked(api.listAgentPlans).mock.calls as [AgentPlanListParams][];
    // Both the plan list fetch and the per-status count fetches (usePlanStatusCounts)
    // must share the same base filter, so every one of them excludes acknowledged plans.
    expect(calls.length).toBeGreaterThan(0);
    for (const [params] of calls) {
      expect(params.acknowledged).toBe(false);
    }
  });

  it("never defaults to fetching acknowledged plans (regression guard for the flipped flag)", async () => {
    render(<ReviewQueue scopeBusinessId="biz-1" onOpenPlan={() => {}} />);

    await waitFor(() => expect(api.listAgentPlans).toHaveBeenCalled());

    const calls = vi.mocked(api.listAgentPlans).mock.calls as [AgentPlanListParams][];
    expect(calls.some(([params]) => params.acknowledged === undefined)).toBe(false);
  });
});

function plan(overrides: Partial<AgentPlanSummary> = {}): AgentPlanSummary {
  return {
    id: "plan-1",
    business_id: "biz-1",
    business_name: "SBI Kiosk",
    goal_id: "goal-1",
    micro_entrepreneur_id: "me-1",
    micro_entrepreneur_name: "Ramesh Kumar",
    micro_entrepreneur_ref: "1A852366",
    version: 1,
    status: "running",
    planned_for: "2026-08-19",
    rationale: "test",
    recommended_channel: "email",
    nudge_count_in_window: 0,
    is_new_since_review: false,
    last_planned_at: "2026-08-19T00:00:00Z",
    nudge_count: 1,
    ...overrides,
  };
}

function pageOf(data: AgentPlanSummary[]): Page<AgentPlanSummary> {
  return { data, page: { limit: 50, next_cursor: null, total_count: data.length } };
}

describe("ReviewQueue — flat table, one row per plan", () => {
  beforeEach(() => {
    vi.mocked(api.acknowledgePlan).mockReset();
  });

  it("renders one row per plan, not grouped by partner", async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(
      pageOf([
        plan({ id: "p1", goal_id: "g1" }),
        plan({ id: "p2", goal_id: "g2" }),
        plan({ id: "p3", micro_entrepreneur_id: "me-2", micro_entrepreneur_name: "Sita Devi", goal_id: "g3" }),
      ])
    );

    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={() => {}} />);

    await waitFor(() => expect(screen.getByTestId("plan-row-p1")).toBeInTheDocument());
    expect(screen.getByTestId("plan-row-p2")).toBeInTheDocument();
    expect(screen.getByTestId("plan-row-p3")).toBeInTheDocument();
  });

  it("clicking a row opens that plan", async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(pageOf([plan({ id: "p1" })]));
    const onOpenPlan = vi.fn();

    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={onOpenPlan} />);

    await waitFor(() => expect(screen.getByTestId("plan-row-p1")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("plan-row-p1"));

    expect(onOpenPlan).toHaveBeenCalledWith("p1");
  });

  it("the search box filters rows to those matching the partner or goal name", async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(
      pageOf([
        plan({ id: "p1", micro_entrepreneur_name: "Ramesh Kumar" }),
        plan({ id: "p2", micro_entrepreneur_id: "me-2", micro_entrepreneur_name: "Sita Devi", goal_id: "g2" }),
      ])
    );

    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={() => {}} />);

    await waitFor(() => expect(screen.getByTestId("plan-row-p1")).toBeInTheDocument());
    expect(screen.getByTestId("plan-row-p2")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search plans"), { target: { value: "sita" } });

    expect(screen.queryByTestId("plan-row-p1")).not.toBeInTheDocument();
    expect(screen.getByTestId("plan-row-p2")).toBeInTheDocument();
  });
});

// Real 2026-09-15 report: "there is no plans visible" — once routine-parked
// plans stopped counting as "needs review" (plansRouter.js), the default
// Unacknowledged-only view can now legitimately return zero rows most of
// the time. An empty table there must read as "you're caught up", not as a
// broken page — with a real way to see everything else.
describe("ReviewQueue — empty state under the default Unacknowledged-only filter", () => {
  it("shows a reassuring 'all caught up' message, not a bare 'no plans match', when unfiltered and empty", async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(emptyPage());

    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={() => {}} />);

    await waitFor(() => expect(screen.getByText("You're all caught up")).toBeInTheDocument());
    expect(screen.queryByText("No plans match this filter.")).not.toBeInTheDocument();
  });

  it("'Show all plans' switches off the Unacknowledged-only filter", async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(emptyPage());

    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={() => {}} />);

    await waitFor(() => expect(screen.getByText("You're all caught up")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Show all plans" }));

    await waitFor(() => {
      const calls = vi.mocked(api.listAgentPlans).mock.calls as [AgentPlanListParams][];
      expect(calls.some(([params]) => params.acknowledged === undefined)).toBe(true);
    });
  });

  it("falls back to the plain 'no plans match' message once a search is active, even if unfiltered by ack", async () => {
    vi.mocked(api.listAgentPlans).mockResolvedValue(pageOf([plan({ id: "p1", micro_entrepreneur_name: "Ramesh Kumar" })]));

    render(<ReviewQueue scopeBusinessId="all" onOpenPlan={() => {}} />);

    await waitFor(() => expect(screen.getByTestId("plan-row-p1")).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Search plans"), { target: { value: "no such partner" } });

    expect(screen.getByText("No plans match this filter.")).toBeInTheDocument();
    expect(screen.queryByText("You're all caught up")).not.toBeInTheDocument();
  });
});
