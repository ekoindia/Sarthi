import { useCallback, useEffect, useState } from 'react';
import { ApiRequestError } from '../../entities/api/http';
import { createDashboardSegment, deleteDashboardSegment, listDashboardSegments } from '../api/dashboard';
import type { DashboardSegment, DashboardSegmentInput } from '../types';

export function useDashboardSegments() {
  const [segments, setSegments] = useState<DashboardSegment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    listDashboardSegments()
      .then((res) => {
        setSegments(res.data);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load saved segments'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = useCallback(
    async (input: DashboardSegmentInput) => {
      await createDashboardSegment(input);
      load();
    },
    [load],
  );

  const remove = useCallback(
    async (id: string) => {
      await deleteDashboardSegment(id);
      load();
    },
    [load],
  );

  return { segments, loading, error, refetch: load, save, remove };
}
