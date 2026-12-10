import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import { MetricChart, type ChartSeries } from './MetricChart';
import { EarnedBreakdown, type DriverInfo } from './CommissionDrivers';
import './metric-tiles.css';

export interface DayRow { date: string; txns: number; gtv: number; pmjdy: number; pmjjby: number; pmsby: number; apy: number; passbook: number; matm: number; active_csps: number }
interface SeriesResp { available: boolean; as_of?: string; days?: DayRow[]; circle?: string | null; sends?: Array<{ date: string; whatsapp_sent: number; whatsapp_failed: number; email_sent: number; email_failed: number }>; rm?: Array<{ date: string; planned: number; worked: number }> }
interface ForecastMonth { month: string; status: string; as_of?: string | null; accrued_inr: number; projected_inr: number; drivers?: DriverInfo['drivers']; series: Array<{ date: string; accrued_inr: number; projected_inr?: number }> }
interface ForecastResp { business_target_inr?: number; months?: ForecastMonth[] }
interface SendDay { date: string; sent: number; failed: number }
interface TelemetryResp { did?: { sends: Array<{ channel: string; series: SendDay[] }>; rm: Array<{ date: string; planned: number; worked: number }> } }

type DayField = 'txns' | 'gtv' | 'active_csps' | 'pmjdy' | 'pmjjby' | 'pmsby' | 'apy' | 'passbook' | 'matm';
const DEFS: Array<{ key: string; label: string; field: DayField; kind: 'sum' | 'avg'; money?: boolean; hint: string }> = [
  { key: 'txns', label: 'Transactions', field: 'txns', kind: 'sum', hint: 'every transaction at every CSP' },
  { key: 'gtv', label: 'Value moved', field: 'gtv', kind: 'sum', money: true, hint: 'rupees through the CSPs' },
  { key: 'active', label: 'Active CSPs a day', field: 'active_csps', kind: 'avg', hint: 'CSPs that did at least one transaction' },
  { key: 'pmjdy', label: 'Account opening (PMJDY)', field: 'pmjdy', kind: 'sum', hint: 'new accounts' },
  { key: 'pmjjby', label: 'PMJJBY', field: 'pmjjby', kind: 'sum', hint: 'life insurance enrolments' },
  { key: 'pmsby', label: 'PMSBY', field: 'pmsby', kind: 'sum', hint: 'accident insurance enrolments' },
  { key: 'apy', label: 'APY', field: 'apy', kind: 'sum', hint: 'pension enrolments' },
  { key: 'passbook', label: 'Passbook', field: 'passbook', kind: 'sum', hint: 'passbook prints' },
  { key: 'matm', label: 'mATM', field: 'matm', kind: 'sum', hint: 'mATM transactions' },
];
// the tiles in the order a person asks: money, activity, enrolments, other services, then what TARA sent and did
const GROUPS = [
  { title: 'Money', keys: ['commission', 'gtv'] },
  { title: 'Activity', keys: ['txns', 'active'] },
  { title: 'Enrolments', keys: ['pmjdy', 'pmjjby', 'pmsby', 'apy'] },
  { title: 'Other services', keys: ['passbook', 'matm'] },
  { title: 'What TARA did', keys: ['messages', 'rmcalls'] },
];
const THIS = '#17703f'; const LAST = '#8a97a6'; const BAD = '#c0392b'; const BLUE = '#1a73e8';

const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
const inr = (v: number) => (Math.abs(v) >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : Math.abs(v) >= 1e5 ? `₹${(v / 1e5).toFixed(1)} L` : `₹${n0(v)}`);
const pct = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);
const sgn = (v: number | null) => (v === null ? '—' : `${v > 0 ? '+' : ''}${v}%`);
const monthOf = (d: string) => d.slice(0, 7);
const dom = (d: string) => Number(d.slice(8, 10));
const prevMonth = (ym: string) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const monthName = (ym: string) => `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][Number(ym.slice(5, 7)) - 1]}`;

/** This month's days against last month's, by day of the month, as daily or running totals. Exported for the test. */
export function overlay(days: DayRow[], field: DayField, asOf: string, cumulative: boolean): { now: ChartSeries; before: ChartSeries; mtd: number; sameDays: number; prevTotal: number; best: { date: string; v: number } | null } {
  const ym = monthOf(asOf); const pm = prevMonth(ym); const D = dom(asOf);
  const line = (m: string, upto: number) => {
    let run = 0;
    return days.filter((d) => monthOf(d.date) === m && dom(d.date) <= upto).map((d) => { run += d[field]; return { x: dom(d.date), y: cumulative ? run : d[field] }; });
  };
  const cur = days.filter((d) => monthOf(d.date) === ym); const prev = days.filter((d) => monthOf(d.date) === pm);
  const mtdVals = cur.map((d) => d[field]); const sameVals = prev.filter((d) => dom(d.date) <= D).map((d) => d[field]);
  const best = cur.length ? cur.reduce((a, d) => (d[field] > a.v ? { date: d.date, v: d[field] } : a), { date: cur[0].date, v: cur[0][field] }) : null;
  return {
    now: { key: 'now', label: monthName(ym), color: THIS, points: line(ym, 31) },
    before: { key: 'before', label: monthName(pm), color: LAST, dashed: true, points: line(pm, 31) },
    mtd: mtdVals.reduce((a, b) => a + b, 0), sameDays: sameVals.reduce((a, b) => a + b, 0), prevTotal: prev.reduce((a, d) => a + d[field], 0), best,
  };
}

function Spark({ values, tone }: { values: number[]; tone: string }) {
  if (values.length < 2) return <span className="mt-spark" />;
  const W = 96; const H = 26; const lo = Math.min(...values); const hi = Math.max(...values); const span = hi - lo || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * W},${H - 2 - ((v - lo) / span) * (H - 4)}`).join(' ');
  return <svg className="mt-spark" viewBox={`0 0 ${W} ${H}`} aria-hidden="true"><polyline points={pts} fill="none" stroke={tone} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

interface Tile { key: string; label: string; value: string; sub: string; delta: number | null; spark: number[]; hint: string; same?: number }

/**
 * The Dashboard's numbers as tiles. Each tile is one number with how it compares with the same days last month and a small trend; clicking it opens the chart
 * underneath: this month against last month, day by day or as a running total, with the figures read off the day you point at.
 */
export function MetricTiles({ businessId, circle = null }: { businessId: string | undefined; circle?: string | null }) {
  const [series, setSeries] = useState<SeriesResp | null>(null);
  const [fc, setFc] = useState<ForecastResp | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [cum, setCum] = useState(true);
  useEffect(() => {
    if (!businessId) return;
    let live = true;
    setSeries(null); setFc(null); setSel(null);
    apiRequest<SeriesResp>('/org/series', { query: circle ? { businessId, circle } : { businessId } }).then((r) => live && setSeries(r)).catch(() => live && setSeries({ available: false }));
    // the commission projection exists only for the whole business, so it is not asked for when one circle is shown
    if (!circle) apiRequest<ForecastResp>('/agent/forecast', { query: { businessId } }).then((r) => live && setFc(r)).catch(() => undefined);
    return () => { live = false; };
  }, [businessId, circle]);
  if (!businessId || !series || !series.available || !series.days || !series.as_of) return null;
  const days = series.days; const asOf = series.as_of;

  const tiles: Tile[] = [];
  // the month being counted; when the month has just ended and the bank's sheet has not come, that month stays here (with its projection) instead of the tile vanishing
  const running = fc?.months?.find((m) => m.status === 'running') ?? [...(fc?.months ?? [])].reverse().find((m) => m.status === 'awaiting_actual');
  const prevFc = running ? [...(fc?.months ?? [])].filter((m) => m.month !== running.month).pop() : undefined;
  if (running && running.series.length) {
    const d = running.series.length; const same = prevFc?.series[d - 1]?.accrued_inr ?? null;
    tiles.push({ key: 'commission', label: 'Commission earned', value: inr(running.accrued_inr), sub: same !== null ? `projected ${inr(running.projected_inr)} · ${inr(same)} by the same day last month` : `projected ${inr(running.projected_inr)}`, delta: same !== null ? pct(running.accrued_inr, same) : null, spark: running.series.slice(-14).map((s) => s.accrued_inr), hint: 'running total, this month against last' });
  }
  for (const m of DEFS) {
    const o = overlay(days, m.field, asOf, false);
    const D = dom(asOf);
    const avg = m.kind === 'avg';
    const now = avg ? o.mtd / Math.max(1, days.filter((d) => monthOf(d.date) === monthOf(asOf)).length) : o.mtd;
    const same = avg ? o.sameDays / Math.max(1, days.filter((d) => monthOf(d.date) === prevMonth(monthOf(asOf)) && dom(d.date) <= D).length) : o.sameDays;
    tiles.push({ key: m.key, label: m.label, value: m.money ? inr(now) : n0(now), sub: `${m.money ? inr(same) : n0(same)} ${avg ? 'a day' : 'by the same day'} last month`, delta: pct(now, same), spark: days.slice(-14).map((d) => d[m.field]), hint: m.hint, same });
  }
  const telFromSeries: TelemetryResp = {
    did: {
      sends: [
        { channel: 'whatsapp', series: (series.sends ?? []).map((s) => ({ date: s.date, sent: s.whatsapp_sent, failed: s.whatsapp_failed })) },
        { channel: 'email', series: (series.sends ?? []).map((s) => ({ date: s.date, sent: s.email_sent, failed: s.email_failed })) },
      ],
      rm: series.rm ?? [],
    },
  };
  const tel = telFromSeries;
  const sends = tel.did?.sends?.find((s) => s.channel === 'whatsapp');
  if (sends && sends.series.length) {
    const last7 = sends.series.slice(-7);
    tiles.push({ key: 'messages', label: 'WhatsApp sent', value: n0(last7.reduce((a, s) => a + s.sent, 0)), sub: `last 7 days · ${n0(last7.reduce((a, s) => a + s.failed, 0))} failed`, delta: null, spark: sends.series.map((s) => s.sent), hint: 'messages that went out' });
  }
  if (tel?.did?.rm?.length) {
    const last7 = tel.did.rm.slice(-7);
    tiles.push({ key: 'rmcalls', label: 'RM calls worked', value: n0(last7.reduce((a, s) => a + s.worked, 0)), sub: `last 7 days · of ${n0(last7.reduce((a, s) => a + s.planned, 0))} planned`, delta: null, spark: tel.did.rm.map((s) => s.worked), hint: 'calls an RM marked' });
  }

  // the chart for the open tile
  let chart: React.ReactNode = null; let facts: Array<[string, string]> = []; let title = ''; let canToggle = false;
  const tile = tiles.find((t) => t.key === sel);
  if (tile) {
    title = tile.label;
    const def = DEFS.find((d) => d.key === sel);
    if (def) {
      const o = overlay(days, def.field, asOf, def.kind === 'sum' && cum);
      canToggle = def.kind === 'sum';
      const fmt = def.money ? inr : n0;
      chart = <MetricChart title={def.label} series={[o.before, o.now]} format={fmt} xLabel="Day of the month" />;
      const avgNow = def.kind === 'avg'; const pmName = monthName(prevMonth(monthOf(asOf)));
      facts = [
        [avgNow ? 'This month, a day' : 'This month so far', tile.value],
        [avgNow ? `${pmName}, a day` : 'Same days last month', fmt(tile.same ?? 0)],
        ['Change', sgn(tile.delta)],
        ...(avgNow ? [] : [[`All of ${pmName}`, fmt(o.prevTotal)] as [string, string]]),
        ...(o.best ? [['Best day this month', `${dom(o.best.date)} (${fmt(o.best.v)})`] as [string, string]] : []),
      ];
    } else if (sel === 'commission' && running) {
      const target = fc?.business_target_inr ?? null;
      const mk = (m: ForecastMonth | undefined, key: string, label: string, color: string, dashed = false): ChartSeries => ({ key, label, color, dashed, points: (m?.series ?? []).map((s) => ({ x: dom(s.date), y: s.accrued_inr })) });
      // the projection stays on the chart: what the month was heading for, as worked out on each counted day (a month that has ended keeps its line)
      const proj: ChartSeries = { key: 'proj', label: `${running.month} projection (heading for)`, color: BLUE, dashed: true, points: (running.series ?? []).filter((s) => typeof s.projected_inr === 'number').map((s) => ({ x: dom(s.date), y: s.projected_inr as number })) };
      chart = <MetricChart title="Commission earned, running total, with the projection" series={[mk(prevFc, 'before', prevFc ? prevFc.month : 'Last month', LAST, true), mk(running, 'now', `${running.month} earned`, THIS), ...(proj.points.length ? [proj] : [])]} target={target} targetLabel="₹1 crore target" format={inr} xLabel="Day of the month" />;
      facts = [['Earned so far', inr(running.accrued_inr)], ['Projected for the month', inr(running.projected_inr)], ...(target ? [['Short of the target', inr(Math.max(0, target - running.projected_inr))] as [string, string]] : []), ...(prevFc ? [[`${prevFc.month} ended at`, inr(prevFc.projected_inr)] as [string, string]] : [])];
    } else if (sel === 'messages' && tel?.did) {
      const wa = tel.did.sends.find((s) => s.channel === 'whatsapp'); const em = tel.did.sends.find((s) => s.channel === 'email');
      const mk = (s: typeof wa, key: string, label: string, color: string, f: 'sent' | 'failed', dashed = false): ChartSeries => ({ key, label, color, dashed, points: (s?.series ?? []).map((r, i) => ({ x: i + 1, y: r[f] })) });
      chart = <MetricChart title="Messages sent each day" series={[mk(wa, 'wa', 'WhatsApp sent', THIS, 'sent'), mk(em, 'em', 'Email sent', BLUE, 'sent'), mk(wa, 'waf', 'WhatsApp failed', BAD, 'failed', true), mk(em, 'emf', 'Email failed', '#e0a21a', 'failed', true)]} xLabel="Last 14 days, oldest to newest" />;
      facts = [['WhatsApp, 14 days', n0((wa?.series ?? []).reduce((a, s) => a + s.sent, 0))], ['Email, 14 days', n0((em?.series ?? []).reduce((a, s) => a + s.sent, 0))], ['Failed, 14 days', n0([...(wa?.series ?? []), ...(em?.series ?? [])].reduce((a, s) => a + s.failed, 0))]];
    } else if (sel === 'rmcalls' && tel?.did) {
      const rows = tel.did.rm;
      chart = <MetricChart title="RM calls each day" series={[{ key: 'planned', label: 'Planned', color: LAST, dashed: true, points: rows.map((r, i) => ({ x: i + 1, y: r.planned })) }, { key: 'worked', label: 'Worked', color: THIS, points: rows.map((r, i) => ({ x: i + 1, y: r.worked })) }]} xLabel="Last 14 days, oldest to newest" />;
      facts = [['Worked, 14 days', n0(rows.reduce((a, r) => a + r.worked, 0))], ['Planned, 14 days', n0(rows.reduce((a, r) => a + r.planned, 0))]];
    }
  }

  return (
    <section className="mt" data-testid="metric-tiles" aria-label="Numbers, click one for its chart">
      <div className="mt-head"><h2>How the numbers are moving</h2><span>Click any tile to see its chart. Numbers to {Number(asOf.slice(8, 10))} {monthName(monthOf(asOf)).slice(0, 3)}, against the same days last month.</span></div>
      <div className="mt-groups">
        {GROUPS.map((g) => {
          const mine = tiles.filter((t) => g.keys.includes(t.key));
          if (mine.length === 0) return null;
          return (
            <div key={g.title} className="mt-group" role="group" aria-label={g.title} data-testid={`group-${g.title.toLowerCase()}`}>
              <h3>{g.title}</h3>
              <div className="mt-grid">
                {mine.map((t) => (
                  <button key={t.key} type="button" className={`mt-tile${sel === t.key ? ' on' : ''}`} aria-pressed={sel === t.key} onClick={() => setSel(sel === t.key ? null : t.key)} data-testid={`tile-${t.key}`} title={t.hint}>
                    <span className="mt-top"><span className="mt-label">{t.label}</span><Spark values={t.spark} tone={t.delta !== null && t.delta <= -1 ? BAD : THIS} /></span>
                    <span className="mt-val">{t.value}</span>
                    <span className="mt-row">{t.delta !== null ? <span className={`mt-delta ${t.delta >= 1 ? 'up' : t.delta <= -1 ? 'down' : ''}`}>{t.delta >= 1 ? '▲' : t.delta <= -1 ? '▼' : '●'} {sgn(t.delta)}</span> : <span />}</span>
                    <span className="mt-sub">{t.sub}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {tile && chart && (
        <div className="mt-panel" data-testid="tile-chart">
          <div className="mt-panel-head">
            <h3>{title}</h3>
            {canToggle && (
              <div className="mt-toggle" role="group" aria-label="Chart type">
                <button type="button" aria-pressed={cum} onClick={() => setCum(true)}>Running total</button>
                <button type="button" aria-pressed={!cum} onClick={() => setCum(false)}>Each day</button>
              </div>
            )}
            <button type="button" className="mt-close" onClick={() => setSel(null)} aria-label="Close the chart">Close</button>
          </div>
          {chart}
          <dl className="mt-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          {tile.key === 'commission' && running && <EarnedBreakdown earned={running.drivers?.earned} asOf={running.as_of ? `${Number(running.as_of.slice(8, 10))} ${monthName(monthOf(running.as_of)).slice(0, 3)}` : undefined} />}
        </div>
      )}
    </section>
  );
}

export default MetricTiles;
