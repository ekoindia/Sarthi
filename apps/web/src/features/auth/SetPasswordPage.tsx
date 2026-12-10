import React, { useState } from 'react';
import { changePassword, logout } from '../../app/auth';

// First sign-in of a login an admin made: the person chooses their own password before TARA opens.
export function SetPasswordPage({ email }: { email: string }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== again) { setMsg('The two new passwords are not the same.'); return; }
    setBusy(true);
    const r = await changePassword(cur, next);
    setBusy(false);
    if (!r.ok) setMsg(r.message);
  };
  const box: React.CSSProperties = { display: 'block', width: '100%', boxSizing: 'border-box', padding: 8, margin: '4px 0 12px' };
  return (
    <div style={{ maxWidth: 420, margin: '60px auto', padding: 16, fontFamily: 'inherit' }} data-testid="set-password">
      <h2>Choose your own password</h2>
      <p>Welcome{email ? `, ${email}` : ''}. Your login was made by an admin. Before TARA opens, choose a password only you know: at least 10 characters, and not your name or email.</p>
      <form onSubmit={submit}>
        <label>Password you were given<input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} style={box} /></label>
        <label>New password<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} style={box} /></label>
        <label>New password again<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} style={box} /></label>
        <button type="submit" disabled={busy}>Save and open TARA</button>{' '}
        <button type="button" onClick={() => logout()}>Sign out</button>
        {msg && <p role="alert">{msg}</p>}
      </form>
    </div>
  );
}
