import React from 'react';
import { useSession } from '../session/SessionContext';
import { useBusinesses } from '../hooks/useBusinesses';
import { useSharedBusinessScope } from './BusinessScopeContext';
import type { Business } from '../types';

/**
 * Every Business-scoped entity (ME / Product-Activity / Goal / Achievement)
 * is managed within exactly one Business at a time (functional-spec §2.1 —
 * "Business is selected once for the whole file/session, not per-row"). An
 * Operator picks which Business context to act in; a Business Admin's
 * context is implicit and locked to their own Business.
 *
 * The pick itself lives in `BusinessScopeContext` when a
 * `BusinessScopeProvider` is mounted above this call (EntitiesApp mounts
 * one around its whole tree, so every section shares the same choice); a
 * bare local `useState` is the fallback for a page mounted standalone
 * outside that provider (e.g. SheetSyncsApp at its own /sheet-syncs route).
 */
export function useBusinessScope(): {
  businessId: string | undefined;
  businesses: Business[];
  loading: boolean;
  locked: boolean;
  picker: React.ReactNode;
} {
  const session = useSession();
  const { businesses, loading } = useBusinesses();
  const shared = useSharedBusinessScope();
  const [localSelected, setLocalSelected] = React.useState<string>('');
  const selected = shared ? shared.selected : localSelected;
  const setSelected = shared ? shared.setSelected : setLocalSelected;

  const locked = session.role === 'business_admin';
  const businessId = locked ? session.businessId ?? undefined : selected || businesses[0]?.id;

  React.useEffect(() => {
    if (!locked && !selected && businesses.length > 0) setSelected(businesses[0].id);
  }, [locked, selected, businesses]);

  // A dropdown here would just duplicate the pick already made on the
  // Entities overview (Step 1) — once a BusinessScopeProvider is mounted
  // above this call, that choice is final for this visit, so show it as a
  // plain read-only label instead. Switching Business means going back to
  // "⌂ Entities" and picking a different card there, not changing it
  // mid-section. Standalone routes with no provider (e.g. /sheet-syncs)
  // keep the real dropdown, since there's no overview step for them.
  const picker =
    locked || shared ? (
      <span className="efd-tag">{businesses.find((b) => b.id === businessId)?.name ?? 'Your business'}</span>
    ) : (
      <label className="efd-tb-filter">
        Business
        <select value={businessId ?? ''} onChange={(e) => setSelected(e.target.value)}>
          {businesses.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
    );

  return { businessId, businesses, loading, locked, picker };
}
