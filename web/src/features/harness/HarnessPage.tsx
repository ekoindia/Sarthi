import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Badge, Card, KpiCard } from '../../ui/cards';
import { PillarsView, type Pillar } from './PillarsView';
import '../../ui/cards.css';
import './harness.css';

interface Store {
  cls: string; table: string; name: string; holds: string; by: string; kind: 'history' | 'rolling' | 'rebuilt' | 'config'; used: string; note?: string;
  rows: number | null; last_at: number | string | null; added_24h: number | null; present: boolean; error?: string;
  breakdown: Array<{ key: string; rows: number }> | null;
}
interface Layer { n: number; name: string; what: string; reads: string; saves: string; runs: string; stores: Array<{ table: string; name: string; rows: number | null }> }
interface Gap { key: string; title: string; detail: string }
interface Owner { key: string; give: string; goes_to: string; does: string; then: string; see: string; how_to_give: string; built: boolean; live: string }
interface Effect { key: string; where: string; change: string; live: { count: number; text: string } }
interface Knowledge {
  id: string; title: string; kind: string; issued: string; from: string; says: string[];
  topics: Array<{ topic: string; because: string }>; fed: { fed: boolean; topics: number; last_fed_at: number | null }; effects: Effect[];
}
interface HarnessView {
  as_of: number;
  classes: Record<string, { name: string; note: string }>;
  layers: Layer[]; stores: Store[]; gaps: Gap[]; knowledge?: Knowledge[]; owners?: Owner[]; pillars?: Pillar[];
  totals: { stores: number; rows: number; history_stores: number };
}

const KIND_WORDS: Record<string, { label: string; tone: 'good' | 'info' | 'warn'; means: string }> = {
  history: { label: 'History', tone: 'good', means: 'Rows are added and never overwritten, so the past can be looked at.' },
  rolling: { label: 'Replaced', tone: 'warn', means: 'Replaced in place with the latest: shows now, not the past.' },
  rebuilt: { label: 'Rewritten', tone: 'info', means: 'Rewritten at each sync from the source.' },
  config: { label: 'Settings', tone: 'info', means: 'Changes rarely.' },
};
const CLASS_ORDER = ['source', 'context', 'decision', 'sent', 'human', 'quality'];

export const num = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-IN'));
export function when(at: number | string | null, asOf: number): string {
  if (at === null || at === undefined) return '—';
  if (typeof at === 'string') return at;
  const mins = Math.max(0, Math.round((asOf - at) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

/** What harness is built around the agents, and exactly what it saves: read from the database when the page opens. */
export function HarnessPage() {
  const { businessId, picker } = useBusinessScope();
  const [view, setView] = useState<HarnessView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setView(null); setError(null);
    if (!businessId) return;
    let live = true;
    apiRequest<HarnessView>('/org/harness', { query: { businessId } }).then((r) => { if (live) setView(r); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [businessId]);

  return (
    <div className="cd cd-light hn-page" data-testid="harness-page">
      <div className="cd-bar"><h1 className="hn-title">Harness</h1><span className="cd-bar-sub">what TARA can see, what it may do, what stops a wrong action, and what it remembers</span><span className="hn-picker">{picker}</span></div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {!businessId ? <Card><div className="hn-empty">Pick a business first.</div></Card> : !view ? <Card><div className="hn-empty">Loading…</div></Card> : (
        <>
          {(view.pillars ?? []).length > 0 && <PillarsView pillars={view.pillars ?? []} />}
          {(view.pillars ?? []).length > 0 && <h2 className="hp-detail-h">The detail behind it</h2>}
          <div className="cd-grid4">
            <KpiCard icon="🧩" label="Layers" value={view.layers.length} badge="Data in → learning" badgeTone="info" sub="in the order a CSP's message travels" />
            <KpiCard icon="🗄️" label="Stores it writes" value={view.totals.stores} badge="Each described below" badgeTone="good" sub={`${view.totals.history_stores} are kept as history`} />
            <KpiCard icon="📚" label="Rows saved" value={num(view.totals.rows)} badge="Read just now" badgeTone="info" sub="for this business" />
            <KpiCard icon="🕳️" label="Not saved yet" value={view.gaps.length} badge="Listed at the end" badgeTone={view.gaps.length ? 'warn' : 'good'} sub="blind spots, stated plainly" />
          </div>

          <Card title="How the harness fits together" testid="harness-layers" right={<span className="hn-note">in the order a message travels</span>}>
            <ol className="hn-layers">
              {view.layers.map((l) => (
                <li key={l.n} className="hn-layer" data-testid={`layer-${l.n}`}>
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
          </Card>

          {(view.owners ?? []).length > 0 && (
            <Card title="Who gets what you give" testid="harness-owners" right={<span className="hn-note">one owner for each kind of input</span>}>
              <p className="hn-what">Whatever you hand to TARA goes to the one agent that owns it. This is the map: what you give, who takes it, what they do with it, and where you can see the result.</p>
              <table className="hn-table" aria-label="Who gets what you give">
                <thead><tr><th>You give</th><th>Goes to</th><th>What it does</th><th>Where you see it</th><th>How you give it</th><th>In use now</th></tr></thead>
                <tbody>
                  {(view.owners ?? []).map((o) => (
                    <tr key={o.key} data-testid={`owner-${o.key}`}>
                      <td><b>{o.give}</b></td>
                      <td><b>{o.goes_to}</b></td>
                      <td>{o.does}{o.then && o.then !== '-' ? <div className="hn-sub">Then reaches: {o.then}</div> : null}</td>
                      <td>{o.see}</td>
                      <td>{o.how_to_give}</td>
                      <td><Badge tone={o.built ? 'good' : 'warn'}>{o.built ? 'live' : 'not built'}</Badge><div className="hn-sub">{o.live}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {(view.knowledge ?? []).length > 0 && (
            <Card title="Documents fed in, and what they change" testid="harness-knowledge" right={<span className="hn-note">read live from the database</span>}>
              <p className="hn-what">Outside documents become context at the top agent and pass down every agent below it. They change a plan only through the rules listed here, and each row says how many plans carry that change right now.</p>
              {(view.knowledge ?? []).map((k) => (
                <section key={k.id} className="hn-doc" data-testid={`doc-${k.id}`}>
                  <h3>{k.title}</h3>
                  <div className="hn-note">Issued {k.issued} · {k.from}</div>
                  <div className="hn-docfed">
                    <Badge tone={k.fed.fed ? 'good' : 'warn'}>{k.fed.fed ? 'Fed to TARA' : 'Not fed yet'}</Badge>
                    {k.fed.fed && <span className="hn-note"> {k.fed.topics} topics, last fed {when(k.fed.last_fed_at, view.as_of)}</span>}
                  </div>
                  <h4>What it says</h4>
                  <ul className="hn-says">{k.says.map((x, i) => <li key={i}>{x}</li>)}</ul>
                  {k.topics.length > 0 && <div className="hn-chips">{k.topics.map((t) => <span key={t.topic} className="hn-chip" title={t.because}>{t.topic}</span>)}</div>}
                  <h4>What it changes in a plan</h4>
                  <table className="hn-table" aria-label={`What ${k.title} changes`}>
                    <thead><tr><th>Where</th><th>What changes</th><th>Right now</th></tr></thead>
                    <tbody>
                      {k.effects.map((e) => (
                        <tr key={e.key}>
                          <td><b>{e.where}</b></td>
                          <td>{e.change}</td>
                          <td><Badge tone={e.live.count > 0 ? 'good' : 'warn'}>{e.live.count > 0 ? 'applied' : 'not applied yet'}</Badge><div className="hn-sub">{e.live.text}</div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ))}
            </Card>
          )}

          <Card title="What is saved" testid="harness-stores" right={<span className="hn-note">counts are read from the database when this page opens</span>}>
            <div className="hn-legend">
              {Object.entries(KIND_WORDS).filter(([k]) => k !== 'config').map(([k, w]) => <span key={k}><Badge tone={w.tone}>{w.label}</Badge> {w.means}</span>)}
            </div>
            {CLASS_ORDER.map((cls) => {
              const rows = view.stores.filter((s) => s.cls === cls);
              if (!rows.length) return null;
              const c = view.classes[cls];
              return (
                <section key={cls} className="hn-class" data-testid={`class-${cls}`}>
                  <h3>{c.name}</h3>
                  <p className="hn-note">{c.note}</p>
                  <table className="hn-table" aria-label={c.name}>
                    <thead><tr><th>Store</th><th>What it holds</th><th>Written by</th><th>Kept as</th><th>Rows</th><th>Last written</th><th>Last 24 h</th></tr></thead>
                    <tbody>
                      {rows.map((s) => (
                        <tr key={s.table}>
                          <td><b>{s.name}</b><div className="hn-code">{s.table}</div></td>
                          <td>
                            {s.holds}
                            {s.note && <div className="hn-sub">{s.note}</div>}
                            {s.breakdown && s.breakdown.length > 0 && <div className="hn-chips">{s.breakdown.map((b) => <span key={b.key} className="hn-chip">{b.key} · {num(b.rows)}</span>)}</div>}
                            <div className="hn-sub">Used for: {s.used}</div>
                          </td>
                          <td>{s.by}</td>
                          <td><Badge tone={KIND_WORDS[s.kind].tone}>{KIND_WORDS[s.kind].label}</Badge></td>
                          <td className="hn-n">{s.present ? num(s.rows) : 'not set up'}</td>
                          <td>{when(s.last_at, view.as_of)}</td>
                          <td className="hn-n">{s.added_24h === null ? '—' : num(s.added_24h)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              );
            })}
          </Card>

          <Card title="What is not saved yet" testid="harness-gaps" right={<span className="hn-note">a harness whose blind spots are hidden cannot be trusted</span>}>
            <ul className="hn-gaps">
              {view.gaps.map((g) => <li key={g.key}><b>{g.title}.</b> {g.detail}</li>)}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
