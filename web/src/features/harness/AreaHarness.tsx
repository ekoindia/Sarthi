import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { Badge, Card } from '../../ui/cards';
import { num, when } from './HarnessPage';
import '../../ui/cards.css';
import './harness.css';

interface Store {
  cls: string; table: string; name: string; holds: string; by: string; kind: 'history' | 'rolling' | 'rebuilt' | 'config'; used: string; note?: string;
  rows: number | null; last_at: number | string | null; added_24h: number | null; present: boolean;
}
interface Layer { n: number; name: string; what: string; reads: string; saves: string; runs: string; stores: Array<{ table: string; name: string; rows: number | null }> }
interface AreaView { key: string; title: string; intro: string; as_of: number; layers: Layer[]; stores: Store[]; gaps: Array<{ key: string; title: string; detail: string }> }

const KIND: Record<string, { label: string; tone: 'good' | 'info' | 'warn' }> = {
  history: { label: 'History', tone: 'good' },
  rolling: { label: 'Replaced', tone: 'warn' },
  rebuilt: { label: 'Rewritten', tone: 'info' },
  config: { label: 'Settings', tone: 'info' },
};

/**
 * The harness and telemetry of one feature, on the feature's own screen: what is built behind it, what it saves (live from the database), and what is
 * not saved yet. The whole-system version is under Agents > Harness. Stays out of the way when the person has no access (an RM, for instance).
 */
export function AreaHarness({ businessId, area }: { businessId: string; area: 'login_day' | 'rm_calls' }) {
  const [view, setView] = useState<AreaView | null>(null);
  useEffect(() => {
    setView(null);
    if (!businessId) return;
    let live = true;
    apiRequest<AreaView>('/org/harness', { query: { businessId, area } })
      .then((r) => { if (live && r && Array.isArray(r.layers)) setView(r); })
      .catch(() => { /* not available to this person: the panel stays hidden */ });
    return () => { live = false; };
  }, [businessId, area]);
  if (!view) return null;
  return (
    <Card title={`Harness and telemetry: ${view.title}`} testid={`area-harness-${view.key}`} right={<span className="hn-note">read live from the database</span>}>
      <p className="hn-what">{view.intro}</p>

      <h4 className="hn-h">What is built here</h4>
      <ol className="hn-layers">
        {view.layers.map((l) => (
          <li key={l.n} className="hn-layer" data-testid={`area-layer-${l.n}`}>
            <div className="hn-layer-head"><span className="hn-num">{l.n}</span><b>{l.name}</b></div>
            <p className="hn-what">{l.what}</p>
            <dl className="hn-facts">
              <div><dt>Reads</dt><dd>{l.reads}</dd></div>
              <div><dt>Saves</dt><dd>{l.saves}</dd></div>
              <div><dt>Runs</dt><dd>{l.runs}</dd></div>
            </dl>
            <div className="hn-chips">{l.stores.map((s) => <span key={s.table} className="hn-chip" title={s.table}>{s.name} · {num(s.rows)}</span>)}</div>
          </li>
        ))}
      </ol>

      <h4 className="hn-h">What it saves</h4>
      <table className="hn-table" aria-label={`What ${view.title} saves`}>
        <thead><tr><th>Store</th><th>What it holds</th><th>Written by</th><th>Kept as</th><th>Rows</th><th>Last written</th><th>Last 24 h</th></tr></thead>
        <tbody>
          {view.stores.map((s) => (
            <tr key={s.table} data-testid={`area-store-${s.table}`}>
              <td><b>{s.name}</b><div className="hn-code">{s.table}</div></td>
              <td>{s.holds}<div className="hn-sub">Used for: {s.used}</div></td>
              <td>{s.by}</td>
              <td><Badge tone={KIND[s.kind].tone}>{KIND[s.kind].label}</Badge></td>
              <td className="hn-n">{s.present ? num(s.rows) : 'not set up'}</td>
              <td>{when(s.last_at, view.as_of)}</td>
              <td className="hn-n">{s.added_24h === null ? '—' : num(s.added_24h)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h4 className="hn-h">Not saved yet</h4>
      <ul className="hn-gaps">
        {view.gaps.map((g) => <li key={g.key}><b>{g.title}.</b> {g.detail}</li>)}
      </ul>
      <p className="hn-note">The whole system's harness, every store and the documents fed in, is under Agents, Harness.</p>
    </Card>
  );
}
