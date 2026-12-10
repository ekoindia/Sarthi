import React, { createContext, useContext, useState } from 'react';

/**
 * The shared "which Business am I acting in" pick, per functional-spec §2.1
 * ("Business is selected once for the whole file/session, not per-row").
 * Optional: `useBusinessScope` (BusinessScopeBar.tsx) falls back to its own
 * local state when no provider is mounted above it, so every existing
 * standalone page (SheetSyncsApp, AgentActivityPage, etc.) keeps working
 * unchanged. `EntitiesApp` mounts one `BusinessScopeProvider` around its
 * whole tree so picking a Business on the overview and then opening any
 * section — by card or by tab — reads the same selection, instead of each
 * page silently reverting to its own default (the real bug this fixes,
 * reported 2026-09-09: picking a non-default Business, then clicking into a
 * section, showed that section's data for the WRONG Business).
 */
const BusinessScopeContext = createContext<
  { selected: string; setSelected: (id: string) => void } | undefined
>(undefined);

export function BusinessScopeProvider({ children }: { children: React.ReactNode }) {
  const [selected, setSelected] = useState('');
  return <BusinessScopeContext.Provider value={{ selected, setSelected }}>{children}</BusinessScopeContext.Provider>;
}

/** undefined when no BusinessScopeProvider is mounted — callers fall back to local state. */
export function useSharedBusinessScope() {
  return useContext(BusinessScopeContext);
}
