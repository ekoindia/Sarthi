import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import { Badge, Card, InfoPop, LineChart, type Tone } from '../../../ui/cards';
import { dayInWords, fullMonth } from '../../../ui/format';
import '../../../ui/cards.css';

interface Item {
  key: string; label: string; kind: 'count' | 'money'; has_daily: boolean;
  target: number | null; mtd: number; same_days_last_month: number | null; prev_month_total: number;
  vs_same_days_pct: number | null;
  pace: { month: number; last7: number; last_month: number } | null; pace_change_pct: number | null;
  projected: number | null; pct_of_target: number | null; needed_per_day: number | null;
  active_partners: number; active_partners_same_days_last_month: number | null;
  status: 'on_track' | 'close' | 'behind' | 'no_target' | 'no_daily'; trend: 'up' | 'down' | 'flat';
}
interface Person { code: string; name: string; rm: string | null; now: number; before: number; drop?: number }
interface Detail { key: string; label: string; days: number[]; this_month: number[]; last_month: number[]; top_now: Person[]; slowed: Person[]; went_quiet: Person[]; went_quiet_count: number }
interface Commission {
  available: boolean; reason?: string; method?: string; caveat?: string; feasibility?: string;
  last_bc_month?: string; last_month_commission_actual?: number; last_month_txns_actual?: number; commission_per_txn_last_month?: number;
  this_month_txns_so_far?: number; day_of_month?: number; days_in_month?: number; days_remaining?: number;
  projected_full_month_txns?: number; projected_commission_this_month?: number; pct_change_vs_last_month_actual?: number | null;
  same_day_window_last_month_txns?: number; pace_pct_change_vs_same_window_last_month?: number | null;
  tara_estimate_inr?: number; simple_projection_inr?: number;
  goal?: number; estimated_commission_earned_so_far?: number; actual_pace_per_day_so_far?: number; commission_still_needed_to_hit_target?: number;
  commission_needed_per_remaining_day?: number | null; current_daily_transaction_pace?: number;
  required_daily_transaction_pace_to_hit_target?: number | null; extra_transactions_needed_per_day?: number | null;
}
interface Projection {
  available: boolean; reason?: string; month: string; prev_month: string; as_of: string; basis: string;
  days: { elapsed: number; left: number; in_month: number; last_month: number }; commission?: Commission;
  data_gaps: { this_month: number; last_month: number };
  bases: Array<{ key: string; label: string }>; items: Item[]; detail?: Detail | null;
}

const BASIS_HELP: Record<string, string> = {
  reference: 'Takes this month\'s own pace so far (done ÷ day of the month) and carries it to the end of the month. This is how the daily dashboard does it.',
  last7: 'Takes the average of the last 7 days (what is happening right now) and keeps it up for the days that are left.',
  lastmonth: 'Assumes the rest of the month runs at last month\'s average per day, as if nothing has changed.',
};
const TONE: Record<Item['status'], Tone> = { on_track: 'good', close: 'warn', behind: 'bad', no_target: 'mute', no_daily: 'mute' };
const WORDS: Record<Item['status'], string> = { on_track: 'On track', close: 'Close', behind: 'Behind', no_target: 'No target', no_daily: 'Month total only' };

const n = (x: number | null | undefined) => (x === null || x === undefined ? '—' : x.toLocaleString('en-IN', { maximumFractionDigits: 1 }));
const rupees = (x: number) => (x >= 1e7 ? `₹${(x / 1e7).toFixed(2)} cr` : x >= 1e5 ? `₹${(x / 1e5).toFixed(1)} lakh` : `₹${Math.round(x).toLocaleString('en-IN')}`);
const val = (kind: Item['kind'], x: number | null | undefined) => (x === null || x === undefined ? '—' : kind === 'money' ? rupees(x) : n(x));
const arrow = (p: number | null) => (p === null ? null : p > 0 ? `▲ ${p}%` : p < 0 ? `▼ ${Math.abs(p)}%` : '0%');

/**
 * Every product on one screen, with every number behind its projection (target, done so far, the same days last month, pace this month
 * and last month, where the month would end, what it would take to reach the target, how many partners are selling). The pace basis is a
 * dropdown. Click a product for its day-by-day chart against last month and the partners who slowed or went quiet.
 */
export function ProductProjection({ businessId }: { businessId?: string }) {
  const [id, setId] = useState(businessId ?? '');
  const [basis, setBasis] = useState('reference');
  const [data, setData] = useState<Projection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Projection | null>(null);

  useEffect(() => {
    if (businessId) { setId(businessId); return; }
    let saved = '';
    try { saved = localStorage.getItem('tara.today.business') ?? ''; } catch { /* nothing remembered */ }
    setId(saved);
  }, [businessId]);

  useEffect(() => {
    if (!id) { setData(null); return undefined; }
    let live = true;
    setError(null);
    apiRequest<Projection>('/product-projection', { query: { businessId: id, basis } }).then((r) => { if (live) setData(r); }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [id, basis]);

  useEffect(() => {
    if (!open || !id) { setDetail(null); return undefined; }
    let live = true;
    setDetail(null);
    apiRequest<Projection>('/product-projection', { query: { businessId: id, basis, product: open } }).then((r) => { if (live) setDetail(r); }).catch((e: Error) => { if (live) setError(e.message); });
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('keydown', onKey);
    return () => { live = false; window.removeEventListener('keydown', onKey); };
  }, [open, id, basis]);

  if (!id) return null;
  if (error) return <div className="cd cd-light cd-pp"><div className="cd-error" role="alert">The product numbers could not be loaded: {error}</div></div>;
  if (!data) return null;
  if (!data.available) return <div className="cd cd-light cd-pp"><div className="cd-empty">{data.reason ?? 'The product numbers are not available right now.'}</div></div>;

  const gaps = data.data_gaps.this_month + data.data_gaps.last_month;
  const sel = open ? data.items.find((i) => i.key === open) : null;
  const d = detail?.detail ?? null;

  return (
    <div className="cd cd-light cd-pp" data-testid="product-projection">
      {data.commission && <CommissionCard c={data.commission} month={data.month} asOf={data.as_of} />}
      <Card
        title={<>Products: where each is heading in {fullMonth(data.month)}</>}
        right={(
          <>
            <label className="cd-pick"><span>Projection based on</span>
              <select className="cd-select small" value={basis} onChange={(e) => setBasis(e.target.value)} aria-label="Projection based on">
                {data.bases.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
              </select>
            </label>
            <InfoPop label="How is this worked out?" title="How each number is worked out">
              <p><b>Counted up to {dayInWords(data.as_of)}</b>, the latest day the daily numbers have reached: day {data.days.elapsed} of {data.days.in_month}, {data.days.left} days left. Every CSP in the daily database is counted.</p>
              <p><b>Same days last month:</b> the 1st to the same day number of {fullMonth(data.prev_month)}, so "so far" is compared with "so far".</p>
              <p><b>Pace:</b> done per day. <b>Heading for:</b> done so far plus the pace times the working days left. {BASIS_HELP[basis]}</p>
              <p><b>Needs per day:</b> what each remaining working day would have to deliver to reach the target.</p>
            </InfoPop>
          </>
        )}
      >
        <p className="cd-text">Counted up to {dayInWords(data.as_of)} · day {data.days.elapsed} of {data.days.in_month}, {data.days.left} days left. Click a product to see the day-by-day picture and which partners slowed.</p>
        {gaps > 0 && (
          <div className="cd-pp-warn" role="status">
            {data.data_gaps.last_month > 0 && <span>{data.data_gaps.last_month} day{data.data_gaps.last_month === 1 ? '' : 's'} of {fullMonth(data.prev_month)} </span>}
            {data.data_gaps.this_month > 0 && <span>{data.data_gaps.last_month > 0 ? 'and ' : ''}{data.data_gaps.this_month} of {fullMonth(data.month)} </span>}
            had transactions but no product numbers in the daily data, so those days may look lower than they really were.
          </div>
        )}
        <div className="cd-pp-scroll">
          <table className="cd-pp-table">
            <thead>
              <tr>
                <th>Product</th><th>Target</th><th>Done so far</th><th>Same days last month</th>
                <th>Pace per day<small>this month · last 7 days · last month</small></th><th>Heading for</th><th>% of target</th><th>Needs per day</th><th>Partners selling</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((it) => (
                <tr key={it.key} className={`${open === it.key ? 'on' : ''} ${it.has_daily ? 'click' : ''}`} data-testid={`pp-row-${it.key}`}
                  onClick={() => it.has_daily && setOpen(it.key)}>
                  <td>
                    {it.has_daily
                      ? <button type="button" className="cd-pp-name" onClick={(e) => { e.stopPropagation(); setOpen(it.key); }} aria-label={`${it.label}: open the details`}>{it.label} <span aria-hidden="true">›</span></button>
                      : <span className="cd-pp-name flat" title="Only the month total is available for this one, not the daily numbers">{it.label}</span>}
                  </td>
                  <td>{it.target ? val(it.kind, it.target) : '—'}</td>
                  <td><b>{val(it.kind, it.mtd)}</b></td>
                  <td>{it.same_days_last_month === null ? '—' : <>{val(it.kind, it.same_days_last_month)} {it.vs_same_days_pct !== null && <span className={`cd-pp-chg ${it.vs_same_days_pct < 0 ? 'down' : 'up'}`}>{arrow(it.vs_same_days_pct)}</span>}</>}</td>
                  <td>{it.pace ? <><b>{n(it.pace.month)}</b> <small>· {n(it.pace.last7)} · {n(it.pace.last_month)}</small> {it.pace_change_pct !== null && <span className={`cd-pp-chg ${it.trend}`}>{arrow(it.pace_change_pct)}</span>}</> : '—'}</td>
                  <td>{it.projected === null ? '—' : <b>{val(it.kind, it.projected)}</b>}</td>
                  <td>{it.pct_of_target === null ? '—' : `${Math.round(it.pct_of_target)}%`}</td>
                  <td>{it.needed_per_day === null ? '—' : n(it.needed_per_day)}</td>
                  <td>{n(it.active_partners)}{it.active_partners_same_days_last_month !== null && <small> / {n(it.active_partners_same_days_last_month)} last month</small>}</td>
                  <td><Badge tone={TONE[it.status]}>{WORDS[it.status]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {sel && (
        <div className="find-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(null); }} data-testid="pp-detail">
          <div className="find-box cd-pp-box" role="dialog" aria-modal="true" aria-label={`${sel.label} in detail`}>
            <div className="cd-usage-head">
              <b>{sel.label} · {fullMonth(data.month)}</b>
              <button type="button" className="cd-round" onClick={() => setOpen(null)} aria-label="Close">×</button>
            </div>
            <div className="cd-pp-stats">
              <div><span>Done so far</span><b>{val(sel.kind, sel.mtd)}</b></div>
              <div><span>Heading for</span><b>{val(sel.kind, sel.projected)}</b></div>
              <div><span>Target</span><b>{sel.target ? val(sel.kind, sel.target) : '—'}</b></div>
              <div><span>Needs per day</span><b>{n(sel.needed_per_day)}</b></div>
            </div>
            {!d && <div className="cd-skel" aria-busy="true"><i /></div>}
            {d && (
              <>
                <h3 className="cd-pp-sub">Adding up day by day, against {fullMonth(data.prev_month)}</h3>
                <LineChart
                  labels={d.days.map((x) => String(x))}
                  series={[{ key: 'now', label: fullMonth(data.month), color: 'var(--cd-blue)', values: d.this_month }, { key: 'prev', label: fullMonth(data.prev_month), color: 'var(--cd-orange)', values: d.last_month }]}
                  ariaLabel={`${sel.label} added up day by day this month and last month`}
                />
                <div className="cd-pp-lists">
                  <PeopleList title="Slowed the most" hint="Sold less than in the same days last month" people={d.slowed} kind="drop" />
                  <PeopleList title={`Went quiet (${d.went_quiet_count})`} hint="Sold last month, nothing yet this month" people={d.went_quiet} kind="before" />
                  <PeopleList title="Selling the most now" hint="This month so far" people={d.top_now} kind="now" />
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const pctText = (p: number | null | undefined) => (p === null || p === undefined ? '—' : `${p > 0 ? '+' : ''}${p}%`);

/** Every parameter of the commission projection, in the daily dashboard's own words and order. */
function CommissionCard({ c, month, asOf }: { c: Commission; month: string; asOf: string }) {
  if (!c.available) return <Card title="Commission: where the month is heading"><p className="cd-text">{c.reason ?? 'Not available right now.'}</p></Card>;
  const row = (label: string, value: React.ReactNode, note?: string) => (
    <div className="cd-cm-row"><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>
  );
  return (
    <div style={{ marginBottom: 14 }} data-testid="commission-projection">
      <Card
        title={<>Commission: where {fullMonth(month)} is heading</>}
        right={(
          <InfoPop label="How is this worked out?" title="How the commission projection works">
            <p>{c.method}</p>
            <p>{c.caveat}</p>
          </InfoPop>
        )}
      >
        <div className="cd-cm-head">
          <div>
            <span>Heading for{c.tara_estimate_inr ? ' (TARA estimate)' : ''}</span><b className="cd-big">{rupees(c.projected_commission_this_month ?? 0)}</b>
            {c.simple_projection_inr ? <small>The simple run-rate method gives {rupees(c.simple_projection_inr)}: it also scales the balance, rural and focus-product commission, which do not move with transactions.</small> : null}
          </div>
          <div><span>Against {fullMonth(c.last_bc_month)} (last published)</span><b className="cd-big">{rupees(c.last_month_commission_actual ?? 0)}</b><Badge tone={(c.pct_change_vs_last_month_actual ?? 0) >= 0 ? 'good' : 'bad'}>{pctText(c.pct_change_vs_last_month_actual)}</Badge></div>
          <div><span>The goal</span><b className="cd-big">{rupees(c.goal ?? 0)}</b><Badge tone={(c.projected_commission_this_month ?? 0) >= (c.goal ?? 0) ? 'good' : 'warn'}>{rupees(Math.max(0, (c.goal ?? 0) - (c.projected_commission_this_month ?? 0)))} short at this pace</Badge></div>
        </div>
        {c.feasibility && <p className="cd-cm-feas"><b>Can the goal be reached?</b> {c.feasibility}</p>}
        <div className="cd-cm-grid">
          {row(`${fullMonth(c.last_bc_month)} commission (real)`, rupees(c.last_month_commission_actual ?? 0), 'bank-confirmed, penalties left out')}
          {row(`${fullMonth(c.last_bc_month)} transactions (real)`, n(c.last_month_txns_actual))}
          {row('Commission per transaction', `₹${n(c.commission_per_txn_last_month)}`, 'last published month')}
          {row('Transactions so far this month', n(c.this_month_txns_so_far), `up to ${dayInWords(asOf)} · day ${c.day_of_month} of ${c.days_in_month}`)}
          {row('Days left', n(c.days_remaining))}
          {row('Transactions the month would end at', n(c.projected_full_month_txns))}
          {row('Same days last month: transactions', n(c.same_day_window_last_month_txns))}
          {row('Pace against the same days last month', pctText(c.pace_pct_change_vs_same_window_last_month))}
          {row('Estimated commission earned so far', rupees(c.estimated_commission_earned_so_far ?? 0), 'transactions so far × the rate above')}
          {row('Earned per day so far', rupees(c.actual_pace_per_day_so_far ?? 0))}
          {row('Still needed for the goal', rupees(Math.max(0, c.commission_still_needed_to_hit_target ?? 0)))}
          {row('Needed per remaining day', c.commission_needed_per_remaining_day === null || c.commission_needed_per_remaining_day === undefined ? '—' : rupees(Math.max(0, c.commission_needed_per_remaining_day)))}
          {row('Transactions per day now', n(c.current_daily_transaction_pace))}
          {row('Transactions per day needed for the goal', n(c.required_daily_transaction_pace_to_hit_target))}
          {row('Extra transactions per day needed', n(c.extra_transactions_needed_per_day))}
        </div>
      </Card>
    </div>
  );
}

function PeopleList({ title, hint, people, kind }: { title: string; hint: string; people: Person[]; kind: 'drop' | 'before' | 'now' }) {
  return (
    <section className="cd-pp-list" aria-label={title}>
      <h4>{title}</h4>
      <p>{hint}</p>
      {people.length === 0 && <div className="cd-text">Nobody.</div>}
      <ol>
        {people.map((p) => (
          <li key={p.code}>
            <span><b>{p.name}</b><small>{p.code}{p.rm ? ` · RM ${p.rm}` : ''}</small></span>
            <span className="cd-pp-nums">
              {kind === 'drop' && <><b>−{n(p.drop ?? 0)}</b><small>{n(p.before)} → {n(p.now)}</small></>}
              {kind === 'before' && <><b>{n(p.before)}</b><small>last month</small></>}
              {kind === 'now' && <><b>{n(p.now)}</b><small>was {n(p.before)}</small></>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
