import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { RmAccountsPage } from '../rm/RmAccountsPage';
import { Badge, Card, InfoPop, KpiCard, MeterRow } from '../../ui/cards';
import '../../ui/cards.css';
import { fullMonth } from '../../ui/format';

interface RmRow {
  rm_name: string;
  csp_count: number;
  calls_planned: number;
  calls_done: number;
  spoke: number;
  will_do: number;
  unreachable: number;
  potential_inr: number;
  monthly_target_inr: number;
  daily_target_txns: number;
  daily_target_inr: number;
  mtd_txns: number;
  working_days_left: number;
  decisions: { considered: number; selected: number; on_pace: number; recent_call: number; recent_done: number; over_capacity: number; reactivation?: number } | null;
}

interface Overview {
  date: string;
  is_working_day: boolean;
  rest_reason: string | null;
  last_run: { status: string; finished_at: number | null; error: string | null; calls: number | null } | null;
  target: { business_target_inr: number; running?: { month: string; as_of: string; accrued_inr: number; projected_inr: number; gap_inr: number } | null; latest_month: string | null; latest_inr: number | null; gap_inr: number | null; calls_planned: number; calls_potential_inr: number };
  rms: RmRow[];
  holidays: Array<{ date: string; name: string }>;
  fixed_holidays: Record<string, string>;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const num = (n: number) => Math.round(n).toLocaleString('en-IN');

/**
 * The RM daily plan, seen from the business side: for today, every RM's
 * target per working day, how many calls are planned and done, and the
 * holiday calendar that decides which days carry a target at all (Sundays
 * are always off; declared holidays are added here).
 */
export function RmPlanPage() {
  const { businessId, picker } = useBusinessScope();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hDate, setHDate] = useState('');
  const [hName, setHName] = useState('');

  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<Overview>('/agent/rm-plan', { query: { businessId } })
      .then((d) => (setData(d), setError(null)))
      .catch((e) => setError(e.message));
  }, [businessId]);

  useEffect(load, [load]);

  const post = (path: string, body?: unknown) => {
    setBusy(true);
    return apiRequest(path, { method: 'POST', query: { businessId }, body: { businessId, ...(body as object) } })
      .then(load)
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  };

  if (!businessId) return <div className="cd cd-light"><div className="cd-empty">{picker}Pick a business first.</div></div>;
  if (error) return <div className="cd cd-light"><div role="alert" className="cd-error">{picker}Could not load the RM plan: {error}</div></div>;
  if (!data) return <div className="cd cd-light"><div className="cd-skel" aria-busy="true"><i /><i /></div></div>;

  const totalDaily = data.rms.reduce((s, r) => s + r.daily_target_inr, 0);
  const totalPlanned = data.rms.reduce((s, r) => s + r.calls_planned, 0);
  const totalDone = data.rms.reduce((s, r) => s + r.calls_done, 0);
  const run = data.target.running ?? null;
  const gap = run ? run.gap_inr : data.target.gap_inr ?? 0;

  return (
    <div className="cd cd-light" data-testid="rm-plan-page">
      <header className="cd-bar">
        <div>
          <h1>RM calls today</h1>
          <div className="cd-bar-sub">
            {data.last_run ? `Plan ${data.last_run.status}${data.last_run.error ? ` (${data.last_run.error})` : ''}` : 'Not generated yet'} · every RM gets a daily target and a list of CSPs to call
          </div>
        </div>
        <div className="cd-bar-space" />
        {picker}
        <button type="button" className="cd-link-btn" disabled={busy} onClick={() => post('/agent/rm-plan/run')}>{busy ? 'Working…' : '↻ Regenerate now'}</button>
      </header>

      <div className="cd-grid4">
        <KpiCard icon="📅" label={data.date} value={data.is_working_day ? 'Working day' : 'Rest day'} badge={data.is_working_day ? 'Calls planned' : 'No calls'} badgeTone={data.is_working_day ? 'good' : 'info'}
          sub={data.is_working_day ? `All RMs together aim for about ${inr(totalDaily)} today` : `${data.rest_reason ?? 'No target today'}`} />
        <KpiCard icon="📞" label="Calls done today" value={`${totalDone}/${totalPlanned}`} badge={totalPlanned > 0 ? `${Math.round((totalDone / totalPlanned) * 100)}% done` : 'None planned'} badgeTone={totalPlanned > 0 && totalDone >= totalPlanned ? 'good' : 'info'} sub="across every RM" />
        {run ? (
          <KpiCard icon="🎯" label={`${fullMonth(run.month)}: short of ₹1 crore`} value={gap > 0 ? inr(gap) : 'On track'} badge="This month" badgeTone={gap > 0 ? 'bad' : 'good'} sub={`heading for ${inr(run.projected_inr)}; earned ${inr(run.accrued_inr)} so far`} />
        ) : (
          <KpiCard icon="🎯" label="Short of ₹1 crore" value={data.target.latest_inr !== null ? inr(gap) : '—'} badge={data.target.latest_month ? fullMonth(data.target.latest_month) : 'No month yet'} badgeTone={gap > 0 ? 'bad' : 'good'} sub={data.target.latest_inr !== null ? `${fullMonth(data.target.latest_month)} posted ${inr(data.target.latest_inr)}` : 'No posted commission scored yet'} />
        )}
        <KpiCard icon="💰" label="Today's calls are worth" value={inr(data.target.calls_potential_inr)} badge={`${data.target.calls_planned} calls`} badgeTone="info" sub="a month, if those CSPs return to their usual" />
      </div>

      <div data-testid="rm-gap" className="cd-card" style={{ marginTop: 14 }}>
        <b>Road to ₹1 crore a month.</b>{' '}
        <span className="cd-text">
          {run
            ? `${fullMonth(run.month)} is running: ${inr(run.accrued_inr)} earned so far, heading for ${inr(run.projected_inr)} — ${inr(gap)} short of ${inr(data.target.business_target_inr)} at this pace. `
            : 'No running month yet. '}
          {data.target.latest_inr !== null ? `For reference, the last month SBI has posted, ${fullMonth(data.target.latest_month)}, was ${inr(data.target.latest_inr)}. ` : ''}
          Today's {data.target.calls_planned} calls carry about {inr(data.target.calls_potential_inr)} a month if those CSPs return to their usual; the rest of the gap has to come from the daily transaction targets below.
        </span>
      </div>

      <Card title="What each RM has to do" className="cd-rms" testid="rm-decisions">
        {data.rms.length === 0 && <div className="cd-text" data-testid="rm-empty">No plan generated for today yet.</div>}
        <div className="cd-rmgrid">
          {data.rms.map((r) => (
            <div key={r.rm_name} className="cd-rm" data-testid="rm-plan-row">
              <div className="cd-rm-top">
                <b>{r.rm_name}</b>
                <Badge tone="info">{r.csp_count} CSPs</Badge>
              </div>
              <MeterRow label="Calls done" value={r.calls_done} max={Math.max(1, r.calls_planned)} tone={r.calls_done >= r.calls_planned && r.calls_planned > 0 ? 'good' : 'info'} shown={`${r.calls_done}/${r.calls_planned}`} />
              <div className="cd-rm-facts">
                <div><span>Month target</span><b>{inr(r.monthly_target_inr)}</b></div>
                <div><span>Daily target</span><b>{num(r.daily_target_txns)} txns</b><small>{inr(r.daily_target_inr)}</small></div>
                <div><span>Done so far</span><b>{num(r.mtd_txns)} txns</b></div>
                <div><span>Days left</span><b>{r.working_days_left}</b></div>
              </div>
              <div className="cd-rm-line">Spoke {r.spoke} · will do {r.will_do} · not reachable {r.unreachable}</div>
              <div className="cd-rm-why">
                {r.decisions
                  ? `Looked at ${r.decisions.considered} CSPs → ${r.decisions.selected} to call today. ${r.decisions.on_pace} on pace, ${r.decisions.recent_call} called recently, ${r.decisions.recent_done} handled in the last two days, ${r.decisions.over_capacity} behind but over today's limit; plus ${r.decisions.reactivation ?? 0} inactive terminals to reactivate.`
                  : 'No decision record yet.'}
              </div>
            </div>
          ))}
        </div>
        <div className="cd-text" style={{ fontSize: 12, marginTop: 8 }}>The reason for each individual CSP is on its Partners → One partner's journey page.</div>
      </Card>

      <Card title="Holidays" right={<InfoPop label="How days are counted" title="Which days carry a target"><p>Always off: every Sunday and {Object.entries(data.fixed_holidays).map(([d, n]) => `${n} (${d})`).join(', ')}.</p><p>Festival and other holidays change every year, so they are not guessed. Add them here.</p></InfoPop>}>
        <div className="cd-holiday-form">
          <input type="date" className="cd-input" value={hDate} onChange={(e) => setHDate(e.target.value)} aria-label="Holiday date" />
          <input className="cd-input" value={hName} onChange={(e) => setHName(e.target.value)} placeholder="Name, e.g. Diwali" aria-label="Holiday name" />
          <button type="button" className="cd-link-btn" disabled={busy || !hDate || !hName.trim()} onClick={() => post('/agent/holidays', { date: hDate, name: hName.trim() }).then(() => (setHDate(''), setHName('')))}>Add holiday</button>
        </div>
        <div className="cd-holidays">
          {data.holidays.map((h) => (
            <span key={h.date} className="cd-holiday">
              {h.date} — {h.name}
              <button type="button" onClick={() => post('/agent/holidays/remove', { date: h.date })} aria-label={`Remove ${h.name}`}>×</button>
            </span>
          ))}
          {data.holidays.length === 0 && <span className="cd-text">No extra holidays added.</span>}
        </div>
      </Card>

      <div style={{ marginTop: 14 }}>
        <RmAccountsPage businessId={businessId} />
      </div>
    </div>
  );
}

export default RmPlanPage;
