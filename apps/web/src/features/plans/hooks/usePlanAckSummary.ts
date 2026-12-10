import { useEffect, useState } from "react";
import type { PlanStatus } from "../types";

/**
 * Acknowledged / unacknowledged / nudges-sent counts — reuses the real
 * dashboard overview endpoint (apps/server/src/dashboard/index.js#getAgentPipelineOverview)
 * rather than a new one: it already computes `plans_acknowledged`,
 * `plans_by_status` (real, all-time, business-scoped) and
 * `nudges_by_status.sent` (a real message that actually went out), so this
 * is the same data the main Dashboard's KPI tiles read, not a second
 * independently-computed number that could drift from it.
 */

const API_BASE: string =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ?? "/api/v1";

export interface PlanAckSummary {
  totalPlans: number;
  acknowledged: number;
  unacknowledged: number;
  nudgesSent: number;
}

export interface PlanAckSummaryState {
  summary: PlanAckSummary | null;
  loading: boolean;
  error: boolean;
}

interface OverviewResponse {
  plans_acknowledged: number;
  plans_by_status: Partial<Record<PlanStatus, number>>;
  nudges_by_status: Partial<Record<string, number>>;
}

export function usePlanAckSummary(businessId: string | undefined): PlanAckSummaryState {
  const [state, setState] = useState<PlanAckSummaryState>({ summary: null, loading: true, error: false });

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setState((s) => ({ ...s, loading: true, error: false }));
      try {
        // The endpoint's scope resolver (agent/plansRouter.js#resolveListBusinessScope)
        // requires an explicit business_id OR business_ids=all for an operator —
        // omitting both throws business_scope_required, unlike some other list
        // endpoints that default an omitted scope to "all" on their own.
        const qs = businessId ? `?business_id=${encodeURIComponent(businessId)}` : "?business_ids=all";
        const res = await fetch(`${API_BASE}/dashboard/agent-pipeline-overview${qs}`, {
          credentials: "include",
          headers: { Accept: "application/json" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as OverviewResponse;
        if (cancelled) return;
        const totalPlans = Object.values(data.plans_by_status ?? {}).reduce((a, b) => a + (b ?? 0), 0);
        setState({
          loading: false,
          error: false,
          summary: {
            totalPlans,
            acknowledged: data.plans_acknowledged ?? 0,
            unacknowledged: Math.max(0, totalPlans - (data.plans_acknowledged ?? 0)),
            nudgesSent: data.nudges_by_status?.sent ?? 0,
          },
        });
      } catch (err) {
        if (cancelled) return;
        // eslint-disable-next-line no-console
        console.error("usePlanAckSummary: failed to load agent-pipeline-overview", err);
        setState({ summary: null, loading: false, error: true });
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [businessId]);

  return state;
}
