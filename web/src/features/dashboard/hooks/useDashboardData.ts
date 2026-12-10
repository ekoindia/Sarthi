import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError } from '../../entities/api/http';
import { getDashboardSummary, getDashboardTrend, listDashboardGoals, listDashboardPlans } from '../api/dashboard';
import type { DashboardPlansResponse } from '../api/dashboard';
import type { DashboardFilters, DashboardGoalRow, DashboardSummary, TrendMetric, TrendResponse } from '../types';

interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

function useAsync<T>(
  fetcher: () => Promise<T>,
  deps: unknown[],
  enabled = true,
): AsyncState<T> & { refetch: () => void } {
  const [state, setState] = useState<AsyncState<T>>({ data: null, loading: enabled, error: null });
  const requestId = useRef(0);

  const load = useCallback(() => {
    if (!enabled) return;
    const id = ++requestId.current;
    setState((prev) => ({ ...prev, loading: true }));
    fetcher()
      .then((data) => {
        if (id !== requestId.current) return;
        setState({ data, loading: false, error: null });
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return;
        setState({ data: null, loading: false, error: err instanceof ApiRequestError ? err.message : 'Failed to load' });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, enabled]);

  return { ...state, refetch: load };
}

// `enabled` gates every hook below on the real session having resolved
// (§7.5 AC1 / AC-COV9b): none of these may issue a request — even one that
// happens to omit a business scope — before the caller's actual identity is
// known, since an in-flight unscoped request is itself the leak this
// criterion guards against, not just what the response ends up rendering.

export function useDashboardSummary(filters: DashboardFilters, enabled = true) {
  return useAsync<DashboardSummary>(() => getDashboardSummary(filters), [JSON.stringify(filters)], enabled);
}

export function useDashboardPlans(filters: DashboardFilters, limit = 20, enabled = true) {
  return useAsync<DashboardPlansResponse>(
    () => listDashboardPlans({ ...filters, limit, sort: '-is_new_since_review' }),
    [JSON.stringify(filters), limit],
    enabled,
  );
}

export function useDashboardGoals(filters: DashboardFilters, limit = 20, enabled = true) {
  return useAsync<{ data: DashboardGoalRow[]; total_count: number }>(
    () =>
      listDashboardGoals({ ...filters, limit }).then((res) => ({ data: res.data, total_count: res.page.total_count })),
    [JSON.stringify(filters), limit],
    enabled,
  );
}

export function useDashboardTrend(filters: DashboardFilters, metric: TrendMetric, enabled = true) {
  return useAsync<TrendResponse>(() => getDashboardTrend(filters, metric), [JSON.stringify(filters), metric], enabled);
}
