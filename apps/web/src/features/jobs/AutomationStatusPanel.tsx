import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { listSheetSyncs } from '../sheetSyncs/api/sheetSyncs';
import { getDashboardSummary, getMessageLog } from '../dashboard/api/dashboard';
import { listSystemJobs, runSystemJob, updateSystemJob } from './api/systemJobs';
import type { SystemJob } from './api/systemJobs';
import { SelectField, TextField, SwitchField } from '../entities/components/FormField';
import { useIsOperator } from '../entities/session/SessionContext';
import { ApiRequestError } from '../entities/api/http';
import { ErrorState } from '../entities/components/EmptyState';

const CADENCE_OPTIONS = [
  { value: 'daily', label: 'Daily' },
  { value: 'manual', label: 'Manual only' },
];

/**
 * The control surface for the two schedulers that actually produce/adjust
 * Agent Plans — Agent Sweep and Insights (apps/server/src/entities/systemJobs).
 * Previously these were invisible always-on timers with no config table at
 * all (see db/migrations/0025's header for the history) — every plan the
 * Review Queue shows came from one of these two, with no way to pause,
 * reschedule, or run either on demand. This is that control, plus the
 * lighter-weight status links for Sheet Sync / the Message log that used to be this
 * panel's whole content.
 */
export function AutomationStatusPanel({ businessId }: { businessId?: string }) {
  const isOperator = useIsOperator();
  const [jobs, setJobs] = useState<SystemJob[] | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [runningName, setRunningName] = useState<string | null>(null);
  const [runFeedback, setRunFeedback] = useState<Record<string, string>>({});
  const [savingName, setSavingName] = useState<string | null>(null);

  const [sheetSyncCount, setSheetSyncCount] = useState<number | null>(null);
  const [pendingPlans, setPendingPlans] = useState<number | null>(null);
  const [sentToday, setSentToday] = useState<number | null>(null);

  const loadJobs = () => {
    listSystemJobs()
      .then((res) => {
        setJobs(res.data);
        setJobsError(null);
      })
      .catch((err) => setJobsError(err instanceof ApiRequestError ? err.message : 'Failed to load automation jobs.'));
  };

  useEffect(loadJobs, []);

  useEffect(() => {
    listSheetSyncs({ business_id: businessId })
      .then((res) => setSheetSyncCount(res.data.filter((s) => s.enabled).length))
      .catch(() => setSheetSyncCount(null));
  }, [businessId]);

  useEffect(() => {
    getDashboardSummary({ business_id: businessId })
      .then((res) => setPendingPlans(res.plans_pending_ack_count))
      .catch(() => setPendingPlans(null));
  }, [businessId]);

  useEffect(() => {
    // every message the agents really sent (WhatsApp and email), from the one Message log
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    getMessageLog({ business_id: businessId, status: 'sent', limit: 200 })
      .then((res) => setSentToday(res.data.filter((r) => r.sent_at && Date.parse(r.sent_at) >= startOfToday.getTime()).length))
      .catch(() => setSentToday(null));
  }, [businessId]);

  const patchJob = async (job: SystemJob, patch: Parameters<typeof updateSystemJob>[1]) => {
    setSavingName(job.job_name);
    try {
      const updated = await updateSystemJob(job.job_name, patch);
      setJobs((prev) => (prev ? prev.map((j) => (j.job_name === job.job_name ? updated : j)) : prev));
    } catch (err) {
      setJobsError(err instanceof ApiRequestError ? err.message : 'Could not update this job.');
    } finally {
      setSavingName(null);
    }
  };

  const handleToggle = (job: SystemJob, next: boolean) => {
    if (!next && job.job_name === 'agentSweep') {
      if (!window.confirm(`Turn off "${job.label}"? No new plans will be made for any partner until you turn it back on.`)) {
        return;
      }
    }
    patchJob(job, { enabled: next });
  };

  const handleRun = async (job: SystemJob) => {
    if (!window.confirm(`Run "${job.label}" now for every partner? The app may run slowly for a minute or two while it works.`)) {
      return;
    }
    setRunningName(job.job_name);
    setRunFeedback((prev) => ({ ...prev, [job.job_name]: '' }));
    try {
      await runSystemJob(job.job_name);
      setRunFeedback((prev) => ({ ...prev, [job.job_name]: 'Run started.' }));
      loadJobs();
    } catch (err) {
      setRunFeedback((prev) => ({
        ...prev,
        [job.job_name]: err instanceof ApiRequestError ? err.message : 'Run failed to start.',
      }));
    } finally {
      setRunningName(null);
    }
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <p style={{ fontSize: 13, color: 'var(--efd-ink-mute)', margin: '0 0 8px' }}>
        These run automatically every day. Turn one off to pause it, or use "Run now" to run it right away instead of
        waiting. Running it manually can slow the app down for everyone for a minute or two, so avoid busy hours.
      </p>

      {jobsError && <ErrorState message={jobsError} onRetry={loadJobs} />}

      {jobs && (
        <div className="efd-tablewrap" style={{ marginBottom: 16 }}>
          <table className="efd-table">
            <thead>
              <tr>
                <th>Task</th>
                <th>Runs</th>
                <th className="efd-center">On</th>
                <th>Last run</th>
                <th aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.job_name}>
                  <td>
                    <b>{job.label}</b>
                    <div style={{ fontSize: 11.5, color: 'var(--efd-ink-mute)' }}>{job.description}</div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <SelectField
                        value={job.cadence}
                        disabled={!isOperator || savingName === job.job_name}
                        onChange={(e) => patchJob(job, { cadence: e.target.value as SystemJob['cadence'] })}
                        options={CADENCE_OPTIONS}
                      />
                      {job.cadence === 'daily' && (
                        <TextField
                          style={{ width: 76 }}
                          defaultValue={job.time_of_day ?? ''}
                          placeholder="HH:MM"
                          disabled={!isOperator || savingName === job.job_name}
                          onBlur={(e) => {
                            if (e.target.value !== job.time_of_day) patchJob(job, { time_of_day: e.target.value });
                          }}
                        />
                      )}
                    </div>
                  </td>
                  <td className="efd-center">
                    <SwitchField
                      checked={job.enabled}
                      onChange={(next) => handleToggle(job, next)}
                    />
                  </td>
                  <td className="efd-mono" style={{ fontSize: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {job.last_run_ok != null && (
                        <span
                          title={job.last_run_ok ? 'Last run was healthy' : job.last_run_error || 'Last run was not healthy'}
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            flexShrink: 0,
                            background: job.last_run_ok ? 'var(--efd-up-fg, #1a8a4c)' : 'var(--efd-failed-fg, #c0392b)',
                          }}
                        />
                      )}
                      {job.last_run_started_at ? new Date(job.last_run_started_at).toLocaleString() : 'Never'}
                    </div>
                    {job.last_run_ok === false && job.last_run_error && (
                      <div style={{ color: 'var(--efd-failed-fg)', fontSize: 11, marginTop: 2, whiteSpace: 'normal' }}>
                        {job.last_run_error}
                      </div>
                    )}
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                      <button
                        type="button"
                        className="efd-btn efd-sm"
                        disabled={!isOperator || runningName === job.job_name}
                        onClick={() => handleRun(job)}
                      >
                        {runningName === job.job_name ? 'Running…' : 'Run now'}
                      </button>
                      {runFeedback[job.job_name] && (
                        <span style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>{runFeedback[job.job_name]}</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="efd-kpis">
        <Link to="/sheet-syncs" className="efd-kpi" style={{ textDecoration: 'none', color: 'inherit' }}>
          <div className="efd-k-lbl">Connected sheets</div>
          <div className="efd-k-val">{sheetSyncCount ?? '—'}</div>
        </Link>
        <Link to="/dashboard" className="efd-kpi" style={{ textDecoration: 'none', color: 'inherit' }}>
          <div className="efd-k-lbl">Plans waiting for approval</div>
          <div className="efd-k-val">{pendingPlans ?? '—'}</div>
        </Link>
        <Link to="/messages" className="efd-kpi" style={{ textDecoration: 'none', color: 'inherit' }}>
          <div className="efd-k-lbl">Messages sent today</div>
          <div className="efd-k-val">{sentToday ?? '—'}</div>
        </Link>
      </div>
    </div>
  );
}
