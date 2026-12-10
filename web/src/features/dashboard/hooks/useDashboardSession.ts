import { useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import type { Session } from '../../entities/types';

/**
 * The Dashboard's own real-session source (AC-B2/AC-B3, §7.5 AC1). `DashboardApp`
 * has no required props (docs/architecture/frontend-composition.md §"dashboard") and the host
 * shell does not wrap the `/dashboard` route in a `SessionProvider` the way it
 * does for Entities, so this feature resolves its own actor from
 * `GET /api/v1/session` rather than silently defaulting to the Operator/
 * all-businesses shape. `skip` lets a caller that already has a real session
 * (e.g. a future shell that passes `viewer` explicitly) avoid the extra fetch.
 */

interface Actor {
  role: 'operator' | 'business_admin';
  businessId: string | null;
  userId: string;
}

export function useDashboardSession(skip = false): Session | null {
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    if (skip) return undefined;
    let cancelled = false;
    apiRequest<{ actor: Actor | null }>('/session')
      .then((res) => {
        if (cancelled || !res.actor) return;
        setSession({
          role: res.actor.role,
          businessId: res.actor.businessId,
          userName: res.actor.userId,
        });
      })
      .catch(() => {
        // No fallback identity — never resolves to an implicit Operator/all-businesses
        // view on error; the loading state simply persists (AC-B6's "no silent fallback"
        // guarantee applies here too, even though this hook has no shell-level anon route
        // to redirect through).
      });
    return () => {
      cancelled = true;
    };
  }, [skip]);

  return session;
}
