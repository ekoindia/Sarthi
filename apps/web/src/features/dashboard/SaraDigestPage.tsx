import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { ApiRequestError } from '../entities/api/http';
import { Badge, Card, InfoPop, KpiCard } from '../../ui/cards';
import '../../ui/cards.css';
import './sara-digest.css';
import { fullMonth } from '../../ui/format';
import {
  getSaraDigestSummary,
  getSaraDigestLog,
  getEricCommissionSummary,
  getEricCommissionLog,
  getEyesInactivitySummary,
  getEyesInactivityLog,
} from './api/dashboard';
import type {
  SaraDigestAction,
  SaraDigestLogResponse,
  SaraDigestRow,
  SaraDigestSummary,
  EricCommissionAction,
  EricCommissionPhase,
  EricCommissionLogResponse,
  EricCommissionRow,
  EricCommissionSummary,
  EyesInactivityAction,
  EyesInactivityLogResponse,
  EyesInactivityRow,
  EyesInactivitySummary,
} from './types';

type Agent = 'sara' | 'eric' | 'eyes';
type AnyAction = SaraDigestAction | EricCommissionAction | EyesInactivityAction;

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function currentMonthIso() {
  return new Date().toISOString().slice(0, 7);
}

function statusPill(action: AnyAction) {
  if (action === 'messaged') return <Badge tone="good">Messaged</Badge>;
  if (action === 'send_failed') return <Badge tone="bad">Send failed</Badge>;
  return <Badge tone="mute">{action === 'skipped_no_consent' ? 'No WhatsApp consent' : 'No phone on file'}</Badge>;
}

function initials(name: string | null) {
  return (name ?? '').replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || '?';
}

function Person({ name, code }: { name: string | null; code: string | null }) {
  return (
    <div className="efd-person sd-person">
      <span className="efd-avatar" aria-hidden="true">{initials(name)}</span>
      <div>
        <b>{name ?? '—'}</b>
        <span className="sd-ref">{code}</span>
      </div>
    </div>
  );
}

function fmtTime(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

const AGENT_IDENTITY: Record<Agent, { name: string; family: string; role: string; description: string }> = {
  sara: {
    name: 'SARA',
    family: 'Messaging Agent',
    role: 'Scheme Focus',
    description:
      "Picks ONE scheme-focus product per CSP each day — out of every scheme they're behind on — and sends a real WhatsApp digest about their progress toward it. Autonomous product selection, no human picks the message.",
  },
  eric: {
    name: 'Eric',
    family: 'Messaging Agent',
    role: 'Rural Commission Assurance',
    description:
      'Ensures every rural CSP earns the real ₹2,000 monthly rural commission — the bank condition is 21 login days and 100 transactions in the month. Analyses each CSP\'s gap and autonomously messages them at month-start and month-end.',
  },
  eyes: {
    name: 'E.Y.E.S',
    family: 'Messaging Agent',
    role: 'Inactivity Control',
    description:
      'Tracks every CSP\'s real inactivity daily with checkpoints at 3, 5, and 7 days — messages the CSP directly, then escalates to the District Coordinator at 5 days, and to BOTH the DC and the RM at 7 days if nothing has changed.',
  },
};

function AgentIdentityCard({ agent, summaryLine }: { agent: Agent; summaryLine: string | null }) {
  const identity = AGENT_IDENTITY[agent];
  return (
    <Card
      title="Who sends this"
      right={<InfoPop label="What does it do?" title={`${identity.name}: ${identity.role}`}><p>{identity.description}</p></InfoPop>}
    >
      <div className="sd-who">
        <span className="efd-avatar" aria-hidden="true">{identity.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase()}</span>
        <div style={{ minWidth: 0 }}>
          <div className="sd-who-top">
            <b>{identity.name}</b>
            <Badge tone="info">{identity.family}</Badge>
            <span className="cd-text">{identity.role}</span>
          </div>
          {summaryLine && <p className="cd-text">{summaryLine}</p>}
        </div>
      </div>
    </Card>
  );
}

function AgentToggle({ agent, onChange }: { agent: Agent; onChange: (a: Agent) => void }) {
  return (
    <div className="sd-tabs" role="group" aria-label="Which agent">
      {(
        [
          { key: 'sara' as const, label: 'SARA · Scheme Focus' },
          { key: 'eric' as const, label: 'Eric · Rural Commission' },
          { key: 'eyes' as const, label: 'E.Y.E.S · Inactivity Control' },
        ]
      ).map((opt) => (
        <button key={opt.key} type="button" onClick={() => onChange(opt.key)} className={agent === opt.key ? 'sd-tab on' : 'sd-tab'} aria-pressed={agent === opt.key}>
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The three agents that pick one Micro-entrepreneur-facing message a day/month
 * and autonomously send it, each shown against the real "goal" (target/
 * checkpoint) their decision was measured against:
 *
 * SARA — real daily WhatsApp scheme-focus digest (jobs/focusDigest/runner.js):
 * GET /dashboard/sara-digest-summary + /sara-digest-log, off csp_focus_digest_action.
 * The "goal" column is a best-effort live read of the CSP's current focus plan
 * (csp_focus_plan.considered) — not stored on the action row itself.
 *
 * Eric — real month-start/month-end Rural Commission Assurance nudge
 * (jobs/ruralCommission/runner.js): GET /dashboard/eric-commission-summary +
 * /eric-commission-log, off csp_rural_commission_action — login/transaction
 * goal figures are read LIVE off the real current Goal every request (the
 * audit row itself stays a frozen historical record of what was sent).
 *
 * E.Y.E.S — real daily inactivity-checkpoint messages at 3/7/15/30/60/90 days
 * inactive (jobs/inactivityControl/runner.js): GET /dashboard/eyes-inactivity-
 * summary + /eyes-inactivity-log, off csp_inactivity_action. The "goal" here
 * is the checkpoint threshold that fired vs. how inactive the CSP actually was.
 *
 * None show "Delivered"/"Seen-Read"/"Response" — this app has no inbound
 * WhatsApp delivery-receipt webhook, so `action` is the honest ceiling of what's real.
 */
export function SaraDigestPage() {
  const { businessId, picker } = useBusinessScope();
  const [agent, setAgent] = useState<Agent>('sara');

  const [date, setDate] = useState(todayIso());
  const [month, setMonth] = useState(currentMonthIso());
  const [status, setStatus] = useState<string>('');
  const [phase, setPhase] = useState<'' | EricCommissionPhase>('');
  const [checkpoint, setCheckpoint] = useState<string>('');
  const [search, setSearch] = useState('');

  const [saraSummary, setSaraSummary] = useState<SaraDigestSummary | null>(null);
  const [ericSummary, setEricSummary] = useState<EricCommissionSummary | null>(null);
  const [eyesSummary, setEyesSummary] = useState<EyesInactivitySummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [saraData, setSaraData] = useState<SaraDigestLogResponse | null>(null);
  const [saraRows, setSaraRows] = useState<SaraDigestRow[]>([]);
  const [ericData, setEricData] = useState<EricCommissionLogResponse | null>(null);
  const [ericRows, setEricRows] = useState<EricCommissionRow[]>([]);
  const [eyesData, setEyesData] = useState<EyesInactivityLogResponse | null>(null);
  const [eyesRows, setEyesRows] = useState<EyesInactivityRow[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saraFilters = useMemo(
    () => ({ business_id: businessId, date, status: status || undefined, q: search || undefined }),
    [businessId, date, status, search],
  );
  const ericFilters = useMemo(
    () => ({ business_id: businessId, month, status: status || undefined, phase: phase || undefined, q: search || undefined }),
    [businessId, month, status, phase, search],
  );
  const eyesFilters = useMemo(
    () => ({
      business_id: businessId,
      date,
      status: status || undefined,
      checkpoint: checkpoint ? Number(checkpoint) : undefined,
      q: search || undefined,
    }),
    [businessId, date, status, checkpoint, search],
  );

  const load = () => {
    if (!businessId) return;
    setLoading(true);
    setError(null);
    setSummaryError(null);
    if (agent === 'sara') {
      getSaraDigestSummary(saraFilters)
        .then(setSaraSummary)
        .catch((err) => setSummaryError(err instanceof ApiRequestError ? err.message : 'Failed to load summary.'));
      getSaraDigestLog(saraFilters)
        .then((res) => {
          setSaraData(res);
          setSaraRows(res.data);
        })
        .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load scheme digest activity.'))
        .finally(() => setLoading(false));
    } else if (agent === 'eric') {
      getEricCommissionSummary(ericFilters)
        .then(setEricSummary)
        .catch((err) => setSummaryError(err instanceof ApiRequestError ? err.message : 'Failed to load summary.'));
      getEricCommissionLog(ericFilters)
        .then((res) => {
          setEricData(res);
          setEricRows(res.data);
        })
        .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load rural commission activity.'))
        .finally(() => setLoading(false));
    } else {
      getEyesInactivitySummary(eyesFilters)
        .then(setEyesSummary)
        .catch((err) => setSummaryError(err instanceof ApiRequestError ? err.message : 'Failed to load summary.'));
      getEyesInactivityLog(eyesFilters)
        .then((res) => {
          setEyesData(res);
          setEyesRows(res.data);
        })
        .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load inactivity control activity.'))
        .finally(() => setLoading(false));
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, businessId, date, month, status, phase, checkpoint, search]);

  const loadMore = () => {
    if (loading || loadingMore) return;
    if (agent === 'sara') {
      if (!saraData?.page.next_cursor) return;
      setLoadingMore(true);
      getSaraDigestLog({ ...saraFilters, cursor: saraData.page.next_cursor })
        .then((res) => {
          setSaraRows((prev) => [...prev, ...res.data]);
          setSaraData((prev) => (prev ? { ...prev, page: res.page } : res));
        })
        .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.'))
        .finally(() => setLoadingMore(false));
    } else if (agent === 'eric') {
      if (!ericData?.page.next_cursor) return;
      setLoadingMore(true);
      getEricCommissionLog({ ...ericFilters, cursor: ericData.page.next_cursor })
        .then((res) => {
          setEricRows((prev) => [...prev, ...res.data]);
          setEricData((prev) => (prev ? { ...prev, page: res.page } : res));
        })
        .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.'))
        .finally(() => setLoadingMore(false));
    } else {
      if (!eyesData?.page.next_cursor) return;
      setLoadingMore(true);
      getEyesInactivityLog({ ...eyesFilters, cursor: eyesData.page.next_cursor })
        .then((res) => {
          setEyesRows((prev) => [...prev, ...res.data]);
          setEyesData((prev) => (prev ? { ...prev, page: res.page } : res));
        })
        .catch((err) => setError(err instanceof ApiRequestError ? err.message : 'Failed to load more.'))
        .finally(() => setLoadingMore(false));
    }
  };

  const onAgentChange = (a: Agent) => {
    setAgent(a);
    setStatus('');
    setPhase('');
    setCheckpoint('');
  };

  const data = agent === 'sara' ? saraData : agent === 'eric' ? ericData : eyesData;
  const rowCount = agent === 'sara' ? saraRows.length : agent === 'eric' ? ericRows.length : eyesRows.length;

  const identitySummaryLine =
    agent === 'sara'
      ? saraSummary
        ? `${saraSummary.dispatched} real messages dispatched today · ${saraSummary.messaged} delivered to the provider`
        : null
      : agent === 'eric'
        ? ericSummary
          ? `${ericSummary.dispatched} real messages dispatched this month · ${ericSummary.eligible} CSPs currently eligible for the ₹2,000`
          : null
        : eyesSummary
          ? `${eyesSummary.dispatched} real checkpoint messages today · ${eyesSummary.escalated} escalated to DC/RM`
          : null;

  const sk = agent === 'sara' ? saraSummary : agent === 'eric' ? ericSummary : eyesSummary;
  const v = (n: number | undefined) => (sk && n !== undefined ? n : '—');
  const forWhen = agent === 'eric' ? fullMonth(month) : date;
  const emptyMessage =
    agent === 'sara'
      ? 'No scheme digest activity for this date yet.'
      : agent === 'eric'
        ? 'No rural commission activity for this month yet.'
        : 'No inactivity control activity for this date yet.';

  return (
    <div className="cd cd-light sd-page" data-testid="scheme-messages-page">
      <header className="cd-bar">
        <div>
          <h1>Scheme messages</h1>
          <div className="cd-bar-sub">The message each agent sent to a partner about their scheme, commission or inactivity, and what happened to it.</div>
        </div>
        <div className="cd-bar-space" />
        {picker}
        <Link to="/messages" className="cd-link-btn">All messages</Link>
      </header>

      <AgentToggle agent={agent} onChange={onAgentChange} />
      <AgentIdentityCard agent={agent} summaryLine={identitySummaryLine} />
      <div className="cd-text sd-note">
        Looking for every message sent, not just this one? See <Link to="/messages">Messages</Link> for the combined log.
      </div>

      {summaryError && (
        <div role="alert" className="cd-error">{summaryError} <button type="button" className="cd-link-btn" onClick={load}>Try again</button></div>
      )}

      <div className="cd-grid4">
        <KpiCard icon="📨" label="Dispatched" value={v(sk?.dispatched)} sub={`for ${forWhen}`} badge="Sent out" badgeTone="info" />
        <KpiCard icon="✅" label="Messaged" value={v(sk?.messaged)} badge="Accepted" badgeTone="good" sub="the provider took the message" />
        {agent === 'sara' && saraSummary && <KpiCard icon="⏭" label="Skipped" value={saraSummary.skipped} sub="no consent / no phone" badge="Not sent" badgeTone="mute" />}
        {agent === 'sara' && !saraSummary && <KpiCard icon="⏭" label="Skipped" value="—" sub="no consent / no phone" badge="Not sent" badgeTone="mute" />}
        {agent === 'eric' && <KpiCard icon="💰" label="Eligible for ₹2,000" value={v(ericSummary?.eligible)} badge="Rural commission" badgeTone="good" sub="has 21 login days and 100 transactions" />}
        {agent === 'eyes' && <KpiCard icon="🚨" label="Escalated to DC/RM" value={v(eyesSummary?.escalated)} badge={eyesSummary && eyesSummary.escalated > 0 ? 'Needs a look' : 'None'} badgeTone={eyesSummary && eyesSummary.escalated > 0 ? 'warn' : 'mute'} sub="passed on to the coordinator or RM" />}
        <KpiCard icon="⚠️" label="Send failed" value={v(sk?.failed)} badge={sk && sk.failed > 0 ? 'Check these' : 'All fine'} badgeTone={sk && sk.failed > 0 ? 'bad' : 'good'} sub="could not be sent" />
      </div>

      <Card
        title="Messages sent"
        right={<InfoPop label="What is not shown" title="Delivered, seen and replies"><p>Delivered / Seen-Read / CSP Response aren't shown — this app has no WhatsApp delivery-receipt webhook connected yet, so there's no real data for them. "Messaged" means the provider accepted the send, not that it was read.</p></InfoPop>}
      >
        <div className="sd-filters">
          <input className="sd-field sd-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search CSP name or code…" aria-label="Search CSP name or code…" />
          {agent === 'eric' ? (
            <>
              <input className="sd-field" type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />
              <select className="sd-field" value={phase} onChange={(e) => setPhase(e.target.value as '' | EricCommissionPhase)} aria-label="Phase">
                <option value="">All phases</option>
                <option value="month_start">Month start</option>
                <option value="month_end">Month end</option>
              </select>
            </>
          ) : (
            <input className="sd-field" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
          )}
          {agent === 'eyes' && (
            <select className="sd-field" value={checkpoint} onChange={(e) => setCheckpoint(e.target.value)} aria-label="Checkpoint">
              <option value="">All checkpoints</option>
              <option value="3">3 days</option>
              <option value="7">7 days</option>
              <option value="15">15 days</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
              <option value="90">90 days</option>
            </select>
          )}
          <select className="sd-field" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Outcome">
            <option value="">All outcomes</option>
            <option value="messaged">Messaged</option>
            <option value="skipped_no_consent">No WhatsApp consent</option>
            <option value="skipped_no_contact">No phone on file</option>
            <option value="send_failed">Send failed</option>
          </select>
          {data && <span className="sd-count">{rowCount} of {data.page.total_count}</span>}
        </div>

        {error && (
          <div role="alert" className="cd-error">{error} <button type="button" className="cd-link-btn" onClick={load}>Try again</button></div>
        )}
        {!error && !loading && rowCount === 0 && <div className="cd-empty">{emptyMessage}</div>}
        {!error && loading && rowCount === 0 && <div className="cd-skel" aria-busy="true"><i /><i /></div>}
        {!error && rowCount > 0 && (
          <div className="sd-wrap">
            {agent === 'sara' && (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>CSP code &amp; name</th>
                    <th>Channel &amp; focus product</th>
                    <th>Goal (target / progress)</th>
                    <th>Status</th>
                    <th>Message variant</th>
                    <th>Dispatched time</th>
                  </tr>
                </thead>
                <tbody>
                  {saraRows.map((r) => (
                    <tr key={r.id}>
                      <td><Person name={r.recipient.name} code={r.recipient.external_ref} /></td>
                      <td><Badge tone="info">WhatsApp</Badge> {r.focus_product.toUpperCase()}</td>
                      <td className="sd-num">{r.goal ? `${r.goal.progress_value} / ${r.goal.target_value}` : '—'}</td>
                      <td>{statusPill(r.action)}{r.detail && <div className="sd-why">{r.detail}</div>}</td>
                      <td>{r.variant_key ?? '—'}</td>
                      <td className="sd-num">{fmtTime(r.dispatched_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {agent === 'eric' && (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>CSP code &amp; name</th>
                    <th>Phase</th>
                    <th>Login days (goal)</th>
                    <th>Transactions (goal)</th>
                    <th>Eligible for ₹2,000</th>
                    <th>Status</th>
                    <th>Dispatched time</th>
                  </tr>
                </thead>
                <tbody>
                  {ericRows.map((r) => (
                    <tr key={r.id}>
                      <td><Person name={r.recipient.name} code={r.recipient.external_ref} /></td>
                      <td>{r.phase === 'month_start' ? 'Month start' : 'Month end'}</td>
                      <td className="sd-num">{r.login_days} / {r.login_target}</td>
                      <td className="sd-num">{r.txn_count} / {r.txn_target}</td>
                      <td>{r.eligible ? <Badge tone="good">Eligible</Badge> : <Badge tone="mute">Not yet</Badge>}</td>
                      <td>{statusPill(r.action)}{r.detail && <div className="sd-why">{r.detail}</div>}</td>
                      <td className="sd-num">{fmtTime(r.dispatched_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {agent === 'eyes' && (
              <table className="sd-table">
                <thead>
                  <tr>
                    <th>CSP code &amp; name</th>
                    <th>Checkpoint (goal)</th>
                    <th>Escalated</th>
                    <th>Status</th>
                    <th>Dispatched time</th>
                  </tr>
                </thead>
                <tbody>
                  {eyesRows.map((r) => (
                    <tr key={r.id}>
                      <td><Person name={r.recipient.name} code={r.recipient.external_ref} /></td>
                      <td>{r.days_inactive} days inactive / {r.checkpoint_days}-day checkpoint</td>
                      <td>{r.escalated ? <Badge tone="bad">Escalated to DC/RM</Badge> : <Badge tone="mute">Not escalated</Badge>}</td>
                      <td>{statusPill(r.action)}{r.detail && <div className="sd-why">{r.detail}</div>}</td>
                      <td className="sd-num">{fmtTime(r.dispatched_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        {!error && data?.page.next_cursor && (
          <button type="button" className="cd-link-btn sd-more" disabled={loading || loadingMore} onClick={loadMore}>
            {loadingMore ? 'Loading…' : `Load more (${rowCount} of ${data.page.total_count})`}
          </button>
        )}
      </Card>
    </div>
  );
}
