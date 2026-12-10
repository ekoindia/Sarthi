import React, { useState } from 'react';
import { apiRequest } from '../../entities/api/http';
import './business-settings.css';

/** Operator-only: creates or refreshes the sample business used for demos. Nothing in it can ever message or call anyone. */
export function SampleDataPage() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      const r = await apiRequest<{ name: string; partners: number }>('/demo/seed', { method: 'POST', body: {} });
      setNote(`Done. "${r.name}" now has ${r.partners} sample partners and a month of activity. Pick it in the Business list on Today, Agents or Messages.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bs" data-testid="sample-data">
      <h2>Sample data</h2>
      <p className="bs-lead">Create a made-up business called <b>Demo Network</b>, so you can show every screen filled in without using any customer's data.</p>
      {error && <div className="bs-error" role="alert">{error}</div>}
      {note && <div className="bs-note" role="status">{note}</div>}
      <div className="bs-card">
        <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
          <li>36 made-up partners with no phone numbers or email addresses, so nothing can be sent or dialled.</li>
          <li>A month of commission against a ₹25 lakh goal, a week of messages, agent activity, a finished Login Day, and one change waiting for your approval.</li>
          <li>Pressing the button again resets the sample business to a fresh copy. No other business is touched.</li>
        </ul>
        <div className="bs-actions"><button type="button" className="bs-btn primary" onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create or refresh the sample business'}</button></div>
      </div>
    </div>
  );
}
