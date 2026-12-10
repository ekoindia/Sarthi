import React, { useEffect, useState } from 'react';
import { Drawer } from '../components/Drawer';
import { EmptyState, ErrorState } from '../components/EmptyState';
import { ApiRequestError } from '../api/http';
import { listSheetSyncs } from '../../sheetSyncs/api/sheetSyncs';
import type { SheetSync } from '../../sheetSyncs/types';

export type TargetSourceChoice = 'manual' | 'google_sheet' | 'crm';

const SOURCE_OPTIONS: Array<{ value: TargetSourceChoice; label: string; description: string; comingSoon?: boolean }> = [
  { value: 'manual', label: 'Manual entry', description: 'You (or your team) update progress by hand as it happens.' },
  {
    value: 'google_sheet',
    label: 'Google Sheet',
    description: 'A Sheet Sync keeps this Target\'s progress up to date automatically from a spreadsheet.',
  },
  { value: 'crm', label: 'CRM', description: 'Pull progress directly from a connected CRM.', comingSoon: true },
];

/**
 * "When I add a Target, ask me where its data comes from, right there." The
 * first step of Target creation — before any Goal-specific fields, decide
 * how this Target's progress will actually be kept current. Manual is the
 * existing behaviour (Achievements entered by hand). Google Sheet is real
 * and already fully built (jobs/sheetSync) — a Sheet Sync is what actually
 * creates/maintains matching Goals from a spreadsheet, so choosing it here
 * routes to picking or creating one instead of the plain Goal form. CRM has
 * no real connector anywhere in this app yet, so it's shown honestly as
 * not-yet-connected rather than faked.
 */
export function TargetSourcePicker({
  businessId,
  onManual,
  onPickSheetSync,
  onCreateSheetSync,
  onClose,
}: {
  businessId: string | undefined;
  onManual: () => void;
  onPickSheetSync: (sync: SheetSync) => void;
  onCreateSheetSync: () => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<TargetSourceChoice | null>(null);
  const [syncs, setSyncs] = useState<SheetSync[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (choice !== 'google_sheet' || !businessId) return;
    setLoading(true);
    setError(null);
    listSheetSyncs({ business_id: businessId })
      .then((res) => setSyncs(res.data))
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load Sheet Syncs.'))
      .finally(() => setLoading(false));
  }, [choice, businessId]);

  return (
    <Drawer title="Add a Target" context="Where does its progress come from?" onClose={onClose}>
      {!choice && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {SOURCE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="efd-btn"
              style={{ textAlign: 'left', padding: '14px 16px', display: 'block' }}
              onClick={() => (opt.value === 'manual' ? onManual() : setChoice(opt.value))}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <b>{opt.label}</b>
                {opt.comingSoon && <span className="efd-tag">Coming soon</span>}
              </div>
              <div className="efd-hint" style={{ marginTop: 4 }}>
                {opt.description}
              </div>
            </button>
          ))}
        </div>
      )}

      {choice === 'crm' && (
        <div>
          <EmptyState message="CRM isn't connected yet — no CRM integration exists in this app today. Pick Manual entry or Google Sheet for now, or ask to have a specific CRM connected." />
          <div style={{ marginTop: 12 }}>
            <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setChoice(null)}>
              ← Back
            </button>
          </div>
        </div>
      )}

      {choice === 'google_sheet' && (
        <div>
          <div className="efd-hint" style={{ marginBottom: 12 }}>
            A Sheet Sync creates and updates matching Targets on its own, straight from a spreadsheet — pick an
            existing one to see it in action, or set up a new one now.
          </div>
          {loading && <EmptyState message="Loading…" />}
          {error && <ErrorState message={error} />}
          {!loading && !error && syncs.length === 0 && <EmptyState message="No Sheet Syncs yet for this Business." />}
          {!loading && !error && syncs.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0 }}>
              {syncs.map((s) => (
                <li
                  key={s.id}
                  onClick={() => onPickSheetSync(s)}
                  style={{ cursor: 'pointer', padding: '10px 12px', borderBottom: '1px solid var(--efd-line)', borderRadius: 6 }}
                >
                  <b>{s.name}</b>
                  <div className="efd-mono" style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                    {s.product_name} · {s.metric} → target {s.target_value} {s.unit}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setChoice(null)}>
              ← Back
            </button>
            <button type="button" className="efd-btn efd-sm efd-primary" onClick={onCreateSheetSync}>
              + Create a new Sheet Sync
            </button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
