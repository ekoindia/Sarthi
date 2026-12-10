/**
 * Fetches the business list once for the Plans feature's business-switcher and
 * maps it to the slim `BusinessRef` shape Plans expects (docs/architecture/frontend-composition.md
 * §2). Reuses the entities feature's existing API client — no new fetch layer.
 * Returns `[]` while loading or on error so the shell renders immediately.
 */
import { useEffect, useState } from 'react';
import { listBusinesses } from '../features/entities/api/businesses';
import type { BusinessRef } from '../features/plans/types';

export function useBusinessRefs(): BusinessRef[] {
  const [refs, setRefs] = useState<BusinessRef[]>([]);

  useEffect(() => {
    let cancelled = false;
    listBusinesses({ limit: 200 })
      .then((res) => {
        if (cancelled) return;
        setRefs(
          res.data.map((b) => ({
            id: b.id,
            external_ref: b.external_ref,
            name: b.name,
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setRefs([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return refs;
}
