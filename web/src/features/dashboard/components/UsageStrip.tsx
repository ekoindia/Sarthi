import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import { KpiCard } from '../../../ui/cards';
import '../../../ui/cards.css';
import { monthName } from '../../settings/components/UsagePage';

interface Month { month: string; whatsapp: number; email: number; call: number; total: number; cost_inr: number | null }
interface Limit { monthly: number; used_this_month: number; pct: number | null; state: 'none' | 'ok' | 'near' | 'over' }
interface Usage { limit: Limit; business: { id: string; name: string }; rates: { set: boolean }; months: Month[]; totals: { whatsapp: number; email: number; call: number; total: number; cost_inr: number | null } }

const n = (x: number) => x.toLocaleString('en-IN');
const rupees = (x: number | null) => (x === null ? '—' : `₹${x.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);

/**
 * This month's usage and cost of ONE business, as four cards on the Dashboard. Any card opens the full month-by-month table.
 * With no business chosen there is nothing honest to total, so it stays out of the way.
 */
export function UsageStrip({ businessId }: { businessId?: string }) {
  const [id, setId] = useState(businessId ?? '');
  const [data, setData] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (businessId) { setId(businessId); return; }
    let saved = '';
    try { saved = localStorage.getItem('tara.today.business') ?? ''; } catch { /* nothing remembered */ }
    setId(saved);
  }, [businessId]);

  useEffect(() => {
    if (!id) { setData(null); return; }
    setError(null);
    apiRequest<Usage>('/usage', { query: { businessId: id, months: 6 } }).then(setData).catch((e: Error) => setError(e.message));
  }, [id]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!id) return null;
  if (error) return <div className="cd cd-light cd-usage"><div className="cd-error" role="alert">Usage could not be loaded: {error}</div></div>;
  if (!data || !Array.isArray(data.months) || !data.limit || !data.totals || !data.rates) return null; // an answer without the numbers shows nothing rather than breaking the page

  const thisMonth = data.months[data.months.length - 1];
  const lim = data.limit;
  const limitTone: 'good' | 'warn' | 'bad' = lim.state === 'over' ? 'bad' : lim.state === 'near' ? 'warn' : 'good';
  const show = () => setOpen(true);

  const cards = [
    { icon: '💬', label: 'WhatsApp this month', value: n(thisMonth?.whatsapp ?? 0), badge: 'WhatsApp', tone: 'good' as const, sub: 'Click for the last 6 months' },
    { icon: '✉️', label: 'Emails this month', value: n(thisMonth?.email ?? 0), badge: 'Email', tone: 'info' as const, sub: 'Click for the last 6 months' },
    { icon: '📞', label: 'Calls this month', value: n(thisMonth?.call ?? 0), badge: 'Calls', tone: 'warn' as const, sub: 'Click for the last 6 months' },
    {
      icon: '₹',
      label: data.rates.set ? 'Cost this month' : 'Cost (prices not set yet)',
      value: data.rates.set ? rupees(thisMonth?.cost_inr ?? null) : '—',
      badge: lim.state === 'none' ? 'Usage' : `${lim.pct}% of limit`,
      tone: lim.state === 'none' ? ('info' as const) : limitTone,
      sub: lim.state === 'none' ? 'Click for the last 6 months' : `${n(lim.used_this_month)} of ${n(lim.monthly)} messages used`,
    },
  ];

  return (
    <div className="cd cd-light cd-usage" data-testid="usage-strip">
      <div className="cd-grid4" style={{ marginTop: 0 }}>
        {cards.map((c) => (
          <button key={c.label} type="button" className="cd-usage-card" onClick={show} aria-label={`${c.label}: ${c.value}. Open the month-by-month table.`}>
            <KpiCard icon={c.icon} label={c.label} value={c.value} badge={c.badge} badgeTone={c.tone} sub={c.sub} />
          </button>
        ))}
      </div>

      {open && (
        <div className="find-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }} data-testid="usage-detail">
          <div className="find-box cd-usage-box" role="dialog" aria-modal="true" aria-label="Usage and cost, last 6 months">
            <div className="cd-usage-head">
              <b>Usage and cost · {data.business.name}</b>
              <button type="button" className="cd-round" onClick={() => setOpen(false)} aria-label="Close">×</button>
            </div>
            <table className="cd-usage-table">
              <thead><tr><th>Month</th><th>WhatsApp</th><th>Email</th><th>Calls</th><th>Total</th>{data.rates.set && <th>Cost</th>}</tr></thead>
              <tbody>
                {[...data.months].reverse().map((m) => (
                  <tr key={m.month}><td>{monthName(m.month)}</td><td>{n(m.whatsapp)}</td><td>{n(m.email)}</td><td>{n(m.call)}</td><td><b>{n(m.total)}</b></td>{data.rates.set && <td>{rupees(m.cost_inr)}</td>}</tr>
                ))}
              </tbody>
              <tfoot><tr><td>Last 6 months</td><td>{n(data.totals.whatsapp)}</td><td>{n(data.totals.email)}</td><td>{n(data.totals.call)}</td><td><b>{n(data.totals.total)}</b></td>{data.rates.set && <td><b>{rupees(data.totals.cost_inr)}</b></td>}</tr></tfoot>
            </table>
            {!data.rates.set && <p className="cd-usage-hint">To see what this costs, ask the Workspace to set the price of one message and one call.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
