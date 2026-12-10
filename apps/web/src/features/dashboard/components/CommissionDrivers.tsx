import React from 'react';

export interface DriverInfo {
  drivers?: {
    parts: Array<{ key: string; label: string; inr: number; reason: string }>;
    transactions: number;
    parameters: Array<{ name: string; value: string; note: string }>;
    earned?: { total_inr: number; days: number; days_in_month: number; parts: Array<{ key: string; label: string; inr: number; reason: string; basis?: 'counted' | 'assumed' }> } | null;
  } | null;
  scenarios?: Array<{ name: string; inr: number; why: string }> | null;
  overlay?: { adjust_pct: number; with_overlay_inr: number; summary: string; events: Array<{ what: string; effect: string; source_url: string }>; created_at: number } | null;
}

const lakh = (x: number) => `₹${(x / 1e5).toFixed(1)} lakh`;

/** What the "earned so far" figure is made of: each component, its rupees and share, and why. Shown when the earned figure is clicked. */
export function EarnedBreakdown({ earned, asOf }: { earned: NonNullable<NonNullable<DriverInfo['drivers']>['earned']> | null | undefined; asOf?: string }) {
  if (!earned) return <div className="cc-earned" data-testid="cc-earned" onClick={(e) => e.stopPropagation()}><p className="cc-mute">The breakdown of what has been earned is not ready yet. It appears after the next daily update.</p></div>;
  const total = earned.parts.reduce((a, p) => a + p.inr, 0) || 1;
  return (
    <div className="cc-earned" data-testid="cc-earned" onClick={(e) => e.stopPropagation()}>
      <div className="cc-line"><b>How the {lakh(earned.total_inr)} earned so far is made</b>{asOf ? ` (counted up to ${asOf})` : ''}</div>
      <div className="cc-scroll">
        <table className="cc-table" aria-label="What has been earned so far is made of">
          <thead><tr><th>Component</th><th>Rupees</th><th>Share</th><th>Basis</th><th>How</th></tr></thead>
          <tbody>
            {[...earned.parts].sort((a, b) => b.inr - a.inr).map((p) => <tr key={p.key}><td><b>{p.label}</b></td><td>{lakh(p.inr)}</td><td>{Math.round((p.inr / total) * 100)}%</td><td>{p.basis === 'counted' ? 'Counted this month' : p.basis === 'assumed' ? 'Assumed from last month' : ''}</td><td className="cc-wrap">{p.reason}</td></tr>)}
          </tbody>
        </table>
      </div>
      <p className="cc-mute">TARA's own count from SBI's daily reports at last month's rates, not the bank's posted figure. The bank's figure for this month arrives about a month late.</p>
    </div>
  );
}

/** The commission number with its range, the money in each part, the parameters behind it, and the model's own view of events (kept apart from the number). */
export function CommissionDrivers({ headline, low, high, info }: { headline: number; low: number; high: number; info: DriverInfo }) {
  const d = info.drivers;
  if (!d) return null;
  const total = d.parts.reduce((a, p) => a + p.inr, 0) || 1;
  return (
    <div className="cc-drivers" data-testid="cc-drivers">
      <div className="cc-line"><b>Best estimate {lakh(headline)}</b> · readings of the same data range from {lakh(low)} to {lakh(high)}</div>
      <div className="cc-range" role="img" aria-label={`Range ${lakh(low)} to ${lakh(high)}, best estimate ${lakh(headline)}`}>
        <i className="cc-range-bar" />
        <i className="cc-range-pin" style={{ left: `${high > low ? ((headline - low) / (high - low)) * 100 : 50}%` }} />
      </div>
      <div className="cc-scroll">
        <table className="cc-table" aria-label="What the number is made of">
          <thead><tr><th>Part</th><th>Rupees</th><th>Share</th><th>Why</th></tr></thead>
          <tbody>
            {d.parts.map((p) => <tr key={p.key}><td><b>{p.label}</b></td><td>{lakh(p.inr)}</td><td>{Math.round((p.inr / total) * 100)}%</td><td className="cc-wrap">{p.reason}</td></tr>)}
          </tbody>
        </table>
      </div>
      <details className="cc-fold">
        <summary>Parameters behind it</summary>
        <div className="cc-scroll">
          <table className="cc-table" aria-label="Parameters">
            <thead><tr><th>Parameter</th><th>Value</th><th>Note</th></tr></thead>
            <tbody>{d.parameters.map((p) => <tr key={p.name}><td><b>{p.name}</b></td><td>{p.value}</td><td className="cc-wrap">{p.note}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
      {info.scenarios && info.scenarios.length > 0 && (
        <details className="cc-fold">
          <summary>Other ways of reading the same data</summary>
          <div className="cc-scroll">
            <table className="cc-table" aria-label="Other readings">
              <thead><tr><th>Reading</th><th>Rupees</th><th>How</th></tr></thead>
              <tbody>{info.scenarios.map((s) => <tr key={s.name}><td><b>{s.name}</b></td><td>{lakh(s.inr)}</td><td className="cc-wrap">{s.why}</td></tr>)}</tbody>
            </table>
          </div>
        </details>
      )}
      {info.overlay && (
        <div className="cc-overlay" data-testid="cc-overlay">
          <div className="cc-line"><b>The language model's view of events not in the numbers:</b> {info.overlay.adjust_pct > 0 ? '+' : ''}{info.overlay.adjust_pct}% → {lakh(info.overlay.with_overlay_inr)} (kept apart from the estimate above)</div>
          <div className="cc-line">{info.overlay.summary}</div>
          <ul>{info.overlay.events.map((e) => <li key={e.source_url}>{e.what}: {e.effect} <a href={e.source_url} target="_blank" rel="noreferrer">source</a></li>)}</ul>
        </div>
      )}
    </div>
  );
}
