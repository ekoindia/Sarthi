import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import './business-settings.css';

interface Biz { id: string; name: string; status: string }
interface Month { month: string; whatsapp: number; email: number; call: number; total: number; cost_inr: number | null }
interface Limit { monthly: number; used_this_month: number; pct: number | null; state: 'none' | 'ok' | 'near' | 'over' }
interface Usage { limit: Limit; business: { id: string; name: string }; rates: { whatsapp: number; email: number; call: number; set: boolean }; months: Month[]; totals: { whatsapp: number; email: number; call: number; total: number; cost_inr: number | null } }

const n = (x: number) => x.toLocaleString('en-IN');
const rupees = (x: number | null) => (x === null ? '—' : `₹${x.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
/** "2026-10" -> "Oct 2026" */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (key: string): string => `${MONTHS[Number(key.slice(5, 7)) - 1] ?? key.slice(5, 7)} ${key.slice(0, 4)}`;

export function UsagePage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [data, setData] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        if (active.length >= 1) setBusinessId(active[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!businessId) return;
    setData(null);
    setError(null);
    apiRequest<Usage>('/usage', { query: { businessId, months: 6 } })
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [businessId]);

  return (
    <div className="bs bs-wide" data-testid="usage-page">
      <h2>Usage</h2>
      <p className="bs-lead">What was sent each month: WhatsApp messages, emails and phone calls. Only messages that really went out are counted.</p>
      {businesses.length > 1 && (
        <label className="bs-pick">Business
          <select value={businessId} onChange={(e) => setBusinessId(e.target.value)} aria-label="Business">
            {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {error && <div className="bs-error" role="alert">{error}</div>}
      {!data && !error && <div className="bs-note" aria-busy="true">Loading…</div>}
      {data && data.limit.state !== 'none' && (
        <div className={`bs-limit ${data.limit.state}`} role="status">
          <div><b>{n(data.limit.used_this_month)}</b> of {n(data.limit.monthly)} sent this month ({data.limit.pct}%){data.limit.state === 'over' ? ' — the limit has been passed.' : data.limit.state === 'near' ? ' — close to the limit.' : '.'}</div>
          <div className="bs-limit-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, data.limit.pct ?? 0)}%` }} /></div>
        </div>
      )}
      {data && (
        <div className="bs-card">
          <table className="bs-table">
            <thead>
              <tr><th>Month</th><th>WhatsApp</th><th>Email</th><th>Calls</th><th>Total</th>{data.rates.set && <th>Cost</th>}</tr>
            </thead>
            <tbody>
              {[...data.months].reverse().map((m) => (
                <tr key={m.month}>
                  <td>{monthName(m.month)}</td><td>{n(m.whatsapp)}</td><td>{n(m.email)}</td><td>{n(m.call)}</td><td><b>{n(m.total)}</b></td>
                  {data.rates.set && <td>{rupees(m.cost_inr)}</td>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td>Last 6 months</td><td>{n(data.totals.whatsapp)}</td><td>{n(data.totals.email)}</td><td>{n(data.totals.call)}</td><td><b>{n(data.totals.total)}</b></td>{data.rates.set && <td><b>{rupees(data.totals.cost_inr)}</b></td>}</tr>
            </tfoot>
          </table>
          {!data.rates.set && <p className="bs-hint">To see what this costs, enter the price of one message and one call under Goal and names.</p>}
        </div>
      )}
    </div>
  );
}
