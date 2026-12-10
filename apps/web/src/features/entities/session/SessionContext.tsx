import React, { createContext, useContext, useMemo } from 'react';
import type { Session } from '../types';

/**
 * Minimal seam for "who is logged in / which Business are they pinned to"
 * (system-architecture.md S1). No auth system exists in this repo yet — the
 * app shell (owned by another track) is expected to wrap this feature with a
 * real `<SessionProvider value={...}>` once S1 exists. Until then, every
 * screen defaults to an Operator/all-businesses view so the UI is usable and
 * every scoping decision below reads from this one place, never re-derived.
 */

const DEFAULT_SESSION: Session = {
  role: 'operator',
  businessId: null,
  userName: 'Platform Operator',
};

const SessionContext = createContext<Session>(DEFAULT_SESSION);

export function SessionProvider({
  value,
  children,
}: {
  value?: Partial<Session>;
  children: React.ReactNode;
}) {
  const resolved = useMemo<Session>(() => ({ ...DEFAULT_SESSION, ...value }), [value]);
  return <SessionContext.Provider value={resolved}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  return useContext(SessionContext);
}

/** True when the acting user may act across every Business, not just one. */
export function useIsOperator(): boolean {
  return useSession().role === 'operator';
}
