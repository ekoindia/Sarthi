import React, { useEffect, useMemo, useState } from 'react';
import { Badge, Card, InfoPop, KpiCard } from '../../ui/cards';
import type { Tone } from '../../ui/cards';
import '../../ui/cards.css';
import './pipeline.css';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { ApiRequestError } from '../entities/api/http';
import { getAgentPipelineOverview, getAgentPipelineActivity, getAgentMap } from './api/dashboard';
import type { AgentPipelineOverview, AgentPipelineActivityResponse, AgentPipelineEvent, AgentMapResponse } from './types';
import { HiveMap, HiveMapLegend } from './components/HiveMap';
import { FleetLanes } from './components/FleetLanes';
import { AgentFlowDiagram } from './components/AgentFlowDiagram';
import { listSystemJobs } from '../jobs/api/systemJobs';
import type { SystemJob } from '../jobs/api/systemJobs';
import { listSheetSyncs } from '../sheetSyncs/api/sheetSyncs';

const POLL_MS = 15_000;

const AGENT_COLOR: Record<AgentPipelineEvent['agent'], string> = {
  'Per-Goal Planner': '#6d5ef0',
  'CSP Focus Agent': '#0ea5a5',
  'Auto-Ack Agent': '#3b82f6',
  'Human reviewer': '#8b5cf6',
  'Nudge Sender': '#d97706',
  'Insights Agent': '#dc2626',
};

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0 || Number.isNaN(ms)) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// Ranked, grouped exceptions rather than a raw error log
// (design-nos/NOS-DESIGN-SPEC.md §4.1 Band 3) — one row per (agent, cause)
// with a real affected-count, ranked so a problem hitting many CSPs
// surfaces above a rare one-off.
function attentionRows(events: AgentPipelineEvent[]): { agent: string; cause: string; count: number; mostRecent: string }[] {
  const groups = new Map<string, { agent: string; cause: string; count: number; mostRecent: string }>();
  for (const e of events) {
    if (e.ok) continue;
    const cause = e.text.replace(/^(Failed to send \w+ to|Review failed for|Planned)\s+.+?(→|—|$)/, '$1…$2').trim() || e.text;
    const key = `${e.agent}::${cause}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      if (e.ts > existing.mostRecent) existing.mostRecent = e.ts;
    } else {
      groups.set(key, { agent: e.agent, cause, count: 1, mostRecent: e.ts });
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.count - a.count);
}

/**
 * "I want a visual representation section where I could see how the agents
 * are working" — one continuous live view, not a stack of disconnected
 * boxes: what's running (System processes), the headline numbers, the fleet
 * itself (hive map + what needs attention, as one panel), then the raw feed.
 * Every number is read straight from the database on each poll — nothing
 * here is mocked.
 */
export function AgentPipelinePage() {
  const { businessId, picker } = useBusinessScope();
  const [overview, setOverview] = useState<AgentPipelineOverview | null>(null);
  const [activity, setActivity] = useState<AgentPipelineActivityResponse | null>(null);
  const [map, setMap] = useState<AgentMapResponse | null>(null);
  const [systemJobs, setSystemJobs] = useState<SystemJob[] | null>(null);
  const [sheetSyncSummary, setSheetSyncSummary] = useState<{ enabled: number; total: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastPolledAt, setLastPolledAt] = useState<number | null>(null);
  const [mapTab, setMapTab] = useState<'hive' | 'lanes' | 'flow'>('hive');

  const filters = useMemo(() => ({ business_id: businessId }), [businessId]);

  const load = (isFirst: boolean) => {
    if (isFirst) setLoading(true);
    setError(null);
    Promise.all([
      getAgentPipelineOverview(filters),
      getAgentPipelineActivity({ ...filters, limit: 50 }),
      getAgentMap(filters),
      listSystemJobs(),
      listSheetSyncs({ business_id: businessId }),
    ])
      .then(([ov, act, m, jobs, syncs]) => {
        setOverview(ov);
        setActivity(act);
        setMap(m);
        setSystemJobs(jobs.data);
        setSheetSyncSummary({ enabled: syncs.data.filter((s) => s.enabled).length, total: syncs.data.length });
        setLastPolledAt(Date.now());
      })
      .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load agent pipeline.'))
      .finally(() => {
        if (isFirst) setLoading(false);
      });
  };

  useEffect(() => {
    // useBusinessScope resolves the Business list asynchronously — on first
    // render (especially for an operator) `businessId` is briefly undefined,
    // and firing the request anyway just produces a guaranteed
    // "businessId required" error the user has to manually retry. Wait for
    // a real id instead of racing it.
    if (!filters.business_id) return undefined;
    load(true);
    const timer = setInterval(() => load(false), POLL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.business_id]);

  const attention = useMemo(() => attentionRows(activity?.events ?? []), [activity]);

  const insightsFailing =
    !!overview &&
    (overview.insight_runs_by_status.failed ?? 0) > 0 &&
    (overview.insight_runs_by_status.applied ?? 0) === 0 &&
    (overview.insight_runs_by_status.no_recommendation ?? 0) === 0;

  const sent = overview?.nudges_by_status.sent ?? 0;
  const sendFailed = overview?.nudges_by_status.send_failed ?? 0;
  const sendTotal = sent + sendFailed;
  const sendSuccessPct = sendTotal ? Math.round((sent / sendTotal) * 1000) / 10 : null;

  const agentSweepJob = systemJobs?.find((j) => j.job_name === 'agentSweep');
  const insightsJob = systemJobs?.find((j) => j.job_name === 'insights');

  // Real system status — never a decorative "all green": incident means a
  // whole layer is actually down (every recent send failed, or every recent
  // Insights run failed), degraded means something real needs attention but
  // the pipeline is still working, nominal otherwise.
  const systemStatus: 'nominal' | 'degraded' | 'incident' =
    insightsFailing || (sendTotal > 0 && sent === 0)
      ? 'incident'
      : sendFailed > 0 || attention.length > 0 || !overview?.supervisor_last_tick
        ? 'degraded'
        : 'nominal';
  const systemStatusLabel = { nominal: 'Nominal', degraded: 'Degraded', incident: 'Incident' }[systemStatus];
  const systemStatusWhy =
    systemStatus === 'incident'
      ? insightsFailing
        ? 'Insights Agent: every recent run failed'
        : 'Nudge Sender: every recent send failed'
      : systemStatus === 'degraded'
        ? attention.length > 0
          ? `${attention.length} open attention item${attention.length === 1 ? '' : 's'}`
          : sendFailed > 0
            ? `${sendFailed} nudge${sendFailed === 1 ? '' : 's'} failed to send`
            : 'Supervisor has not ticked yet'
        : 'All processes healthy';

  const countByType = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of map?.cells ?? []) counts[c.agent_type] = (counts[c.agent_type] ?? 0) + 1;
    return counts;
  }, [map]);
  // Per-type "is this one actually running right now" — the real state each
  // hive cell already carries, not one shared flag guessed from the overall
  // agents_changing_now total.
  const runningByType = useMemo(() => {
    const running = new Set<string>();
    for (const c of map?.cells ?? []) if (c.state === 'running') running.add(c.agent_type);
    return running;
  }, [map]);
  // The map only shows insights-agent cells for reviews within the last 24h
  // (see getAgentMap's header comment) — for the flow diagram's count, the
  // full daily total from the overview is the more honest "how much work
  // this agent did" number, so prefer that when the map's own window is empty.
  const insightsAgentCount =
    countByType['insights-agent'] ??
    (overview
      ? (overview.insight_runs_by_status.applied ?? 0) +
        (overview.insight_runs_by_status.no_recommendation ?? 0) +
        (overview.insight_runs_by_status.failed ?? 0)
      : 0);

  const statusTone: Tone = systemStatus === 'nominal' ? 'good' : systemStatus === 'degraded' ? 'warn' : 'bad';
  const typeCount = new Set((map?.cells ?? []).map((c) => c.agent_type)).size;
  const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="cd cd-light" data-testid="agent-pipeline-page">
      <header className="cd-bar">
        <div>
          <h1>Agent Pipeline</h1>
          <div className="cd-bar-sub">Every automated process this app runs, and the fleet each one is working on — live, on real data.</div>
        </div>
        <div className="cd-bar-space" />
        {picker}
        {!loading && overview && (
          <span title={systemStatusWhy}>
            <Badge tone={statusTone}>{systemStatusLabel}</Badge>
          </span>
        )}
        <Badge tone="good">live · 15s</Badge>
        <span className="cd-bar-sub">{lastPolledAt ? `Updated ${timeAgo(new Date(lastPolledAt).toISOString())}` : ''}</span>
      </header>

      {error && (
        <div className="cd-error" role="alert">
          {error}
          <div><button type="button" className="cd-link-btn" onClick={() => load(true)}>Retry</button></div>
        </div>
      )}
      {!error && loading && <div className="cd-skel" aria-busy="true"><i /><i /></div>}

      {!error && !loading && overview && (
        <>
          {insightsFailing && (
            <div className="cd-error" role="alert">
              Performance Review: every recent run has failed. Every other process below is unaffected — this is the one
              AI-reasoning layer, not the routine planning pipeline.
            </div>
          )}

          <div className="cd-grid4">
            <KpiCard icon="🤖" label="Live agent instances" value={map?.count ?? 0} badge={`${typeCount} types`} badgeTone="info" sub={`across ${typeCount} agent types`} />
            <KpiCard icon="⚡" label="Actively changing" value={overview.agents_changing_now} badge="Right now" badgeTone="info" sub={`vs. ${overview.agents_checked_now} just health-checked`} />
            <KpiCard icon="🎯" label="Goals covered" value={overview.goals_active} badge="Active" badgeTone="good" />
            <KpiCard icon="📨" label="Nudges sent" value={sent} badge={sendFailed ? `${sendFailed} failed` : 'None failed'} badgeTone={sendFailed > sent ? 'bad' : sendFailed ? 'warn' : 'good'} sub={sendSuccessPct != null ? `${sendSuccessPct}% went through` : 'No sends yet'} />
            <KpiCard icon="🧠" label="Insight reviews" value={(overview.insight_runs_by_status.applied ?? 0) + (overview.insight_runs_by_status.no_recommendation ?? 0)} badge={insightsFailing ? 'Failing' : overview.insight_runs_by_status.failed ? `${overview.insight_runs_by_status.failed} failed` : 'Fine'} badgeTone={insightsFailing ? 'bad' : overview.insight_runs_by_status.failed ? 'warn' : 'good'} />
            <KpiCard icon="🔔" label="Needs attention" value={attention.length} badge={attention.length > 0 ? 'Look at these' : 'All clear'} badgeTone={attention.length > 0 ? 'bad' : 'good'} />
          </div>

          <Card title="System processes" className="pl-card" right={<InfoPop label="What are these?" title="System processes"><p>Each one is a job the app runs on its own. A green dot means it is running as expected; a red dot means it needs a look.</p></InfoPop>}>
            <div className="pl-procs">
              <ProcessCard
                name="Supervisor"
                detail={overview.supervisor_last_tick ? `Checked ${overview.supervisor_last_tick.checked} CSPs ${timeAgo(overview.supervisor_last_tick.at)}` : 'No recent tick'}
                ok={!!overview.supervisor_last_tick}
              />
              <ProcessCard
                name="Daily Partner Check"
                detail={agentSweepJob ? `${agentSweepJob.enabled ? agentSweepJob.cadence : 'paused'} · last ran ${timeAgo(agentSweepJob.last_run_started_at)}` : 'Unknown'}
                ok={!agentSweepJob || (agentSweepJob.enabled && !!agentSweepJob.last_run_started_at)}
              />
              <ProcessCard
                name="Performance Review"
                detail={insightsJob ? `${insightsJob.enabled ? insightsJob.cadence : 'paused'} · last ran ${timeAgo(insightsJob.last_run_started_at)}` : 'Unknown'}
                ok={!insightsFailing && (!insightsJob || insightsJob.enabled)}
              />
              <ProcessCard
                name="Auto-Ack"
                detail={`${overview.plans_auto_acknowledged} of ${overview.plans_acknowledged} plans auto-acknowledged`}
                ok
              />
              <ProcessCard
                name="Nudge Sender"
                detail={sendSuccessPct != null ? `${sendSuccessPct}% send success (${sent}/${sendTotal})` : 'No sends yet'}
                ok={sendSuccessPct == null || sendSuccessPct > 50}
              />
              <ProcessCard
                name="Sheet Sync"
                detail={sheetSyncSummary ? `${sheetSyncSummary.enabled} of ${sheetSyncSummary.total} enabled` : 'Unknown'}
                ok={!sheetSyncSummary || sheetSyncSummary.enabled > 0}
              />
            </div>
          </Card>
        </>
      )}

      {!error && !loading && map && map.cells.length > 0 && (
        <Card
          title="Fleet map"
          className="pl-card"
          right={
            <div className="pl-tabs" role="group" aria-label="Fleet map view">
              {(['hive', 'lanes', 'flow'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={`cd-link-btn ${mapTab === tab ? 'pl-on' : ''}`}
                  aria-pressed={mapTab === tab}
                  onClick={() => setMapTab(tab)}
                >
                  {tab === 'hive' ? 'Hive' : tab === 'lanes' ? 'Lanes' : 'Flow'}
                </button>
              ))}
            </div>
          }
        >
          <div className="cd-bar-sub">
            {mapTab === 'hive' && 'One cell per agent instance · grouped by real agent type'}
            {mapTab === 'lanes' && 'One row per agent type · which type is unhealthy'}
            {mapTab === 'flow' && 'The real hand-off chain between agent types'}
          </div>
          <div className="efd-root pl-map">
            {mapTab === 'hive' && (
              <>
                <HiveMap cells={map.cells} supervisorTickAt={overview?.supervisor_last_tick?.at ?? null} />
                <HiveMapLegend />
              </>
            )}
            {mapTab === 'lanes' && <FleetLanes cells={map.cells} />}
            {mapTab === 'flow' && (
              <div style={{ padding: '10px 0' }}>
                <div style={{ marginBottom: 10 }}>
                  <InfoPop label="How is this worked out?" title="How the agents hand work on">
                    <p>
                      Goal Planner produces a plan for every Goal → CSP Focus Agent, the main CSP-level agent, picks one
                      per partner to act on → Nudge Sender sends it. Insights Agent reviews outcomes and hands its
                      findings back to the CSP Focus Agent, which decides what to apply and updates the plan.
                    </p>
                  </InfoPop>
                </div>
                <AgentFlowDiagram
                  goalPlanner={countByType['goal-planner'] ?? 0}
                  focusAgent={countByType['csp-focus-agent'] ?? 0}
                  nudgeSender={countByType['nudge-sender'] ?? 0}
                  insightsAgent={insightsAgentCount}
                  goalPlannerActive={runningByType.has('goal-planner')}
                  focusAgentActive={runningByType.has('csp-focus-agent')}
                  nudgeSenderActive={runningByType.has('nudge-sender')}
                  insightsAgentActive={runningByType.has('insights-agent')}
                />
              </div>
            )}
          </div>
        </Card>
      )}

      {!error && !loading && attention.length > 0 && (
        <Card title="Needs attention" className="pl-card">
          <ul className="pl-list">
            {attention.slice(0, 8).map((row) => (
              <li key={`${row.agent}::${row.cause}`} className="pl-row pl-bad">
                <span className="pl-av bad" aria-hidden="true">{initials(row.agent)}</span>
                <div className="pl-row-main">
                  <div>{row.cause}</div>
                  <div className="cd-bar-sub">{row.agent} · last seen {timeAgo(row.mostRecent)}</div>
                </div>
                <Badge tone="bad">×{row.count}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Live activity — what each agent just did" className="pl-card">
        {!error && !loading && activity && activity.events.length === 0 && <div className="cd-empty">No agent activity yet.</div>}
        {!error && activity && activity.events.length > 0 && (
          <ul className="pl-list">
            {activity.events.map((e, i) => (
              <li key={`${e.ts}-${i}`} className={`pl-row ${e.ok ? '' : 'pl-bad'}`}>
                <span className="pl-av" style={{ background: e.ok ? AGENT_COLOR[e.agent] : '#dc2626' }} aria-hidden="true">{initials(e.agent)}</span>
                <div className="pl-row-main">
                  <div className={e.ok ? '' : 'pl-fail'}>{e.text}</div>
                  <div className="cd-bar-sub">{e.agent} · {timeAgo(e.ts)}</div>
                </div>
                {!e.ok && <Badge tone="bad">Failed</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function ProcessCard({ name, detail, ok }: { name: string; detail: string; ok: boolean }) {
  return (
    <div className="pl-proc">
      <span aria-hidden="true" className={`pl-dot ${ok ? 'ok' : 'bad'}`} />
      <div className="pl-proc-text">
        <div className="pl-proc-name">{name}</div>
        <div className="cd-bar-sub">{detail}</div>
      </div>
      <Badge tone={ok ? 'good' : 'bad'}>{ok ? 'OK' : 'Check'}</Badge>
    </div>
  );
}
