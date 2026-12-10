import React, { useEffect, useState } from 'react';
import { Drawer } from '../entities/components/Drawer';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { ApiRequestError } from '../entities/api/http';
import { listJobRunAlerts, listJobRuns } from './api/jobs';
import type { Job, JobRun, JobRunAlert } from './types';

function statusPill(status: string) {
  const cls =
    status === 'completed' || status === 'sent'
      ? 'efd-st-verified'
      : status === 'running' || status === 'skipped'
      ? 'efd-st-parked'
      : 'efd-st-failed';
  return (
    <span className={`efd-pill ${cls}`}>
      <span className="efd-pd" />
      {status}
    </span>
  );
}

function AlertsList({ jobId, runId }: { jobId: string; runId: string }) {
  const [alerts, setAlerts] = useState<JobRunAlert[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listJobRunAlerts(jobId, runId)
      .then((res) => setAlerts(res.data))
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load alerts.'));
  }, [jobId, runId]);

  if (error) return <ErrorState message={error} />;
  if (!alerts) return <div className="efd-hint">Loading…</div>;
  if (alerts.length === 0) return <div className="efd-hint">No rows matched this run.</div>;

  return (
    <table className="efd-table" style={{ marginTop: 8 }}>
      <thead>
        <tr>
          <th>Recipient</th>
          <th>Channel</th>
          <th>To</th>
          <th>Status</th>
          <th>Error / skip reason</th>
        </tr>
      </thead>
      <tbody>
        {alerts.map((a) => (
          <tr key={a.id}>
            <td>{a.recipient_label ?? '—'}</td>
            <td className="efd-mono">{a.channel}</td>
            <td className="efd-mono">{a.recipient}</td>
            <td>{statusPill(a.status)}</td>
            <td style={{ color: a.status === 'skipped' ? 'var(--efd-ink-mute)' : 'var(--efd-failed-fg)' }}>
              {a.error ?? a.skip_reason ?? ''}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RunsPanel({ job, onClose }: { job: Job; onClose: () => void }) {
  const [runs, setRuns] = useState<JobRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    listJobRuns(job.id)
      .then((res) => {
        setRuns(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load run history.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [job.id]);

  return (
    <Drawer title={`Run history — ${job.name}`} onClose={onClose}>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !loading && runs.length === 0 && <EmptyState message="This Job hasn’t run yet." />}
      {!error && (loading || runs.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Trigger</th>
                <th>Status</th>
                <th>Matched</th>
                <th aria-label="expand" />
              </tr>
            </thead>
            <tbody>
              {loading && runs.length === 0 && (
                <tr>
                  <td colSpan={5}>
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
                    <td>
                      <button
                        type="button"
                        className="efd-btn efd-sm efd-ghost"
                        onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                      >
                        {expanded === r.id ? 'Hide' : 'View'}
                      </button>
                    </td>
                  </tr>
                  {expanded === r.id && (
                    <tr>
                      <td colSpan={5}>
                        {r.error ? (
                          <div style={{ color: 'var(--efd-failed-fg)' }}>{r.error}</div>
                        ) : (
                          <AlertsList jobId={job.id} runId={r.id} />
                        )}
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
