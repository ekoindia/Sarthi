import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Badge, Card, type Tone } from '../../ui/cards';
import '../../ui/cards.css';
import './feed-agent.css';

interface Csp { id: string; code: string; name: string; has_phone: boolean; rm: string; branch: string | null; branch_code: string | null; rbo: string | null; lho: string | null }
interface RmGroup { rm: string; csp_count: number; csps: Csp[] }
interface AgentStat { key: string; kind: string; label: string; table: string; headline: string; detail: string; messages: number }
interface CspAgents { csp: { id: string; code: string; name: string; rm: string; branch: string | null; branch_code: string | null; district: string | null; state: string | null; rbo: string | null; lho: string | null; lho_inferred: boolean }; upper: UpperAgent[]; agents: AgentStat[] }
interface UpperAgent { key: string | null; level: string; label: string; name: string | null; covers: number; messages: number; note: string | null }
interface SentMsg { id: string; kind: string; channel: string; shape: string | null; template: string; version: string | null; status: string; sent: boolean; withheld_reason: string | null; date: string; at: number; text: string }
interface TraceHop { step: number; event: string; level: string; agent: string | null; detail: string | null; at: number }
interface TraceJourney { feed_id: string; message: string; fed_by: string | null; csp_code: string; csp_name: string; hops: TraceHop[]; state: string }
interface CspMessages { total: number; sent: number; items: SentMsg[] }
interface EvalNode { level: string; key: string; name: string; csps: number; sent: number; failed: number; matured: number; acted: number; acted_rate: number | null; baseline_rate: number | null; lift: number | null }
interface AgentEvent { at: number; label: string | null; goal: string | null; status: 'worked' | 'no' | 'pending' }
interface AgentEff { what: string; sent: number; failed: number; matured: number; acted: number; acted_rate: number | null; baseline_rate: number | null; lift: number | null; events: AgentEvent[] }
interface EvalRun { id?: string; as_of?: string; trigger?: string; status: string; started_at?: number; finished_at: number | null; duration_ms: number | null; csps: number | null; messages: number | null; error?: string | null }
interface EvalVersion { template: string; agent?: string; sent: number; matured: number; acted: number; acted_rate: number | null }
interface EvalOverview { as_of: string | null; nodes: EvalNode[]; business: EvalNode | null; versions: EvalVersion[]; runs?: EvalRun[]; last_run: EvalRun | null }
const EVAL_LEVELS = ['lho', 'rbo', 'branch', 'csp'] as const;
// plain words for the difference between "after a message" and "weeks with no message"
const diffText = (lift: number | null) =>
  lift === null ? 'cannot compare yet' : Math.abs(lift) < 0.5 ? 'same as weeks with no message' : `${Math.abs(lift)} points ${lift > 0 ? 'better' : 'worse'} than weeks with no message`;
const liftText = (n: { lift: number | null }) => diffText(n.lift);
type ListMode = 'tree' | 'rm';
interface TreeNode { id: string; evalKey: string; level: 'LHO' | 'RBO' | 'Branch'; name: string; agentKey: string | null; count: number; kids: TreeNode[]; csps: Csp[] }
const UNMAPPED = { lho: 'LHO not mapped', rbo: 'RBO not verified', branch: 'Branch not mapped' };

// LHO > RBO > Branch > CSPs, built from the CSPs that match the search.
function buildTree(csps: Csp[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const child = (list: TreeNode[], id: string, evalKey: string, level: TreeNode['level'], name: string, agentKey: string | null) => {
    let n = list.find((x) => x.id === id);
    if (!n) { n = { id, evalKey, level, name, agentKey, count: 0, kids: [], csps: [] }; list.push(n); }
    n.count += 1;
    return n;
  };
  csps.forEach((c) => {
    const lk = c.lho || 'unmapped';
    const rk = c.rbo || 'unverified';
    const l = child(roots, `L:${c.lho || ''}`, lk, 'LHO', c.lho || UNMAPPED.lho, c.lho ? `lho:${c.lho}` : null);
    const r = child(l.kids, `${l.id}|R:${c.rbo || ''}`, `${lk}|${rk}`, 'RBO', c.rbo || UNMAPPED.rbo, c.rbo ? `rbo:${c.rbo}` : null);
    const b = child(r.kids, `${r.id}|B:${c.branch_code || ''}`, `${lk}|${rk}|${c.branch_code || 'unmapped'}`, 'Branch', c.branch || UNMAPPED.branch, c.branch_code ? `branch:${c.branch_code}` : null);
    b.csps.push(c);
  });
  const order = (a: TreeNode, b: TreeNode, unmapped: string) => (a.name === unmapped ? 1 : b.name === unmapped ? -1 : a.name.localeCompare(b.name));
  roots.sort((a, b) => order(a, b, UNMAPPED.lho));
  roots.forEach((l) => { l.kids.sort((a, b) => order(a, b, UNMAPPED.rbo)); l.kids.forEach((r) => r.kids.sort((a, b) => order(a, b, UNMAPPED.branch))); });
  return roots;
}
interface Msg { id: string; role: 'operator' | 'agent'; body: string; created_at: number; created_by?: string | null }



/**
 * Feed agent: pick a CSP from the list, see the four agents working for it, click one and write
 * to it. Each (CSP, agent) pair keeps its own message thread. Agent replies appear in the same
 * thread once an AI key is connected.
 */
const STATE_WORDS: Record<string, string> = { in_progress: 'On its way', with_focus_agent: 'With the CSP agent', sent: 'Sent', blocked: 'Stopped', replied: 'Replied' };
const EVENT_WORDS: Record<string, string> = { fed: 'Fed', received: 'Received', passed_down: 'Passed down', reached_focus_agent: 'Reached the CSP agent', sent: 'Sent', blocked: 'Stopped', replied: 'Replied' };

export function FeedAgentPage() {
  const { businessId, picker } = useBusinessScope();
  const [rms, setRms] = useState<RmGroup[] | null>(null);
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<ListMode>('tree');
  const [openNodes, setOpenNodes] = useState<Set<string>>(new Set());
  const pendingAgent = useRef<string | null>(null);
  const [meId, setMeId] = useState<string | null>(null);
  const [view, setView] = useState<CspAgents | null>(null);
  const [agent, setAgent] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [sentMsgs, setSentMsgs] = useState<CspMessages | null>(null);
  const [showSent, setShowSent] = useState(false);
  const [trace, setTrace] = useState<TraceJourney[] | null>(null);
  const [rawId, setRawId] = useState<string | null>(null);
  const [evalMap, setEvalMap] = useState<Map<string, EvalNode>>(new Map());
  const [evalTop, setEvalTop] = useState<EvalOverview | null>(null);
  const [judging, setJudging] = useState(false);
  const [effAgents, setEffAgents] = useState<Record<string, AgentEff>>({});
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!businessId) return;
    apiRequest<{ rms: RmGroup[] }>('/agent/feed/hierarchy', { query: { businessId } })
      .then((d) => (setRms(d.rms), setError(null)))
      .catch((e) => setError(e.message));
  }, [businessId]);

  const loadEval = useCallback(() => {
    if (!businessId) return;
    Promise.all(EVAL_LEVELS.map((level) => apiRequest<EvalOverview>('/agent/eval', { query: { businessId, level } })))
      .then((all) => {
        const m = new Map<string, EvalNode>();
        all.forEach((o) => o.nodes.forEach((n) => m.set(`${n.level}|${n.key}`, n)));
        setEvalMap(m);
        setEvalTop(all[0]);
      })
      .catch(() => undefined);
  }, [businessId]);
  useEffect(loadEval, [loadEval]);
  const judgeNow = () => {
    if (!businessId) return;
    setJudging(true);
    apiRequest('/agent/eval/run', { method: 'POST', query: { businessId }, body: { businessId } }).then(loadEval).catch((e) => setError(e.message)).finally(() => setJudging(false));
  };

  const loadCsp = useCallback(() => {
    if (!businessId || !meId) return;
    apiRequest<CspAgents>('/agent/feed/csp', { query: { businessId, meId } }).then(setView).catch((e) => setError(e.message));
  }, [businessId, meId]);
  useEffect(() => { setAgent(pendingAgent.current); pendingAgent.current = null; setMsgs([]); setView(null); loadCsp(); }, [loadCsp]);

  useEffect(() => {
    setSentMsgs(null); setShowSent(false); setRawId(null); setTrace(null);
    if (!businessId || !meId) return;
    apiRequest<{ journeys: TraceJourney[] }>('/agent/feed/trace', { query: { businessId, meId } }).then((d) => setTrace(d.journeys ?? [])).catch(() => setTrace([]));
    apiRequest<CspMessages>('/agent/feed/messages', { query: { businessId, meId } }).then(setSentMsgs).catch(() => setSentMsgs(null));
  }, [businessId, meId]);

  useEffect(() => {
    setEffAgents({});
    if (!businessId || !meId) return;
    apiRequest<{ agents: Record<string, AgentEff> }>('/agent/feed/effect', { query: { businessId, meId } }).then((d) => setEffAgents(d.agents)).catch(() => setEffAgents({}));
  }, [businessId, meId]);

  const loadThread = useCallback(() => {
    if (!businessId || !meId || !agent) return;
    apiRequest<{ messages: Msg[] }>('/agent/feed/chat', { query: { businessId, meId, agent } }).then((d) => setMsgs(d.messages)).catch((e) => setError(e.message));
  }, [businessId, meId, agent]);
  useEffect(loadThread, [loadThread]);
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [msgs]);

  const needle = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    const all = (rms || []).flatMap((g) => g.csps);
    const hit = (c: Csp) => !needle || `${c.name} ${c.code} ${c.rm} ${c.branch || ''} ${c.rbo || ''} ${c.lho || ''}`.toLowerCase().includes(needle);
    return all.filter(hit);
  }, [rms, needle]);
  const byRm = useMemo(() => {
    const m = new Map<string, Csp[]>();
    filtered.forEach((c) => { if (!m.has(c.rm)) m.set(c.rm, []); m.get(c.rm)!.push(c); });
    return [...m].sort(([x], [y]) => x.localeCompare(y));
  }, [filtered]);
  const tree = useMemo(() => buildTree(filtered), [filtered]);
  const isOpen = (id: string) => Boolean(needle) || openNodes.has(id);
  const toggleNode = (id: string) => setOpenNodes((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // open that level's agent: it needs one CSP of the group for context, so use its first one
  const firstCsp = (n: TreeNode): Csp | null => n.csps[0] || n.kids.map(firstCsp).find(Boolean) || null;
  const writeTo = (n: TreeNode) => {
    const c = firstCsp(n);
    if (!c || !n.agentKey) return;
    if (c.id === meId) setAgent(n.agentKey);
    else { pendingAgent.current = n.agentKey; setMeId(c.id); }
  };
  const cspButton = (c: Csp, pad: number) => (
    <button key={c.id} type="button" className={`fa-csp${c.id === meId ? ' on' : ''}`} style={{ paddingLeft: pad }} onClick={() => setMeId(c.id)}>
      {c.name}<small>{c.code}</small>
    </button>
  );
  const evalBadge = (e?: EvalNode) => {
    if (!e || e.matured === 0) return <span className="fa-eb none" title="Too new to tell: a result can be seen only a week after a message">–</span>;
    const cls = e.lift === null ? 'none' : e.lift > 1 ? 'up' : e.lift < -1 ? 'down' : 'flat';
    return <span className={`fa-eb ${cls}`} title={`After ${e.acted} of ${e.matured} messages the CSP's number went up within a week. That is ${liftText(e)}.`}>{e.acted_rate}%</span>;
  };
  // the effectiveness pill in the corner of an agent card
  const corner = (e?: { matured: number; acted_rate: number | null; lift: number | null; acted: number }, upperNode = false) => {
    if (!e || e.matured === 0) return <span className="fa-corner none" title="Too new to tell: a result can be seen only a week after the work was done">–</span>;
    const cls = e.lift === null ? 'none' : e.lift > 2 ? 'up' : e.lift < -2 ? 'down' : 'flat';
    return (
      <span className={`fa-corner ${cls}`} title={`The CSP's number went up afterwards in ${e.acted} of ${e.matured} cases${upperNode ? ' (all messages under it)' : ''}. That is ${diffText(e.lift)}.`}>
        {e.acted_rate}%
      </span>
    );
  };
  const renderNode = (n: TreeNode, depth: number): React.ReactNode => (
    <div key={n.id}>
      <div className={`fa-tn l${depth}`} style={{ paddingLeft: 6 + depth * 12 }}>
        <button type="button" className="fa-tn-main" onClick={() => toggleNode(n.id)} aria-expanded={isOpen(n.id)}>
          <span className="fa-caret">{isOpen(n.id) ? '▾' : '▸'}</span>
          <span className="fa-lv">{n.level}</span> {n.name} <small>{n.count}</small>
          {evalBadge(evalMap.get(`${n.level.toLowerCase()}|${n.evalKey}`))}
        </button>
        {n.agentKey && <button type="button" className="fa-tn-w" title={`Write to this ${n.level} agent`} onClick={() => writeTo(n)}>✎</button>}
      </div>
      {isOpen(n.id) && (n.kids.length ? n.kids.map((k) => renderNode(k, depth + 1)) : n.csps.map((c) => cspButton(c, 10 + (depth + 1) * 12)))}
    </div>
  );

  const send = () => {
    if (!businessId || !meId || !agent || !text.trim() || busy) return;
    const sent = text;
    setBusy(true);
    setPending(sent); // shown at once: the agent takes a few seconds to decide what to pass down
    setText('');
    apiRequest('/agent/feed/chat', { method: 'POST', query: { businessId }, body: { businessId, meId, agent, message: sent } })
      .then(() => { loadThread(); loadCsp(); })
      .catch((e) => { setText(sent); setError(e.message); })
      .finally(() => { setBusy(false); setPending(null); });
  };

  if (!businessId) return <div className="cd cd-light"><div className="cd-empty">{picker}Pick a business first.</div></div>;
  if (error && !rms) return <div className="cd cd-light"><div role="alert" className="cd-error">{picker}Could not load: {error}</div></div>;
  if (!rms) return <div className="cd cd-light"><div className="cd-skel" aria-busy="true"><i /><i /></div></div>;

  const effNodeKey = (level: string, c: CspAgents['csp']) => {
    const lho = c.lho || 'unmapped';
    const rbo = c.rbo || 'unverified';
    const l = level.toLowerCase();
    return l === 'lho' ? `lho|${lho}` : l === 'rbo' ? `rbo|${lho}|${rbo}` : l === 'branch' ? `branch|${lho}|${rbo}|${c.branch_code || 'unmapped'}` : `rm|${c.rm}`;
  };
  const effKeyFor = (key: string | null): [string, string] | null => {
    if (!view) return null;
    const lho = view.csp.lho || 'unmapped';
    const rbo = view.csp.rbo || 'unverified';
    const m = key ? /^(lho|rbo|branch|rm):(.+)$/.exec(key) : null;
    if (!m) return ['csp', view.csp.code];
    if (m[1] === 'lho') return ['lho', lho];
    if (m[1] === 'rbo') return ['rbo', `${lho}|${rbo}`];
    if (m[1] === 'branch') return ['branch', `${lho}|${rbo}|${view.csp.branch_code || 'unmapped'}`];
    return ['rm', m[2]];
  };
  const effRef = effKeyFor(agent);
  const ownEff = agent && !/^(lho|rbo|branch|rm):/.test(agent) ? effAgents[agent] || null : null;
  const effNode = effRef ? evalMap.get(`${effRef[0]}|${effRef[1]}`) || null : null;
  const effTitle = !effRef ? '' : effRef[0] === 'csp' ? view?.csp.name : `${effRef[0].toUpperCase()} ${effNode?.name ?? ''} (all ${effNode?.csps ?? 0} CSPs under it)`;
  const upperCur = view?.upper.find((u) => u.key && u.key === agent) || null;
  const ownCur = view?.agents.find((a) => a.key === agent) || null;
  const ownCur0 = ownCur;
  const cur = upperCur ? { label: upperCur.label, title: `${upperCur.label} · ${upperCur.name}` } : ownCur ? { label: ownCur.label, title: `${view!.csp.name}'s ${ownCur.label}` } : null;
  const scopeNote = upperCur
    ? `This ${upperCur.level} agent is shared: a note here applies to all ${upperCur.covers} CSP${upperCur.covers === 1 ? '' : 's'} under ${upperCur.name}.`
    : `Saved to this CSP's ${ownCur?.label ?? 'agent'} thread only.`;

  return (
    <div className="cd cd-light fa-page" data-testid="feed-agent-page">
      <header className="cd-bar">
        <div>
          <h1>Feed agent</h1>
          <div className="cd-bar-sub">Pick a CSP, click an agent, write to it.</div>
        </div>
        <div className="cd-bar-space" />
        {picker}
      </header>
      {evalTop && evalTop.business && (
        <Card className="fa-strip" testid="feed-strip">
          <span><b>All agents so far:</b> {evalTop.business.sent} messages sent. {evalTop.business.matured} are a week old or more, so we can see what happened.</span>
          <span>{evalTop.business.acted_rate === null ? 'Too early to tell.' : `After ${evalTop.business.acted_rate}% of them the CSP's number went up. In weeks with no message it went up ${evalTop.business.baseline_rate}% of the time (${liftText(evalTop.business)}).`}</span>
          <span className="mute">{evalTop.last_run ? `Checked on ${new Date(evalTop.last_run.finished_at || 0).toLocaleString()}` : ''}</span>
          <button type="button" className="cd-link-btn" onClick={judgeNow} disabled={judging}>{judging ? 'Refreshing…' : 'Refresh results'}</button>
        </Card>
      )}
      {evalTop && evalTop.business && (
        <Card className="fa-rep" testid="feed-report">
          <details>
            <summary>Full report: each kind of message, and when results were last checked</summary>
            <table>
              <thead><tr><th>Agent</th><th>Message</th><th>Sent</th><th>Result known</th><th>Number went up afterwards</th></tr></thead>
              <tbody>{evalTop.versions.map((v) => (<tr key={v.template}><td>{v.agent || ''}</td><td><code>{v.template}</code></td><td>{v.sent}</td><td>{v.matured}</td><td>{v.acted_rate === null ? '–' : `${v.acted_rate}%`}</td></tr>))}</tbody>
            </table>
            <table>
              <thead><tr><th>Checked on</th><th>Status</th><th>Time taken</th><th>CSPs</th><th>Messages</th></tr></thead>
              <tbody>{(evalTop.runs || []).map((r) => (<tr key={r.id}><td>{new Date(r.finished_at || r.started_at || 0).toLocaleString()}</td><td>{r.status}</td><td>{r.duration_ms === null ? '–' : `${(r.duration_ms / 1000).toFixed(1)} s`}</td><td>{r.csps ?? '–'}</td><td>{r.messages ?? '–'}</td></tr>))}</tbody>
            </table>
          </details>
        </Card>
      )}
      {evalTop && !evalTop.business && (
        <Card className="fa-strip" testid="feed-strip">
          <span>Results have not been checked yet.</span>
          <button type="button" className="cd-link-btn" onClick={judgeNow} disabled={judging}>{judging ? 'Checking…' : 'Check now'}</button>
        </Card>
      )}
      <div className="fa">
        <Card className="fa-list">
          <input className="fa-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search CSP, code, RM, branch, RBO or LHO" aria-label="Search CSPs" />
          <div className="fa-group" role="group" aria-label="List view">
            <button type="button" className={mode === 'tree' ? 'on' : ''} onClick={() => setMode('tree')}>LHO › RBO › Branch</button>
            <button type="button" className={mode === 'rm' ? 'on' : ''} onClick={() => setMode('rm')}>By RM</button>
          </div>
          <div className="fa-scroll" data-testid="feed-csp-list">
            {mode === 'tree' && tree.map((n) => renderNode(n, 0))}
            {mode === 'rm' && byRm.map(([rm, csps]) => (
              <div key={rm}>
                <div className="fa-rm">{rm} · {csps.length}</div>
                {csps.map((c) => cspButton(c, 8))}
              </div>
            ))}
            {!filtered.length && <div className="fa-none">No CSP matches.</div>}
          </div>
        </Card>

        <div className="fa-main">
          {!meId && <div className="cd-empty">← Choose a CSP to see the agents working for it.</div>}
          {meId && !view && <div className="cd-skel" aria-busy="true"><i /><i /></div>}
          {view && (
            <>
              <div className="fa-who">
                <span className="efd-avatar" style={{ background: 'var(--cd-blue, #0a84c6)' }} aria-hidden="true">{view.csp.name.replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase()}</span>
                <div><h2>{view.csp.name}</h2><div className="code">{view.csp.code}</div></div>
              </div>
              <Card className="fa-trace" testid="feed-trace" title="How fed messages reached this CSP">
                {trace === null ? <div className="fa-none">Loading…</div> : trace.length === 0 ? (
                  <div className="fa-none">Nothing has been fed to {view.csp.name} yet. When you feed a message, every step it takes down the hierarchy to this CSP is shown here.</div>
                ) : trace.map((j) => (
                  <div key={`${j.feed_id}-${j.csp_code}`} className="fa-journey" data-testid="feed-journey">
                    <div className="fa-journey-head"><b>“{j.message}”</b><span className={`fa-state fa-state--${j.state}`}>{STATE_WORDS[j.state] ?? j.state}</span></div>
                    <ol className="fa-hops">
                      {j.hops.map((h) => (
                        <li key={h.step} className={`fa-hop fa-hop--${h.event}`}>
                          <span className="fa-hop-dot" aria-hidden="true" />
                          <span><b>{h.agent ?? EVENT_WORDS[h.event] ?? h.event}</b>{h.detail ? ` — ${h.detail}` : ''}<span className="fa-hop-at"> {new Date(h.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </Card>
              <Card className="fa-sent" testid="feed-sent">
                <button type="button" className="fa-sent-h" onClick={() => setShowSent((v) => !v)} aria-expanded={showSent}>
                  <span>{showSent ? '▾' : '▸'}</span>
                  {sentMsgs === null ? <span>Messages: loading…</span> : (
                    <span><b>{sentMsgs.sent}</b> message{sentMsgs.sent === 1 ? '' : 's'} sent to {view.csp.name}{sentMsgs.total > sentMsgs.sent ? `, ${sentMsgs.total - sentMsgs.sent} more planned or held` : ''}. Click to open them.</span>
                  )}
                </button>
                {showSent && sentMsgs && (
                  <div className="fa-sent-list">
                    {sentMsgs.items.length === 0 && <div className="fa-none">No message has been made for this CSP yet.</div>}
                    {sentMsgs.items.map((m) => {
                      const stCls: Tone = m.sent ? 'good' : m.status.includes('fail') || m.withheld_reason ? 'bad' : 'warn';
                      const stTxt = m.sent ? 'sent' : m.withheld_reason ? `held: ${m.withheld_reason.replace(/_/g, ' ')}` : m.status.replace(/_/g, ' ');
                      return (
                        <div key={`${m.kind}-${m.id}`}>
                          <button type="button" className={`fa-sm${rawId === m.id ? ' on' : ''}`} onClick={() => setRawId(rawId === m.id ? null : m.id)} data-testid="feed-sent-item">
                            <span className="d">{m.date}</span>
                            <span className="fa-ver">{m.template}{m.version && !m.template.includes(m.version) ? ` · ${m.version}` : ''}</span>
                            <span className="t">{m.text.replace(/\s+/g, ' ')}</span>
                            <Badge tone={stCls}>{stTxt}</Badge>
                          </button>
                          {rawId === m.id && (
                            <div className="fa-raw" data-testid="feed-raw">
                              <div className="fa-raw-top">
                                <b>{m.template}</b>
                                {m.version && <span className="fa-ver">{m.version}</span>}
                                <span>{m.channel}</span>
                                <span>{m.date}</span>
                                <Badge tone={stCls}>{stTxt}</Badge>
                                {m.shape && <span className="cd-text">shape: {m.shape}</span>}
                              </div>
                              <pre>{m.text}</pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>

              {ownEff && ownCur0 && (
                <Card className="fa-eff" testid="feed-eff-agent" title={`How it is doing: ${ownCur0.label}`}>
                  <div className="fa-eff-grid">
                    <div><b>{ownEff.sent}</b><span>{agent === 'focus' ? 'choices made' : agent === 'insights' ? 'times it gave advice' : 'messages sent'}</span></div>
                    <div><b>{ownEff.matured}</b><span>result already known (done a week or more ago)</span></div>
                    <div><b>{ownEff.acted_rate === null ? '–' : `${ownEff.acted_rate}%`}</b><span>number went up afterwards</span></div>
                    <div><b>{ownEff.baseline_rate === null || ownEff.sent === 0 ? '–' : `${ownEff.baseline_rate}%`}</b><span>went up in weeks with no message</span></div>
                    <div><b>{ownEff.lift === null ? '–' : `${ownEff.lift > 0 ? '+' : ''}${ownEff.lift}`}</b><span>points better (+) or worse (−)</span></div>
                  </div>
                  <p>{ownEff.what}{ownEff.failed ? ` ${ownEff.failed} failed to send.` : ''}{ownEff.sent === 0 ? ' This agent did nothing for this CSP in the last 5 weeks, so there is nothing to check.' : ownEff.baseline_rate === null ? ' We cannot compare: something went out every week, so there is no week without a message to compare with.' : ''}</p>
                  {ownEff.events.length > 0 && (
                    <div style={{ marginTop: 8 }} data-testid="feed-eff-events">
                      {ownEff.events.map((e) => (
                        <div className="fa-ev" key={`${e.at}-${e.label}`}>
                          <span className="d">{new Date(e.at).toISOString().slice(0, 10)}</span>
                          <span className={`o ${e.status}`}>{e.status === 'worked' ? 'went up afterwards' : e.status === 'no' ? 'no change' : 'too new to tell'}</span>
                          <span className="cd-text">{e.label || ''}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              )}
              {effNode && !ownEff && (
                <Card className="fa-eff" testid="feed-eff" title={`How it is doing: ${effTitle}`}>
                  <div className="fa-eff-grid">
                    <div><b>{effNode.sent}</b><span>messages sent</span></div>
                    <div><b>{effNode.matured}</b><span>result already known (sent a week or more ago)</span></div>
                    <div><b>{effNode.acted_rate === null ? '–' : `${effNode.acted_rate}%`}</b><span>number went up afterwards</span></div>
                    <div><b>{effNode.baseline_rate === null ? '–' : `${effNode.baseline_rate}%`}</b><span>went up in weeks with no message</span></div>
                    <div><b>{effNode.lift === null ? '–' : `${effNode.lift > 0 ? '+' : ''}${effNode.lift}`}</b><span>points better (+) or worse (−)</span></div>
                  </div>
                  <p>{effNode.matured === 0 ? 'No message is a week old yet, so we cannot see a result.' : `Compared with weeks with no message, this is ${liftText(effNode)}.`}{effNode.failed ? ` ${effNode.failed} failed to send.` : ''}</p>
                </Card>
              )}

              <Card title="Where this CSP sits" right={<span className="cd-text">click a level to write to it</span>}>
              <div className="fa-hier" data-testid="feed-hierarchy">
                {view.upper.map((u) => (
                  <React.Fragment key={u.level}>
                    <button type="button" disabled={!u.key} className={`fa-up${u.key && u.key === agent ? ' on' : ''}${u.key ? '' : ' off'}`} onClick={() => u.key && setAgent(u.key)} data-testid={`feed-up-${u.level.toLowerCase()}`}>
                      {u.key && corner(evalMap.get(effNodeKey(u.level, view.csp)), true)}
                      <small>{u.label}</small>
                      <b>{u.name || 'Not mapped'}</b>
                      <em>{u.key ? `covers ${u.covers} CSP${u.covers === 1 ? '' : 's'}${u.note ? ` · ${u.note}` : ''}` : u.note || 'no mapping yet'}</em>
                      {u.messages > 0 && <span className="fa-badge" title="messages in this thread">{u.messages}</span>}
                    </button>
                    <span className="fa-arrow">→</span>
                  </React.Fragment>
                ))}
                <div className="fa-up me">
                  <small>This CSP</small>
                  <b>{view.csp.name}</b>
                  <em>{view.csp.code}</em>
                </div>
              </div>
              </Card>

              <Card title="This CSP's product agents (one per product)">
              <div className="fa-pgrid" data-testid="feed-products">
                {view.agents.filter((a) => a.kind === 'product').map((a) => (
                  <button key={a.key} type="button" className={`fa-node${a.key === agent ? ' on' : ''}`} onClick={() => setAgent(a.key)} data-testid={`feed-agent-${a.key}`}>
                    {corner(effAgents[a.key])}
                    <b><span className="fa-dot" />{a.label}</b>
                    <span className="n">{a.headline}</span>
                    <em>{a.detail}</em>
                    {a.messages > 0 && <span className="fa-badge" title="messages in this thread">{a.messages}</span>}
                  </button>
                ))}
              </div>
              </Card>

              <Card title="Then one agent each, for this CSP">
              <div className="fa-flow" data-testid="feed-flow">
                {view.agents.filter((a) => a.kind !== 'product').map((a, i, arr) => (
                  <React.Fragment key={a.key}>
                    <button type="button" className={`fa-node${a.key === agent ? ' on' : ''}`} onClick={() => setAgent(a.key)} data-testid={`feed-agent-${a.key}`}>
                      {corner(effAgents[a.key])}
                      <b><span className="fa-dot" />{a.label}</b>
                      <span className="n">{a.headline}</span>
                      {a.detail && <em>{a.detail}</em>}
                      {a.messages > 0 && <span className="fa-badge" title="messages in this thread">{a.messages}</span>}
                    </button>
                    {i < arr.length - 1 && <span className="fa-arrow">→</span>}
                  </React.Fragment>
                ))}
              </div>
              <div className="fa-loop">Insights Agent hands findings back to CSP Focus Agent, which updates the plan</div>
              </Card>

              <Card className="fa-chat" testid="feed-chat">
                {!cur && <div className="fa-chat-empty">Click an agent above (LHO, RBO, Branch, RM or this CSP's own) to write to it.</div>}
                {cur && (
                  <>
                    <h3>Message {cur.title}</h3>
                    <div className="fa-msgs">
                      {msgs.length === 0 && <div className="empty">Nothing yet. Write the first instruction or note for this agent.</div>}
                      {msgs.map((m) => (
                        <div key={m.id} className={`fa-m ${m.role}`}>{m.role === 'agent' && <em className="fa-from">{cur.label} · answered from real data</em>}{m.body}<small>{new Date(m.created_at).toLocaleString()}</small></div>
                      ))}
                      {pending !== null && (
                        <>
                          <div className="fa-m operator" data-testid="feed-pending-sent">{pending}<small>sending…</small></div>
                          <div className="fa-m agent" data-testid="feed-pending" aria-live="polite"><em className="fa-from">{cur.label}</em>Deciding what to pass down… this takes a few seconds.</div>
                        </>
                      )}
                      <div ref={endRef} />
                    </div>
                    <div className="fa-send">
                      <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Write to ${cur.label}…`} data-testid="feed-input" aria-label={`Message to ${cur.label}`}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
                      <button type="button" disabled={busy || !text.trim()} onClick={send} data-testid="feed-send">Send</button>
                    </div>
                    <div className="fa-hint">{scopeNote} The agent answers from the real numbers. Free-form AI answers start once the AI key is connected.</div>
                  </>
                )}
              </Card>
              {error && <div role="alert" className="cd-error">{error}</div>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default FeedAgentPage;
