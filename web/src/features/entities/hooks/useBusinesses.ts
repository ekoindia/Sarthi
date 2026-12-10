import { useEffect, useState } from 'react';
import { listBusinesses } from '../api/businesses';
import { ApiRequestError } from '../api/http';
import type { Business } from '../types';

/** Active-Business list, used to populate every business picker/switcher/filter. */
export function useBusinesses() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listBusinesses({ limit: 200 })
      .then((res) => {
        if (!cancelled) {
          setBusinesses(res.data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiRequestError ? err.message : 'Failed to load businesses');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { businesses, loading, error };
}
