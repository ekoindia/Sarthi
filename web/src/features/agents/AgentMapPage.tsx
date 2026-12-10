import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { whenText } from '../activity/ActivityPage';
import { AGENT_ER_ROWS, AGENT_ER_SVG } from './agentEr.generated';
import { lastRunText } from './AgentsOverviewPage';
import './agents.css';

const TABLE_NAMES = [...AGENT_ER_SVG.matchAll(/data-t="([a-z_]+)"/g)].map((m) => m[1]);

interface Biz { id: string; name: string; status: string }
interface TableCount { total: number; today: number; last_at: number | null; mode?: 'added' | 'refreshed' }
interface Card { key: string; health: 'ok' | 'attention' | 'quiet'; problem: string | null; headline: string; today: { done: number; failed: number }; last_run_at: number | null }
interface RecentItem { at: number | null; who: string | null; title: string; why: string | null }
const HEALTH_WORD = { ok: 'Running', attention: 'Needs attention', quiet: 'Quiet today' } as const;

/** the tables an agent's description mentions, so clicking the agent lights them up in the picture */
export function tablesOf(text: string): string[] {
  const words = new Set(text.split(/[^a-z_]+/));
  return TABLE_NAMES.filter((t) => words.has(t));
}

/** "+30 today" for tables that grow; "refreshed today" for tables a daily sync re-writes (their rows are the same ones, not new) */
export const todayText = (c: TableCount): string => (!c.today ? '' : c.mode === 'refreshed' ? 'refreshed today' : `+${c.today.toLocaleString('en-IN')} today`);
export const countText = (c: TableCount | undefined): string => (c ? `${c.total.toLocaleString('en-IN')} rows${c.today ? ` · ${todayText(c)}` : ''}` : '');

/** What one agent has just done, with the reason. Loaded when it is opened. */
function Recent({ agentKey, businessId }: { agentKey: string; businessId: string }) {
  const [items, setItems] = useState<RecentItem[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null); setError(null);
    apiRequest<{ items: RecentItem[]; note: string | null }>('/agents-overview/recent', { query: { businessId, agent: agentKey } })
      .then((r) => { if (live) { setItems(r.items); setNote(r.note); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [agentKey, businessId]);
  return (
    <div className="ag-why">
      <div className="ag-why-h">What it did lately, and why</div>
      {error && <div className="ag-why-note" role="alert">{error}</div>}
      {!error && items === null && <div className="ag-why-note">Loading…</div>}
      {items && items.length === 0 && <div className="ag-why-note">{note ?? 'Nothing yet.'}</div>}
      {items && items.length > 0 && (
        <ul>
          {items.map((it, i) => (
            <li key={`${i}-${it.title}`}>
              <div className="ag-why-title">{it.title}{it.who ? <span> · {it.who}</span> : null}</div>
              {it.why && <div className="ag-why-why">Why: {it.why}</div>}
              {it.at ? <div className="ag-why-when">{whenText(it.at)}</div> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * How the agents work: the one picture of only the tables the agents use, with how much is in each box right now (and what was added today), and the agents beside it with
 * their live state. Click an agent to light up its tables and to see what it did lately and why.
 */
export function AgentMapPage() {
  const [businessId, setBusinessId] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const [counts, setCounts] = useState<Record<string, TableCount> | null>(null);
  const [cards, setCards] = useState<Record<string, Card>>({});
  const [error, setError] = useState<string | null>(null);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [prunable, setPrunable] = useState<{ plans: number; snapshots: number; rules: { plan_days: number; snapshot_days: number } } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const lit = useMemo(() => new Set(picked === null ? [] : tablesOf(AGENT_ER_ROWS[picked].tables)), [picked]);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => { const a = r.data.filter((b) => b.status !== 'archived'); if (a.length) setBusinessId(a[0].id); })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!businessId) return;
    let live = true;
    const load = () => {
      apiRequest<{ as_of: number; tables: Record<string, TableCount> }>('/agents-overview/tables', { query: { businessId } })
        .then((r) => { if (live) { setCounts(r.tables); setAsOf(r.as_of); setError(null); } })
        .catch((e: Error) => { if (live) setError(e.message); });
      apiRequest<{ agents: Card[] }>('/agents-overview', { query: { businessId } })
        .then((r) => { if (live) setCards(Object.fromEntries(r.agents.map((a) => [a.key, a]))); })
        .catch(() => { /* the picture still works without the status chips */ });
    };
    load();
    apiRequest<{ plans: number; snapshots: number; rules: { plan_days: number; snapshot_days: number } }>('/agents-overview/prunable', { query: { businessId } })
      .then((r) => { if (live) setPrunable(r); })
      .catch(() => { /* optional note */ });
    const timer = setInterval(load, 60000); // stays current while the page is open
    return () => { live = false; clearInterval(timer); };
  }, [businessId]);

  useEffect(() => {
    const root = box.current;
    if (!root) return;
    root.querySelectorAll<SVGGElement>('g[data-t]').forEach((g) => {
      const t = g.getAttribute('data-t') ?? '';
      const on = picked === null || lit.has(t);
      g.classList.toggle('dim', !on);
      g.classList.toggle('lit', picked !== null && on);
      const label = g.querySelector('text[data-ct]');
      if (label) label.textContent = countText(counts?.[t]);
      g.classList.toggle('grew', Boolean(counts?.[t]?.today) && counts?.[t]?.mode !== 'refreshed');
    });
  }, [picked, lit, counts]);

  return (
    <div className="ag" data-testid="agent-map">
      <header className="ag-head">
        <div>
          <h2>How the agents work</h2>
          <p className="ag-sub">The tables the agents use, with how much is in each right now. Click an agent to light up its tables and see what it did lately and why.</p>
        </div>
        {asOf && <span className="ag-asof">Live · updated {whenText(asOf)}</span>}
      </header>
      {error && <div className="ag-error" role="alert">{error}</div>}

      <div className="ag-list ag-map-agents">
        {AGENT_ER_ROWS.map((a, i) => {
          const c = a.card ? cards[a.card] : undefined;
          return (
            <div key={a.agent} className={`ag-row ${c ? c.health : ''}${picked === i ? ' open' : ''}`}>
              <button type="button" className="ag-row-head" aria-expanded={picked === i} onClick={() => setPicked(picked === i ? null : i)} data-testid={`map-agent-${i}`}>
                {c ? <span className={`ag-dot ${c.health}`} aria-hidden="true" /> : <span className="ag-dot" aria-hidden="true" />}
                <span className="ag-row-name">{a.agent}</span>
                <span className="ag-row-line">{c ? c.headline : a.tables}</span>
                {c && <span className={`ag-chip ${c.health}`}>{HEALTH_WORD[c.health]}</span>}
                <span className="ag-chev" aria-hidden="true">{picked === i ? '▾' : '▸'}</span>
              </button>
              {picked === i && (
                <div className="ag-body">
                  <p className="ag-purpose">{a.uses}</p>
                  {c?.problem && <div className="ag-problem">{c.problem}</div>}
                  <div className="ag-facts">
                    {c && <div><strong>{c.today.done}</strong><span>done today</span></div>}
                    {c && <div className={c.today.failed ? 'bad' : ''}><strong>{c.today.failed}</strong><span>failed today</span></div>}
                    {c && <div><strong>{lastRunText(c.last_run_at)}</strong><span>last run</span></div>}
                    {tablesOf(a.tables).map((t) => (
                      <div key={t}><strong>{counts?.[t] ? counts[t].total.toLocaleString('en-IN') : '…'}</strong><span>{t}{counts?.[t]?.today ? ` (${todayText(counts[t])})` : ''}</span></div>
                    ))}
                  </div>
                  {businessId && <Recent agentKey={a.key} businessId={businessId} />}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {prunable && (prunable.plans > 0 || prunable.snapshots > 0) && (
        <div className="ag-prune" data-testid="agent-prunable">
          History that is piling up: <b>{prunable.plans.toLocaleString('en-IN')}</b> old plan versions (superseded, over {prunable.rules.plan_days} days, no message made from them) and <b>{prunable.snapshots.toLocaleString('en-IN')}</b> expired daily snapshots (over {prunable.rules.snapshot_days} days). Nothing is deleted automatically.
        </div>
      )}
      <p className="ag-help ag-er-key">Each box is a table with its live row count above it; a green top means rows were added today; tables that a daily sync re-writes say "refreshed today" instead. The underlined column is the primary key, (FK) a foreign key. A line goes from the child (∞, many) to its parent (1). Every table also holds a business_id that points at business.</p>
      <div className="ag-er" ref={box} data-testid="agent-er" role="img" aria-label="ER diagram of the tables the agents use" dangerouslySetInnerHTML={{ __html: AGENT_ER_SVG }} />
    </div>
  );
}
