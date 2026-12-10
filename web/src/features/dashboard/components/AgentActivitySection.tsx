import React, { useEffect, useMemo, useState } from 'react';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import { ApiRequestError } from '../../entities/api/http';
import { getAgentActivity } from '../api/dashboard';
import type { AgentActivityResponse, CspAgentActivityRow, DashboardFilters } from '../types';

const FOCUS_REASON_LABEL: Record<string, string> = {
  slab_unlock: 'DFS slab unlock',
  furthest_behind: 'Furthest behind pace',
};

// goal.title is always "{product/metric} — {partner full name}" (set at
// planning time so a Goal reads standalone elsewhere in the app) — but on
// THIS table the partner's name is already the row's own first column, so
// showing it a second time here was pure repetition.
function focusProductLabel(goalTitle: string | null | undefined): string | null {
  if (!goalTitle) return null;
  const sepIndex = goalTitle.indexOf(' — ');
  return sepIndex === -1 ? goalTitle : goalTitle.slice(0, sepIndex);
}

function pacePill(pace: string | null) {
  if (!pace) return <span className="efd-muted">—</span>;
  const cls = pace === 'achieved' ? 'efd-st-verified' : pace === 'missed' ? 'efd-st-failed' : 'efd-st-parked';
  return (
    <span className={`efd-pill ${cls}`}>
      <span className="efd-pd" />
      {pace.replace('_', ' ')}
    </span>
  );
}

/**
 * "How many agents are running per CSP, how many messages actually went
 * out, and what's the achievement now for who got messaged" — folded onto
 * the real Dashboard 2026-09-09 (moved from its own /agent-activity page,
 * now removed) per explicit user request: "the dashboard should be one
 * only in the home page, you may add things there only". Reads GET
 * /dashboard/agent-activity, scoped by the SAME `filters` Dashboard's own
 * KPI tiles/trend charts already use — one Business picker, one filter
 * bar, for everything on this page.
 */
export function AgentActivitySection({ filters }: { filters: DashboardFilters }) {
  const [search, setSearch] = useState('');
  const [data, setData] = useState<AgentActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<CspAgentActivityRow[]>([]);

  const queryFilters = useMemo(() => ({ ...filters, q: search || undefined }), [filters, search]);

  const load = () => {
    setLoading(true);
    setError(null);
    getAgentActivity(queryFilters)
      .then((res) => {
        setData(res);
        setRows(res.csps);
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load agent activity.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(queryFilters)]);

  const loadMore = () => {
    if (!data?.page.next_cursor || loading || loadingMore) return;
    setLoadingMore(true);
    getAgentActivity({ ...queryFilters, cursor: data.page.next_cursor })
      .then((res) => {
        setRows((prev) => [...prev, ...res.csps]);
        setData((prev) => (prev ? { ...prev, page: res.page } : res));
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.'))
      .finally(() => setLoadingMore(false));
  };

  return (
    <div className="efd-panel" style={{ marginBottom: 14 }}>
      <h3>Agent activity — messages sent and where CSPs stand now</h3>
      <div className="efd-p-sub">
        How many agents are running per CSP, how many messages actually went out, and current pace on the Goal
        behind each sent message.
      </div>

      {error && <ErrorState message={error} onRetry={load} />}

      {data && !error && (
        <>
          <div className="efd-hint" style={{ margin: '12px 0 8px' }}>
            Achievement now, for goals behind a sent message (not a before/after — this app keeps no progress
            snapshot at send time):
          </div>
          <div className="efd-kpis" style={{ marginBottom: 20 }}>
            <div className="efd-kpi">
              <div className="efd-k-lbl">Achieved</div>
              <div className="efd-k-val">{data.summary.achievement_after_send.achieved}</div>
            </div>
            <div className="efd-kpi">
              <div className="efd-k-lbl">On track</div>
              <div className="efd-k-val">{data.summary.achievement_after_send.on_track}</div>
            </div>
            <div className="efd-kpi">
              <div className="efd-k-lbl">At risk</div>
              <div className="efd-k-val">{data.summary.achievement_after_send.at_risk}</div>
            </div>
            <div className="efd-kpi">
              <div className="efd-k-lbl">Missed</div>
              <div className="efd-k-val">{data.summary.achievement_after_send.missed}</div>
            </div>
          </div>
        </>
      )}

      <div className="efd-form-sec">By CSP</div>
      <div className="efd-toolbar" style={{ margin: '8px 0 16px' }}>
        <div className="efd-search">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or code…"
            aria-label="Search by name or code…"
          />
        </div>
        {data && (
          <span className="efd-tb-count">
            {rows.length} of {data.page.total_count} CSPs
          </span>
        )}
      </div>

      {!error && !loading && rows.length === 0 && <EmptyState message="No CSPs match this filter." />}
      {!error && (loading || rows.length > 0) && (
        <div className="efd-tablewrap">
          <table className="efd-table">
            <thead>
              <tr>
                <th>CSP</th>
                <th className="efd-num" style={{ whiteSpace: 'nowrap' }}>Agents running</th>
                <th className="efd-num" style={{ whiteSpace: 'nowrap' }}>Messages sent</th>
                <th style={{ whiteSpace: 'nowrap' }}>This month's focus</th>
                <th style={{ whiteSpace: 'nowrap' }}>Focus pace</th>
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <EmptyState message="Loading…" />
                  </td>
                </tr>
              )}
              {rows.map((c) => (
                <tr key={c.micro_entrepreneur_id}>
                  <td>
                    <b>{c.name}</b>
                    <div className="efd-mono" style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>
                      {c.external_ref}
                    </div>
                  </td>
                  <td className="efd-num">{c.active_agent_count}</td>
                  <td className="efd-num">{c.messages_sent_count}</td>
                  <td>
                    {focusProductLabel(c.focus_goal_title) ?? <span className="efd-muted">—</span>}
                    {c.focus_reason && (
                      <div style={{ fontSize: 11, color: 'var(--efd-ink-mute)' }}>{FOCUS_REASON_LABEL[c.focus_reason]}</div>
                    )}
                  </td>
                  <td>{pacePill(c.focus_pace_status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data?.page.next_cursor && (
            <div style={{ display: 'flex', justifyContent: 'center', margin: '16px 0' }}>
              <button type="button" className="efd-btn" disabled={loading || loadingMore} onClick={loadMore}>
                {loadingMore ? 'Loading…' : `Load more (${rows.length} of ${data.page.total_count})`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
