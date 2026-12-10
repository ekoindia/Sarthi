import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { whenText } from '../activity/ActivityPage';
import './agents.css';

interface Worst { district: string; csps: number; rain_mm: number | null; tmax: number | null; tmin: number | null; flags: string[] }
interface StateRow {
  state: string; csps: number;
  today: { flagged: Record<string, number>; any: number; max_rain_mm: number | null; max_tmax: number | null; min_tmin: number | null; worst: Worst[] };
  next: Array<{ date: string; any: number; rain: number }>;
}
interface Alert { kind: 'sbi_strike' | 'sbi_outage' | 'other'; area: string; status: 'confirmed' | 'announced' | 'rumour'; starts_on: string; ends_on: string | null; summary: string; source_url: string; found_on: string }
export interface Watch {
  available: boolean; reason?: string; today: string; csps: number; weather_ready: boolean;
  last_run: { status: string; started_at: number; finished_at: number | null; error: string | null } | null;
  totals: { csps_with_weather_flag: number; csps_with_significant_rain: number };
  states: StateRow[]; alerts: Alert[];
}

const FLAG: Record<string, string> = { heavy_rain: 'Heavy rain', rain: 'Significant rain', severe_heat: 'Severe heat', heat: 'Heat', cold: 'Cold wave', wind: 'Strong wind', storm: 'Thunderstorm', fog: 'Fog' };
const SEVERE = new Set(['heavy_rain', 'severe_heat', 'storm']);
const KIND: Record<Alert['kind'], string> = { sbi_strike: 'SBI strike', sbi_outage: 'SBI outage', other: 'SBI disruption' };
const STATUS: Record<Alert['status'], string> = { confirmed: 'Confirmed', announced: 'Announced', rumour: 'Unconfirmed' };
const f = (n: number) => n.toLocaleString('en-IN');
const dayShort = (d: string) => `${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;
const num = (v: number | null, unit: string) => (v === null ? '—' : `${Math.round(v * 10) / 10}${unit}`);

/**
 * Where the CSPs are: SBI strike or outage news (each with its source link) and the weather by state. Read-only; the daily Area watch fills it at 8:30 am.
 * A state opens to show its worst districts.
 */
export function AreaWatch({ businessId }: { businessId: string }) {
  const [w, setW] = useState<Watch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!businessId) return;
    let live = true;
    apiRequest<Watch>('/area-watch', { query: { businessId } }).then((r) => { if (live) { setW(r); setError(null); } }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [businessId]);

  if (error) return <section className="ag-aw" aria-label="Area watch"><h3 className="ag-section-h">Where our CSPs are</h3><div className="ag-why-note" role="alert">{error}</div></section>;
  if (!w) return null;
  if (!w.available) return <section className="ag-aw" aria-label="Area watch"><h3 className="ag-section-h">Where our CSPs are</h3><p className="ag-help">{w.reason}</p></section>;

  const sbiSoon = w.alerts.filter((a) => a.starts_on <= w.today || a.status !== 'rumour');
  return (
    <section className="ag-aw" aria-label="Area watch" data-testid="area-watch">
      <h3 className="ag-section-h">Where our CSPs are: SBI news and weather</h3>
      <p className="ag-help">Checked every day at 8:30 am{w.last_run ? ` (last ${whenText(w.last_run.finished_at ?? w.last_run.started_at)}${w.last_run.status === 'completed' ? '' : `, ${w.last_run.status}`})` : ''}. The SBI news is found by the Claude CLI searching the web and is shown only with a link to its source. For now only SBI is watched.</p>
      {w.last_run?.error && <div className="ag-why-note" role="status">{w.last_run.error}</div>}

      <div className="ag-aw-news" data-testid="aw-news">
        <h4>SBI strikes and outages</h4>
        {sbiSoon.length === 0 ? <p className="ag-aw-none">None found for the next two weeks.</p> : (
          <ul>
            {sbiSoon.map((a) => (
              <li key={`${a.kind}-${a.area}-${a.starts_on}-${a.source_url}`} className={a.status === 'confirmed' ? 'bad' : 'warn'}>
                <div className="ag-aw-top"><b>{KIND[a.kind]}</b><span className={`ag-chip ${a.status === 'confirmed' ? 'attention' : 'quiet'}`}>{STATUS[a.status]}</span><span className="ag-aw-when">{dayShort(a.starts_on)}{a.ends_on && a.ends_on !== a.starts_on ? ` to ${dayShort(a.ends_on)}` : ''} · {a.area}</span></div>
                <div>{a.summary}</div>
                <a href={a.source_url} target="_blank" rel="noopener noreferrer" className="ag-aw-src">Source: {a.source_url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)} ↗</a>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="ag-aw-wx" data-testid="aw-weather">
        <h4>Weather today by state</h4>
        {!w.weather_ready ? <p className="ag-aw-none">Weather has not been read yet today.</p> : (
          <>
            <p className="ag-aw-sum"><b>{f(w.totals.csps_with_weather_flag)}</b> of {f(w.csps)} CSPs are in a district with a weather flag today, <b>{f(w.totals.csps_with_significant_rain)}</b> of them with significant rain (30 mm or more).</p>
            <div className="ag-scroll">
              <table className="ag-aw-table">
                <thead><tr><th>State</th><th>CSPs</th><th>Today</th><th>Rain / hottest / coldest</th><th>Next 3 days (CSPs flagged)</th></tr></thead>
                <tbody>
                  {w.states.map((s) => (
                    <React.Fragment key={s.state}>
                      <tr className={open === s.state ? 'open' : undefined}>
                        <td><button type="button" className="ag-link" aria-expanded={open === s.state} onClick={() => setOpen(open === s.state ? null : s.state)} data-testid={`aw-state-${s.state}`}>{open === s.state ? '▾' : '▸'} {s.state}</button></td>
                        <td>{f(s.csps)}</td>
                        <td>{Object.keys(s.today.flagged).length === 0 ? <span className="ag-aw-ok">Clear</span> : Object.entries(s.today.flagged).map(([k, n]) => <span key={k} className={`ag-aw-chip${SEVERE.has(k) ? ' severe' : ''}`}>{FLAG[k] ?? k} · {f(n)}</span>)}</td>
                        <td>{num(s.today.max_rain_mm, ' mm')} / {num(s.today.max_tmax, '°')} / {num(s.today.min_tmin, '°')}</td>
                        <td>{s.next.map((n) => <span key={n.date} className="ag-aw-next" title={`${dayShort(n.date)}: ${f(n.any)} CSPs with a flag, ${f(n.rain)} with significant rain`}>{dayShort(n.date)}: {f(n.any)}</span>)}</td>
                      </tr>
                      {open === s.state && (
                        <tr className="ag-aw-detail"><td colSpan={5}>
                          {s.today.worst.length === 0 ? 'No district in this state has a weather flag today.' : (
                            <ul>{s.today.worst.map((d) => <li key={d.district}><b>{d.district}</b> · {f(d.csps)} CSPs · {d.flags.join(', ')} · rain {num(d.rain_mm, ' mm')}, high {num(d.tmax, '°')}, low {num(d.tmin, '°')}</li>)}</ul>
                          )}
                        </td></tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
