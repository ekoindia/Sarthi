import React, { useEffect, useMemo, useState } from 'react';
import { ListHeader } from '../entities/components/ListHeader';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { ApiRequestError } from '../entities/api/http';
import { SheetSyncForm } from './SheetSyncForm';
import { SheetSyncRunsPanel } from './SheetSyncRunsPanel';
import { createSheetSync, deleteSheetSync, listSheetSyncs, runSheetSync, updateSheetSync } from './api/sheetSyncs';
import type { SheetSync, SheetSyncInput } from './types';

export function SheetSyncsPage() {
  const { businessId, businesses, picker } = useBusinessScope();
  const [data, setData] = useState<SheetSync[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'none' | 'create'>('none');
  const [editing, setEditing] = useState<SheetSync | null>(null);
  const [runsFor, setRunsFor] = useState<SheetSync | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runFeedback, setRunFeedback] = useState<Record<string, string>>({});

  const filters = useMemo(() => ({ business_id: businessId }), [businessId]);

  const load = () => {
    setLoading(true);
    listSheetSyncs(filters)
      .then((res) => {
        setData(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load Sheet Syncs.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [filters.business_id]);

  const businessName = businesses.find((b) => b.id === businessId)?.name;
  const closeDrawer = () => {
    setDrawer('none');
    setEditing(null);
  };

  const handleRun = async (sync: SheetSync) => {
    setRunningId(sync.id);
    setRunFeedback((prev) => ({ ...prev, [sync.id]: '' }));
    try {
      const result = await runSheetSync(sync.id);
      const summary =
        result.status === 'completed'
          ? `Matched ${result.matched_count ?? 0} row(s) — ${result.created_me_count ?? 0} new ME(s), ${result.created_goal_count ?? 0} new goal(s), ${result.recorded_count ?? 0} progress update(s).`
          : `Failed: ${result.error ?? 'unknown error'}`;
      setRunFeedback((prev) => ({ ...prev, [sync.id]: summary }));
      load();
    } catch (err) {
      setRunFeedback((prev) => ({ ...prev, [sync.id]: err instanceof ApiRequestError ? err.message : 'Run failed.' }));
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div>
      <ListHeader
        eyebrow="Automate · Sheet Sync"
        title="Sheet Sync"
        description="Point a Sheet Sync at a Google Sheet — it keeps Micro-entrepreneurs, Products/Activities, and Goal progress up to date automatically, every day, from that sheet's own columns."
        onCreate={() => setDrawer('create')}
        createLabel="Sheet Sync"
        canCreate={!!businessId}
      />

      <div style={{ margin: '0 0 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>{picker}</div>

      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !loading && data.length === 0 && <EmptyState message="No Sheet Syncs yet — create one to get started." />}
      {!error && (loading || data.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Sheet Sync</th>
                <th>Tracks</th>
                <th>Schedule</th>
                <th>Enabled</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {loading && data.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {data.map((sync) => (
                <tr key={sync.id}>
                  <td>
                    <b>{sync.name}</b>
                    <div style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                      Identity: {sync.identity_field}
                      {sync.conditions && sync.conditions.length ? ` · ${sync.conditions.length} condition(s)` : ''}
                    </div>
                    {runFeedback[sync.id] && (
                      <div className="efd-hint" style={{ marginTop: 4 }}>
                        {runFeedback[sync.id]}
                      </div>
                    )}
                  </td>
                  <td className="efd-mono" style={{ fontSize: 12 }}>
                    {sync.product_name} · {sync.metric} → target {sync.target_value} {sync.unit}
                  </td>
                  <td className="efd-mono" style={{ fontSize: 12 }}>
                    {sync.cadence === 'daily' ? `Daily @ ${sync.time_of_day}` : sync.cadence}
                  </td>
                  <td>{sync.enabled ? 'Yes' : 'No'}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <button type="button" className="efd-btn efd-sm efd-primary" disabled={runningId === sync.id} onClick={() => handleRun(sync)}>
                        {runningId === sync.id ? 'Running…' : 'Run now'}
                      </button>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setRunsFor(sync)}>
                        Runs
                      </button>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setEditing(sync)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="efd-btn efd-sm efd-danger"
                        onClick={async () => {
                          if (window.confirm(`Delete "${sync.name}"? This stops it from running again.`)) {
                            await deleteSheetSync(sync.id);
                            load();
                          }
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(drawer === 'create' || editing) && (
        <SheetSyncForm
          initial={editing ?? undefined}
          businessId={businessId}
          businessName={businessName}
          onClose={closeDrawer}
          onSubmit={async (input: SheetSyncInput) => {
            if (editing) await updateSheetSync(editing.id, input);
            else await createSheetSync(input);
            load();
          }}
        />
      )}

      {runsFor && <SheetSyncRunsPanel sync={runsFor} onClose={() => setRunsFor(null)} />}
    </div>
  );
}
