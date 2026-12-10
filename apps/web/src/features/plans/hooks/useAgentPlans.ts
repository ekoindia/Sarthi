import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentPlanListParams, listAgentPlans } from "../api";
import { AgentPlanSummary, ApiError } from "../types";

export interface UseAgentPlansState {
  plans: AgentPlanSummary[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  totalCount: number;
  reload: () => void;
  loadMore: () => void;
  /** Locally patch a plan after an action (acknowledge/guardrail-approval) without a full refetch. */
  patchPlan: (id: string, patch: Partial<AgentPlanSummary>) => void;
}

/**
 * Drives the Review Queue (docs/specs/functional-spec.md §6.2) — lists AgentPlans for the
 * given filters, newest/most-changed first, with cursor pagination (api-contract §7.1).
 */
export function useAgentPlans(params: AgentPlanListParams): UseAgentPlansState {
  const [plans, setPlans] = useState<AgentPlanSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const requestIdRef = useRef(0);

  // Stable key so effect only reruns when filter values actually change.
  const paramsKey = JSON.stringify(params);

  const fetchPage = useCallback(
    async (nextCursor: string | null, append: boolean) => {
      const requestId = ++requestIdRef.current;
      append ? setLoadingMore(true) : setLoading(true);
      setError(null);
      try {
        const page = await listAgentPlans({ ...params, cursor: nextCursor });
        if (requestId !== requestIdRef.current) return;
        setPlans((prev) => (append ? [...prev, ...page.data] : page.data));
        setCursor(page.page.next_cursor);
        setTotalCount(page.page.total_count);
      } catch (e) {
        if (requestId !== requestIdRef.current) return;
        setError(e instanceof ApiError ? e.message : "Could not load agent plans.");
      } finally {
        if (requestId !== requestIdRef.current) return;
        append ? setLoadingMore(false) : setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey]
  );

  useEffect(() => {
    fetchPage(null, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey]);

  const patchPlan = useCallback((id: string, patch: Partial<AgentPlanSummary>) => {
    setPlans((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }, []);

  return useMemo(
    () => ({
      plans,
      loading,
      loadingMore,
      error,
      hasMore: cursor !== null,
      totalCount,
      reload: () => fetchPage(null, false),
      loadMore: () => cursor && fetchPage(cursor, true),
      patchPlan,
    }),
    [plans, loading, loadingMore, error, cursor, totalCount, fetchPage, patchPlan]
  );
}
