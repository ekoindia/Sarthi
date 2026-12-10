import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../entities/api/http';
import { whenText } from '../activity/ActivityPage';
import { AGENT_ER_SVG } from './agentEr.generated';
import { AreaWatch } from './AreaWatch';
import './agents.css';

interface Biz { id: string; name: string; status: string }
type Health = 'ok' | 'attention' | 'quiet';
interface Agent {
  key: string; name: string; purpose: string; group: string; link: string; health: Health; problem: string | null;
  headline: string; today: { done: number; failed: number }; last_run_at: number | null; tables?: string[];
}
interface Fleet { job_agents: number; hierarchy_agents: number; csp_agents: number; total: number; levels: Array<{ level: string; name: string; agents: number; active: number }> }
interface FlowStep { key: string; label: string; value: string; detail: string; at: number | null; health: Health }
interface Overview { business: { id: string; name: string }; today: string; agents: Agent[]; summary: { total: number; need_attention: number; headline: string }; fleet?: Fleet; flow?: FlowStep[] }
interface TableCount { total: number; today: number; last_at: number | null; mode?: 'added' | 'refreshed' }
interface Prunable { plans: number; snapshots: number; rules: { plan_days: number; snapshot_days: number } }

const GROUP_ORDER = ['Messaging', 'Calling', 'Planning', 'Hierarchy', 'People', 'Health'];
const GROUP_HELP: Record<string, string> = {
  Messaging: 'Write, check and send WhatsApp and email messages to CSPs.',
  Calling: 'Phone CSPs with the voice AI.',
  Planning: 'Work out who to help, what to say and what it is worth.',
  Hierarchy: 'One agent for every part of the bank hierarchy, passing instructions down.',
  People: 'Talk with the owner and prepare changes for a person to approve.',
  Health: 'Make sure all of the above really ran, and keep the database fast.',
};
const HEALTH_WORD = { ok: 'Running', attention: 'Needs attention', quiet: 'Quiet today' } as const;
type Filter = 'all' | Health;
const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: 'All' }, { key: 'attention', label: 'Needs attention' }, { key: 'ok', label: 'Running' }, { key: 'quiet', label: 'Quiet' },
];

export function lastRunText(ms: number | null, now = Date.now()): string {
  if (!ms) return 'No run recorded';
  const mins = Math.floor((now - ms) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.round(hrs / 24)} days ago`;
}

/** "+30 today" for tables that grow; "refreshed today" for tables a daily sync re-writes (their rows are the same ones, not new) */
export const todayText = (c: TableCount): string => (!c.today ? '' : c.mode === 'refreshed' ? 'refreshed today' : `+${c.today.toLocaleString('en-IN')} today`);
export const countText = (c: TableCount | undefined): string => (c ? `${c.total.toLocaleString('en-IN')} rows${c.today ? ` · ${todayText(c)}` : ''}` : '');

interface RecentItem { at: number | null; who: string | null; title: string; why: string | null }

/** The latest few things one agent did, each with the reason. Loaded when the agent is opened. */
function WhatItDid({ agentKey, businessId }: { agentKey: string; businessId: string }) {
  const [items, setItems] = useState<RecentItem[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    apiRequest<{ items: RecentItem[]; note: string | null }>('/agents-overview/recent', { query: { businessId, agent: agentKey } })
      .then((r) => { if (live) { setItems(r.items); setNote(r.note); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [agentKey, businessId]);
  return (
    <div className="ag-why" data-testid={`agent-did-${agentKey}`}>
      <div className="ag-why-h">What it did lately, and why</div>
      {error && <div className="ag-why-note" role="alert">{error}</div>}
      {!error && items === null && <div className="ag-why-note">Loading…</div>}
      {items && items.length === 0 && <div className="ag-why-note">{note ?? 'Nothing to show yet.'}</div>}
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

/** How many agents there are: the named ones, one per part of the hierarchy, one per CSP. */
function FleetCount({ fleet }: { fleet: Fleet }) {
  const f = (n: number) => n.toLocaleString('en-IN');
  return (
    <section className="ag-fleet" aria-label="How many agents" data-testid="agent-fleet">
      <div className="ag-fleet-total"><strong>{f(fleet.total)}</strong><span>agents at work</span></div>
      <div className="ag-fleet-parts">
        <div><b>{f(fleet.job_agents)}</b><span>named agents<br /><small>planner, senders, voice, insights, chat…</small></span></div>
        <div><b>{f(fleet.hierarchy_agents)}</b><span>hierarchy agents<br /><small>one for every part of the bank hierarchy</small></span></div>
        <div><b>{f(fleet.csp_agents)}</b><span>CSP agents<br /><small>one for every active partner</small></span></div>
      </div>
      {fleet.levels.length > 0 && (
        <div className="ag-levels" aria-label="Hierarchy agents by level">
          {fleet.levels.map((l) => <span key={l.level} className="ag-level"><b>{f(l.agents)}</b> {l.name}</span>)}
        </div>
      )}
    </section>
  );
}

/** How the day runs: each step, what it produced today, and whether it is healthy. Click a step to read what it does. */
function FlowStrip({ steps }: { steps: FlowStep[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="ag-flow" aria-label="How the day runs" data-testid="agent-flow">
      <h3 className="ag-section-h">How the day runs</h3>
      <ol>
        {steps.map((st, i) => (
          <li key={st.key}>
            <button type="button" className={`ag-step ${st.health}${open === st.key ? ' open' : ''}`} aria-expanded={open === st.key} onClick={() => setOpen(open === st.key ? null : st.key)} data-testid={`flow-${st.key}`}>
              <span className="ag-step-n">{i + 1}</span>
              <span className="ag-step-label">{st.label}</span>
              <span className="ag-step-value">{st.value}</span>
              {st.at ? <span className="ag-step-at">{lastRunText(st.at)}</span> : null}
            </button>
            {i < steps.length - 1 && <span className="ag-arrow" aria-hidden="true">→</span>}
          </li>
        ))}
      </ol>
      {open && <p className="ag-flow-detail">{steps.find((x) => x.key === open)?.detail}</p>}
    </section>
  );
}

function AgentRow({ a, open, onToggle, businessId, counts, onShowTables }: { a: Agent; open: boolean; onToggle: () => void; businessId: string; counts: Record<string, TableCount> | null; onShowTables: () => void }) {
  const tables = a.tables ?? [];
  return (
    <div className={`ag-row ${a.health}${open ? ' open' : ''}`}>
      <button type="button" className="ag-row-head" aria-expanded={open} aria-controls={`ag-body-${a.key}`} onClick={onToggle} data-testid={`agent-${a.key}`}>
        <span className={`ag-dot ${a.health}`} aria-hidden="true" />
        <span className="ag-row-name">{a.name}</span>
        <span className="ag-row-line">{a.headline}</span>
        <span className={`ag-chip ${a.health}`}>{HEALTH_WORD[a.health]}</span>
        <span className="ag-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="ag-body" id={`ag-body-${a.key}`}>
          <p className="ag-purpose">{a.purpose}</p>
          {a.problem && <div className="ag-problem">{a.problem}</div>}
          <div className="ag-facts">
            <div><strong>{a.today.done}</strong><span>done today</span></div>
            <div className={a.today.failed ? 'bad' : ''}><strong>{a.today.failed}</strong><span>failed today</span></div>
            <div><strong>{lastRunText(a.last_run_at)}</strong><span>last run</span></div>
            {tables.map((t) => (
              <div key={t}><strong>{counts?.[t] ? counts[t].total.toLocaleString('en-IN') : '…'}</strong><span>{t}{counts?.[t]?.today ? ` (${todayText(counts[t])})` : ''}</span></div>
            ))}
          </div>
          <WhatItDid agentKey={a.key} businessId={businessId} />
          <div className="ag-actions">
            <Link to={a.link} className="ag-open" data-testid={`agent-open-${a.key}`}>Open its page →</Link>
            {tables.length > 0 && <button type="button" className="ag-link" onClick={onShowTables} data-testid={`agent-tables-${a.key}`}>Show its tables ↓</button>}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The one page of the Agents section: how many agents there are, how the day runs through them, each agent (click to open: what it does, its numbers, what it did lately and why)
 * and, below, the tables they work on with the live row count on every box. The agent that was opened last lights up its tables.
 */
export function AgentsOverviewPage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, TableCount> | null>(null);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [prunable, setPrunable] = useState<Prunable | null>(null);
  const erRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLElement>(null);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        if (active.length >= 1) setBusinessId(active[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!businessId) return;
    let live = true;
    setData(null);
    setError(null);
    const loadAgents = () => apiRequest<Overview>('/agents-overview', { query: { businessId } })
      .then((d) => { if (live) { setData((was) => { if (!was) setOpenKeys(new Set(d.agents.filter((a) => a.health === 'attention').map((a) => a.key))); return d; }); } })
      .catch((e: Error) => { if (live) setError(e.message); });
    const loadTables = () => apiRequest<{ as_of: number; tables: Record<string, TableCount> }>('/agents-overview/tables', { query: { businessId } })
      .then((r) => { if (live) { setCounts(r.tables); setAsOf(r.as_of); } })
      .catch(() => { /* the agents still show without the row counts */ });
    loadAgents();
    loadTables();
    apiRequest<Prunable>('/agents-overview/prunable', { query: { businessId } }).then((r) => { if (live) setPrunable(r); }).catch(() => { /* optional note */ });
    const timer = setInterval(() => { loadAgents(); loadTables(); }, 60000); // stays current while the page is open
    return () => { live = false; clearInterval(timer); };
  }, [businessId]);

  const counted = useMemo(() => {
    const c = { ok: 0, attention: 0, quiet: 0 };
    for (const a of data?.agents ?? []) c[a.health] += 1;
    return c;
  }, [data]);

  const lit = useMemo(() => new Set((data?.agents.find((a) => a.key === focusKey)?.tables) ?? []), [data, focusKey]);

  // the picture: row counts on the boxes, the focused agent's tables lit, the rest dimmed
  useEffect(() => {
    const root = erRef.current;
    if (!root) return;
    root.querySelectorAll<SVGGElement>('g[data-t]').forEach((g) => {
      const t = g.getAttribute('data-t') ?? '';
      const on = !focusKey || lit.size === 0 || lit.has(t);
      g.classList.toggle('dim', !on);
      g.classList.toggle('lit', Boolean(focusKey) && lit.size > 0 && on);
      const label = g.querySelector('text[data-ct]');
      if (label) label.textContent = countText(counts?.[t]);
      g.classList.toggle('grew', Boolean(counts?.[t]?.today) && counts?.[t]?.mode !== 'refreshed');
    });
  }, [data, counts, focusKey, lit]);

  const toggle = (key: string) => {
    setOpenKeys((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
    setFocusKey(key);
  };
  const toggleGroup = (g: string) => setShut((s) => { const n = new Set(s); if (n.has(g)) n.delete(g); else n.add(g); return n; });
  const visible = (data?.agents ?? []).filter((a) => filter === 'all' || a.health === filter);
  const groups = GROUP_ORDER.filter((g) => visible.some((a) => a.group === g));

  return (
    <div className="ag" data-testid="agents-overview">
      <header className="ag-head">
        <div>
          <h2>Agents</h2>
          <p className="ag-sub">How many there are, how they work together, and what each one did. Click an agent to open it.</p>
        </div>
        <div className="ag-head-r">
          {asOf && <span className="ag-asof">Live · updated {whenText(asOf)}</span>}
          {businesses.length > 1 && (
            <label className="ag-pick">Business
              <select value={businessId} onChange={(e) => setBusinessId(e.target.value)} aria-label="Business">
                {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          )}
        </div>
      </header>

      {error && <div className="ag-error" role="alert">{error}</div>}
      {!data && !error && <div className="ag-empty" aria-busy="true">Loading…</div>}

      {data && (
        <>
          <div className={`ag-banner ${data.summary.need_attention ? 'attention' : 'ok'}`} role="status">{data.summary.headline}</div>
          {data.fleet && <FleetCount fleet={data.fleet} />}
          {data.flow && <FlowStrip steps={data.flow} />}
          <AreaWatch businessId={businessId} />

          <h3 className="ag-section-h">The agents</h3>
          <div className="ag-filters" role="group" aria-label="Show agents">
            {FILTERS.map((f) => {
              const n = f.key === 'all' ? data.agents.length : counted[f.key];
              return <button key={f.key} type="button" className={`ag-filter${filter === f.key ? ' on' : ''}${f.key === 'attention' && n ? ' warn' : ''}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label} <b>{n}</b></button>;
            })}
            <span className="ag-filters-sp" />
            <button type="button" className="ag-link" onClick={() => setOpenKeys(new Set(visible.map((a) => a.key)))}>Open all</button>
            <button type="button" className="ag-link" onClick={() => setOpenKeys(new Set())}>Close all</button>
          </div>
          {visible.length === 0 && <div className="ag-empty">No agents in this view.</div>}
          {groups.map((g) => {
            const list = visible.filter((a) => a.group === g);
            const folded = shut.has(g);
            return (
              <section key={g} aria-label={g} className="ag-group">
                <button type="button" className="ag-group-head" aria-expanded={!folded} onClick={() => toggleGroup(g)}>
                  <span className="ag-chev" aria-hidden="true">{folded ? '▸' : '▾'}</span>
                  <h3>{g}</h3>
                  <span className="ag-help">{GROUP_HELP[g]}</span>
                  <span className="ag-count">{list.length}</span>
                </button>
                {!folded && (
                  <div className="ag-list">
                    {list.map((a) => (
                      <AgentRow key={a.key} a={a} open={openKeys.has(a.key)} onToggle={() => toggle(a.key)} businessId={businessId} counts={counts}
                        onShowTables={() => { setFocusKey(a.key); mapRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); }} />
                    ))}
                  </div>
                )}
              </section>
            );
          })}

          <section className="ag-map" ref={mapRef} aria-label="How the tables connect">
            <h3 className="ag-section-h">How the tables connect</h3>
            <p className="ag-help">Each box is a table, with how many rows it holds right now. A green top means rows were added today; tables a daily sync re-writes say "refreshed today". The underlined column is the primary key, (FK) a foreign key; a line goes from the child (∞, many) to its parent (1). Open an agent above to light up its tables.</p>
            {prunable && (prunable.plans > 0 || prunable.snapshots > 0) && (
              <div className="ag-prune" data-testid="agent-prunable">
                History that is piling up: <b>{prunable.plans.toLocaleString('en-IN')}</b> old plan versions (superseded, over {prunable.rules.plan_days} days, no message made from them) and <b>{prunable.snapshots.toLocaleString('en-IN')}</b> expired daily snapshots (over {prunable.rules.snapshot_days} days). The History tidy-up agent clears them every Sunday.
              </div>
            )}
            <div className="ag-er" ref={erRef} data-testid="agent-er" role="img" aria-label="ER diagram of the tables the agents use" dangerouslySetInnerHTML={{ __html: AGENT_ER_SVG }} />
          </section>
        </>
      )}
    </div>
  );
}
