import React, { useCallback, useEffect, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { apiRequest } from '../../entities/api/http';
import { InfoPop } from '../../../ui/cards';
import { fullMonth as fm, dayInWords } from '../../../ui/format';
import '../../../ui/cards.css';
import { Fold } from './Fold';
import { SbiAreaCard } from './SbiAreaCard';
import { CommissionDrivers, EarnedBreakdown, type DriverInfo } from './CommissionDrivers';
import { CommissionSheet, RmCompare, errWords, type RmRow as SheetRmRow } from './CommissionSheet';
import './command-center.css';

/* ---------- wire types (GET /agent/growth, /agent/rm-plan, /agent/watchdog) ---------- */

interface GrowthNode {
  node_key: string;
  node_name: string;
  revenue: number;
  comparator: number;
  growth_pct: number | null;
  status: 'grow' | 'stable' | 'degrow';
  rank_in_parent: number | null;
  child_count: number;
  provisional: number;
}
interface GrowthResponse {
  month: string | null;
  summary: GrowthNode | null;
  nodes: GrowthNode[];
}
interface Escalation {
  id: string;
  level: string;
  node_name: string;
  rm_name: string | null;
  ledger: { months: Array<{ month: string; revenue: number; baseline: number }> };
}
interface RmRow {
  rm_name: string;
  csp_count: number;
  calls_planned: number;
  calls_done: number;
  spoke: number;
  will_do: number;
  unreachable: number;
  monthly_target_inr: number;
  daily_target_txns: number;
  daily_target_inr: number;
  working_days_left: number;
  decisions: { considered: number; selected: number; on_pace: number; recent_call: number; recent_done: number; over_capacity: number; reactivation?: number } | null;
}
interface RmPlanOverview {
  date: string;
  is_working_day: boolean;
  rest_reason: string | null;
  last_run: { status: string; finished_at: number | null } | null;
  rms: RmRow[];
  target: {
    business_target_inr: number;
    latest_month: string | null;
    latest_inr: number | null;
    gap_inr: number | null;
    calls_planned: number;
    calls_potential_inr: number;
    queue_count?: number;
    queue_potential_inr?: number;
    reactivation_count?: number;
    reactivation_potential_inr?: number;
    promised_followups?: number;
  };
}
interface Watchdog {
  status: 'healthy' | 'warning' | 'critical';
  watchdog_alive: boolean;
  last_run: { finished_at: number | null; checks_run: number | null } | null;
  open_findings: Array<{ id: string; severity: 'info' | 'warn' | 'crit'; title: string }>;
}

interface ForecastMonth {
  month: string;
  status: 'running' | 'awaiting_actual' | 'posted';
  as_of: string | null;
  days_elapsed: number;
  days_in_month: number;
  accrued_inr: number;
  projected_inr: number;
  low_inr: number;
  high_inr: number;
  actual_inr: number | null;
  error_pct: number | null;
  frozen_estimate_inr: number | null;
  drivers?: DriverInfo['drivers']; scenarios?: DriverInfo['scenarios']; overlay?: DriverInfo['overlay'];
  series: Array<{ date: string; cum_txns: number; accrued_inr: number; day_inr: number; projected_inr: number }>;
}
interface PostMortem {
  month: string;
  prev_month: string;
  actual_inr: number;
  prev_inr: number;
  change_inr: number;
  change_pct: number | null;
  best_recent?: { month: string; inr: number } | null;
  target_inr: number;
  gap_inr: number;
  pct_of_target: number;
  down: Array<{ label: string; now_inr: number; prev_inr: number; change_inr: number }>;
  up: Array<{ label: string; now_inr: number; prev_inr: number; change_inr: number }>;
  csps: { total: number; fell: number; rose: number; falls_inr: number; gains_inr: number; under_2k: number; under_5k: number; top10pct_share: number | null };
  worst: Array<{ code: string; name: string; drop_inr: number }>;
}
interface Forecast {
  postmortem?: PostMortem | null;
  business_target_inr: number;
  latest_posted_month: string | null;
  band_pct: number;
  marginal_inr_per_txn?: number | null;
  backtest: { month: string; from: string; predicted_inr: number; actual_inr: number; error_pct: number } | null;
  months: ForecastMonth[];
  accuracy: Array<{ month: string; estimate_inr: number | null; actual_inr: number; error_pct: number | null }>;
}

interface Lever {
  lever_key: string;
  title: string;
  monthly_inr: number;
  realistic_inr: number;
  realistic_note: string | null;
  csp_count: number;
  basis: 'sheet' | 'data' | 'indicative' | 'diagnosis';
  how: string;
  detail: unknown;
  worked_by: { who: string; note: string };
}
interface Opportunities {
  as_of: string | null;
  levers: Lever[];
  addressable_inr: number;
  indicative_inr: number;
  realistic_inr: number;
  run_rate: { months: Array<{ month: string; total_inr: number }>; monthly_growth_pct: number | null } | null;
}

interface PaceChange { now: number; before: number; change_pct: number | null }
interface PaceReason { key: string; tone: 'good' | 'bad' | 'mute'; title: string; detail: string }
interface Pace {
  available: boolean;
  reason?: string;
  verdict: 'up' | 'level' | 'down' | 'unknown';
  as_of: string;
  month: string;
  prev_month: string;
  days: number;
  txns: PaceChange;
  gtv: PaceChange;
  security: PaceChange;
  per_working_day: PaceChange & { working_days_now: number; working_days_before: number };
  active_csps: { now: number; before: number };
  products: Array<{ key: string; label: string; security: boolean; now: number; before: number; change_pct: number | null }>;
  reasons: PaceReason[];
  note: string;
}

/** From /commission: the month that just ended (its estimate, or its real figure once it came) and the month that has begun (a starting estimate until it has data). */
interface Outlook {
  current_month: string; target_inr: number;
  starting: { month: string; estimate_inr: number; low_inr: number; high_inr: number; gap_to_target_inr: number; from: { month: string; stable_inr: number; activity_inr: number; calendar_weight_before: number; calendar_weight_now: number; ratio: number } } | null;
  previous: {
    month: string;
    commission: { status: string; estimate_inr: number; actual_inr: number | null; error_pct: number | null; actual_source: string | null; by_rm?: SheetRmRow[]; products?: Array<{ product: string; inr: number }>; low_inr?: number; high_inr?: number; drivers?: DriverInfo['drivers']; scenarios?: DriverInfo['scenarios']; overlay?: DriverInfo['overlay'] } | null;
    summary: {
      transactions: { value: number; change_pct: number | null }; plan: { done_pct: number | null; done_txns?: number; target_txns?: number } | null; previous_month: string;
      schemes?: Array<{ scheme: string; value: number; previous: number; change_pct: number | null }>; by_rm?: Array<{ rm: string; csps: number; txns: number }>;
    } | null;
  };
  /** older months that ended and still have no real sheet: they stay until it comes */
  awaiting?: Array<{ month: string; estimate_inr: number }>;
}

interface Snapshot {
  outlook: Outlook | null;
  pace: Pace | null;
  opps: Opportunities | null;
  forecast: Forecast | null;
  commission: GrowthResponse | null;
  activity: GrowthResponse | null;
  commissionRms: GrowthNode[];
  circles: GrowthNode[];
  plan: RmPlanOverview | null;
  dog: Watchdog | null;
  esc: Escalation[];
  at: number;
}

/* ---------- helpers ---------- */

/** ₹ in the units people here use: lakh and crore. */
export function inrShort(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}
const num = (n: number) => Math.round(n).toLocaleString('en-IN');
const pctText = (n: number | null) => (n === null ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`);
const ago = (ms: number | null | undefined) => {
  if (!ms) return 'never';
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
};

function Go({ to, children }: { to: string; children: React.ReactNode }) {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <Link className="cc-link" to={to}>
      {children}
    </Link>
  ) : (
    <a className="cc-link" href={to}>
      {children}
    </a>
  );
}

const q = <T,>(path: string, query: Record<string, string | undefined>): Promise<T | null> => apiRequest<T>(path, { query }).catch(() => null);

function useSnapshot(businessId: string | undefined, circle: string | null = null) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    if (!businessId) return;
    Promise.all([
      q<GrowthResponse>('/agent/growth', { businessId, metric: 'commission', level: 'business' }),
      q<GrowthResponse>('/agent/growth', { businessId, metric: 'activity', level: 'business' }),
      q<GrowthResponse>('/agent/growth', { businessId, metric: 'commission', level: 'rm' }),
      q<GrowthResponse>('/agent/growth', { businessId, metric: 'commission', level: 'circle' }),
      q<RmPlanOverview>('/agent/rm-plan', { businessId }),
      q<Watchdog>('/agent/watchdog', {}),
      q<{ escalations: Escalation[] }>('/agent/growth/escalations', { businessId, metric: 'commission' }),
      q<Forecast>('/agent/forecast', { businessId }),
      q<Opportunities>('/agent/opportunities', { businessId }),
      q<Pace>('/agent/month-pace', { businessId, circle: circle ?? undefined }),
      q<Outlook>('/commission', { businessId }),
    ]).then(([commission, activity, rms, circles, plan, dog, esc, forecast, opps, pace, outlook]) => {
      // Never trust the shape: anything that is not what we expect becomes "no data" (a dash), not a crash.
      const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
      const okGrowth = (g: GrowthResponse | null) => (g && typeof g === 'object' && 'nodes' in g ? { ...g, nodes: arr<GrowthNode>(g.nodes) } : null);
      setSnap({
        outlook: outlook && typeof outlook === 'object' && outlook.previous && typeof outlook.current_month === 'string' ? outlook : null,
        pace: pace && typeof pace === 'object' && pace.available === true && Array.isArray(pace.reasons) ? pace : null,
        opps: opps && Array.isArray(opps.levers) ? opps : null,
        forecast: forecast && Array.isArray(forecast.months) ? { ...forecast, accuracy: arr(forecast.accuracy), months: forecast.months.map((m) => ({ ...m, series: arr(m.series) })) } : null,
        commission: okGrowth(commission),
        activity: okGrowth(activity),
        commissionRms: arr<GrowthNode>(rms?.nodes),
        circles: arr<GrowthNode>(circles?.nodes),
        plan: plan && Array.isArray(plan.rms) ? plan : null,
        dog: dog && Array.isArray(dog.open_findings) ? dog : null,
        esc: arr<Escalation>(esc?.escalations),
        at: Date.now(),
      });
      setLoading(false);
    });
  }, [businessId, circle]);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);
  return { snap, loading, reload: load };
}

/* ---------- pieces ---------- */

function Ring({ pct, label, sub }: { pct: number; label: string; sub: string }) {
  const R = 58;
  const C = 2 * Math.PI * R;
  const shown = Math.max(0, Math.min(100, pct));
  return (
    <svg className="cc-ring" viewBox="0 0 140 140" role="img" aria-label={`${label} — ${Math.round(pct)}% of the target`}>
      <circle cx="70" cy="70" r={R} className="cc-ring-track" />
      <circle cx="70" cy="70" r={R} className="cc-ring-fill" strokeDasharray={`${(shown / 100) * C} ${C}`} transform="rotate(-90 70 70)" />
      <text x="70" y="68" textAnchor="middle" className="cc-ring-pct">
        {Math.round(pct)}%
      </text>
      <text x="70" y="88" textAnchor="middle" className="cc-ring-sub">
        {sub}
      </text>
    </svg>
  );
}

function Chip({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'mute'; children: React.ReactNode }) {
  return <span className={`cc-chip cc-chip--${tone}`}>{children}</span>;
}

const toneOf = (s: 'grow' | 'stable' | 'degrow' | undefined) => (s === 'grow' ? 'good' : s === 'degrow' ? 'bad' : 'mute');
const wordOf = (s: 'grow' | 'stable' | 'degrow' | undefined) => (s === 'grow' ? 'Growing' : s === 'degrow' ? 'Declining' : 'Steady');

/** The reasons a closed month fell short, in plain words, from the posted commission. */
function whyShort(pm: PostMortem): string[] {
  const out: string[] = [];
  const names = (rows: PostMortem['down']) => rows.slice(0, 3).map((r) => `${r.label} ${inrShort(Math.abs(r.change_inr))} lower`).join(', ');
  if (pm.change_pct !== null) {
    out.push(
      pm.change_inr < 0
        ? `${fm(pm.month)} earned ${inrShort(Math.abs(pm.change_inr))} less than ${fm(pm.prev_month)} (${pctText(pm.change_pct)}).`
        : `${fm(pm.month)} earned ${inrShort(pm.change_inr)} more than ${fm(pm.prev_month)} (${pctText(pm.change_pct)}), but that is still not enough for ₹1 crore.`
    );
  }
  if (pm.best_recent && pm.best_recent.inr > pm.actual_inr * 1.005) out.push(`The best recent month was ${fm(pm.best_recent.month)} at ${inrShort(pm.best_recent.inr)}; ${fm(pm.month)} is ${inrShort(pm.best_recent.inr - pm.actual_inr)} below it.`);
  if (pm.down.length) out.push(`Daily work shrank: ${names(pm.down)}.`);
  out.push(`${num(pm.csps.fell)} of ${num(pm.csps.total)} CSPs earned less than in ${fm(pm.prev_month)} (${inrShort(pm.csps.falls_inr)} lost); ${num(pm.csps.rose)} earned more (${inrShort(pm.csps.gains_inr)} gained).`);
  if (pm.up.length) out.push(`What held it up: ${pm.up.map((r) => `${r.label} ${inrShort(r.change_inr)} higher`).join(', ')}.`);
  out.push(`${num(pm.csps.under_5k)} CSPs (${Math.round((pm.csps.under_5k / pm.csps.total) * 100)}%) earned under ₹5,000${pm.csps.top10pct_share !== null ? `, while the top 10% earn ${pm.csps.top10pct_share}% of all commission` : ''}.`);
  out.push(`Reaching ₹1 crore needs ${Math.round((pm.gap_inr / pm.actual_inr) * 100)}% more than ${fm(pm.month)} earned.`);
  return out.slice(0, 6);
}


/**
 * The range around a month's number, from how far each past month's estimate turned out to be from the bank's real figure (error = (estimate - real) / real).
 * Each past month gives a factor (real / estimate); the range runs from the lowest to the highest of them, and never narrower than 1% either side, because only a few months can be checked.
 */
export function trendRange(estimate: number, accuracy: Array<{ month: string; error_pct: number | null }> | undefined | null) {
  const misses = (accuracy ?? []).filter((a) => a.error_pct !== null && a.error_pct > -90).map((a) => ({ month: a.month, f: 1 / (1 + (a.error_pct as number) / 100), e: a.error_pct as number }));
  const lo = Math.min(0.99, ...misses.map((m) => m.f));
  const hi = Math.max(1.01, ...misses.map((m) => m.f));
  const note = misses.length ? `from how far past months were off (${misses.slice(0, 4).map((m) => `${m.month.slice(0, 3)} ${m.e > 0 ? '+' : ''}${m.e.toFixed(1)}%`).join(', ')})` : 'a standard 1% either side: no past month to check yet';
  return { low: estimate * lo, high: estimate * hi, note };
}

function RangeLine({ estimate, accuracy }: { estimate: number; accuracy: Array<{ month: string; error_pct: number | null }> | undefined | null }) {
  const r = trendRange(estimate, accuracy);
  return <span className="cc-rangeline" data-testid="cc-range" title={`Range ${r.note}. The bank's real figure arrives about a month late.`}>range {inrShort(r.low)} to {inrShort(r.high)} · {r.note}</span>;
}

function Hero({ s, businessId, reload }: { s: Snapshot; businessId: string | undefined; reload: () => void }) {
  const [showEarned, setShowEarned] = useState(false);
  const t = s.plan?.target;
  const posted = t?.latest_inr ?? s.commission?.summary?.revenue ?? null;
  const target = t?.business_target_inr ?? 1e7;
  const pct = posted !== null ? (posted / target) * 100 : 0;
  const cs = s.commission?.summary;
  const as = s.activity?.summary;
  const left = s.plan?.rms?.[0]?.working_days_left;
  const pm = s.forecast?.postmortem ?? null;
  const running = s.forecast?.months.find((m) => m.status === 'running') ?? null;
  const month = fm(t?.latest_month);
  // the month before the running one is what it is compared with: October once it has ended (its real sheet, else its frozen estimate), not the older month SBI last posted
  const ob0 = s.outlook;
  const prevM = ob0 && ob0.previous.commission && (ob0.previous.commission.status === 'awaiting_actual' || ob0.previous.commission.actual_source === 'sheet') && (ob0.previous.commission.actual_inr ?? ob0.previous.commission.estimate_inr) ? ob0.previous : null;
  const prevBase = prevM ? (prevM.commission!.actual_inr ?? prevM.commission!.estimate_inr) : posted;
  const prevName = prevM ? fm(prevM.month) : month;
  const vsPrev = running && prevBase ? ((running.projected_inr - prevBase) / prevBase) * 100 : null;
  // the same days of the month before, from the day-by-day series: a longer month projects higher without the work being any better
  const prevSeries = running ? s.forecast?.months.filter((m) => m.month !== running.month && m.series.length >= running.series.length && running.series.length > 0).pop()?.series ?? null : null;
  const sameDaysThen = running && prevSeries ? prevSeries[running.series.length - 1]?.accrued_inr ?? null : null;
  const sameDays = running && sameDaysThen ? ((running.accrued_inr - sameDaysThen) / sameDaysThen) * 100 : null;
  const longer = running && s.pace ? running.days_in_month > 0 && s.pace.per_working_day.working_days_now !== s.pace.per_working_day.working_days_before : false;
  const toGo = running ? Math.max(0, target - running.projected_inr) : null;
  // The month rolls over by itself. When the month that just ended has no real figure from SBI yet, it is the one shown on the left (its estimate, frozen at month end, or the real
  // sheet once someone uploaded it), not the older month that happens to be the last one SBI posted. The month that has begun is shown on the right even before it has a day of data.
  const ob = s.outlook;
  const ended = ob && ob.previous.commission && (ob.previous.commission.status === 'awaiting_actual' || ob.previous.commission.actual_source === 'sheet') ? ob.previous : null;
  const endedLabel = ended ? fm(ended.month) : null;
  const endedReal = ended && ended.commission && ended.commission.actual_inr !== null ? ended.commission.actual_inr : null;
  const endedValue = ended && ended.commission ? (endedReal ?? ended.commission.estimate_inr) : null;
  const endedPct = endedValue !== null ? (endedValue / (ob ? ob.target_inr : target)) * 100 : 0;
  const starting = !running && ob && ob.starting ? ob.starting : null;
  const closedBody = (
    <div className="cc-mini-body">
      <div className="cc-hero-body">
        <Ring pct={pct} label="Commission posted" sub={month} />
        <div>
          <div className="cc-line">commission SBI posted for {month}</div>
          {cs && (
            <Chip tone={toneOf(cs.status)}>
              {wordOf(cs.status)} {pctText(cs.growth_pct)} vs the usual
            </Chip>
          )}
        </div>
      </div>
      {pm ? (
        <div className="cc-why" data-testid="cc-why">
          <div className="cc-why-h">Why {month} fell short of ₹1 crore</div>
          <ul>{whyShort(pm).map((line) => (<li key={line}>{line}</li>))}</ul>
        </div>
      ) : (
        <div className="cc-note">SBI pays commission in arrears, so this is the latest finished month.</div>
      )}
    </div>
  );
  return (
    <section className="cc-hero cc-hero--mini">
      {ended && ended.commission && endedValue !== null ? (
        <details className="cc-hero-main cc-mini" data-testid="cc-ended">
          <summary>
            <div className="cc-eyebrow">
              {endedLabel} <span className="cc-badge">Ended</span> <span className="cc-badge cc-badge--live">{endedReal !== null ? 'Real figure' : 'Estimate'}</span>
              <span className="cc-mini-hint">Click for details</span>
            </div>
            <div className="cc-mini-row">
              <div className="cc-big cc-big--xs" data-testid="cc-ended-value">{inrShort(endedValue)}</div>
              <div className="cc-mini-side">
                <b>{ob && ob.target_inr - endedValue > 0 ? `${inrShort(ob.target_inr - endedValue)} short of ₹1 crore` : 'Reached ₹1 crore'}</b>
                {endedReal === null && <RangeLine estimate={endedValue} accuracy={s.forecast?.accuracy} />}
                <span>{Math.round(endedPct)}% of the target{endedReal === null ? " · SBI's sheet has not come yet" : ''}</span>
              </div>
            </div>
            <div className="cc-prog" role="img" aria-label={`${Math.round(endedPct)}% of the target`}><i className="cc-prog-fill" style={{ width: `${Math.min(100, endedPct)}%` }} /></div>
          </summary>
          <div className="cc-mini-body" data-testid="cc-ended-body">
            {endedReal === null && ended.commission.drivers && ended.commission.low_inr && ended.commission.high_inr && (
              <CommissionDrivers headline={ended.commission.estimate_inr} low={ended.commission.low_inr} high={ended.commission.high_inr} info={ended.commission} />
            )}
            {endedReal === null ? (
              <div className="cc-line">TARA's estimate for {endedLabel}, frozen when the month ended. SBI posts about 12 days after a month ends; when its sheet arrives the real figure is set beside this estimate.</div>
            ) : (
              <div className="cc-line">Real commission <b>{inrShort(endedReal)}</b> against our estimate <b>{inrShort(ended.commission.estimate_inr)}</b>: the estimate was {errWords(ended.commission.error_pct)}.</div>
            )}
            {ended.commission.by_rm && ended.commission.by_rm.length > 0 && <RmCompare rows={ended.commission.by_rm} actual={endedReal !== null} />}
            {ended.commission.products && ended.commission.products.length > 0 && (
              <div className="cc-chips">{ended.commission.products.slice(0, 8).map((p) => <Chip key={p.product} tone="mute">{inrShort(p.inr)} {p.product.toLowerCase()}</Chip>)}</div>
            )}
            {ended.summary && (
              <>
                <div className="cc-line cc-strong cc-strong--dark">What the business did in {endedLabel}</div>
                <div className="cc-chips">
                  <Chip tone={ended.summary.transactions.change_pct !== null && ended.summary.transactions.change_pct < 0 ? 'bad' : 'good'}>{num(ended.summary.transactions.value)} transactions · {pctText(ended.summary.transactions.change_pct)} on {fm(ended.summary.previous_month)}</Chip>
                  {ended.summary.plan && ended.summary.plan.done_pct !== null && <Chip tone="mute">{ended.summary.plan.done_pct}% of the plan done</Chip>}
                </div>
                {ended.summary.schemes && ended.summary.schemes.length > 0 && (
                  <div className="cc-scroll">
                    <table className="cc-table" aria-label="Schemes">
                      <thead><tr><th>Scheme</th><th>{endedLabel}</th><th>{fm(ended.summary.previous_month)}</th><th>Change</th></tr></thead>
                      <tbody>{ended.summary.schemes.map((x) => <tr key={x.scheme}><td><b>{x.scheme}</b></td><td>{num(x.value)}</td><td>{num(x.previous)}</td><td className={x.change_pct !== null && x.change_pct < 0 ? 'bad' : 'good'}>{pctText(x.change_pct)}</td></tr>)}</tbody>
                    </table>
                  </div>
                )}
              </>
            )}
            {posted !== null && <div className="cc-note cc-note--dark">Last real figure from SBI: {month}, {inrShort(posted)}.</div>}
            {endedReal === null && businessId && <CommissionSheet businessId={businessId} month={ended.month} onSaved={reload} />}
          </div>
        </details>
      ) : (
      <details className="cc-hero-main cc-mini" data-testid="cc-closed">
        <summary>
          <div className="cc-eyebrow">
            {month} <span className="cc-badge">Closed</span>
            <span className="cc-mini-hint">Click to see why</span>
          </div>
          <div className="cc-mini-row">
            <div className="cc-big cc-big--xs" data-testid="cc-posted">{posted !== null ? inrShort(posted) : '—'}</div>
            <div className="cc-mini-side">
              {t?.gap_inr != null && <b>{inrShort(t.gap_inr)} short of ₹1 crore</b>}
              <span>{Math.round(pct)}% of the target</span>
            </div>
          </div>
          <div className="cc-prog" role="img" aria-label={`${Math.round(pct)}% of the target`}><i className="cc-prog-fill" style={{ width: `${Math.min(100, pct)}%` }} /></div>
        </summary>
        {closedBody}
      </details>
      )}

      {running ? (
        <details className="cc-hero-side cc-mini" data-testid="cc-running">
          <summary>
            <div className="cc-eyebrow">
              {fm(running.month)} <span className="cc-badge cc-badge--live">In progress</span>
              <span className="cc-mini-hint">Click for details</span>
            </div>
            <div className="cc-mini-row">
              <div className="cc-big cc-big--xs" data-testid="cc-projected">{inrShort(running.projected_inr)}</div>
              <div className="cc-mini-side">
                <b>{running.as_of && running.days_elapsed >= running.days_in_month ? 'whole month counted' : 'projected'}{vsPrev !== null ? ` · ${pctText(vsPrev)} vs ${prevName} as a full month` : ''}</b>
                <RangeLine estimate={running.projected_inr} accuracy={s.forecast?.accuracy} />
                <span>counted up to {dayInWords(running.as_of)}{toGo !== null && toGo > 0 ? ` · ${inrShort(toGo)} short of ₹1 crore` : ''}</span>
              </div>
            </div>
            <div className="cc-prog" role="img" aria-label={`${inrShort(running.accrued_inr)} earned so far, ${inrShort(running.projected_inr)} projected, of ${inrShort(target)}`}>
              <i className="cc-prog-proj" style={{ width: `${Math.min(100, (running.projected_inr / target) * 100)}%` }} />
              <i className="cc-prog-fill" style={{ width: `${Math.min(100, (running.accrued_inr / target) * 100)}%` }} />
            </div>
            <div className="cc-prog-key"><span><button type="button" className="cc-earned-btn" aria-expanded={showEarned} data-testid="cc-earned-btn" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowEarned((v) => !v); }}><i className="a" />{inrShort(running.accrued_inr)} earned <u>{showEarned ? 'hide how' : 'how?'}</u></button></span><span><i className="p" />{inrShort(running.projected_inr)} projected</span><span>₹1 Cr target at the right end</span></div>
            {showEarned && <EarnedBreakdown earned={running.drivers?.earned} asOf={dayInWords(running.as_of)} />}
          </summary>
          <div className="cc-mini-body">
            <div className="cc-line">projected for the month · likely {inrShort(running.low_inr)} to {inrShort(running.high_inr)}</div>
            {running.drivers && <CommissionDrivers headline={running.projected_inr} low={running.low_inr} high={running.high_inr} info={running} />}
            <div className="cc-meter" aria-label={`${inrShort(running.accrued_inr)} counted so far of ${inrShort(running.projected_inr)}`}>
              <i style={{ width: `${Math.min(100, (running.accrued_inr / Math.max(1, running.projected_inr)) * 100)}%` }} />
            </div>
            <div className="cc-line cc-mute">
              {inrShort(running.accrued_inr)} counted so far · up to {dayInWords(running.as_of)}, the latest day SBI's data has reached
            </div>
            <div className="cc-chips">
              {vsPrev !== null && <Chip tone={vsPrev >= 0 ? 'good' : 'bad'}>{pctText(vsPrev)} vs {prevName} as a full month</Chip>}
              {sameDays !== null && <Chip tone={sameDays >= 0 ? 'good' : 'bad'}>{pctText(sameDays)} on the same days so far</Chip>}
              {as && (
                <Chip tone={toneOf(as.status)}>
                  {wordOf(as.status)} {pctText(as.growth_pct)} vs pace
                </Chip>
              )}
            </div>
            {sameDays !== null && vsPrev !== null && vsPrev > 0 && sameDays < 0 && (
              <div className="cc-note" data-testid="cc-projection-note">The projection is higher only because the month has more days left to count{longer ? ' (more working days)' : ''}. On the same days so far it is behind {prevName}. It also assumes the mix of work stays as it was, so a fall in account opening or insurance enrolments is not in it.</div>
            )}
            {toGo !== null && <div className="cc-line cc-strong cc-strong--dark">{toGo > 0 ? `${inrShort(toGo)} short of ₹1 crore on this projection` : 'On course for ₹1 crore'}</div>}
            <div className="cc-days">
              <span className={`cc-dot cc-dot--${s.plan?.is_working_day ? 'good' : 'mute'}`} />
              {s.plan ? (s.plan.is_working_day ? 'Working day' : `Rest day (${s.plan.rest_reason})`) : '—'}
              {left !== undefined && s.plan?.is_working_day ? ` · ${left} working days left` : ''}
            </div>
          </div>
        </details>
      ) : starting ? (
        <details className="cc-hero-side cc-mini" data-testid="cc-starting">
          <summary>
            <div className="cc-eyebrow">
              {fm(starting.month)} <span className="cc-badge cc-badge--live">In progress</span> <span className="cc-badge">Starting estimate</span>
              <span className="cc-mini-hint">Click for details</span>
            </div>
            <div className="cc-mini-row">
              <div className="cc-big cc-big--xs" data-testid="cc-starting-value">{inrShort(starting.estimate_inr)}</div>
              <div className="cc-mini-side">
                <b>expected for the month</b>
                <RangeLine estimate={starting.estimate_inr} accuracy={s.forecast?.accuracy} />
                <span>{starting.gap_to_target_inr > 0 ? `${inrShort(starting.gap_to_target_inr)} short of ₹1 crore` : 'On course for ₹1 crore'} · {Math.round((starting.estimate_inr / (ob ? ob.target_inr : target)) * 100)}% of the target</span>
              </div>
            </div>
            <div className="cc-prog" role="img" aria-label={`${inrShort(starting.estimate_inr)} expected of ${inrShort(target)}`}><i className="cc-prog-proj" style={{ width: `${Math.min(100, (starting.estimate_inr / (ob ? ob.target_inr : target)) * 100)}%` }} /></div>
          </summary>
          <div className="cc-mini-body">
            <div className="cc-line">No day of {fm(starting.month)} is counted yet: SBI's daily numbers arrive a day or two late. This is a starting estimate, likely {inrShort(starting.low_inr)} to {inrShort(starting.high_inr)}, and the day-by-day projection replaces it as the first days come in.</div>
            <div className="cc-line cc-mute">{inrShort(starting.from.stable_inr)} that does not depend on activity + {inrShort(starting.from.activity_inr)} of {fm(starting.from.month)}'s activity × {starting.from.ratio} for the calendar ({fm(starting.month)} has {starting.from.calendar_weight_now} against {starting.from.calendar_weight_before}).</div>
            <Go to="/commission">The full working</Go>
          </div>
        </details>
      ) : (
        <div className="cc-hero-side" data-testid="cc-running">
          <div className="cc-eyebrow">This month, live</div>
          <div className="cc-big cc-big--xs">{as ? num(as.revenue) : '—'}</div>
          <div className="cc-line">transactions so far{as ? ` · about ${num(as.comparator)} expected by now` : ''}</div>
          {as && (
            <Chip tone={toneOf(as.status)}>
              {wordOf(as.status)} {pctText(as.growth_pct)} vs pace
            </Chip>
          )}
        </div>
      )}
      {ob && ob.awaiting && ob.awaiting.length > 0 && businessId && (
        <details className="cc-awaiting" data-testid="cc-awaiting">
          <summary>{ob.awaiting.length} earlier month{ob.awaiting.length === 1 ? '' : 's'} still waiting for SBI's sheet: {ob.awaiting.map((m) => fm(m.month)).join(', ')}</summary>
          {ob.awaiting.map((m) => (<div key={m.month}><div className="cc-line">{fm(m.month)}: our frozen estimate is <b>{inrShort(m.estimate_inr)}</b>.</div><CommissionSheet businessId={businessId} month={m.month} onSaved={reload} /></div>))}
        </details>
      )}
    </section>
  );
}

/**
 * "Are we ahead of or behind last month?" — the same days of each month, from the daily SBI numbers. It sits under the month cards because the
 * commission projection there is a model and can read better than the work being done. Click it for every reason the data shows.
 */
function PaceCard({ s }: { s: Snapshot }) {
  const p = s.pace;
  if (!p) return null;
  const tone = p.verdict === 'down' ? 'bad' : p.verdict === 'up' ? 'good' : 'mute';
  const head = p.verdict === 'down' ? `We are doing less than ${fm(p.prev_month)}` : p.verdict === 'up' ? `We are doing more than ${fm(p.prev_month)}` : p.verdict === 'level' ? `About level with ${fm(p.prev_month)}` : `Not enough to compare with ${fm(p.prev_month)}`;
  const cell = (label: string, c: PaceChange, testid: string) => (
    <span className={`cc-pace-chip cc-pace-chip--${c.change_pct === null ? 'mute' : c.change_pct < -0.95 ? 'bad' : c.change_pct > 0.95 ? 'good' : 'mute'}`} data-testid={testid} title={`${num(c.now)} against ${num(c.before)}`}>
      {label} <b>{pctText(c.change_pct)}</b>
    </span>
  );
  return (
    <details className={`cc-card cc-pace cc-pace--${tone}`} data-testid="cc-pace">
      <summary>
        <span className="cc-pace-dot" aria-hidden="true" />
        <span className="cc-pace-main">
          <span className="cc-pace-head">{head}</span>
          <span className="cc-pace-sub">days 1 to {p.days} of each month · the work done, not the projection</span>
        </span>
        <span className="cc-pace-chips">
          {cell('Transactions', p.txns, 'cc-pace-txns')}
          {cell('Security schemes', p.security, 'cc-pace-security')}
          {cell('Account opening', (() => { const j = p.products.find((x) => x.key === 'pmjdy'); return j ? { now: j.now, before: j.before, change_pct: j.change_pct } : { now: 0, before: 0, change_pct: null }; })(), 'cc-pace-pmjdy')}
        </span>
        <span className="cc-pace-go" aria-hidden="true">Every reason ▾</span>
      </summary>
      <div className="cc-pace-body" data-testid="cc-pace-reasons">
        <div className="cc-why-h">Every reason the data shows</div>
        <ul className="cc-pace-reasons">
          {p.reasons.map((r) => (
            <li key={r.key} className={`cc-pace-reason cc-pace-reason--${r.tone}`}>
              <b>{r.title}</b>
              <span>{r.detail}</span>
            </li>
          ))}
        </ul>
        <div className="cc-pace-products">
          <table aria-label="Each product against the same days last month">
            <thead><tr><th>Product</th><th>{fm(p.month)}</th><th>{fm(p.prev_month)}</th><th>Change</th></tr></thead>
            <tbody>
              {p.products.map((x) => (
                <tr key={x.key}><td>{x.label}{x.security ? ' · security' : ''}</td><td>{num(x.now)}</td><td>{num(x.before)}</td><td className={x.change_pct !== null && x.change_pct <= -10 ? 'cc-pace-bad' : x.change_pct !== null && x.change_pct >= 10 ? 'cc-pace-good' : ''}>{pctText(x.change_pct)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="cc-note">{p.note}</div>
      </div>
    </details>
  );
}

function Tiles({ s }: { s: Snapshot }) {
  const rms = s.plan?.rms ?? [];
  const planned = rms.reduce((a, r) => a + r.calls_planned, 0);
  const done = rms.reduce((a, r) => a + r.calls_done, 0);
  const spoke = rms.reduce((a, r) => a + r.spoke, 0);
  const willDo = rms.reduce((a, r) => a + r.will_do, 0);
  const unreach = rms.reduce((a, r) => a + r.unreachable, 0);
  const dailyTxns = rms.reduce((a, r) => a + r.daily_target_txns, 0);
  const dailyInr = rms.reduce((a, r) => a + r.daily_target_inr, 0);
  const twoMonth = s.esc.filter((e) => e.level === 'csp').length;
  const dogTone = s.dog ? (s.dog.status === 'healthy' ? 'good' : s.dog.status === 'warning' ? 'warn' : 'bad') : 'mute';
  return (
    <section className="cc-tiles">
      <div className="cc-tile">
        <div className="cc-tile-label">Calls today</div>
        <div className="cc-tile-val">
          {done}
          <span>/{planned}</span>
        </div>
        <div className="cc-stack" aria-label="Call outcomes">
          <i className="cc-seg cc-seg--good" style={{ flexGrow: spoke }} />
          <i className="cc-seg cc-seg--warn" style={{ flexGrow: willDo }} />
          <i className="cc-seg cc-seg--bad" style={{ flexGrow: unreach }} />
          <i className="cc-seg cc-seg--rest" style={{ flexGrow: Math.max(planned - done, 0) }} />
        </div>
        <div className="cc-tile-sub">{spoke} spoke · {willDo} will do · {unreach} not reachable</div>
      </div>
      <div className="cc-tile">
        <div className="cc-tile-label">Today's team target</div>
        <div className="cc-tile-val">{num(dailyTxns)}<span> txns</span></div>
        <div className="cc-tile-sub">≈ {inrShort(dailyInr)} commission a day across {rms.length} RMs</div>
      </div>
      <div className="cc-tile">
        <div className="cc-tile-label">Down two months running</div>
        <div className="cc-tile-val">{twoMonth}<span> CSPs</span></div>
        <div className="cc-tile-sub">earning below usual, listed below</div>
      </div>
      <div className="cc-tile">
        <div className="cc-tile-label">System health</div>
        <div className="cc-tile-val"><Chip tone={dogTone}>{s.dog ? (s.dog.status === 'healthy' ? 'All good' : s.dog.status === 'warning' ? 'Warnings' : 'Critical') : 'Unknown'}</Chip></div>
        <div className="cc-tile-sub">{s.dog ? `${s.dog.open_findings.length} open · checked ${ago(s.dog.last_run?.finished_at)}` : 'Watchdog not reachable'}</div>
      </div>
    </section>
  );
}

/**
 * "How we are pushing to ₹1 crore" — told the way an owner would want it: this month's projected
 * commission, every lever the data holds with BOTH what is on the table and what history says is
 * realistically captured, who works each one, and an honest line on where ₹1 crore actually stands.
 */
const BASIS: Record<Lever['basis'], { label: string; tone: 'good' | 'warn' | 'mute' }> = {
  sheet: { label: "SBI's own figures", tone: 'good' },
  data: { label: 'From posted data', tone: 'good' },
  indicative: { label: 'Indicative ceiling', tone: 'warn' },
  diagnosis: { label: 'Diagnosis', tone: 'mute' },
};

function PushCard({ s }: { s: Snapshot }) {
  const f = s.forecast;
  const o = s.opps;
  const running = f?.months.find((m) => m.status === 'running') ?? null;
  if (!f || !o || !running) return null;
  const target = f.business_target_inr;
  const projected = running.projected_inr;
  const levers = o.levers.filter((l) => l.basis !== 'diagnosis');
  const realistic = o.realistic_inr;
  const landing = projected + realistic;
  const short = Math.max(0, target - landing);
  const gap = Math.max(0, target - projected);
  const left = s.plan?.rms?.[0]?.working_days_left ?? 0;
  const rate = f.marginal_inr_per_txn ?? null;
  const extraPerDay = rate && left > 0 ? Math.ceil(short / rate / left) : null;
  const rr = o.run_rate;
  const latest = f.months.length ? s.plan?.target.latest_inr ?? null : null;
  const neededGrowth = latest ? ((target / latest) - 1) * 100 : null;
  const onTable = levers.filter((l) => l.basis !== 'indicative').reduce((a, l) => a + l.monthly_inr, 0);
  const pctOf = (v: number) => `${Math.max(0, Math.min(100, (v / target) * 100)).toFixed(2)}%`;
  const notRealistic = Math.max(0, Math.min(gap - realistic, onTable - realistic));
  const losses = o.levers.find((l) => l.lever_key === 'product_losses');
  const lossList = (losses?.detail as Array<{ product: string; change_inr: number }> | null) ?? [];
  return (
    <section className="cc-card cc-push" data-testid="cc-push">
      <div className="cc-card-head">
        <h3>How we are pushing to ₹1 crore — {fm(running.month)}, realistically</h3>
        <Go to="/rm-plan">See who is calling whom →</Go>
      </div>

      <div className="cc-push-gap">
        <div>
          <div className="cc-tile-label">Projected</div>
          <div className="cc-push-num">{inrShort(projected)}</div>
        </div>
        <div className="cc-push-op">+</div>
        <div>
          <div className="cc-tile-label">Realistic from the levers</div>
          <div className="cc-push-num cc-push-num--good">{inrShort(realistic)}</div>
        </div>
        <div className="cc-push-op">=</div>
        <div>
          <div className="cc-tile-label">Realistic landing</div>
          <div className="cc-push-num" data-testid="cc-landing">{inrShort(landing)}</div>
        </div>
        <Chip tone={short > 0 ? 'warn' : 'good'}>{short > 0 ? `${inrShort(short)} short of ₹1 crore` : 'reaches ₹1 crore'}</Chip>
      </div>

      <div className="cc-push-bar" aria-label="Where the ₹1 crore would come from">
        <i className="cc-push-seg cc-push-seg--proj" style={{ width: pctOf(projected) }} title={`Projected: ${inrShort(projected)}`} />
        <i className="cc-push-seg cc-push-seg--calls" style={{ width: pctOf(Math.min(realistic, gap)) }} title={`Realistic: ${inrShort(realistic)}`} />
        <i className="cc-push-seg cc-push-seg--queue" style={{ width: pctOf(notRealistic) }} title={`On the table but not realistic yet: ${inrShort(notRealistic)}`} />
      </div>
      <div className="cc-spark-key">
        <span className="cc-key cc-key--line" /> projected <span className="cc-key cc-key--target" /> realistic from levers <span className="cc-key cc-key--proj" /> on the table, not realistic yet
      </div>

      <div className="cc-honest" data-testid="cc-honest">
        <b>The honest picture.</b>{' '}
        {rr && rr.monthly_growth_pct !== null
          ? `Commission has grown about ${rr.monthly_growth_pct.toFixed(1)}% a month over the last ${rr.months.length} months. `
          : ''}
        {neededGrowth !== null ? `₹1 crore needs about ${neededGrowth.toFixed(0)}% more than ${s.plan?.target.latest_month ? fm(s.plan.target.latest_month) : 'the last posted month'}. ` : ''}
        {short > 0
          ? `Realistically the levers below add ${inrShort(realistic)} this month, so ${fm(running.month)} lands near ${inrShort(landing)}.${extraPerDay !== null ? ` To close the last ${inrShort(short)} the team would need about ${num(extraPerDay)} more transactions a working day for the ${left} days left — a stretch, not a plan.` : ''}`
          : 'The levers below close the gap on a realistic basis.'}
      </div>

      <table className="cc-levers" data-testid="cc-levers">
        <thead>
          <tr><th>Lever</th><th>On the table</th><th>Realistic</th><th>Worked by</th></tr>
        </thead>
        <tbody>
          {levers.map((l) => (
            <tr key={l.lever_key} data-testid={`cc-lever-${l.lever_key}`}>
              <td>
                <b>{l.title}</b> <Chip tone={BASIS[l.basis].tone}>{BASIS[l.basis].label}</Chip>
                <div className="cc-mute">{l.csp_count ? `${num(l.csp_count)} CSPs · ` : ''}{l.realistic_note}</div>
              </td>
              <td>{inrShort(l.monthly_inr)}</td>
              <td><b>{inrShort(l.realistic_inr)}</b></td>
              <td><b>{l.worked_by.who}</b><div className="cc-mute">{l.worked_by.note}</div></td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="cc-infos">
        {lossList.length > 0 && (
          <InfoPop label="Where commission fell last month" title="Where commission fell last month">
            <p>{lossList.slice(0, 4).map((m) => `${m.product.toLowerCase()} (${inrShort(m.change_inr)})`).join(', ')}.</p>
            <p>The RMs ask about these on each call.</p>
          </InfoPop>
        )}
        <InfoPop label="How to read this table" title="How to read this table">
          <p>“On the table” is everything the data shows. “Realistic” is what history says actually gets captured in a month.</p>
          <p>Hardware levers (mATM, passbook printers) are indicative and not counted. The engine measures what the push really delivers each month, and the numbers change with it.</p>
        </InfoPop>
      </div>
    </section>
  );
}

function Spark({ series, target }: { series: ForecastMonth['series']; target: number }) {
  if (series.length === 0) return null;
  const W = 320;
  const H = 86;
  const maxY = Math.max(target, ...series.map((p) => Math.max(p.accrued_inr, p.projected_inr)), 1);
  const x = (i: number, n: number) => (n <= 1 ? 0 : (i / (n - 1)) * (W - 8)) + 4;
  const y = (v: number) => H - 6 - (v / maxY) * (H - 14);
  const acc = series.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i, series.length).toFixed(1)},${y(p.accrued_inr).toFixed(1)}`).join(' ');
  const proj = series.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i, series.length).toFixed(1)},${y(p.projected_inr).toFixed(1)}`).join(' ');
  const last = series[series.length - 1];
  return (
    <svg className="cc-spark" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Commission counted day by day, and the month-end projection as it evolved">
      <line x1="0" x2={W} y1={y(target)} y2={y(target)} className="cc-spark-target" />
      <path d={proj} className="cc-spark-proj" />
      <path d={`${acc} L${x(series.length - 1, series.length).toFixed(1)},${H - 6} L4,${H - 6} Z`} className="cc-spark-area" />
      <path d={acc} className="cc-spark-line" />
      <circle cx={x(series.length - 1, series.length)} cy={y(last.accrued_inr)} r="3.5" className="cc-spark-dot" />
    </svg>
  );
}

function ForecastMonthCard({ m, target, bandPct }: { m: ForecastMonth; target: number; bandPct: number }) {
  const gap = Math.max(0, target - m.projected_inr);
  const status =
    m.status === 'running' ? { tone: 'warn' as const, text: `Running — counted up to ${dayInWords(m.as_of)}` } : m.status === 'posted' ? { tone: 'good' as const, text: 'Real figure arrived' } : { tone: 'mute' as const, text: 'Month over — waiting for SBI' };
  const recent = m.series.slice(-7).reverse();
  return (
    <div className="cc-fc-month" data-testid={`cc-fc-${m.month}`}>
      <div className="cc-fc-head">
        <b>{fm(m.month)}</b>
        <Chip tone={status.tone}>{status.text}</Chip>
      </div>
      {m.status === 'posted' && m.actual_inr !== null ? (
        <>
          <div className="cc-fc-big">{inrShort(m.actual_inr)}</div>
          <div className="cc-line cc-ink">Actual commission. We had estimated {m.frozen_estimate_inr !== null ? inrShort(m.frozen_estimate_inr) : '—'}{m.error_pct !== null ? ` (off by ${Math.abs(m.error_pct).toFixed(1)}%)` : ''}.</div>
        </>
      ) : (
        <>
          <div className="cc-fc-big">{inrShort(m.projected_inr)}</div>
          <div className="cc-line cc-ink">
            {m.status === 'running' ? 'projected for the month' : 'estimated for the month'} · likely {inrShort(m.low_inr)} – {inrShort(m.high_inr)} (±{Math.round(bandPct)}%)
          </div>
          <div className="cc-line cc-ink">
            Counted so far: <b>{inrShort(m.accrued_inr)}</b>
            {gap > 0 ? ` · ${inrShort(gap)} short of ${inrShort(target)}` : ' · target reached'}
          </div>
        </>
      )}
      <Spark series={m.series} target={target} />
      <div className="cc-spark-key">
        <span className="cc-key cc-key--line" /> counted so far <span className="cc-key cc-key--proj" /> month-end projection as it moved <span className="cc-key cc-key--target" /> ₹1 crore
      </div>
      <details className="cc-days-list">
        <summary>Day by day (last {recent.length})</summary>
        <table>
          <thead>
            <tr><th>Day</th><th>Transactions</th><th>Added</th><th>Counted</th></tr>
          </thead>
          <tbody>
            {recent.map((d, i) => (
              <tr key={d.date}>
                <td>{d.date.slice(8)}/{d.date.slice(5, 7)}</td>
                <td>{num(i === recent.length - 1 && m.series.length === recent.length ? d.cum_txns : d.cum_txns - (m.series[m.series.length - 1 - i - 1]?.cum_txns ?? 0))}</td>
                <td>+{inrShort(d.day_inr)}</td>
                <td>{inrShort(d.accrued_inr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function ForecastCard({ s }: { s: Snapshot }) {
  const f = s.forecast;
  if (!f || f.months.length === 0) {
    return (
      <section className="cc-card cc-fc" data-testid="cc-forecast">
        <div className="cc-card-head"><h3>Commission estimate</h3></div>
        <div className="cc-empty">No estimate yet — it appears after the first daily run.</div>
      </section>
    );
  }
  const shown = [...f.months].filter((m) => m.status !== 'posted').slice(-2);
  const last = f.accuracy[0];
  return (
    <section className="cc-card cc-fc" data-testid="cc-forecast">
      <div className="cc-card-head">
        <h3>Commission estimate — months SBI has not posted yet</h3>
        <span className="cc-mute">latest real figure: {fm(f.latest_posted_month)}</span>
      </div>
      <div className="cc-fc-grid">
        {shown.map((m) => (
          <ForecastMonthCard key={m.month} m={m} target={f.business_target_inr} bandPct={f.band_pct} />
        ))}
      </div>
      <InfoPop label="How is this worked out?" title="How the commission estimate works">
        <p>Stable parts of commission (balance maintenance, rural bonus) repeat. The rest moves with the transactions CSPs actually do each day, projected for the rest of the month from each CSP's own pace.</p>
        {f.backtest && <p>Tested on {fm(f.backtest.month)}: predicted from {fm(f.backtest.from)}, off by {Math.abs(f.backtest.error_pct).toFixed(1)}%.</p>}
        <p>{last ? `Last real result: ${fm(last.month)} estimated ${last.estimate_inr !== null ? inrShort(last.estimate_inr) : '—'}, actual ${inrShort(last.actual_inr)}${last.error_pct !== null ? ` (off by ${Math.abs(last.error_pct).toFixed(1)}%)` : ''}.` : "When SBI's real figures appear, they replace the estimate and the miss is recorded here."}</p>
      </InfoPop>
    </section>
  );
}

function Leaderboard({ s }: { s: Snapshot }) {
  const rows = s.plan?.rms ?? [];
  const byName = new Map(s.commissionRms.map((n) => [n.node_name, n]));
  const maxTarget = Math.max(1, ...rows.map((r) => r.monthly_target_inr));
  return (
    <section className="cc-card cc-span2">
      <div className="cc-card-head">
        <h3>Relationship managers</h3>
        <Go to="/rm-plan">Open RM plan →</Go>
      </div>
      {rows.length === 0 && <div className="cc-empty">No RM plan generated yet today.</div>}
      {rows.map((r) => {
        const g = byName.get(r.rm_name);
        const callPct = r.calls_planned ? Math.round((r.calls_done / r.calls_planned) * 100) : 0;
        return (
          <div className="cc-rm" key={r.rm_name} data-testid="cc-rm">
            <div className="cc-rm-top">
              <div>
                <b>{r.rm_name}</b>
                <span className="cc-mute"> · {r.csp_count} CSPs</span>
              </div>
              {g && (
                <Chip tone={toneOf(g.status)}>
                  {inrShort(g.revenue)} {pctText(g.growth_pct)}
                </Chip>
              )}
            </div>
            <div className="cc-bar" title="Month target (share of ₹1 crore)">
              <div className="cc-bar-fill cc-bar-fill--brand" style={{ width: `${(r.monthly_target_inr / maxTarget) * 100}%` }} />
              <span>Month target {inrShort(r.monthly_target_inr)}</span>
            </div>
            <div className="cc-bar" title="Calls marked today">
              <div className="cc-bar-fill cc-bar-fill--good" style={{ width: `${callPct}%` }} />
              <span>
                Calls {r.calls_done}/{r.calls_planned} · aim {num(r.daily_target_txns)} txns today
              </span>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Attention({ s }: { s: Snapshot }) {
  const items = s.esc.filter((e) => e.level === 'csp').slice(0, 6);
  const findings = s.dog?.open_findings ?? [];
  return (
    <section className="cc-card">
      <div className="cc-card-head">
        <h3>Needs attention</h3>
        <Go to="/growth">All in Growth →</Go>
      </div>
      {items.length === 0 && findings.length === 0 && <div className="cc-empty">Nothing needs attention right now.</div>}
      {findings.slice(0, 3).map((f) => (
        <div className={`cc-att cc-att--${f.severity === 'crit' ? 'bad' : 'warn'}`} key={f.id}>
          <b>{f.title}</b>
          <span className="cc-mute">System · <Go to="/watchdog">Watchdog</Go></span>
        </div>
      ))}
      {items.map((e) => {
        const m = e.ledger.months;
        const last = m[m.length - 1];
        return (
          <div className="cc-att cc-att--bad" key={e.id}>
            <b>{e.node_name}</b>
            <span className="cc-mute">
              {e.rm_name ? `RM ${e.rm_name} · ` : ''}
              {last ? `${fm(last.month)}: ${inrShort(last.revenue)} vs usual ${inrShort(last.baseline)}` : 'down two months in a row'}
            </span>
          </div>
        );
      })}
    </section>
  );
}

/**
 * The operator's command center: one screen that answers "are we on the road to
 * ₹1 crore, what is the team doing today, and what needs me?" — all from live
 * data (growth scoring, the RM Planner agent, the Ops Watchdog). Refreshes every
 * minute. Anything it cannot load shows a dash rather than a made-up number.
 */
/** `afterHero` is placed between the two month cards at the top and the rest (the agent floor lives there). */
export function CommandCenter({ businessId, afterHero, hide = [], folded = false, circle = null }: { businessId: string | undefined; circle?: string | null; afterHero?: React.ReactNode; /** parts to leave out: hero, tiles, push, estimate, rms, attention */ hide?: string[]; /** keep the secondary parts closed until clicked */ folded?: boolean }) {
  const { snap, loading, reload } = useSnapshot(businessId, circle);
  const on = (k: string) => !hide.includes(k);
  const fold = (id: string, title: string, hint: string, node: React.ReactNode) => (folded ? <Fold id={id} title={title} hint={hint}>{node}</Fold> : node);
  if (!businessId) {
    return (
      <section className="cc-root">
        <div className="cc-empty">Pick a business to see its command center.</div>
      </section>
    );
  }
  if (loading || !snap) {
    return (
      <section className="cc-root" aria-busy="true">
        <div className="cc-skel" />
        {afterHero}
      </section>
    );
  }
  return (
    <section className="cc-root" data-testid="command-center">
      <div className="cc-title">
        <h2>Command center</h2>
        <span className="cc-mute">Updated {ago(snap.at)} · refreshes every minute</span>
      </div>
      {on('hero') && <Hero s={snap} businessId={businessId} reload={reload} />}
      {on('pace') && <PaceCard s={snap} />}
      {on('sbi') && <SbiAreaCard businessId={businessId} hide={hide} />}
      {afterHero && <div className="cc-after-hero">{afterHero}</div>}
      {on('tiles') && fold('tiles', 'Calls and system health', 'calls today, the team target, CSPs down two months, watchdog', <Tiles s={snap} />)}
      {on('push') && fold('push', 'How we are pushing to ₹1 crore', 'every lever, what is on the table and what is realistic', <PushCard s={snap} />)}
      {on('estimate') && (
        <details className="cc-more">
          <summary>Day-by-day estimate</summary>
          <ForecastCard s={snap} />
        </details>
      )}
      {(on('rms') || on('attention')) && fold('people', 'RMs and what needs attention', "each RM's calls and targets, partners and problems to look at", (
        <div className="cc-grid">
          {on('rms') && <Leaderboard s={snap} />}
          {on('attention') && <Attention s={snap} />}
        </div>
      ))}
    </section>
  );
}

export default CommandCenter;
