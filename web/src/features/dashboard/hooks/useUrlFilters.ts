import { useCallback, useMemo, useState } from 'react';
import type { DashboardFilters } from '../types';

const KEYS: Array<keyof DashboardFilters> = [
  'business_id',
  'business_ids',
  'product_activity_id',
  'goal_type',
  'pace_status',
  'plan_status',
  'channel',
  'tag',
  'tier',
  'geo_state',
  'period_from',
  'period_to',
  'segment_id',
];

const ARRAY_KEYS = new Set<keyof DashboardFilters>(['business_ids']);

function readFromLocation(): DashboardFilters {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  const out: DashboardFilters = {};
  for (const key of KEYS) {
    if (ARRAY_KEYS.has(key)) {
      const values = params.getAll(key);
      if (values.length) (out as any)[key] = values;
    } else {
      const value = params.get(key);
      if (value) (out as any)[key] = value;
    }
  }
  return out;
}

function writeToLocation(filters: DashboardFilters) {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams();
  for (const key of KEYS) {
    const value = filters[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      for (const v of value) params.append(key, v);
    } else {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  window.history.replaceState(window.history.state, '', url);
}

/**
 * Dashboard filter state, mirrored into the URL query string so a slice is
 * shareable/bookmarkable (functional-spec §7.4 step 3) and does not persist
 * as a hidden default for the next visitor (step 5 — a fresh load with no
 * query string always starts from the platform-wide/no-filter state).
 */
export function useUrlFilters(fixed: DashboardFilters = {}): {
  filters: DashboardFilters;
  setFilter: <K extends keyof DashboardFilters>(key: K, value: DashboardFilters[K]) => void;
  setFilters: (next: DashboardFilters) => void;
  clear: () => void;
} {
  const [state, setState] = useState<DashboardFilters>(() => ({ ...readFromLocation(), ...fixed }));

  const filters = useMemo(() => ({ ...state, ...fixed }), [state, fixed]);

  const setFilter = useCallback(<K extends keyof DashboardFilters>(key: K, value: DashboardFilters[K]) => {
    setState((prev) => {
      const next = { ...prev, [key]: value };
      writeToLocation({ ...next, ...fixed });
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setFilters = useCallback((next: DashboardFilters) => {
    setState(next);
    writeToLocation({ ...next, ...fixed });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clear = useCallback(() => {
    setState({});
    writeToLocation({ ...fixed });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { filters, setFilter, setFilters, clear };
}
