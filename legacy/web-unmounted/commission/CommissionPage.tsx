import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Card } from '../../ui/cards';
import '../../ui/cards.css';
import './commission.css';

interface RmRow { rm: string; estimate_inr: number | null; actual_inr: number | null; error_pct: number | null }
interface SeriesPoint { date: string; accrued_inr: number; projected_inr: number; day_inr: number }
interface MonthRow {
  month: string; status: 'running' | 'awaiting_actual' | 'posted'; as_of: string | null; days_elapsed: number; days_in_month: number;
  accrued_inr: number; projected_inr: number; estimate_inr: number; low_inr: number; high_inr: number; frozen_estimate_inr: number | null;
  actual_inr: number | null; error_pct: number | null; actual_source: 'sbi' | 'sheet' | null; gap_to_target_inr: number | null;
  by_rm: RmRow[]; products: Array<{ product: string; inr: number }>; series: SeriesPoint[];
  sheet: { filename: string; uploaded_at: number; rows: number; csps: number; total_inr: number } | null; frozen_note: string | null;
}
interface Starting {
  month: string; estimate_inr: number; low_inr: number; high_inr: number; band_pct: number; gap_to_target_inr: number; by_rm: RmRow[];
  from: { month: string; estimate_inr: number; stable_inr: number; activity_inr: number; calendar_weight_before: number; calendar_weight_now: number; ratio: number };
}
interface Change { value: number; previous: number; change_pct: number | null }
interface Summary {
  month: string; previous_month: string; days_with_data: number; transactions: Change; gtv_inr: Change; active_csps: number;
  schemes: Array<{ scheme: string; value: number; previous: number; change_pct: number | null }>;
  by_rm: Array<{ rm: string; csps: number; txns: number }>;
  plan: { csps: number; target_txns: number; done_txns: number; done_pct: number | null; target_inr: number } | null;
}
export interface Commission {
  today: string; current_month: string; target_inr: number; band_pct: number;
  starting: Starting | null; months: MonthRow[];
  previous: { month: string; summary: Summary | null; commission: MonthRow | null };
  awaiting?: MonthRow[];
  accuracy: Array<{ month: string; estimate_inr: number | null; actual_inr: number; error_pct: number | null }>;
  backtest: { month: string; error_pct: number } | null;
}
interface Preview {
  ok: boolean; error?: string; headings?: string[]; month?: string; filename?: string; saved?: boolean;
  mapping?: { code: string; commission: string; product: string | null; month: string | null };
  rows?: number; csps?: number; skipped?: number; total_inr?: number; estimate_inr?: number | null; error_pct?: number | null; unmapped_csps?: number;
  products?: Array<{ product: string; inr: number }>; by_rm?: RmRow[];
}

const inr = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `₹${Math.round(v).toLocaleString('en-IN')}`);
const lakh = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `₹${(v / 100000).toFixed(2)} L`);
const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
const pctText = (v: number | null) => (v === null ? '—' : `${v > 0 ? '+' : ''}${v}%`);
const monthName = (label: string) => { const [m, y] = label.split('-'); const full: Record<string, string> = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', May: 'May', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' }; return `${full[m] ?? m} 20${y}`; };
const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;
/** how far the estimate was from the real figure: "estimate 1.2% below the actual" */
const errWords = (e: number | null) => (e === null ? '—' : e === 0 ? 'exact' : `${Math.abs(e)}% ${e < 0 ? 'below' : 'above'} the actual`);

/** The cumulative commission of the month so far, and the line it is projected to follow to the end of the month. */
function Curve({ series, projected, target, days }: { series: SeriesPoint[]; projected: number; target: number; days: number }) {
  if (series.length === 0) return null;
  const W = 640; const H = 170; const padL = 8; const padB = 22;
  const max = Math.max(target, projected) * 1.04;
  const x = (i: number) => padL + (i / Math.max(1, days - 1)) * (W - padL - 8);
  const y = (v: number) => H - padB - (v / max) * (H - padB - 8);
  const last = series.length - 1;
  return (
    <figure className="cm-curve" data-testid="cm-curve">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Commission earned so far and projected to month end">
        <line x1={padL} x2={W - 8} y1={y(target)} y2={y(target)} className="target" />
        <text x={W - 10} y={y(target) - 4} textAnchor="end" className="lbl">Target {lakh(target)}</text>
        <polyline points={series.map((p, i) => `${x(i)},${y(p.accrued_inr)}`).join(' ')} className="actual" fill="none" />
        <line x1={x(last)} y1={y(series[last].accrued_inr)} x2={x(days - 1)} y2={y(projected)} className="proj" />
        <circle cx={x(last)} cy={y(series[last].accrued_inr)} r="4" className="dot" />
        <circle cx={x(days - 1)} cy={y(projected)} r="4" className="dot proj-dot" />
        <text x={x(days - 1) - 6} y={y(projected) - 8} textAnchor="end" className="lbl strong">{lakh(projected)}</text>
        <text x={padL} y={H - 6} className="lbl">{dayLabel(series[0].date)}</text>
        <text x={W - 8} y={H - 6} textAnchor="end" className="lbl">end of month</text>
      </svg>
      <figcaption>Earned so far (solid) and the projection to the end of the month (dashed), against the target.</figcaption>
    </figure>
  );
}

function RmTable({ rows, actual }: { rows: RmRow[]; actual?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div className="cm-scroll">
      <table className="cm-table" aria-label="By RM">
        <thead><tr><th>RM</th><th>Estimate</th>{actual && <><th>Actual</th><th>Estimate vs actual</th></>}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.rm}><td><b>{r.rm}</b></td><td>{inr(r.estimate_inr)}</td>{actual && <><td>{inr(r.actual_inr)}</td><td className={r.error_pct !== null && Math.abs(r.error_pct) > 8 ? 'bad' : ''}>{errWords(r.error_pct)}</td></>}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** The month that has begun: the estimate (a starting one until the first day of the month has data), the range, the gap to the target, and how it is worked out. */
function Current({ d }: { d: Commission }) {
  const run = d.months.find((m) => m.month === d.current_month) ?? null;
  const st = d.starting;
  const label = monthName(d.current_month);
  if (!run && !st) {
    return <Card title={`${label}: what we expect to earn`} testid="cm-current"><p className="hn-note">There is not enough data yet to estimate {label}. The estimate appears after the next daily forecast run.</p></Card>;
  }
  const est = run ? run.projected_inr : (st as Starting).estimate_inr;
  const low = run ? run.low_inr : (st as Starting).low_inr;
  const high = run ? run.high_inr : (st as Starting).high_inr;
  const gap = run ? run.gap_to_target_inr : (st as Starting).gap_to_target_inr;
  const pctOfTarget = Math.min(100, Math.round((est / d.target_inr) * 100));
  return (
    <Card title={`${label}: what we expect to earn`} testid="cm-current" right={<span className={`cm-pill ${run ? 'live' : 'start'}`}>{run ? `Counted to ${dayLabel(run.as_of as string)} · day ${run.days_elapsed} of ${run.days_in_month}` : 'Starting estimate · no day of the month counted yet'}</span>}>
      <div className="cm-hero">
        <div className="cm-big"><span>Expected for the month</span><b data-testid="cm-estimate">{inr(est)}</b><small>range {lakh(low)} to {lakh(high)}</small></div>
        <div className="cm-big"><span>Target</span><b>{lakh(d.target_inr)}</b><small>{pctOfTarget}% of the target is expected</small></div>
        <div className={`cm-big ${gap !== null && gap > 0 ? 'bad' : 'good'}`}><span>{gap !== null && gap > 0 ? 'Short of the target by' : 'Ahead of the target by'}</span><b>{inr(gap === null ? null : Math.abs(gap))}</b><small>{run ? 'by the projection' : 'by the starting estimate'}</small></div>
        {run && <div className="cm-big"><span>Earned so far</span><b>{inr(run.accrued_inr)}</b><small>{run.days_elapsed} of {run.days_in_month} days counted</small></div>}
      </div>
      <div className="cm-bar" aria-hidden="true"><i style={{ width: `${pctOfTarget}%` }} /></div>
      {run && <Curve series={run.series} projected={run.projected_inr} target={d.target_inr} days={run.days_in_month} />}
      {st && !run && (
        <details className="cm-how" data-testid="cm-how" open>
          <summary>How the starting estimate is worked out</summary>
          <p>No day of {label} has been counted yet (the daily numbers arrive a day or two late), so the estimate starts from {monthName(st.from.month)} and changes with the calendar. It is replaced by the day-by-day projection as soon as {label} has data.</p>
          <ol>
            <li><b>Commission that does not depend on activity</b> (average balance, rural bonus, focus-product slab): <b>{inr(st.from.stable_inr)}</b>. It carries over unchanged.</li>
            <li><b>Commission that follows activity</b> in {monthName(st.from.month)}: <b>{inr(st.from.activity_inr)}</b> (its estimate {inr(st.from.estimate_inr)} less the part above).</li>
            <li><b>How heavy the month is on the calendar:</b> {label} is {st.from.calendar_weight_now} against {st.from.calendar_weight_before} for {monthName(st.from.month)}, a factor of <b>{st.from.ratio}</b>. It counts the busy and quiet weekdays, Sundays, 2nd and 4th Saturdays, festivals and the holidays the business entered.</li>
            <li><b>Estimate</b> = {inr(st.from.stable_inr)} + {inr(st.from.activity_inr)} × {st.from.ratio} = <b>{inr(st.estimate_inr)}</b>, with a range of ±{st.band_pct}% (wider than a running month, because nothing of it has been seen).</li>
          </ol>
        </details>
      )}
      <h4 className="cm-h">By RM</h4>
      <RmTable rows={run ? run.by_rm : (st as Starting).by_rm} />
    </Card>
  );
}

/** A closed month in one place: the estimate waiting for its sheet (or the sheet beside it), what the business did, how the plan went and each RM. */
function Previous({ d }: { d: Commission }) {
  const { month, summary: s, commission: c } = d.previous;
  const name = monthName(month);
  if (!s && !c) return null;
  const posted = c && c.actual_inr !== null;
  return (
    <Card title={`${name}: summary`} testid="cm-previous" right={<span className={`cm-pill ${posted ? 'live' : 'wait'}`}>{posted ? `Real sheet in (${c?.actual_source === 'sheet' ? 'uploaded' : 'from SBI'})` : "Waiting for SBI's commission sheet"}</span>}>
      {c && (
        <div className="cm-hero">
          <div className="cm-big"><span>{name} estimate</span><b data-testid="cm-prev-estimate">{inr(c.estimate_inr)}</b><small>frozen when the month ended</small></div>
          <div className="cm-big"><span>Real commission</span><b data-testid="cm-prev-actual">{posted ? inr(c.actual_inr) : 'Not yet'}</b><small>{posted ? 'from the sheet' : 'SBI posts about 12 days after the month ends'}</small></div>
          <div className={`cm-big ${posted && c.error_pct !== null && Math.abs(c.error_pct) > 5 ? 'bad' : posted ? 'good' : ''}`}><span>How close we were</span><b>{posted ? errWords(c.error_pct) : '—'}</b><small>{posted ? `estimate ${inr(c.estimate_inr)} against actual ${inr(c.actual_inr)}` : 'shown the moment the sheet arrives'}</small></div>
          <div className="cm-big"><span>Against the target</span><b>{lakh(posted ? c.actual_inr : c.estimate_inr)}</b><small>of {lakh(d.target_inr)} ({Math.round((((posted ? c.actual_inr : c.estimate_inr) as number) / d.target_inr) * 100)}%)</small></div>
        </div>
      )}
      {c && c.by_rm.length > 0 && (<><h4 className="cm-h">By RM</h4><RmTable rows={c.by_rm} actual={posted === true} /></>)}
      {c && c.products.length > 0 && (
        <><h4 className="cm-h">By product (from the sheet)</h4>
          <div className="cm-chips">{c.products.slice(0, 10).map((p) => <span key={p.product} className="cm-chip"><b>{inr(p.inr)}</b> {p.product.toLowerCase()}</span>)}</div></>
      )}
      {s && (
        <>
          <h4 className="cm-h">What the business did in {name}</h4>
          <div className="cm-kpis" data-testid="cm-prev-activity">
            <div><span>Transactions</span><b>{n0(s.transactions.value)}</b><small className={s.transactions.change_pct !== null && s.transactions.change_pct < 0 ? 'bad' : 'good'}>{pctText(s.transactions.change_pct)} on {monthName(s.previous_month)}</small></div>
            <div><span>Transaction value</span><b>{lakh(s.gtv_inr.value / 1)}</b><small className={s.gtv_inr.change_pct !== null && s.gtv_inr.change_pct < 0 ? 'bad' : 'good'}>{pctText(s.gtv_inr.change_pct)} on {monthName(s.previous_month)}</small></div>
            <div><span>Active CSPs</span><b>{n0(s.active_csps)}</b><small>with at least one transaction</small></div>
            {s.plan && <div><span>Plan: transactions done</span><b>{s.plan.done_pct === null ? '—' : `${s.plan.done_pct}%`}</b><small>{n0(s.plan.done_txns)} of {n0(s.plan.target_txns)} planned</small></div>}
          </div>
          <div className="cm-scroll">
            <table className="cm-table" aria-label="Schemes">
              <thead><tr><th>Scheme</th><th>{name}</th><th>{monthName(s.previous_month)}</th><th>Change</th></tr></thead>
              <tbody>{s.schemes.map((x) => <tr key={x.scheme}><td><b>{x.scheme}</b></td><td>{n0(x.value)}</td><td>{n0(x.previous)}</td><td className={x.change_pct !== null && x.change_pct < 0 ? 'bad' : 'good'}>{pctText(x.change_pct)}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="cm-scroll">
            <table className="cm-table" aria-label="Transactions by RM">
              <thead><tr><th>RM</th><th>CSPs</th><th>Transactions in {name}</th></tr></thead>
              <tbody>{s.by_rm.map((r) => <tr key={r.rm}><td><b>{r.rm}</b></td><td>{n0(r.csps)}</td><td>{n0(r.txns)}</td></tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

/** Upload the commission sheet SBI sent: it is read by its headings, compared with the estimate (total and each RM), and only saved when confirmed. */
function Upload({ businessId, month, onSaved }: { businessId: string; month: string; onSaved: () => void }) {
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [p, setP] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = monthName(month);

  const read = (f: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] ?? ''); r.onerror = () => reject(new Error('The file could not be read.')); r.readAsDataURL(f); });
  const choose = async (f: File | undefined) => {
    if (!f) return;
    setError(null); setP(null); setBusy(true);
    try {
      const data = await read(f);
      setFile({ name: f.name, data });
      const r = await apiRequest<Preview>('/commission/sheet/preview', { method: 'POST', body: { businessId, filename: f.name, data, month } }).catch((e: { message?: string }) => ({ ok: false, error: e.message ?? 'The sheet could not be read.' } as Preview));
      setP(r);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!file) return;
    setBusy(true); setError(null);
    try { const r = await apiRequest<Preview>('/commission/sheet', { method: 'POST', body: { businessId, filename: file.name, data: file.data, month } }); setP(r); if (r.saved) { onSaved(); } }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Card title={`Have ${label}'s commission sheet?`} testid="cm-upload" right={<span className="hn-note">upload it to see the estimate beside the real figure</span>}>
      <p className="hn-note">When SBI sends the commission sheet for {label}, upload it here (Excel or CSV). It is read by its column headings and compared before anything is saved. If SBI's own report reaches the server first, the real figure is picked up by itself.</p>
      <div className="cm-up">
        <input ref={input} type="file" accept=".xlsx,.csv" aria-label={`Commission sheet for ${label}`} data-testid="cm-file" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        {busy && <span className="hn-note" aria-busy="true">Reading…</span>}
      </div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {p && !p.ok && (
        <div className="hn-error" role="alert" data-testid="cm-up-error">{p.error}{p.headings && p.headings.length > 0 ? <> The headings it saw: <b>{p.headings.join(', ')}</b>.</> : null}</div>
      )}
      {p && p.ok && (
        <div className="cm-preview" data-testid="cm-preview">
          <div className="cm-kpis">
            <div><span>Sheet total</span><b>{inr(p.total_inr)}</b><small>{n0(p.rows ?? 0)} rows · {n0(p.csps ?? 0)} CSPs</small></div>
            <div><span>Our estimate</span><b>{inr(p.estimate_inr)}</b><small>frozen at month end</small></div>
            <div><span>How close</span><b>{errWords(p.error_pct ?? null)}</b></div>
          </div>
          {p.mapping && <p className="hn-note">Columns used: CSP code = <b>{p.mapping.code}</b>, commission = <b>{p.mapping.commission}</b>{p.mapping.product ? <>, product = <b>{p.mapping.product}</b></> : null}{p.mapping.month ? <>, month = <b>{p.mapping.month}</b></> : null}.{p.unmapped_csps ? ` ${p.unmapped_csps} CSP codes are not in TARA and are grouped under "Unmapped".` : ''}{p.skipped ? ` ${p.skipped} rows were skipped (totals or blanks).` : ''}</p>}
          {p.by_rm && <RmTable rows={p.by_rm} actual />}
          {p.saved ? <p className="cm-saved" role="status">Saved as the real commission for {label}. The summary above now shows it beside the estimate.</p> : (
            <button type="button" className="cm-save" onClick={save} disabled={busy} data-testid="cm-save">Save as {label}'s real commission</button>
          )}
        </div>
      )}
    </Card>
  );
}

/** Commission: what is expected this month, a summary of the month that just ended, and how close past estimates were once the real sheet came. */
export function CommissionPage() {
  const { businessId, picker } = useBusinessScope();
  const [d, setD] = useState<Commission | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<Commission>('/commission', { query: { businessId } }).then((r) => { setD(r); setError(null); }).catch((e) => setError(e.message));
  }, [businessId]);
  useEffect(() => { setD(null); setError(null); load(); }, [load]);

  return (
    <div className="cd cd-light hn-page" data-testid="commission-page">
      <div className="cd-bar"><h1 className="hn-title">Commission</h1><span className="cd-bar-sub">what we expect to earn this month, and how close we were last month</span><span className="hn-picker">{picker}</span></div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {!businessId ? <Card><div className="hn-empty">Pick a business first.</div></Card> : !d ? <Card><div className="hn-empty">Loading…</div></Card> : (
        <>
          <Current d={d} />
          <Previous d={d} />
          {d.previous.commission && d.previous.commission.actual_inr === null && <Upload businessId={businessId} month={d.previous.month} onSaved={load} />}
          {(d.awaiting ?? []).map((m) => (
            <Card key={m.month} title={`${monthName(m.month)}: still waiting for SBI's sheet`} testid={`cm-awaiting-${m.month}`} right={<span className="cm-pill wait">Estimate {inr(m.estimate_inr)}</span>}>
              <p className="hn-note">The real commission for {monthName(m.month)} has not arrived yet. Our frozen estimate is {inr(m.estimate_inr)}.</p>
              <Upload businessId={businessId} month={m.month} onSaved={load} />
            </Card>
          ))}
          {d.accuracy.length > 0 && (
            <Card title="How close past estimates were" testid="cm-accuracy" right={<span className="hn-note">once SBI's real figure came</span>}>
              <div className="cm-scroll">
                <table className="cm-table" aria-label="Past estimates">
                  <thead><tr><th>Month</th><th>Our estimate</th><th>Real commission</th><th>How close</th></tr></thead>
                  <tbody>{d.accuracy.map((a) => <tr key={a.month}><td><b>{monthName(a.month)}</b></td><td>{inr(a.estimate_inr)}</td><td>{inr(a.actual_inr)}</td><td className={a.error_pct !== null && Math.abs(a.error_pct) > 8 ? 'bad' : 'good'}>{errWords(a.error_pct)}</td></tr>)}</tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

export default CommissionPage;
