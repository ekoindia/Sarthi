import React, { useEffect, useMemo, useState } from 'react';
import { ListHeader } from '../entities/components/ListHeader';
import { EmptyState, ErrorState } from '../entities/components/EmptyState';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { ApiRequestError } from '../entities/api/http';
import { JobForm } from './JobForm';
import { RunsPanel } from './RunsPanel';
import { DescribeJobPanel } from './DescribeJobPanel';
import { TemplatesPanel } from './TemplatesPanel';
import { AutomationStatusPanel } from './AutomationStatusPanel';
import { createJob, deleteJob, listJobs, runJob, updateJob } from './api/jobs';
import type { ApiFieldError } from '../entities/types';
import type { Job, JobInput } from './types';

function describeSource(job: Job): string {
  return job.data_source.type === 'internal' ? `Internal · ${job.data_source.entity}` : `Google Sheet`;
}

export function JobsPage() {
  const { businessId, businesses, picker } = useBusinessScope();
  const [data, setData] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'none' | 'create' | 'describe' | 'templates'>('none');
  const [editing, setEditing] = useState<Job | null>(null);
  const [draft, setDraft] = useState<JobInput | null>(null);
  const [draftFieldErrors, setDraftFieldErrors] = useState<ApiFieldError[] | undefined>();
  const [runsFor, setRunsFor] = useState<Job | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runFeedback, setRunFeedback] = useState<Record<string, string>>({});

  const filters = useMemo(() => ({ business_id: businessId }), [businessId]);

  const load = () => {
    setLoading(true);
    listJobs(filters)
      .then((res) => {
        setData(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load Jobs.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [filters.business_id]);

  const businessName = businesses.find((b) => b.id === businessId)?.name;
  const closeDrawer = () => {
    setDrawer('none');
    setEditing(null);
    setDraft(null);
    setDraftFieldErrors(undefined);
  };

  const handleRun = async (job: Job) => {
    setRunningId(job.id);
    setRunFeedback((prev) => ({ ...prev, [job.id]: '' }));
    try {
      const result = await runJob(job.id);
      const summary =
        result.status === 'completed'
          ? `Matched ${result.matched_count ?? 0} row(s), sent ${result.alerts?.filter((a) => a.status === 'sent').length ?? 0} message(s).`
          : `Failed: ${result.error ?? 'unknown error'}`;
      setRunFeedback((prev) => ({ ...prev, [job.id]: summary }));
      load();
    } catch (err) {
      setRunFeedback((prev) => ({
        ...prev,
        [job.id]: err instanceof ApiRequestError ? err.message : 'Run failed.',
      }));
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div>
      <ListHeader
        eyebrow="Automate · Jobs"
        title="Jobs"
        description="Give a Job a data source, a condition, and a message template — it fetches the data, checks the condition, and sends the message through Email/WhatsApp/SMS on the schedule you pick."
        onCreate={() => setDrawer('create')}
        createLabel="Job"
        canCreate={!!businessId}
      />

      <AutomationStatusPanel businessId={businessId} />

      <div style={{ margin: '0 0 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        {picker}
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="efd-btn efd-sm" onClick={() => setDrawer('templates')}>
            WhatsApp Templates
          </button>
          <button type="button" className="efd-btn efd-sm" disabled={!businessId} onClick={() => setDrawer('describe')}>
            ✨ Describe with AI
          </button>
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={load} />}
      {!error && !loading && data.length === 0 && <EmptyState message="No Jobs yet — create one to get started." />}
      {!error && (loading || data.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Data source</th>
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
              {data.map((job) => (
                <tr key={job.id}>
                  <td>
                    <b>{job.name}</b>
                    <div style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                      {job.conditions.length} condition(s) · {job.recipients.length} recipient(s)
                    </div>
                    {runFeedback[job.id] && (
                      <div className="efd-hint" style={{ marginTop: 4 }}>
                        {runFeedback[job.id]}
                      </div>
                    )}
                  </td>
                  <td className="efd-mono" style={{ fontSize: 12 }}>
                    {describeSource(job)}
                  </td>
                  <td className="efd-mono" style={{ fontSize: 12 }}>
                    {job.cadence === 'daily' ? `Daily @ ${job.time_of_day}` : job.cadence}
                  </td>
                  <td>{job.enabled ? 'Yes' : 'No'}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="efd-btn efd-sm efd-primary"
                        disabled={runningId === job.id}
                        onClick={() => handleRun(job)}
                      >
                        {runningId === job.id ? 'Running…' : 'Run now'}
                      </button>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setRunsFor(job)}>
                        Runs
                      </button>
                      <button type="button" className="efd-btn efd-sm efd-ghost" onClick={() => setEditing(job)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="efd-btn efd-sm efd-danger"
                        onClick={async () => {
                          if (window.confirm(`Delete "${job.name}"? This stops it from running again.`)) {
                            await deleteJob(job.id);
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
        <JobForm
          initial={editing ?? undefined}
          draft={editing ? undefined : draft ?? undefined}
          draftFieldErrors={editing ? undefined : draftFieldErrors}
          businessId={businessId}
          businessName={businessName}
          onClose={closeDrawer}
          onSubmit={async (input) => {
            if (editing) await updateJob(editing.id, input);
            else await createJob(input);
            load();
          }}
        />
      )}

      {drawer === 'describe' && (
        <DescribeJobPanel
          onClose={() => setDrawer('none')}
          onDrafted={(d, fieldErrors) => {
            setDraft(d);
            setDraftFieldErrors(fieldErrors);
            setDrawer('create');
          }}
        />
      )}

      {drawer === 'templates' && <TemplatesPanel businessId={businessId} onClose={() => setDrawer('none')} />}

      {runsFor && <RunsPanel job={runsFor} onClose={() => setRunsFor(null)} />}
    </div>
  );
}
