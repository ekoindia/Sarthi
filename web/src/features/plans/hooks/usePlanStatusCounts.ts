import { useEffect, useState } from "react";
import { AgentPlanListParams, listAgentPlans } from "../api";
import type { PlanStatus } from "../types";

const STATUSES: PlanStatus[] = ["verified", "running", "parked", "failed"];

export type StatusCounts = Partial<Record<PlanStatus | "all", number>>;

/**
 * Fetches the total count per PlanStatus for the current (status-independent) filter
 * set, so the review queue's status chips show accurate counts (functional-spec §7.5
 * AC4 — summary counts must always match the underlying filtered set).
 */
export function usePlanStatusCounts(
  baseParams: Omit<AgentPlanListParams, "status" | "limit" | "cursor">
): StatusCounts {
  const [counts, setCounts] = useState<StatusCounts>({});
  const key = JSON.stringify(baseParams);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const [all, ...perStatus] = await Promise.all([
          listAgentPlans({ ...baseParams, limit: 1 }),
          ...STATUSES.map((s) => listAgentPlans({ ...baseParams, status: [s], limit: 1 })),
        ]);
        if (cancelled) return;
        const next: StatusCounts = { all: all.page.total_count };
        STATUSES.forEach((s, i) => {
          next[s] = perStatus[i].page.total_count;
        });
        setCounts(next);
      } catch {
        if (!cancelled) setCounts({});
      }
    }
    run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return counts;
}
