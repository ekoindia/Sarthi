import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';

interface ProvisionResult {
  created: Array<{ rm_name: string; username: string; email: string; password: string | null; password_set_by_admin: boolean }>;
  skipped_already_provisioned: string[];
}

/**
 * Business Admin screen: one click creates a login for every RM name found on
 * this business's CSPs (RMs that already have one are skipped, so it is safe
 * to press again after the Calling Sheet adds a new RM). The generated
 * passwords are returned by the server ONCE and exist nowhere else — they are
 * kept only in this page's memory until it is closed or reloaded.
 */
export function RmAccountsPage({ businessId }: { businessId?: string } = {}) {
  const [result, setResult] = useState<ProvisionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [initialPassword, setInitialPassword] = useState('');
  const [accounts, setAccounts] = useState<Array<{ rm_name: string; username: string; status: string }>>([]);
  const [newPw, setNewPw] = useState<Record<string, string>>({});
  const [resetMsg, setResetMsg] = useState<string | null>(null);

  const loadAccounts = useCallback(() => {
    apiRequest<{ accounts: Array<{ rm_name: string; username: string; status: string }> }>('/rm-accounts', { query: { businessId } })
      .then((d) => setAccounts(d.accounts))
      .catch(() => setAccounts([]));
  }, [businessId]);
  useEffect(loadAccounts, [loadAccounts]);

  const resetPw = (rm: string) => {
    setResetMsg(null);
    apiRequest('/rm-accounts/reset', { method: 'POST', body: { rm_name: rm, password: newPw[rm] ?? '', ...(businessId ? { businessId } : {}) } })
      .then(() => {
        setResetMsg(`${rm}'s password is now what you typed. Sign in with User ID "${rm}".`);
        setNewPw((p) => ({ ...p, [rm]: '' }));
      })
      .catch((e) => setResetMsg(e.message));
  };

  const provision = () => {
    setBusy(true);
    setError(null);
    apiRequest<ProvisionResult>('/rm-accounts/provision', { method: 'POST', body: { ...(initialPassword ? { password: initialPassword } : {}), ...(businessId ? { businessId } : {}) } })
      .then((r) => (setResult(r), loadAccounts()))
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
  };

  const download = () => {
    if (!result) return;
    const rows = ['RM,Username,Password', ...result.created.map((c) => `${c.rm_name},${c.username},${c.password ?? '(the password you typed)'}`)];
    const url = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rm-logins.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ padding: 24, maxWidth: 800 }} data-testid="rm-accounts-page">
      <h1 style={{ margin: '0 0 4px' }}>RM logins</h1>
      <div style={{ color: '#7a6f64', fontSize: 13, marginBottom: 16 }}>
        Creates one login for each RM named on your CSPs in the Calling Sheet. Each RM then signs in at the normal login page with their NAME as the username and sees only their
        own daily call list and earnings. RMs who already have a login are skipped.
      </div>

      <div style={{ margin: '0 0 10px' }}>
        <label style={{ fontSize: 13, display: 'block', marginBottom: 4 }} htmlFor="rm-initial-password">
          Password for the new logins (optional — leave empty and each RM gets a random one, shown once)
        </label>
        <input
          id="rm-initial-password"
          type="text"
          autoComplete="off"
          value={initialPassword}
          onChange={(e) => setInitialPassword(e.target.value)}
          placeholder="e.g. a password you will give them"
          data-testid="rm-initial-password"
        />
      </div>
      <button type="button" onClick={provision} disabled={busy} data-testid="rm-provision">
        {busy ? 'Creating…' : 'Create RM logins'}
      </button>

      {error && <div role="alert" style={{ color: '#c0392b', marginTop: 12 }}>{error}</div>}

      {accounts.length > 0 && (
        <div style={{ marginTop: 20 }} data-testid="rm-existing">
          <h2 style={{ fontSize: 15, margin: '0 0 6px' }}>Existing RM logins</h2>
          <div style={{ color: '#7a6f64', fontSize: 13, marginBottom: 6 }}>
            The User ID is the RM's name. A password cannot be shown again — type a new one to replace it.
          </div>
          {accounts.map((a) => (
            <div key={a.rm_name} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', flexWrap: 'wrap' }}>
              <b style={{ minWidth: 90 }}>{a.username}</b>
              <input type="text" autoComplete="off" placeholder="New password" aria-label={`New password for ${a.rm_name}`} value={newPw[a.rm_name] ?? ''} onChange={(e) => setNewPw((p) => ({ ...p, [a.rm_name]: e.target.value }))} />
              <button type="button" disabled={(newPw[a.rm_name] ?? '').length < 5} onClick={() => resetPw(a.rm_name)}>Set new password</button>
            </div>
          ))}
          {resetMsg && <div role="status" style={{ marginTop: 8, fontWeight: 600 }}>{resetMsg}</div>}
        </div>
      )}

      {result && (
        <div style={{ marginTop: 18 }}>
          {result.created.length > 0 ? (
            <>
              <div style={{ background: '#faf1dd', color: '#8a6410', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontWeight: 600 }}>
                Each RM signs in with the username shown and the password. Random passwords are shown only this once and cannot be recovered — share each privately with that RM only.
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }} data-testid="rm-created">
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '2px solid #e9e2d9' }}>
                    <th>RM</th><th>Username</th><th>Password</th>
                  </tr>
                </thead>
                <tbody>
                  {result.created.map((c) => (
                    <tr key={c.email} style={{ borderBottom: '1px solid #f0ebe3' }}>
                      <td><b>{c.rm_name}</b></td>
                      <td>{c.username}</td>
                      <td style={{ fontFamily: 'monospace' }}>{c.password ?? 'the password you typed'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button type="button" onClick={download} style={{ marginTop: 12 }}>Download as CSV</button>
            </>
          ) : (
            <div>No new logins were needed.</div>
          )}
          {result.skipped_already_provisioned.length > 0 && (
            <div style={{ marginTop: 12, color: '#7a6f64', fontSize: 13 }}>
              Already had a login (unchanged): {result.skipped_already_provisioned.join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default RmAccountsPage;
