import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../entities/api/http';

interface Biz { id: string; name: string; status: string }
interface Leader { id: string; email: string; status: string; first_sign_in_pending: boolean; created_at: number }

/**
 * Operator's way to make "Leader (view only)" logins for a business. Only view-only accounts can be made here.
 * The operator types a first password and passes it on; the leader must choose their own at the first sign-in.
 */
export function LeadersPage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [rows, setRows] = useState<Leader[]>([]);
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        const sbi = active.find((b) => /sbi kiosk/i.test(b.name)) ?? active[0];
        if (sbi) setBusinessId(sbi.id);
      })
      .catch((e: Error) => setMsg(e.message));
  }, []);

  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<{ data: Leader[] }>('/leaders', { query: { businessId } }).then((r) => setRows(r.data ?? [])).catch((e: Error) => setMsg(e.message));
  }, [businessId]);
  useEffect(load, [load]);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    apiRequest('/leaders', { method: 'POST', query: { businessId }, body: { email, password: pw } })
      .then(() => { setMsg(`Login made for ${email}. Give them this email and the first password; TARA will make them choose their own at the first sign-in.`); setEmail(''); setPw(''); load(); })
      .catch((err: Error) => setMsg(err.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className="eko-settings">
      <h2>Leader logins (view only)</h2>
      <p>A leader sees the numbers and can write instructions to agents. They cannot change, send or export anything.</p>
      <label>
        Business{' '}
        <select value={businessId} onChange={(e) => setBusinessId(e.target.value)}>
          {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      <form onSubmit={add} style={{ margin: '12px 0', display: 'grid', gap: 8, maxWidth: 420 }}>
        <input aria-label="Leader email" type="email" required placeholder="name@eko.co.in" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input aria-label="First password" type="password" required minLength={10} placeholder="First password (10+ characters, not their name)" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        <button type="submit" disabled={busy || !businessId}>Add leader</button>
      </form>
      {msg && <p role="status">{msg}</p>}
      <table>
        <thead><tr><th>Email</th><th>Status</th><th>First sign-in</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={3}>No leader logins yet.</td></tr>}
          {rows.map((r) => <tr key={r.id}><td>{r.email}</td><td>{r.status}</td><td>{r.first_sign_in_pending ? 'Not yet (will set own password)' : 'Done'}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}
