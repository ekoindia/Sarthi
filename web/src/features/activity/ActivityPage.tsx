import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import './activity.css';

interface Biz { id: string; name: string; status: string }
interface Row { id: string; who: string; role: string; action: string; summary: string; at: number }

const ROLE_LABEL: Record<string, string> = { operator: 'Operator', business_admin: 'Business admin', workspace_guest: 'Guest', system: 'TARA' };

/** "Today 14:05", "Yesterday 09:30", "17 Oct, 11:20" — in India time, in words people use. */
export function whenText(ms: number, now = Date.now()): string {
  const ist = (t: number) => new Date(t + 5.5 * 3600e3);
  const d = ist(ms);
  const day = (x: Date) => x.toISOString().slice(0, 10);
  const hhmm = d.toISOString().slice(11, 16);
  if (day(d) === day(ist(now))) return `Today ${hhmm}`;
  if (day(d) === day(ist(now - 86400e3))) return `Yesterday ${hhmm}`;
  return `${d.getUTCDate()} ${d.toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' })}, ${hhmm}`;
}

export function ActivityPage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        if (active.length >= 1) setBusinessId(active[0].id);
        else setRows([]);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!businessId) return;
    setRows(null);
    apiRequest<{ data: Row[] }>('/activity', { query: { businessId, limit: 100 } })
      .then((r) => setRows(r.data))
      .catch((e: Error) => setError(e.message));
  }, [businessId]);

  return (
    <div className="ac" data-testid="activity-page">
      <h2>Activity</h2>
      <p className="ac-lead">A record of what people decided and started: approvals, calls, invitations and changes to the do-not-contact list. It cannot be edited or deleted.</p>
      {businesses.length > 1 && (
        <label className="ac-pick">Business
          <select value={businessId} onChange={(e) => setBusinessId(e.target.value)} aria-label="Business">
            {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {error && <div className="ac-error" role="alert">{error}</div>}
      {rows === null && !error && <div className="ac-empty" aria-busy="true">Loading…</div>}
      {rows && rows.length === 0 && <div className="ac-empty">Nothing recorded yet. Approvals, calls and invitations will appear here.</div>}
      {rows && rows.length > 0 && (
        <ol className="ac-list">
          {rows.map((r) => (
            <li key={r.id} className={`ac-row ${r.action.split('.')[0]}`}>
              <div className="ac-what">{r.summary}</div>
              <div className="ac-meta">{r.who} · {ROLE_LABEL[r.role] ?? r.role} · {whenText(r.at)}</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
