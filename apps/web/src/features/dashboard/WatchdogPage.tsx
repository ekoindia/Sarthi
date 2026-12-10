import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { Badge, Card, InfoPop, KpiCard } from '../../ui/cards';
import type { Tone } from '../../ui/cards';
import '../../ui/cards.css';
import './watchdog.css';

interface Finding {
  id: string;
  check_key: string;
  severity: 'info' | 'warn' | 'crit';
  title: string;
  detail: string | null;
  first_seen_at: number;
  last_seen_at: number;
}

interface WatchdogStatus {
  status: 'healthy' | 'warning' | 'critical';
  watchdog_alive: boolean;
  last_run: { finished_at: number | null; checks_run: number | null; source_db_state: string | null } | null;
  open_findings: Finding[];
  recently_resolved: Array<{ check_key: string; title: string; severity: string; first_seen_at: number; resolved_at: number }>;
}

function ago(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

/**
 * The Ops Watchdog agent's own page (apps/server/src/jobs/opsWatchdog): what it
 * is checking right now and what it has found. It re-checks the whole
 * pipeline every 5 minutes — source data freshness, sheet syncs, planning
 * order, TARA-vs-source accuracy, and whether the external send actually
 * ran and finished — so a problem is visible here the same hour it starts,
 * not days later.
 */
export function WatchdogPage() {
  const [data, setData] = useState<WatchdogStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      apiRequest<WatchdogStatus>('/agent/watchdog')
        .then((d) => !cancelled && (setData(d), setError(null)))
        .catch((e) => !cancelled && setError(e.message));
    load();
    const t = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);

  if (error) return <div className="cd cd-light"><div className="cd-error" role="alert">Could not load the watchdog: {error}</div></div>;
  if (!data) return <div className="cd cd-light"><div className="cd-skel" aria-busy="true"><i /><i /></div></div>;

  const tone: Tone = data.status === 'critical' ? 'bad' : data.status === 'warning' ? 'warn' : 'good';
  const statusText = data.status === 'healthy' ? 'All checks passing' : data.status === 'critical' ? 'Critical problems need attention' : 'Warnings';
  const sevTone: Record<Finding['severity'], Tone> = { crit: 'bad', warn: 'warn', info: 'info' };
  const critCount = data.open_findings.filter((f) => f.severity === 'crit').length;
  const lastCheck = data.last_run?.finished_at ? ago(data.last_run.finished_at) : 'just now';

  return (
    <div className="cd cd-light" data-testid="watchdog-page">
      <header className="cd-bar">
        <div>
          <h1>Ops Watchdog</h1>
          <div className="cd-bar-sub">
            Checks the whole pipeline every 5 minutes.{' '}
            {data.watchdog_alive
              ? `Last check ${lastCheck} (${data.last_run?.checks_run ?? '?'} checks, source database ${data.last_run?.source_db_state ?? '?'}).`
              : 'WARNING: the watchdog itself has not run in the last 15 minutes.'}
          </div>
        </div>
        <div className="cd-bar-space" />
        <InfoPop label="What does it check?" title="What the watchdog checks">
          <p>Whether the source data is fresh, the sheet syncs ran, plans were made in the right order, TARA matches the source numbers, and the outside message send actually ran and finished.</p>
          <p>A problem shows up here within the hour it starts, not days later.</p>
        </InfoPop>
      </header>

      <div className="cd-grid4">
        <KpiCard icon={data.status === 'healthy' ? '✅' : data.status === 'critical' ? '🚨' : '⚠️'} label="Overall status" value={<span data-testid="watchdog-status">{statusText}</span>} badge={data.status === 'healthy' ? 'Healthy' : data.status === 'critical' ? 'Critical' : 'Warning'} badgeTone={tone} tone={tone} />
        <KpiCard icon="🔎" label="Open problems" value={data.open_findings.length} badge={critCount > 0 ? `${critCount} critical` : 'None critical'} badgeTone={critCount > 0 ? 'bad' : 'good'} sub="found and not yet fixed" />
        <KpiCard icon="🕐" label="Last check" value={lastCheck} badge={data.watchdog_alive ? 'Running' : 'Stopped'} badgeTone={data.watchdog_alive ? 'good' : 'bad'} sub={`${data.last_run?.checks_run ?? '?'} checks done`} />
        <KpiCard icon="🛠️" label="Fixed recently" value={data.recently_resolved.length} badge="Resolved" badgeTone="info" sub="problems that went away" />
      </div>

      <Card title="Open problems" className="wd-card">
        {data.open_findings.length === 0 && <div className="cd-text">Nothing to fix right now.</div>}
        <ul className="wd-list">
          {data.open_findings.map((f) => (
            <li key={f.id} className={`wd-item ${sevTone[f.severity]}`} data-testid="watchdog-finding">
              <div className="wd-item-top">
                <Badge tone={sevTone[f.severity]}>{f.severity}</Badge>
                <b>{f.title}</b>
                <span className="wd-since">open since {ago(f.first_seen_at)}</span>
              </div>
              {f.detail && <div className="cd-text wd-detail">{f.detail}</div>}
            </li>
          ))}
        </ul>
      </Card>

      {data.recently_resolved.length > 0 && (
        <Card title="Recently resolved" className="wd-card">
          <ul className="wd-list">
            {data.recently_resolved.map((r, i) => (
              <li key={`${r.check_key}-${i}`} className="wd-item good">
                <div className="wd-item-top">
                  <span className="wd-tick" aria-hidden="true">✓</span>
                  <span>{r.title} — resolved {ago(r.resolved_at)}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

export default WatchdogPage;
