import React, { useEffect, useState } from 'react';
import { Drawer } from '../entities/components/Drawer';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { ApiRequestError } from '../entities/api/http';
import { listSheetSyncRunDetails, listSheetSyncRuns } from './api/sheetSyncs';
import type { SheetSync, SheetSyncRun, SheetSyncRunDetail } from './types';

function statusPill(status: string) {
  const cls = status === 'completed' || status === 'ok' ? 'efd-st-verified' : status === 'running' || status === 'skipped' ? 'efd-st-parked' : 'efd-st-failed';
  return (
    <span className={`efd-pill ${cls}`}>
      <span className="efd-pd" />
      {status}
    </span>
  );
}

function DetailsList({ syncId, runId }: { syncId: string; runId: string }) {
  const [details, setDetails] = useState<SheetSyncRunDetail[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listSheetSyncRunDetails(syncId, runId)
      .then((res) => setDetails(res.data))
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load run details.'));
  }, [syncId, runId]);

  if (error) return <ErrorState message={error} />;
  if (!details) return <div className="efd-hint">Loading…</div>;
  if (details.length === 0) return <div className="efd-hint">No rows matched this run.</div>;

  return (
    <table className="efd-table" style={{ marginTop: 8 }}>
      <thead>
        <tr>
          <th>Micro-entrepreneur</th>
          <th>Status</th>
          <th>Error / skip reason</th>
        </tr>
      </thead>
      <tbody>
        {details.map((d) => (
          <tr key={d.id}>
            <td>{d.recipient_label ?? '—'}</td>
            <td>{statusPill(d.status)}</td>
            <td style={{ color: d.status === 'skipped' ? 'var(--efd-ink-mute)' : 'var(--efd-failed-fg)' }}>{d.error ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SheetSyncRunsPanel({ sync, onClose }: { sync: SheetSync; onClose: () => void }) {
  const [runs, setRuns] = useState<SheetSyncRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    listSheetSyncRuns(sync.id)
      .then((res) => {
        setRuns(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load run history.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [sync.id]);

  return (
    <Drawer title={`Run history — ${sync.name}`} onClose={onClose}>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !loading && runs.length === 0 && <EmptyState message="This Sheet Sync hasn't run yet." />}
      {!error && (loading || runs.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Trigger</th>
                <th>Status</th>
                <th>Matched</th>
                <th>New MEs</th>
                <th>New Goals</th>
                <th>Recorded</th>
                <th aria-label="expand" />
              </tr>
            </thead>
            <tbody>
              {loading && runs.length === 0 && (
                <tr>
                  <td colSpan={8}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {runs.map((r) => (
                <React.Fragment key={r.id}>
                  <tr>
                    <td>{new Date(r.started_at).toLocaleString()}</td>
                    <td className="efd-mono">{r.trigger}</td>
                    <td>{statusPill(r.status)}</td>
                    <td>{r.matched_count ?? '—'}</td>
                    <td>{r.created_me_count ?? '—'}</td>
                    <td>{r.created_goal_count ?? '—'}</td>
                    <td>{r.recorded_count ?? '—'}</td>
                    <td>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setExpanded(expanded === r.id ? null : r.id)}>
                        {expanded === r.id ? 'Hide' : 'View'}
                      </button>
                    </td>
                  </tr>
                  {expanded === r.id && (
                    <tr>
                      <td colSpan={8}>
                        {r.error ? <div style={{ color: 'var(--efd-failed-fg)' }}>{r.error}</div> : <DetailsList syncId={sync.id} runId={r.id} />}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Drawer>
  );
}
