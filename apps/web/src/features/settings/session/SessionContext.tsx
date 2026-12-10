import React, { createContext, useContext, useMemo } from 'react';
import type { Session } from '../types';

/**
 * Minimal "who is logged in" seam for this feature, mirroring
 * apps/web/src/features/entities/session/SessionContext.tsx. No auth system exists in
 * this repo yet — the host app-shell (owned by another track) is expected to wrap
 * this feature with a real `<SessionProvider value={...}>`. Until then this defaults
 * to an Operator view so the screen is directly usable/testable.
 */

const DEFAULT_SESSION: Session = {
  role: 'operator',
  userName: 'Platform Operator',
  userId: '',
  businessName: null,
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

/** LLM provider config is platform infra, not per-business (docs/architecture/llm-provider-architecture.md §6.1). */
export function useIsOperator(): boolean {
  return useSession().role === 'operator';
}

/** Team management is the business_admin's owned Settings section (docs/product/team-management-prd.md §2.2). */
export function useIsBusinessAdmin(): boolean {
  return useSession().role === 'business_admin';
}
