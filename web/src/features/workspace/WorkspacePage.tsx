import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import './workspace.css';

interface Biz { id: string; external_ref: string; name: string; status: string; sessions: number; running: number; pending: number }
interface SessionRow { id: string; business_id: string | null; title: string; updated_at: number; running: number; pending: number }
interface Attachment { id: string; name: string; mime: string; size: number }
interface Msg { id: string; role: 'user' | 'assistant'; text: string; created_at: number; attachments?: Attachment[] }
interface Picked { name: string; mime: string; size: number; data: string }
interface Step { id: string; seq: number; kind: 'note' | 'lookup' | 'proposal' | 'artifact' | 'error'; title: string; detail: string | null; status: 'running' | 'done' | 'failed'; started_at: number; ended_at: number | null }
interface Run { id: string; status: 'running' | 'done' | 'failed'; started_at: number; finished_at: number | null; error: string | null; steps: Step[] }
interface Proposal { id: string; summary: string; status: 'pending' | 'applied' | 'rejected' | 'failed'; result: string | null; created_at: number }
interface ArtifactRow { id: string; title: string; kind: 'markdown' | 'html' }
type Access = 'view' | 'ask' | 'suggest' | 'full';
interface Member { kind: 'login' | 'guest'; email: string; access: Access; role?: string; last_opened_at?: number | null }

// What each level lets a person do, in plain words (the same words the invite email uses).
const ACCESS_LABEL: Record<Access, string> = {
  view: 'View only',
  ask: 'Ask questions',
  suggest: 'Ask + suggest changes',
  full: 'Full (approve + invite) — needs a TARA login',
};
const ACCESS_SHORT: Record<Access, string> = { view: 'View only', ask: 'Can ask', suggest: 'Can suggest', full: 'Full' };
const RANK: Record<Access, number> = { view: 0, ask: 1, suggest: 2, full: 3 };
const atLeast = (a: Access | undefined, min: Access) => a !== undefined && RANK[a] >= RANK[min];
interface InviteEmail { id: string; to_email: string; status: 'pending' | 'sending' | 'sent' | 'failed'; detail: string | null }
interface SessionView { session: SessionRow; access?: Access; messages: Msg[]; runs: Run[]; proposals: Proposal[]; artifacts: ArtifactRow[]; members: Member[]; invite_emails?: InviteEmail[] }

const MAIL_LABEL: Record<InviteEmail['status'], string> = { pending: 'queued — goes out within a few minutes', sending: 'sending now…', sent: 'email sent', failed: 'email could not be sent' };

const NEW_BUSINESS = '__new__';
const KIND_ICON: Record<Step['kind'], string> = { note: '💭', lookup: '🔎', proposal: '✋', artifact: '📄', error: '⚠️' };

type Item =
  | { t: number; kind: 'msg'; msg: Msg }
  | { t: number; kind: 'run'; run: Run }
  | { t: number; kind: 'proposal'; proposal: Proposal };

const MAX_FILES = 4;
const MAX_FILE_MB = 5;
const OK_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'txt', 'csv', 'md', 'json'];
const sizeText = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileIcon = (mime: string) => (mime.startsWith('image/') ? '🖼️' : mime === 'application/pdf' ? '📕' : '📄');
const readAsBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(new Error(`Could not read ${f.name}.`));
  r.readAsDataURL(f);
});

function timeText(ms: number) {
  return new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function RunCard({ run }: { run: Run }) {
  const running = run.status === 'running';
  const [open, setOpen] = useState(true); // the log is open: what was done is on the page, not behind a click (the header folds it)
  const looks = run.steps.filter((s) => s.kind === 'lookup').length;
  const asks = run.steps.filter((s) => s.kind === 'proposal').length;
  const parts = [looks ? `ran ${looks} lookup${looks === 1 ? '' : 's'}` : '', asks ? `asked for ${asks} approval${asks === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  const label = running ? `Working… ${run.steps.length} step${run.steps.length === 1 ? '' : 's'} so far` : run.status === 'failed' ? 'Stopped — see what happened' : (run.steps.length ? `Ran ${run.steps.length} command${run.steps.length === 1 ? '' : 's'}${parts ? ` · ${parts}` : ''}` : 'Answered without looking anything up');
  return (
    <div className={`ws-run ${run.status}`} data-testid="ws-run">
      <button type="button" className="ws-run-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`ws-dot ${run.status}`} />
        <b>{label}</b>
        <span className="ws-chev">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <ol className="ws-steps">
          {run.steps.map((s) => (
            <li key={s.id} className={`ws-step ${s.status} ${s.kind}`} data-testid="ws-step">
              <span className="ws-step-icon">{s.status === 'running' ? <i className="ws-spin" /> : KIND_ICON[s.kind]}</span>
              <div>
                <details className="ws-step-more">
                  <summary className="ws-step-title">{s.title}</summary>
                  {s.detail && <pre className="ws-step-detail">{s.detail}</pre>}
                </details>
                {s.detail && <div className="ws-step-first">⎿ {s.detail.split(/\r?\n/)[0].slice(0, 140)}</div>}
              </div>
            </li>
          ))}
          {running && run.steps.length === 0 && <li className="ws-step running"><span className="ws-step-icon"><i className="ws-spin" /></span><div>Starting…</div></li>}
        </ol>
      )}
    </div>
  );
}

type ActKind = 'plan' | 'rm_calls' | 'ai_calls';
interface PlanDay { day: string; messages: number; states: Array<{ channel: string; status: string; n: number }>; plans: Record<string, number> }
interface PlanMsg { id: string; csp: string; code: string; channel: string; status: string; day: string; sent_at: number | null; logic: string | null; text: string; because: string | null; held: string | null; error: string | null; plan: string | null; plan_version: number | null }
interface RmDay { day: string; calls: number; outcomes_recorded: number; rms: number; items: Array<{ rm: string; code: string; csp: string; priority: string; rank: number; why: string[]; say: string[]; outcome: string; note: string | null }> }
interface AiDay { id: string; day: string; circle: string; login_date: string; says: string; status: string; by: string; campaign: string | null; counts: Record<string, number>; results_back: number; calls: Array<{ csp: string; code: string; branch: string | null; scheme: string; status: string; detail: string | null; handed_at: number | null; result: unknown }> }
interface ActivityData { kind: ActKind; today: string; days: Array<PlanDay | RmDay | AiDay>; messages?: PlanMsg[] }
const STATE_WORDS: Record<string, string> = { included_in_export: 'handed to the sender', planned: 'lined up', sent: 'sent', send_failed: 'failed', withheld: 'held back' };
const ACT_LABEL: Record<ActKind, string> = { plan: 'Plan and messages', rm_calls: 'RM calls', ai_calls: 'AI calling' };

/** The plan of a business and what has been done, in three lists chosen from a dropdown; click a day to see what is in it, click a row to see why. */
function BusinessActivity({ businessId, name }: { businessId: string; name: string }) {
  const [kind, setKind] = useState<ActKind>('plan');
  const [day, setDay] = useState<string | null>(null);
  const [data, setData] = useState<ActivityData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setErr(null);
    apiRequest<ActivityData>(`/workspace/businesses/${businessId}/activity`, { query: { kind, ...(kind === 'plan' && day ? { day } : {}) } as Record<string, string> })
      .then(setData).catch((e: Error) => setErr(e.message));
  }, [businessId, kind, day]);
  const today = data?.today;
  return (
    <div className="ws-plan" data-testid="ws-business-activity">
      <header className="ws-head">
        <div><h2>{name}</h2><small>What is planned and what was done</small></div>
        <label className="ws-pick-kind">Show <select value={kind} onChange={(e) => { setKind(e.target.value as ActKind); setDay(null); setData(null); }} aria-label="What to show" data-testid="ws-activity-kind">
          {(Object.keys(ACT_LABEL) as ActKind[]).map((k) => <option key={k} value={k}>{ACT_LABEL[k]}</option>)}
        </select></label>
      </header>
      {err && <div className="ws-error" role="alert">{err}</div>}
      {!data && !err && <div className="ws-hint">Loading…</div>}
      {data && data.days.length === 0 && <div className="ws-hint" data-testid="ws-activity-empty">Nothing {kind === 'plan' ? 'planned or sent' : kind === 'rm_calls' ? 'planned for RM calls' : 'scheduled for AI calling'} in this period.</div>}
      {data && kind === 'plan' && (data.days as PlanDay[]).map((d) => (
        <section key={d.day} className={`ws-card ws-dayrow${day === d.day ? ' open' : ''}`} data-testid="ws-plan-day">
          <button type="button" className="ws-dayhead" aria-expanded={day === d.day} onClick={() => setDay(day === d.day ? null : d.day)}>
            <b>{d.day}{d.day === today ? ' (today)' : d.day > (today ?? '') ? ' (coming)' : ''}</b>
            <span>{Object.entries(d.plans).map(([s, n]) => `${n} plan${n === 1 ? '' : 's'} ${s}`).join(', ') || 'no plan recorded'}</span>
            <span>{d.messages} message{d.messages === 1 ? '' : 's'}: {d.states.map((s) => `${s.n} ${s.channel} ${STATE_WORDS[s.status] ?? s.status}`).join(' · ')}</span>
            <span className="ws-chev">{day === d.day ? '▾' : '▸'}</span>
          </button>
          {day === d.day && (
            <ul className="ws-rows">
              {(data.messages ?? []).length === 0 && <li className="ws-mute">Loading the messages…</li>}
              {(data.messages ?? []).map((m) => (
                <li key={m.id}><details>
                  <summary><b>{m.csp}</b> · {m.channel} · {STATE_WORDS[m.status] ?? m.status}{m.sent_at ? ` · ${timeText(m.sent_at)}` : ''} — {m.text.slice(0, 90)}</summary>
                  <div className="ws-detail">
                    <div>{m.text}</div>
                    {m.because && <div><b>Because</b> {m.because}</div>}
                    {m.plan && <div><b>The plan{m.plan_version ? ` (v${m.plan_version})` : ''}:</b> {m.plan}</div>}
                    {m.logic && <div><b>Made by</b> {m.logic}</div>}
                    {m.held && <div className="ws-warn">Held back: {m.held}</div>}
                    {m.error && <div className="ws-warn">Error: {m.error}</div>}
                  </div>
                </details></li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {data && kind === 'rm_calls' && (data.days as RmDay[]).map((d) => (
        <section key={d.day} className="ws-card ws-dayrow" data-testid="ws-rm-day">
          <details open={d.day === today}>
            <summary className="ws-dayhead"><b>{d.day}{d.day === today ? ' (today)' : ''}</b><span>{d.calls} call{d.calls === 1 ? '' : 's'} planned for {d.rms} RM{d.rms === 1 ? '' : 's'}</span><span>{d.outcomes_recorded} outcome{d.outcomes_recorded === 1 ? '' : 's'} recorded</span></summary>
            <ul className="ws-rows">{d.items.map((c) => (
              <li key={c.code}><details>
                <summary><b>{c.rm}</b> → {c.csp} · {c.priority} · {c.outcome}</summary>
                <div className="ws-detail">
                  {c.why.length > 0 && <div><b>Why call:</b> {c.why.join(' · ')}</div>}
                  {c.say.length > 0 && <div><b>What to say:</b> {c.say.join(' · ')}</div>}
                  {c.note && <div><b>Note:</b> {c.note}</div>}
                </div>
              </details></li>
            ))}</ul>
          </details>
        </section>
      ))}
      {data && kind === 'ai_calls' && (data.days as AiDay[]).map((d) => (
        <section key={d.id} className="ws-card ws-dayrow" data-testid="ws-ai-day">
          <details open={d.day === today}>
            <summary className="ws-dayhead"><b>{d.day}{d.day === today ? ' (today)' : ''} · {d.circle}</b><span>{d.status}{d.campaign ? ` · ${d.campaign}` : ''}</span><span>{Object.entries(d.counts).map(([s, n]) => `${n} ${s}`).join(' · ') || 'no calls planned'} · {d.results_back} result{d.results_back === 1 ? '' : 's'} back</span></summary>
            <div className="ws-detail"><div><b>The AI says:</b> {d.says}</div><div><b>Login day:</b> {d.login_date}</div></div>
            <ul className="ws-rows">{d.calls.map((c) => (
              <li key={c.code}><details>
                <summary><b>{c.csp}</b> · {c.scheme} · {c.status}</summary>
                <div className="ws-detail">
                  {c.branch && <div><b>Branch:</b> {c.branch}</div>}
                  {c.detail && <div>{c.detail}</div>}
                  <div><b>Result from the voice platform:</b> {c.result ? JSON.stringify(c.result) : 'none yet'}</div>
                </div>
              </details></li>
            ))}</ul>
          </details>
        </section>
      ))}
    </div>
  );
}

/** Beside the chat: what the agent is working with and has done in this conversation (the same facts the chat shows, gathered in one place). */
/** A card with a title and a chevron that folds it, like the panels beside a Claude conversation. */
function PanelCard({ title, testid, children, startOpen = true }: { title: string; testid?: string; children: React.ReactNode; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <section className="ws-card" data-testid={testid}>
      <button type="button" className="ws-card-head" onClick={() => setOpen(!open)} aria-expanded={open}><span>{title}</span><span className="ws-chev">{open ? '▾' : '▸'}</span></button>
      {open && <div className="ws-card-body">{children}</div>}
    </section>
  );
}

const CONTEXT_WINDOW = 200_000; // tokens: the window the agent reads in one go (an estimate, shown as one)
const tok = (chars: number) => Math.ceil(chars / 4);
const kfmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Beside the chat: what the agent is working with and has done in this conversation (the same facts the chat shows, gathered in one place). */
function ActivityPanel({ view, bizName, onOpenArtifact }: { view: SessionView; bizName: string | null; onOpenArtifact: (id: string) => void }) {
  const [moreOut, setMoreOut] = useState(false);
  const steps = view.runs.flatMap((r) => r.steps);
  const used = new Map<string, number>();
  for (const st of steps) if (st.kind === 'lookup' || st.kind === 'proposal') used.set(`${KIND_ICON[st.kind]} ${st.title}`, (used.get(`${KIND_ICON[st.kind]} ${st.title}`) ?? 0) + 1);
  const files = view.messages.reduce((n, m) => n + (m.attachments?.length ?? 0), 0);
  const running = view.runs.find((r) => r.status === 'running');
  const last = view.runs[view.runs.length - 1];
  // how much of the agent's window this conversation takes, by part: the words said, what the lookups returned, what was proposed
  const parts = [
    { key: 'Messages', color: '#2f7fe4', tokens: tok(view.messages.reduce((n, m) => n + m.text.length, 0)) },
    { key: 'Tool results', color: '#f08a3c', tokens: tok(steps.reduce((n, st) => n + (st.detail ?? '').length + st.title.length, 0)) },
    { key: 'Proposals', color: '#1fae8e', tokens: tok(view.proposals.reduce((n, pr) => n + pr.summary.length, 0)) },
  ];
  const total = parts.reduce((n, x) => n + x.tokens, 0);
  const pct = (n: number) => `${Math.max(0, Math.round((n / CONTEXT_WINDOW) * 1000) / 10)}%`;
  const outputs = [
    ...view.artifacts.map((a) => ({ key: `a${a.id}`, node: <button type="button" className="ws-link" onClick={() => onOpenArtifact(a.id)}>📄 {a.title}</button>, tag: a.kind })),
    ...view.proposals.map((pr) => ({ key: `p${pr.id}`, node: <span title={pr.summary}>✋ {pr.summary.slice(0, 44)}{pr.summary.length > 44 ? '…' : ''}</span>, tag: pr.status === 'pending' ? 'waiting' : pr.status })),
  ];
  const shown = moreOut ? outputs : outputs.slice(0, 5);
  return (
    <aside className="ws-activity" data-testid="ws-activity" aria-label="What the agent is doing">
      <PanelCard title="Environment">
        <div className="ws-env">🏢 <b>{bizName ?? 'None (new)'}</b></div>
        <div className="ws-env">🔑 Your access <b>{view.access ?? 'full'}</b></div>
        <div className="ws-env">🤖 Agent <b className={running ? 'ws-live' : ''}>{running ? '● working now' : last ? (last.status === 'failed' ? 'last run stopped' : 'idle') : 'idle'}</b></div>
      </PanelCard>
      <PanelCard title="Context" testid="ws-context">
        <div className="ws-kv"><span>{pct(total)} used</span><b>~{kfmt(total)} / {kfmt(CONTEXT_WINDOW)} tokens (estimate)</b></div>
        <div className="ws-bar" aria-hidden="true">{parts.map((x) => <i key={x.key} style={{ width: `${Math.min(100, (x.tokens / CONTEXT_WINDOW) * 100)}%`, background: x.color }} />)}</div>
        <ul className="ws-legend">
          {parts.map((x) => <li key={x.key}><i style={{ background: x.color }} /><span>{x.key}</span><em>{kfmt(x.tokens)}</em><b>{pct(x.tokens)}</b></li>)}
          <li><i style={{ background: '#d5dbe3' }} /><span>Free space</span><em>{kfmt(Math.max(0, CONTEXT_WINDOW - total))}</em><b>{pct(Math.max(0, CONTEXT_WINDOW - total))}</b></li>
        </ul>
        <div className="ws-kv"><span>Files you attached</span><b>{files}</b></div>
        <div className="ws-kv"><span>Runs / steps</span><b>{view.runs.length} / {steps.length}</b></div>
      </PanelCard>
      <PanelCard title="Tools used" testid="ws-tools-used">
        {used.size === 0 ? <div className="ws-mute">None yet. Ask something and each lookup appears here.</div>
          : <ul>{[...used.entries()].map(([k, n]) => <li key={k}><span>{k}</span><b>{n}×</b></li>)}</ul>}
      </PanelCard>
      <PanelCard title="Outputs" testid="ws-outputs">
        {outputs.length === 0 ? <div className="ws-mute">Documents and changes you can approve show here.</div> : (
          <>
            <ul>{shown.map((o) => <li key={o.key}>{o.node}<b>{o.tag}</b></li>)}</ul>
            {outputs.length > 5 && <button type="button" className="ws-link ws-more" onClick={() => setMoreOut(!moreOut)}>{moreOut ? 'Show less' : 'Show more'}</button>}
          </>
        )}
      </PanelCard>
    </aside>
  );
}

function ProposalCard({ p, onDecide, busy, canDecide }: { p: Proposal; onDecide: (id: string, approve: boolean) => void; busy: boolean; canDecide: boolean }) {
  return (
    <div className={`ws-proposal ${p.status}`} data-testid="ws-proposal">
      <div className="ws-proposal-tag">{p.status === 'pending' ? 'Waiting for your OK' : p.status === 'applied' ? 'Done' : p.status === 'rejected' ? 'You said no' : 'Could not be done'}</div>
      <div className="ws-proposal-text">{p.summary}</div>
      {p.status === 'failed' && p.result && <div className="ws-proposal-note">{p.result}</div>}
      {p.status === 'pending' && !canDecide && <div className="ws-proposal-note">Waiting for someone with full access to approve this.</div>}
      {p.status === 'pending' && canDecide && (
        <div className="ws-proposal-actions">
          <button type="button" className="ws-btn primary" disabled={busy} onClick={() => onDecide(p.id, true)}>Approve</button>
          <button type="button" className="ws-btn" disabled={busy} onClick={() => onDecide(p.id, false)}>Don’t do it</button>
        </div>
      )}
    </div>
  );
}

function ArtifactViewer({ id, onClose }: { id: string; onClose: () => void }) {
  const [a, setA] = useState<{ title: string; kind: string; content: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    apiRequest<{ title: string; kind: string; content: string }>(`/workspace/artifacts/${id}`).then(setA).catch((e: Error) => setErr(e.message));
  }, [id]);
  return (
    <div className="ws-artifact-view" data-testid="ws-artifact-view">
      <div className="ws-artifact-bar"><b>{a?.title ?? 'Opening…'}</b><button type="button" className="ws-btn" onClick={onClose}>Close</button></div>
      {err && <div className="ws-error">{err}</div>}
      {a && (a.kind === 'html'
        ? <iframe title={a.title} sandbox="" srcDoc={a.content} className="ws-artifact-frame" />
        : <pre className="ws-artifact-text">{a.content}</pre>)}
    </div>
  );
}

export function WorkspacePage({ guest = false }: { guest?: boolean } = {}) {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [selected, setSelected] = useState<string | null>(null); // business id or NEW_BUSINESS
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [view, setView] = useState<SessionView | null>(null);
  const [draft, setDraft] = useState('');
  const [picked, setPicked] = useState<Picked[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [openArtifact, setOpenArtifact] = useState<string | null>(null);
  const [showPlan, setShowPlan] = useState(false); // the plan and what was done for the picked business, instead of a conversation
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteAccess, setInviteAccess] = useState<Access>('ask');
  const [inviteMsg, setInviteMsg] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const stuck = useRef(true); // the reader is at the bottom of the conversation, so new things scroll into view; once they scroll up to read, the page leaves them alone

  const loadBusinesses = useCallback(() => apiRequest<{ data: Biz[] }>('/workspace/businesses').then((r) => setBusinesses(r.data)).catch((e: Error) => setError(e.message)), []);
  const loadSessions = useCallback((biz: string | null) => {
    if (!biz) return Promise.resolve();
    const query = biz === NEW_BUSINESS ? {} : { business_id: biz };
    return apiRequest<{ data: SessionRow[] }>('/workspace/sessions', { query }).then((r) => setSessions(biz === NEW_BUSINESS ? r.data.filter((s) => !s.business_id) : r.data)).catch((e: Error) => setError(e.message));
  }, []);
  const loadSession = useCallback((id: string) => apiRequest<SessionView>(`/workspace/sessions/${id}`).then((v) => setView((old) => (old && JSON.stringify(old) === JSON.stringify(v) ? old : v))).catch((e: Error) => setError(e.message)), []);

  useEffect(() => { loadBusinesses(); }, [loadBusinesses]);
  // The emailed link opens straight into the conversation it was for (…/workspace?s=<id>).
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current) return;
    const id = new URLSearchParams(window.location.search).get('s');
    if (!id) return;
    deepLinked.current = true;
    apiRequest<SessionView>(`/workspace/sessions/${id}`)
      .then((v) => {
        if (v.session.business_id) setSelected(v.session.business_id);
        setTimeout(() => setSessionId(id), 0);
      })
      .catch(() => { /* not allowed (any more): just show the normal list */ });
  }, []);
  useEffect(() => { loadSessions(selected); setSessionId(null); setView(null); setOpenArtifact(null); setShowPlan(false); }, [selected, loadSessions]);
  useEffect(() => { if (sessionId) loadSession(sessionId); }, [sessionId, loadSession]);

  const running = Boolean(view?.runs.some((r) => r.status === 'running'));
  useEffect(() => {
    if (!sessionId || !running) return undefined;
    const t = setInterval(() => { loadSession(sessionId); }, 1500);
    return () => clearInterval(t);
  }, [sessionId, running, loadSession]);
  // an invite email still on its way: look again every 10s so the status turns to sent / failed
  const mailWaiting = Boolean(view?.invite_emails?.some((m) => m.status === 'pending' || m.status === 'sending'));
  useEffect(() => {
    if (!sessionId || !mailWaiting) return undefined;
    const t = setInterval(() => { loadSession(sessionId); }, 10000);
    return () => clearInterval(t);
  }, [sessionId, mailWaiting, loadSession]);
  // when a run finishes, refresh the side lists too (badges)
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) { loadBusinesses(); loadSessions(selected); }
    wasRunning.current = running;
  }, [running, loadBusinesses, loadSessions, selected]);
  // What the conversation holds, as a short signature: scroll only when something was actually added or a step moved on. The old effect watched the list of runs by identity, which
  // is a new list at every 1.5 s poll while the agent works, so the page was dragged to the bottom again and again, up and down, and the thread's own scroll was fought over.
  const signature = view ? `${view.messages.length}|${view.proposals.length}|${view.runs.map((r) => `${r.id}:${r.status}:${r.steps.length}`).join(',')}` : '';
  useEffect(() => { stuck.current = true; }, [sessionId]);
  useEffect(() => {
    const el = threadRef.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight; // the thread only: never the whole page
  }, [signature, sessionId]);
  const onThreadScroll = () => {
    const el = threadRef.current;
    if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const items: Item[] = useMemo(() => {
    if (!view) return [];
    const list: Item[] = [
      ...view.messages.map((msg) => ({ t: msg.created_at, kind: 'msg' as const, msg })),
      ...view.runs.map((run) => ({ t: run.started_at + 1, kind: 'run' as const, run })),
      ...view.proposals.map((proposal) => ({ t: proposal.created_at, kind: 'proposal' as const, proposal })),
    ];
    return list.sort((a, b) => a.t - b.t);
  }, [view]);

  const selectedBiz = businesses.find((b) => b.id === selected) ?? null;

  const startConversation = async () => {
    if (!selected) return;
    setError(null);
    try {
      const s = await apiRequest<SessionRow>('/workspace/sessions', { method: 'POST', body: { business_id: selected === NEW_BUSINESS ? null : selected } });
      await loadSessions(selected);
      setSessionId(s.id);
    } catch (e) { setError((e as Error).message); }
  };

  const pickFiles = async (list: FileList | File[]) => {
    setError(null);
    const next = [...picked];
    for (const f of Array.from(list)) {
      const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : '';
      if (!OK_EXT.includes(ext)) { setError(`“${f.name}” cannot be read here. Attach a picture, a PDF, or a TXT / CSV / MD / JSON file. For Word or Excel, save it as PDF or CSV first.`); continue; }
      if (f.size > MAX_FILE_MB * 1048576) { setError(`“${f.name}” is larger than ${MAX_FILE_MB} MB. Attach a smaller file.`); continue; }
      if (next.length >= MAX_FILES) { setError(`At most ${MAX_FILES} files can go with one message.`); break; }
      try { next.push({ name: f.name, mime: f.type, size: f.size, data: await readAsBase64(f) }); } catch (e) { setError((e as Error).message); }
    }
    setPicked(next);
    if (fileInput.current) fileInput.current.value = '';
  };

  const send = async () => {
    const text = draft.trim();
    if ((!text && picked.length === 0) || sending || running) return;
    setSending(true);
    setError(null);
    try {
      let id = sessionId;
      if (!id) {
        const s = await apiRequest<SessionRow>('/workspace/sessions', { method: 'POST', body: { business_id: selected === NEW_BUSINESS ? null : selected, title: (text || picked[0]?.name || 'New conversation').slice(0, 60) } });
        id = s.id;
        setSessionId(id);
        loadSessions(selected);
      }
      await apiRequest(`/workspace/sessions/${id}/messages`, { method: 'POST', body: { text, attachments: picked.map((f) => ({ name: f.name, mime: f.mime, data: f.data })) } });
      setDraft('');
      setPicked([]);
      await loadSession(id);
    } catch (e) { setError((e as Error).message); } finally { setSending(false); }
  };

  const removePerson = async (email: string) => {
    if (!sessionId) return;
    setInviteMsg(null);
    try {
      const r = await apiRequest<{ message?: string }>(`/workspace/sessions/${sessionId}/members/remove`, { method: 'POST', body: { email } });
      setInviteMsg(r.message || 'Removed.');
      await loadSession(sessionId);
    } catch (e) { setInviteMsg((e as Error).message); }
  };

  const decide = async (pid: string, approve: boolean) => {
    setError(null);
    try {
      await apiRequest(`/workspace/proposals/${pid}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: {} });
      if (sessionId) await loadSession(sessionId);
      loadBusinesses();
    } catch (e) { setError((e as Error).message); }
  };

  const invite = async () => {
    if (!sessionId || !inviteEmail.trim()) return;
    setInviteMsg(null);
    try {
      const r = await apiRequest<{ message?: string }>(`/workspace/sessions/${sessionId}/members`, { method: 'POST', body: { email: inviteEmail.trim(), access: inviteAccess } });
      setInviteEmail('');
      setInviteMsg(r.message || 'Invited. They will now see this conversation.');
      await loadSession(sessionId);
    } catch (e) { setInviteMsg((e as Error).message); }
  };

  return (
    <div className={`ws${view && !showPlan ? ' has-activity' : ''}`} data-testid="workspace-page">
      <aside className="ws-side">
        <div className="ws-side-head">Businesses</div>
        {!guest && <button type="button" className={`ws-biz new${selected === NEW_BUSINESS ? ' on' : ''}`} onClick={() => setSelected(NEW_BUSINESS)} data-testid="ws-new-business">＋ Add a new business</button>}
        {businesses.map((b) => (
          <button key={b.id} type="button" className={`ws-biz${selected === b.id ? ' on' : ''}`} onClick={() => setSelected(b.id)} data-testid={`ws-biz-${b.external_ref}`}>
            <span className="ws-biz-name">{b.name}</span>
            <span className="ws-biz-badges">
              {b.running > 0 && <span className="ws-badge run" title="The agent is working">● working</span>}
              {b.pending > 0 && <span className="ws-badge ask" title="Waiting for your OK">{b.pending} to approve</span>}
            </span>
          </button>
        ))}
        {selected && (
          <>
            <div className="ws-side-head sub">Conversations</div>
            {!guest && selected !== NEW_BUSINESS && <button type="button" className={`ws-biz${showPlan ? ' on' : ''}`} onClick={() => { setSessionId(null); setView(null); setShowPlan(true); }} data-testid="ws-open-plan">📋 Plan and activity</button>}
            {!guest && <button type="button" className="ws-biz new" onClick={() => { setShowPlan(false); startConversation(); }} data-testid="ws-new-conversation">＋ New conversation</button>}
            {sessions.map((s) => (
              <button key={s.id} type="button" className={`ws-biz${sessionId === s.id && !showPlan ? ' on' : ''}`} onClick={() => { setShowPlan(false); setSessionId(s.id); }}>
                <span className="ws-biz-name">{s.title}</span>
                <span className="ws-biz-badges">{s.running > 0 && <span className="ws-badge run">● working</span>}{s.pending > 0 && <span className="ws-badge ask">{s.pending} to approve</span>}</span>
              </button>
            ))}
          </>
        )}
      </aside>

      <main className="ws-main">
        {!selected ? (
          <div className="ws-empty" data-testid="ws-empty">
            <h2>Workspace</h2>
            <p>{guest ? 'Pick the conversation you were invited to on the left.' : 'Pick a business on the left, then ask anything about it — or ask for a change.'}  The agent works in the background and you can open any step to see what it did.</p>
          </div>
        ) : showPlan && selectedBiz && !guest ? (
          <BusinessActivity businessId={selectedBiz.id} name={selectedBiz.name} />
        ) : (
          <>
            <header className="ws-head">
              <div>
                <h2>{selected === NEW_BUSINESS ? 'Add a new business' : selectedBiz?.name ?? 'Business'}</h2>
                <small>{view ? view.session.title : 'Start by asking something below'}</small>
              </div>
              {view && atLeast(view.access, 'full') && !guest && (
                <div className="ws-invite">
                  <input value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="Invite by email" aria-label="Invite by email" />
                  <select value={inviteAccess} onChange={(e) => setInviteAccess(e.target.value as Access)} aria-label="What they can do" title="What they can do">
                    {(Object.keys(ACCESS_LABEL) as Access[]).map((a) => <option key={a} value={a}>{ACCESS_LABEL[a]}</option>)}
                  </select>
                  <button type="button" className="ws-btn" onClick={invite} disabled={!inviteEmail.trim()}>Invite</button>
                </div>
              )}
            </header>
            {inviteMsg && <div className="ws-note" data-testid="ws-invite-msg">{inviteMsg}</div>}
            {view && view.members.length > 0 && (
              <ul className="ws-people" data-testid="ws-people">
                {view.members.map((m) => (
                  <li key={`${m.kind}:${m.email}`}>
                    <span>{m.kind === 'guest' ? '✉️' : '👤'} {m.email}</span>
                    <span className="ws-level">{ACCESS_SHORT[m.access]}{m.kind === 'guest' ? ' · guest' : ''}</span>
                    <button type="button" className="ws-link" onClick={() => removePerson(m.email)} aria-label={`Remove ${m.email}`}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            {(view?.invite_emails ?? []).length > 0 && (
              <ul className="ws-mails" data-testid="ws-invite-emails">
                {(view?.invite_emails ?? []).map((m) => (
                  <li key={m.id} className={m.status}>
                    ✉️ {m.to_email} — {MAIL_LABEL[m.status]}{m.status === 'failed' && m.detail ? ` (${m.detail})` : ''}
                  </li>
                ))}
              </ul>
            )}
            {error && <div className="ws-error" role="alert">{error}</div>}

            <div className="ws-thread" data-testid="ws-thread" ref={threadRef} onScroll={onThreadScroll}>
              {items.length === 0 && <div className="ws-hint">Try: “How is this business doing this month?” · “Which CSPs have gone quiet?” · “Make a one-page summary I can share.”</div>}
              {items.map((it) => {
                if (it.kind === 'msg') return <div key={it.msg.id} className={`ws-msg ${it.msg.role}`} data-testid={`ws-msg-${it.msg.role}`}><div className="ws-bubble">
                  {it.msg.attachments && it.msg.attachments.length > 0 && (
                    <div className="ws-files" data-testid="ws-msg-files">
                      {it.msg.attachments.map((a) => {
                        const href = `/api/v1/workspace/sessions/${view?.session.id}/attachments/${a.id}`;
                        return a.mime.startsWith('image/') ? (
                          <a key={a.id} href={href} target="_blank" rel="noreferrer" className="ws-file ws-file-img" aria-label={`Open picture ${a.name}`}><img src={href} alt={a.name} loading="lazy" /></a>
                        ) : (
                          <a key={a.id} href={href} target="_blank" rel="noreferrer" className="ws-file"><span aria-hidden="true">{fileIcon(a.mime)}</span><span><b>{a.name}</b><small>{sizeText(a.size)}</small></span></a>
                        );
                      })}
                    </div>
                  )}
                  {it.msg.text}
                </div><small>{timeText(it.msg.created_at)}</small></div>;
                if (it.kind === 'run') return <RunCard key={it.run.id} run={it.run} />;
                return <ProposalCard key={it.proposal.id} p={it.proposal} onDecide={decide} busy={false} canDecide={atLeast(view?.access, 'full') && !guest} />;
              })}
            </div>

            {openArtifact && (
              <div className="ws-modal" role="dialog" aria-modal="true" aria-label="Document" onClick={() => setOpenArtifact(null)} onKeyDown={(e) => { if (e.key === 'Escape') setOpenArtifact(null); }}>
                <div className="ws-modal-card" onClick={(e) => e.stopPropagation()}><ArtifactViewer id={openArtifact} onClose={() => setOpenArtifact(null)} /></div>
              </div>
            )}

            {view && !atLeast(view.access, 'ask') && <div className="ws-note" data-testid="ws-readonly">You can read this conversation, but you were not given access to ask in it.</div>}
            <form className="ws-composer-wrap" hidden={Boolean(view) && !atLeast(view?.access, 'ask')} onSubmit={(e) => { e.preventDefault(); send(); }}
              onDragOver={(e) => { e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files.length) pickFiles(e.dataTransfer.files); }}>
              {picked.length > 0 && (
                <div className="ws-picked" data-testid="ws-picked">
                  {picked.map((f, i) => (
                    <span key={`${f.name}-${i}`} className="ws-pick">
                      <span aria-hidden="true">{fileIcon(f.mime)}</span> {f.name} <small>{sizeText(f.size)}</small>
                      <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setPicked(picked.filter((_, j) => j !== i))}>×</button>
                    </span>
                  ))}
                </div>
              )}
              <div className="ws-composer">
                <input ref={fileInput} type="file" multiple hidden accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.csv,.md,.json" aria-label="Attach files" data-testid="ws-file-input" onChange={(e) => { if (e.target.files) pickFiles(e.target.files); }} />
                <button type="button" className="ws-attach" onClick={() => fileInput.current?.click()} disabled={running || picked.length >= MAX_FILES} aria-label="Attach a picture, PDF or text file" title="Attach a picture, PDF or text file">📎</button>
                <textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={running ? 'The agent is working…' : 'Ask anything, or ask for a change. You can attach pictures, PDFs and text files.'} rows={2} disabled={running} aria-label="Message" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
                  onPaste={(e) => { const files = Array.from(e.clipboardData?.files ?? []); if (files.length) { e.preventDefault(); pickFiles(files); } }} />
                <button type="submit" className="ws-btn primary" disabled={(!draft.trim() && picked.length === 0) || sending || running}>{running ? 'Working…' : 'Send'}</button>
              </div>
            </form>
          </>
        )}
      </main>
      {view && !showPlan && <ActivityPanel view={view} bizName={view.session.business_id ? (businesses.find((b) => b.id === view.session.business_id)?.name ?? null) : null} onOpenArtifact={setOpenArtifact} />}
    </div>
  );
}
