import React, { useEffect, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { apiRequest } from '../entities/api/http';
import { Badge, type Tone } from '../../ui/cards';
import '../../ui/cards.css';
import './connectors.css';

interface Connector {
  key: string; area: 'messages' | 'calls'; name: string; icon: string; channel: string; what: string; where: string;
  status: 'healthy' | 'warning' | 'problem' | 'idle'; status_text: string; why: string; runs_at: string | null;
  last_run_at: number | null; last_run: { status: string; claimed: number | null; sent: number | null; failed: number | null } | null;
  today: { sent: number; failed: number }; week: { runs: number; sent: number; failed: number };
  extra?: { waiting: number; last_result_at: number | null };
  link: string; link_label: string;
}
interface Biz { id: string; name: string; status: string }

const TONE: Record<Connector['status'], Tone> = { healthy: 'good', warning: 'warn', problem: 'bad', idle: 'mute' };
const n = (x: number | null | undefined) => (x ?? 0).toLocaleString('en-IN');

function ago(at: number | null, now: number): string {
  if (!at) return 'never';
  const mins = Math.floor((now - at) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.floor(hrs / 24)} day${Math.floor(hrs / 24) === 1 ? '' : 's'} ago`;
}

const COPY = {
  messages: { title: 'Message connectors', sub: 'The services that actually send your WhatsApp messages and emails, and whether each one is working.', unit: 'sent', ask: 'Ask the Workspace, for example: “WhatsApp sender kab chalta hai?” or “email sender ka last run dikhao”.' },
  calls: { title: 'Calling connectors', sub: 'The voice-AI service that places your Login Day calls, and whether it is working.', unit: 'calls handed over', ask: 'Ask the Workspace, for example: “Patna circle ke calls start karo”. It prepares the list and asks you to approve.' },
} as const;

/** What each outside service is doing, in plain words. Read only: to change anything, ask the Workspace. */
export function ConnectorsPage({ area }: { area: 'messages' | 'calls' }) {
  const inRouter = useInRouterContext();
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [data, setData] = useState<{ connectors: Connector[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        let saved = '';
        try { saved = localStorage.getItem('tara.today.business') ?? ''; } catch { /* first one it is */ }
        setBusinessId(active.find((b) => b.id === saved)?.id ?? active[0]?.id ?? '');
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!businessId) return undefined;
    let live = true;
    const load = () => apiRequest<{ connectors: Connector[] }>('/connectors', { query: { area, businessId } })
      .then((r) => { if (live) { setData(r); setNow(Date.now()); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    load();
    const t = setInterval(load, 60_000);
    return () => { live = false; clearInterval(t); };
  }, [area, businessId]);

  const copy = COPY[area];
  const go = (to: string, label: string) => (inRouter ? <Link to={to} className="cn2-link">{label} →</Link> : <a href={to} className="cn2-link">{label} →</a>);

  return (
    <div className="cd cd-light cn2" data-testid="connectors-page">
      <header className="cd-bar">
        <div>
          <h1>{copy.title}</h1>
          <div className="cd-bar-sub">{copy.sub}</div>
        </div>
        <div className="cd-bar-space" />
        {businesses.length > 1 && (
          <label className="cd-pick"><span>Business</span>
            <select className="cd-select" aria-label="Business" value={businessId} onChange={(e) => setBusinessId(e.target.value)}>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
      </header>

      {error && <div className="cd-error" role="alert">{error}</div>}
      {!data && !error && <div className="cd-skel" aria-busy="true"><i /><i /></div>}

      {data && (
        <div className="cn2-list">
          {data.connectors.map((c) => (
            <section key={c.key} className="cd-card cn2-card" aria-label={c.name} data-testid={`connector-${c.key}`}>
              <div className="cn2-top">
                <span className={`cn2-ico ${c.status}`} aria-hidden="true">{c.icon}</span>
                <div className="cn2-name">
                  <h2>{c.name}</h2>
                  <span>{c.where}</span>
                </div>
                <Badge tone={TONE[c.status]}>{c.status_text}</Badge>
              </div>
              <p className="cn2-what">{c.what}</p>
              <p className={`cn2-why ${c.status}`}>{c.why}</p>

              <dl className="cn2-facts">
                <div><dt>Last run</dt><dd>{ago(c.last_run_at, now)}</dd></div>
                <div><dt>{area === 'calls' ? 'Calls today' : 'Today'}</dt><dd>{n(c.today.sent)} <small>{copy.unit}</small>{c.today.failed > 0 && <em> · {n(c.today.failed)} failed</em>}</dd></div>
                <div><dt>{area === 'calls' ? 'Last 30 days' : 'Last 7 days'}</dt><dd>{n(c.week.sent)} <small>{copy.unit}</small>{c.week.failed > 0 && <em> · {n(c.week.failed)} failed</em>}</dd></div>
                <div><dt>Runs</dt><dd>{c.runs_at ?? '—'}</dd></div>
                {c.extra && <div><dt>Waiting to be called</dt><dd>{n(c.extra.waiting)}</dd></div>}
              </dl>

              <div className="cn2-foot">
                {go(c.link, c.link_label)}
              </div>
            </section>
          ))}
        </div>
      )}

      <div className="cd-card cn2-ask">
        <b>To change how a connector works, ask the Workspace.</b>
        <span>{copy.ask}</span>
        {go('/workspace', 'Open the Workspace')}
      </div>
    </div>
  );
}
