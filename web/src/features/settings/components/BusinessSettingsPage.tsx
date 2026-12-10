import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import './business-settings.css';

interface Biz { id: string; name: string; status: string }
interface Settings { monthly_goal_inr: number; partner_label: string; cost_whatsapp_inr: number; cost_email_inr: number; cost_call_inr: number; monthly_message_limit: number }
interface Field { key: string; label: string; default: number | string }

/** "1,00,00,000" for the Indian reader; empty for anything that is not a number yet. */
export const inrFormat = (n: number): string => (Number.isFinite(n) ? n.toLocaleString('en-IN') : '');
/** "₹1.00 crore", "₹85.0 lakh" — shown next to the figure so a stray zero is obvious. */
export const inrWords = (n: number): string => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} crore` : `₹${(n / 1e5).toFixed(1)} lakh`);

export function BusinessSettingsPage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [saved, setSaved] = useState<Settings | null>(null);
  const [goal, setGoal] = useState('');
  const [label, setLabel] = useState('');
  const [costs, setCosts] = useState({ wa: '', email: '', call: '' });
  const [limit, setLimit] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        if (active.length >= 1) setBusinessId(active[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<{ settings: Settings; fields: Field[] }>('/business-settings', { query: { businessId } })
      .then((r) => { setSaved(r.settings); setGoal(inrFormat(r.settings.monthly_goal_inr)); setLabel(r.settings.partner_label); setCosts({ wa: String(r.settings.cost_whatsapp_inr || ''), email: String(r.settings.cost_email_inr || ''), call: String(r.settings.cost_call_inr || '') }); setLimit(r.settings.monthly_message_limit ? inrFormat(r.settings.monthly_message_limit) : ''); })
      .catch((e: Error) => setError(e.message));
  }, [businessId]);
  useEffect(load, [load]);

  const num = (s: string) => (s.trim() === '' ? 0 : Number(s));
  const dirty = saved !== null && (goal.replace(/[^\d]/g, '') !== String(saved.monthly_goal_inr) || label.trim() !== saved.partner_label
    || num(costs.wa) !== saved.cost_whatsapp_inr || num(costs.email) !== saved.cost_email_inr || num(costs.call) !== saved.cost_call_inr
    || num(limit.replace(/[^\d]/g, '')) !== saved.monthly_message_limit);
  const goalNumber = Number(goal.replace(/[^\d]/g, ''));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await apiRequest<{ settings: Settings }>('/business-settings', { method: 'PUT', body: { businessId, settings: { monthly_goal_inr: goalNumber, partner_label: label.trim(), cost_whatsapp_inr: num(costs.wa), cost_email_inr: num(costs.email), cost_call_inr: num(costs.call), monthly_message_limit: num(limit.replace(/[^\d]/g, '')) } } });
      setSaved(r.settings);
      setGoal(inrFormat(r.settings.monthly_goal_inr));
      setNote('Saved. The goal and the name now apply across Today, the forecast and the RM plan.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bs" data-testid="business-settings">
      <h2>Goal and names</h2>
      <p className="bs-lead">Set the numbers and words that belong to this business. Everything that measures progress uses them.</p>

      {businesses.length > 1 && (
        <label className="bs-pick">Business
          <select value={businessId} onChange={(e) => { setBusinessId(e.target.value); setNote(null); }} aria-label="Business">
            {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {error && <div className="bs-error" role="alert">{error}</div>}
      {note && <div className="bs-note" role="status">{note}</div>}

      <form className="bs-card" onSubmit={save}>
        <label>Monthly commission goal (₹)
          <input inputMode="numeric" value={goal} onChange={(e) => setGoal(e.target.value)} aria-describedby="bs-goal-help" required />
          <small id="bs-goal-help">{goalNumber > 0 ? `That is ${inrWords(goalNumber)} a month.` : 'Type the amount in rupees.'}</small>
        </label>
        <label>What you call one of your partners
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={20} required />
          <small>For example CSP, agent or merchant. Used in the sentences TARA writes on the Today screen.</small>
        </label>
        <label>Most messages and calls to send in a month (optional)
          <input inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="No limit" />
          <small>TARA warns you on the Today screen when you get close. Sending is not stopped automatically.</small>
        </label>
        <fieldset className="bs-costs">
          <legend>What one message or call costs you (optional)</legend>
          <label>WhatsApp (₹)<input inputMode="decimal" value={costs.wa} onChange={(e) => setCosts({ ...costs, wa: e.target.value })} placeholder="0" /></label>
          <label>Email (₹)<input inputMode="decimal" value={costs.email} onChange={(e) => setCosts({ ...costs, email: e.target.value })} placeholder="0" /></label>
          <label>Phone call (₹)<input inputMode="decimal" value={costs.call} onChange={(e) => setCosts({ ...costs, call: e.target.value })} placeholder="0" /></label>
          <small>Used only to show a cost on the Usage tab. Leave empty if you do not want one.</small>
        </fieldset>
        <div className="bs-actions"><button type="submit" className="bs-btn primary" disabled={busy || !dirty || !businessId}>Save</button></div>
      </form>
    </div>
  );
}
