import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../entities/api/http';
import { Badge } from '../../ui/cards';
import '../../ui/cards.css';
import './schedule.css';

type Kind = 'sync' | 'whatsapp' | 'email' | 'call' | 'plan' | 'check' | 'backup';
interface Item {
  key: string; kind: Kind; what: string; where: string; business?: string; when_text: string; enabled: boolean; link: string; editable?: boolean;
  schedule: { type: 'daily' | 'every' | 'manual' }; times: string[]; last_run_at: number | null; next_run_at: number | null;
  /** set on a row that stands for several (the Google Sheet syncs that run at the same time) */
  children?: Item[];
}
interface Upcoming { key: string; what: string; kind: Kind; at: number; count?: number }
interface Schedule { timezone: string; now: number; source: { rack: string }; upcoming: Upcoming[]; items: Item[] }

const KIND_ICON: Record<Kind, string> = { sync: '🔄', whatsapp: '💬', email: '✉️', call: '📞', plan: '🧠', check: '🛡️', backup: '💾' };
const KIND_LABEL: Record<Kind, string> = { sync: 'Syncs', whatsapp: 'WhatsApp', email: 'Email', call: 'Calls', plan: 'Planning', check: 'Checks', backup: 'Backups' };
const FILTERS: Array<'all' | Kind> = ['all', 'sync', 'whatsapp', 'email', 'call', 'plan', 'backup', 'check'];

/** "in 20 min", "in 3 hr", "tomorrow 2:00 am"-style words for a moment relative to now. */
export function inWords(at: number | null, now: number): string {
  if (!at) return '—';
  const mins = Math.max(0, Math.round((at - now) / 60000));
  if (mins < 1) return 'in under a minute';
  if (mins < 60) return `in ${mins} min`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `in ${hrs} hr` : `in ${Math.round(hrs / 24)} days`;
}

/** "10 min ago", "3 hr ago", "yesterday", or "not yet". */
export function agoWords(at: number | null, now: number): string {
  if (!at) return 'not yet';
  const mins = Math.floor((now - at) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

const istTime = (ms: number): string => new Date(ms + 5.5 * 3600e3).toISOString().slice(11, 16);
const to12 = (hhmm: string): string => { const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };

/** Many Google Sheet syncs run at the same minute. Show them as ONE row that opens to list each sheet. */
export function groupSyncs(items: Item[]): Item[] {
  const isSheet = (i: Item) => i.key.startsWith('sync:') && i.enabled && i.schedule.type === 'daily';
  const buckets = new Map<string, Item[]>();
  for (const i of items) if (isSheet(i)) buckets.set(i.times.join(','), [...(buckets.get(i.times.join(',')) ?? []), i]);
  const out: Item[] = [];
  const done = new Set<string>();
  for (const i of items) {
    if (!isSheet(i)) { out.push(i); continue; }
    const k = i.times.join(',');
    const group = buckets.get(k)!;
    if (group.length < 2) { out.push(i); continue; }
    if (done.has(k)) continue;
    done.add(k);
    const lasts = group.map((g) => g.last_run_at).filter((x): x is number => x !== null);
    out.push({ ...i, key: `syncgroup:${k}`, what: `Sync ${group.length} Google Sheets into TARA`, business: undefined, last_run_at: lasts.length ? Math.max(...lasts) : null, link: '/sheet-syncs', children: group });
  }
  return out;
}

/** The same grouping for the "Next up" cards: three identical 10:10 cards become one. */
export function groupUpcoming(list: Upcoming[]): Upcoming[] {
  const out: Upcoming[] = [];
  for (const u of list) {
    const same = u.key.startsWith('sync:') ? out.find((o) => o.key.startsWith('sync') && o.at === u.at) : undefined;
    if (same) { same.count = (same.count ?? 1) + 1; same.what = `Sync ${same.count} Google Sheets into TARA`; same.key = 'syncgroup'; } else out.push({ ...u });
  }
  return out;
}

export function SchedulePage() {
  const [data, setData] = useState<Schedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | Kind>('all');
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let live = true;
    const load = () => apiRequest<Schedule>('/schedule').then((r) => live && setData(r)).catch((e: Error) => live && setError(e.message));
    load();
    const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, []);

  const shown = data ? data.items.filter((i) => filter === 'all' || i.kind === filter) : [];
  const daily = groupSyncs(shown.filter((i) => i.schedule.type === 'daily' && i.enabled));
  const upcoming = useMemo(() => (data ? groupUpcoming(data.upcoming) : []), [data]);
  const repeating = shown.filter((i) => i.schedule.type === 'every' && i.enabled);
  const off = shown.filter((i) => !i.enabled || i.schedule.type === 'manual');

  const row = (i: Item) => {
    const kids = i.children;
    const expanded = Boolean(kids && open[i.key]);
    return (
      <React.Fragment key={i.key}>
        <tr className={i.enabled ? '' : 'sc-off'}>
          <td className="sc-when"><b className="sc-time">{i.when_text}</b></td>
          <td>
            <span className={`sc-ico ${i.kind}`} aria-hidden="true">{KIND_ICON[i.kind]}</span>
            <span className="sc-what">{i.what}</span>
            {i.business && <small className="sc-biz"> · {i.business}</small>}
            {kids && (
              <button type="button" className="sc-expand" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [i.key]: !o[i.key] }))}>
                {expanded ? 'Hide the list' : 'Show which sheets'}
              </button>
            )}
          </td>
          <td className="sc-where"><Badge tone={i.where === 'Rack server' ? 'warn' : 'info'}>{i.where}</Badge></td>
          <td className="sc-nowrap">{agoWords(i.last_run_at, data!.now)}</td>
          <td className="sc-nowrap">{i.enabled ? inWords(i.next_run_at, data!.now) : <span className="sc-chip">Off</span>}</td>
          <td><Link to={i.link} className="sc-link" aria-label={`Open: ${i.what}`}>Open →</Link></td>
        </tr>
        {expanded && kids!.map((k) => (
          <tr key={k.key} className="sc-child">
            <td />
            <td colSpan={5}><span className={`sc-dot ${k.kind}`} aria-hidden="true" />{k.what.replace(/^Sync "(.*)" from the Google Sheet$/, '$1')}{k.business && <small className="sc-biz"> · {k.business}</small>}</td>
          </tr>
        ))}
      </React.Fragment>
    );
  };

  const table = (title: string, help: string, rows: Item[]) => rows.length > 0 && (
    <section aria-label={title} className="sc-sec">
      <h3>{title}</h3>
      <p className="sc-help">{help}</p>
      <div className="cd-card sc-scroll">
        <table className="sc-table">
          <thead><tr><th>When</th><th>What happens</th><th>Where</th><th>Last ran</th><th>Next</th><th /></tr></thead>
          <tbody>{rows.map(row)}</tbody>
        </table>
      </div>
    </section>
  );

  return (
    <div className="cd cd-light sc" data-testid="schedule-page">
      <header className="cd-bar">
        <div>
          <h1>Schedule</h1>
          <div className="cd-bar-sub">Everything TARA does on its own, and when. All times are India time.</div>
        </div>
        <div className="cd-bar-space" />
        {data && <Badge tone="info">{`${data.items.filter((i) => i.enabled).length} things on the clock`}</Badge>}
      </header>

      {error && <div className="sc-error" role="alert">{error}</div>}
      {!data && !error && <div className="sc-note" aria-busy="true">Loading…</div>}

      {data && (
        <>
          <section aria-label="Next up" className="sc-sec">
            <h3>Next up</h3>
            <div className="sc-next">
              {upcoming.map((u) => (
                <div key={u.key} className="cd-card sc-next-card">
                  <div className="sc-next-top"><span className={`sc-ico ${u.kind}`} aria-hidden="true">{KIND_ICON[u.kind]}</span><Badge tone="info">{inWords(u.at, data.now)}</Badge></div>
                  <div className="sc-next-time">{to12(istTime(u.at))}</div>
                  <div className="sc-next-what">{u.what}</div>
                </div>
              ))}
            </div>
          </section>

          <div className="sc-filters" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f} type="button" className={`sc-filter ${filter === f ? 'on' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {f === 'all' ? 'Everything' : KIND_LABEL[f]}
              </button>
            ))}
          </div>

          {table('At set times each day', 'These run once or a few times a day, in this order.', [...daily].sort((a, b) => (a.times[0] ?? '').localeCompare(b.times[0] ?? '')))}
          {table('Repeating through the day', 'These keep checking and act as soon as there is something to do.', repeating)}
          {off.length > 0 && (
            <section aria-label="Not on a clock yet" className="sc-sec">
              <h3>Not on a clock yet ({off.length})</h3>
              <div className="cd-card sc-ask">
                <div>
                  <b>Nobody needs to press Run.</b>
                  <span>Tell the Workspace when a rule should run, for example <i>“CSP self-nudge rule roz 11 baje chalao”</i>. The agent asks you to approve, and then it runs on its own and appears in the list above.</span>
                </div>
                <Link to="/workspace" className="sc-link">Open the Workspace →</Link>
              </div>
              <details className="sc-fold">
                <summary>Show the {off.length} rule{off.length === 1 ? '' : 's'} that are not on a clock</summary>
                <div className="cd-card sc-scroll">
                  <table className="sc-table">
                    <thead><tr><th>When</th><th>What happens</th><th>Where</th><th>Last ran</th><th>Next</th><th /></tr></thead>
                    <tbody>{off.map(row)}</tbody>
                  </table>
                </div>
              </details>
            </section>
          )}
          {shown.length === 0 && <div className="sc-note">Nothing in this group.</div>}

          <p className="sc-foot">
            Syncs are timed under Partners → Sheet Sync. The daily partner check, performance review and your own rules can be timed or paused under Agents → More → Automation rules.
            {data.source.rack === 'built-in' && ' The rack schedule shown is the standard one; it will switch to the rack\'s own after its next backup run.'}
          </p>
        </>
      )}
    </div>
  );
}
