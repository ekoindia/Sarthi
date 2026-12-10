import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError } from '../api/http';
import type { ListResponse } from '../types';

/**
 * Generic "fetch a filtered/paginated list" hook shared by every entity
 * screen (Businesses/MEs/Products-Activities/Goals/Achievements). Re-fetches
 * from the start whenever `filters` changes (by reference — callers should
 * memoize/derive filters with useMemo) and exposes `refetch` for post-mutation
 * refresh, plus `loadMore`/`hasMore` for cursor pagination beyond the first
 * page — without it, callers only ever see the first `limit` rows even though
 * `totalCount` (from the API's own page.total_count) advertises more exist.
 */
export function useList<T, F extends { cursor?: string }>(
  fetcher: (filters: F) => Promise<ListResponse<T>>,
  filters: F,
): {
  data: T[];
  totalCount: number;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  refetch: () => void;
  loadMore: () => void;
} {
  const [data, setData] = useState<T[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(() => {
    const id = ++requestId.current;
    setLoading(true);
    fetcher(filters)
      .then((res) => {
        if (id !== requestId.current) return;
        setData(res.data);
        setTotalCount(res.page.total_count);
        setNextCursor(res.page.next_cursor);
        setError(null);
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return;
        setError(err instanceof ApiRequestError ? err.message : 'Failed to load data');
        setData([]);
        setTotalCount(0);
        setNextCursor(null);
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  const loadMore = useCallback(() => {
    // `nextCursor` is only valid for the filters it was fetched under. If a
    // filter change is still in flight (`loading`), the cursor in state may
    // belong to the PREVIOUS filter set — combining a stale cursor with the
    // new filters would silently paginate a mismatched query. Block until
    // that reset settles rather than risk it.
    if (!nextCursor || loading || loadingMore) return;
    const id = ++requestId.current;
    setLoadingMore(true);
    fetcher({ ...filters, cursor: nextCursor })
      .then((res) => {
        if (id !== requestId.current) return;
        setData((prev) => [...prev, ...res.data]);
        // Deliberately NOT setTotalCount here: every entity list's `list()`
        // repository fn folds the cursor into its own COUNT(*) query
        // (docs/api-contract.md §0.4), so a cursor page's total_count means
        // "rows remaining from here," not the grand total — only the
        // cursor-less first page's total_count (set in `load` above) is the
        // real total for these filters.
        setNextCursor(res.page.next_cursor);
        setError(null);
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return;
        setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.');
      })
      .finally(() => {
        if (id === requestId.current) setLoadingMore(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher, JSON.stringify(filters), nextCursor, loading, loadingMore]);

  return { data, totalCount, loading, loadingMore, hasMore: !!nextCursor, error, refetch: load, loadMore };
}
