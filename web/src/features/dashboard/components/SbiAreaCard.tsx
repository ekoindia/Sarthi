import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';

interface Alert { topic?: string; effect?: string | null; direction?: 'up' | 'down' | 'unclear'; kind: string; area: string; status: string; starts_on: string; ends_on: string | null; summary: string; source_url: string; found_on: string }
interface Worst { district: string; csps: number; rain_mm: number | null; flags: string[] }
interface AreaState { state: string; csps: number; today: { any: number; max_rain_mm: number | null; worst: Worst[] }; next: Array<{ date: string; any: number; rain: number }> }
interface Area {
  available: boolean; reason?: string; today: string; csps: number; weather_ready: boolean;
  last_run: { status: string; finished_at: number | null; alerts: number; error: string | null } | null;
  totals: { csps_with_weather_flag: number; csps_with_significant_rain: number };
  states: AreaState[]; alerts: Alert[];
}
interface Sbi {
  fed: boolean; first_grading: string; effective: string; annexure_pending: boolean;
  nominee: { active: boolean; days_left: number; until_label: string; incentive_inr: number; target_pct: number };
  live: { inactive: { total: number; over7: number; over30: number; pct30: number; max_pct: number; data_through: string | null; stale: boolean } };
  schemes: Array<{ scheme: string; name: string; marks: number; factor: number; tara_target_this_month: number | null; sbi_budget_sep: number }>;
}

const KIND: Record<string, string> = { sbi_strike: 'SBI strike', sbi_outage: 'SBI outage', other: 'SBI notice' };
const TOPIC: Record<string, string> = { policy: 'SBI rule or commission change', payments: 'Payment rule change', holiday: 'Bank holiday', scheme: 'Scheme drive or deadline', security: 'Fraud or KYC notice' };
const WAY: Record<string, string> = { up: 'likely to raise activity', down: 'likely to lower activity', unclear: 'effect unclear' };
const STATUS: Record<string, string> = { confirmed: 'confirmed', announced: 'announced', rumour: 'rumour, not confirmed' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d: string) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`;
const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
const dateWords = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? day(iso) : iso);

/**
 * SBI news, SBI's own plans and the weather where the CSPs are, in one place on the daily dashboard. News and weather are read by the daily Area watch; the plans are SBI's BC-review
 * minutes and the EASE 9.0 grading, with where the business stands on them today and what each one changes in TARA's plans.
 */
export function SbiAreaCard({ businessId, hide = [] }: { businessId: string; hide?: string[] }) {
  const part = (k: string) => !hide.includes(k);
  const [area, setArea] = useState<Area | null>(null);
  const [sbi, setSbi] = useState<Sbi | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    setDone(false);
    Promise.all([
      apiRequest<Area>('/area-watch', { query: { businessId } }).catch(() => null),
      apiRequest<Sbi>('/org/sbi', { query: { businessId } }).catch(() => null),
    ]).then(([a, s]) => { if (live) { setArea(a); setSbi(s); setDone(true); } });
    return () => { live = false; };
  }, [businessId]);
  if (!done || !(part('sbi_news') || part('sbi_weather') || part('sbi_plans'))) return null;
  const alerts = area?.alerts ?? [];
  const wet = (area?.states ?? []).flatMap((s) => s.today.worst.map((w) => ({ ...w, state: s.state }))).sort((a, b) => b.csps - a.csps).slice(0, 5);
  const next = (area?.states ?? []).reduce<Record<string, { any: number; rain: number }>>((acc, s) => { for (const k of s.next) { const c = acc[k.date] || { any: 0, rain: 0 }; c.any += k.any; c.rain += k.rain; acc[k.date] = c; } return acc; }, {});
  const rainAhead = Object.keys(next).sort().filter((d) => next[d].rain > 0);
  const inactive = sbi?.live?.inactive;
  const rowTitle = (a: Alert) => (a.kind === 'other' && a.topic && TOPIC[a.topic] ? TOPIC[a.topic] : (KIND[a.kind] ?? a.kind));
  const when = (a: Alert) => `${day(a.starts_on)}${a.ends_on && a.ends_on !== a.starts_on ? ` to ${day(a.ends_on)}` : ''}`;
  const SHOWN = 4;
  const item = (a: Alert) => (
    <li key={`${a.kind}-${a.topic}-${a.area}-${a.starts_on}-${a.source_url}`} className="cc-sbi-item">
      <details>
        <summary>
          <span className={`cc-way ${a.direction ?? 'unclear'}`} aria-label={WAY[a.direction ?? 'unclear']} title={WAY[a.direction ?? 'unclear']}>{a.direction === 'up' ? '▲' : a.direction === 'down' ? '▼' : '◆'}</span>
          <b>{rowTitle(a)} · {a.area}</b> <small>{when(a)}</small>
        </summary>
        <div className="cc-sbi-more">
          <p>{a.summary}</p>
          {a.effect ? <p className="cc-effect" data-testid="sbi-effect"><b>What it could do:</b> {a.effect} <small>({WAY[a.direction ?? 'unclear']})</small></p> : null}
          <p><small>{STATUS[a.status] ?? a.status}</small> · <a href={a.source_url} target="_blank" rel="noreferrer">Source</a></p>
        </div>
      </details>
    </li>
  );
  const flagged = area?.totals?.csps_with_weather_flag ?? 0;
  const rain = area?.totals?.csps_with_significant_rain ?? 0;
  return (
    <section className="cc-card cc-sbi" data-testid="cc-sbi-area">
      <h3>SBI news, SBI plans and the weather</h3>
      <div className="cc-sbi-grid">
        {part('sbi_news') && <div data-testid="sbi-news">
          <h4>SBI news {alerts.length > 0 && <small className="cc-count">{alerts.length}</small>}</h4>
          {alerts.length === 0 ? (
            <p className="cc-mute">No SBI news that could affect CSPs found (strikes, outages, rule or commission changes, payment rules, holidays, scheme drives, fraud notices){area?.last_run ? ` (searched ${area.last_run.status === 'completed' ? 'today' : 'but the last search did not finish'})` : ''}.</p>
          ) : (
            <>
              <ul>{alerts.slice(0, SHOWN).map(item)}</ul>
              {alerts.length > SHOWN && (
                <details className="cc-sbi-rest"><summary>Show {alerts.length - SHOWN} more</summary><ul>{alerts.slice(SHOWN).map(item)}</ul></details>
              )}
              <p className="cc-mute cc-hint">Click a line to read it. ▲ may raise activity, ▼ may lower it, ◆ unclear.</p>
            </>
          )}
        </div>}

        {part('sbi_weather') && <div data-testid="sbi-weather">
          <h4>Weather where the CSPs are</h4>
          {!area || !area.available || !area.weather_ready ? <p className="cc-mute">{area?.reason ?? 'Today\'s weather has not been read yet.'}</p> : (
            <>
              <p>{rain === 0 ? 'No district with significant rain today.' : <><b>{n0(rain)} CSPs</b> are in districts with significant rain today.</>} {flagged > 0 ? <>{n0(flagged)} of {n0(area.csps)} CSPs have some weather warning.</> : 'No weather warnings.'}</p>
              <details className="cc-sbi-rest">
                <summary>{wet.length ? 'See the districts and what is ahead' : 'What is ahead'}</summary>
                {wet.length > 0 && <ul>{wet.map((w) => <li key={`${w.state}-${w.district}`}>{w.district}, {w.state}: {w.flags.join(', ')}{w.rain_mm ? ` (${w.rain_mm} mm)` : ''} · {w.csps} {w.csps === 1 ? 'CSP' : 'CSPs'}</li>)}</ul>}
                <p className="cc-mute">{rainAhead.length ? `Rain ahead, CSPs in districts with significant rain: ${rainAhead.map((d) => `${day(d)} ${n0(next[d].rain)}`).join(' · ')}.` : 'No significant rain is expected in the next 3 days.'} In the RM plan, CSPs in bad weather or in a strike area are called later in the list, not dropped.</p>
              </details>
            </>
          )}
        </div>}

        {part('sbi_plans') && <div data-testid="sbi-plans">
          <h4>SBI&apos;s plans (BC review and EASE 9.0 grading)</h4>
          {!sbi || !sbi.fed ? <p className="cc-mute">SBI&apos;s directives have not been loaded for this business yet.</p> : (
            <>
              {inactive && <p>Inactive CSPs by SBI&apos;s rule (no transaction for over 30 days): <b>{n0(inactive.over30)} of {n0(inactive.total)} ({inactive.pct30}%)</b>. SBI&apos;s limit is {inactive.max_pct}%.</p>}
              <details className="cc-sbi-rest">
                <summary>More on SBI&apos;s plans</summary>
                <ul>
                  {inactive && <li><small>{n0(inactive.over7)} have had none for over 7 days: the RM plan calls them first (at most 40% of an RM&apos;s day).</small></li>}
                  <li>EASE 9.0 grading is effective from {dateWords(sbi.effective)}; the first grading was on {dateWords(sbi.first_grading)} data.{sbi.annexure_pending ? ' The marks table (Annexure I) has not arrived, so marks are not computed.' : ''}</li>
                  {sbi.nominee.active && <li>Nominee drive until {sbi.nominee.until_label}: {sbi.nominee.days_left} days left, target {sbi.nominee.target_pct}%. In RM talk points.</li>}
                  <li>Scheme focus follows SBI&apos;s marks: {sbi.schemes.map((s) => `${s.scheme.toUpperCase()} ${s.marks} marks`).join(', ')}.</li>
                </ul>
              </details>
            </>
          )}
        </div>}
      </div>
    </section>
  );
}

export default SbiAreaCard;
