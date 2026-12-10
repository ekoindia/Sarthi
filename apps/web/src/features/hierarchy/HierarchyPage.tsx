import React, { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Badge, Card, KpiCard } from '../../ui/cards';
import { CampaignProgressBody, type Progress as CampaignProgress } from '../campaigns/CampaignsPage';
import '../../ui/cards.css';
import './hierarchy.css';

interface Contact { role: string; name: string | null; email: string | null; mobile: string | null }
interface OrgNode { id: string; level: string; key: string; name: string; parent_id: string | null; status: string; csp_count: number; active_count: number; agent: string | null; contacts: Contact[] }
interface Issue { kind: string; count: number; words: string }
interface Tree { totals: { parts: number; agents: number; csps: number; levels: Record<string, number> }; nodes: OrgNode[]; issues: Issue[] }
interface NodeDetail extends OrgNode { above: Array<{ id: string; level: string; name: string }>; below: Array<{ id: string; level: string; name: string; csp_count: number }>; csps: Array<{ code: string; name: string; active: boolean }>; campaigns?: Array<CampaignProgress & { scope_csps: number }> }
interface CspCampaignDay { date: string; state: string; targets: Record<string, number>; done: Record<string, number> | null; met: boolean | null; message: { sent: number; line: string | null }; call: { status: string; result: boolean } | null }
interface CspCampaign { campaign: { id: string; name: string; circle: string; status: string; targets: Record<string, number> }; as_of: string | null; days: CspCampaignDay[]; reasons: string[]; gap: number; days_met: number }

const LEVEL_WORDS: Record<string, string> = { co: 'SBI CO', circle: 'LHO / Circle', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State', sub_ko: 'Sub-KO' };
type Side = 'bank' | 'ao' | 'field';
const SIDES: Array<{ key: Side; label: string; note: string; root: string[]; kids: string[] }> = [
  { key: 'bank', label: 'Bank side', note: 'SBI CO → LHO → RBO → Branch', root: ['co'], kids: ['circle', 'rbo', 'branch'] },
  { key: 'ao', label: 'Admin offices', note: 'LHO → AO', root: ['circle'], kids: ['ao'] },
  { key: 'field', label: 'Eko field team', note: 'RM → DC', root: ['rm'], kids: ['dc'] },
];

interface CspView {
  csp: { code: string; name: string; status: string; rm: string | null };
  summary: string;
  focus: { product: string | null; why: string | null; rationale: string | null; status: string; planned_for: string; considered: Array<{ product?: string; pace_status?: string; gap?: number }> } | null;
  goals: Array<{ id: string; title: string; target_value: number; progress_value: number; progress_pct: number | null; pace_status: string | null; unit: string | null }>;
  instructions?: Told[];
  plans_made?: { today: string; plans: Array<{ product: string; version: number; status: string; planned_for: string | null; made_at: number | null; why: string | null; channel: string | null; messages_in_window: number | null; withheld: string | null; facts: string[]; generic: boolean; approved: boolean; is_focus: boolean }>; lined_up: Array<{ channel: string; status: string; day: string; between: string | null; text: string; logic: string; because: string | null; held: string | null }>; rm_calls: Array<{ day: string; rm: string | null; priority: string | null; why: string[]; say: string[]; status: string }> };
  chain?: Array<{ instruction_id: string; text: string; agent: string; depth: number; reaches: number; note: string }>;
  campaign?: CspCampaign[];
  insights?: Array<{ product: string; scenario: string; title: string; effect: string; severity: string; assessment: string; evidence: string[]; recommendation: string | null; at: number }>;
  month_plan?: { month: string; usual_inr: number; share_inr: number; target_txns: number; mtd_txns: number; mtd_source: string; days_left: number; per_day_txns: number; pct_done: number | null; words: string } | null;
  product_agents?: Array<{ goal_id: string; product: string; insight: string; plan: string | null; is_focus: boolean; received?: Array<{ kind: string; text: string; from: string; note: string }> }>;
  logic_agents?: Array<{ logic: string; name: string; does: string; route: string; never_held: boolean; messages: number; sent: number; not_sent: number; held_now: string | null; last: { at: number; status: string; channel: string; because: string } | null }>;
  messages: Array<{
    id: string; at: number; channel: string; text: string; status: string; logic: string; logic_words: string; because: string | null; held: string | null;
    basis?: { plan: string | null; signals: string[]; ask: string | null; numbers: { progress: number; target: number; product: string | null; days_left: number | null; deadline: string | null } | null; priority: string | null; channel_chosen: string | null; send_between: string | null; scheduled_for: string | null; approved_by: string | null; generic_fallback: boolean; made_by: string | null };
  }>;
  outputs?: Array<{ id: string; at: number; logic: string; logic_words: string; audience: string; channel: string; recipient: string | null; status: string; because: string; facts: Record<string, unknown> }>;
  rm: Array<{ date: string; rm: string; priority: string; why: string[]; what_to_say: string[]; outcome: string }>;
  logic_records: Array<{ logic: string; logic_words: string; at: number; what: string }>;
  agents_above: Array<{ level: string; name: string; agent: string | null }>;
  context: Array<{ id: string; source: string; kind: string; from: string; at: number; payload: Record<string, unknown> }>;
  sheet_calls: Array<{ call_date: string; status: string | null; owner: string | null; remarks: string | null }>;
  growth: Array<{ metric: string; month: string; status: string; growth_pct: number | null }>;
  opportunities: Array<{ lever_key: string; monthly_inr: number }>;
  fed: Array<{ feed_id: string; message: string; state: string; hops: Array<{ step: number; event: string; agent: string | null; detail: string | null }> }>;
}
const when = (ms: number) => new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** One CSP's own agent: the plan it made and why, what went out under which logic, and what it knows. */

interface Told { id: string; kind: 'info' | 'hold' | 'focus'; text: string; product: string | null; until: string | null; from?: string; effect?: { state: 'working' | 'done' | 'failed'; words: string; applied?: number; csps?: number; at?: number; steps?: Array<{ title: string; detail: string; lines: string[] }> } | null }
const KIND_WORDS: Record<string, string> = { info: 'Information', hold: 'Hold messages', focus: 'Focus product' };

function TellAgent({ businessId, nodeId, cspCode, label }: { businessId: string; nodeId?: string; cspCode?: string; label: string }) {
  const [list, setList] = useState<Told[]>([]);
  const [kind, setKind] = useState<'info' | 'hold' | 'focus'>('info');
  const [text, setText] = useState('');
  const [product, setProduct] = useState('');
  const [until, setUntil] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const scope = nodeId ? { nodeId } : { code: cspCode };
  const load = () => apiRequest<{ instructions: Told[] }>('/org/instructions', { query: { businessId, ...scope } as Record<string, string> }).then((r) => setList(r.instructions ?? [])).catch(() => setList([]));
  useEffect(() => { setMsg(null); load(); }, [businessId, nodeId, cspCode]); // eslint-disable-line react-hooks/exhaustive-deps
  // while an instruction is still being applied (re-planning takes a little while) look again, so the person sees it being done and then done
  const working = list.some((i) => i.effect && i.effect.state === 'working');
  useEffect(() => {
    if (!working) return undefined;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [working]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = () => {
    setMsg(null);
    apiRequest<{ reaches: number }>('/org/instruct', { method: 'POST', query: { businessId }, body: { nodeId, cspCode, kind, text, product, until: until || undefined } })
      .then((r) => { setMsg(`Saved. It reaches ${r.reaches} CSP${r.reaches === 1 ? '' : 's'}${kind === 'info' ? '.' : ', and the agents are acting on it now: see below.'}`); setText(''); load(); })
      .catch((e) => setMsg(e.message));
  };
  const withdraw = (id: string) => apiRequest('/org/instruct/withdraw', { method: 'POST', query: { businessId }, body: { id } }).then(load).catch((e) => setMsg(e.message));
  return (
    <Card title={`Tell ${label}`} testid="tell-agent">
      <div className="hi-tell">
        <select aria-label="Kind of instruction" value={kind} onChange={(e) => setKind(e.target.value as 'info' | 'hold' | 'focus')}>
          <option value="info">Information (kept as context)</option>
          <option value="hold">Hold messages until a date</option>
          <option value="focus">Focus on a product</option>
        </select>
        {kind === 'focus' && <input aria-label="Product" placeholder="Product, e.g. PMJJBY" value={product} onChange={(e) => setProduct(e.target.value)} />}
        {kind !== 'info' && <input aria-label="Until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}
        <textarea aria-label="What to tell the agent" rows={3} placeholder="Write it the way you would say it" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="button" onClick={send}>Give instruction</button>
        {msg && <div className="hi-note" role="status">{msg}</div>}
      </div>
      {list.length > 0 && (
        <ul className="hi-issues" data-testid="instruction-list">
          {list.map((i) => (
            <li key={i.id} className="hi-told">
              <div className="hi-told-main">
                <b>{KIND_WORDS[i.kind]}</b>{i.product ? ` ${i.product}` : ''}{i.until ? ` until ${i.until}` : ''}: {i.text} <button type="button" aria-label={`Withdraw ${i.id}`} onClick={() => withdraw(i.id)}>Withdraw</button>
                {i.effect && <div className="hi-note" data-testid="instruction-effect" role="status"><b>{i.effect.state === 'working' ? 'Doing it now' : i.effect.state === 'failed' ? 'Not applied yet' : 'Done'}:</b> {i.effect.words}</div>}
              </div>
              {(i.effect?.steps ?? []).length > 0 && (
                <div className="hi-told-steps" data-testid="instruction-steps">
                  <div className="hi-steps-head">Ran {(i.effect?.steps ?? []).length} step{(i.effect?.steps ?? []).length === 1 ? '' : 's'}{i.effect?.state === 'working' ? ' so far…' : ''}</div>
                  <ol>
                    {(i.effect?.steps ?? []).map((st, k) => (
                      <li key={k}>
                        <details>
                          <summary><b>{st.title}</b>{st.detail ? ` — ${st.detail}` : ''}</summary>
                          {st.lines.length > 0 ? <ul>{st.lines.map((ln, m) => <li key={m}>{ln}</li>)}</ul> : <div className="hi-note">Nothing more to list.</div>}
                        </details>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function CspAgentCard({ view, onClose }: { view: CspView; onClose: () => void }) {
  return (
    <Card title={`${view.csp.name}'s agent`} testid="csp-agent" right={<button type="button" className="hi-close" onClick={onClose} aria-label="Close">✕</button>}>
      <p className="hi-summary" data-testid="csp-summary">{view.summary}</p>

      {view.plans_made && (
        <div className="hi-block" data-testid="csp-plans-made"><h3>Plans made for this CSP</h3>
          {view.plans_made.plans.length === 0 ? <div className="hi-empty">No plan has been made for this CSP yet. The daily plan is made at about 10:40 IST.</div> : (
            <ul className="hi-issues">
              {view.plans_made.plans.map((p) => (
                <li key={p.product}>
                  <b>{p.product}</b>{p.is_focus ? ' · today\'s focus' : ''} — plan v{p.version}, {p.status}{p.planned_for ? `, for ${p.planned_for}` : ''}{p.channel ? `, via ${p.channel}` : ''}{p.made_at ? `, made ${when(p.made_at)}` : ''}
                  {p.why && <div className="hi-quiet">{p.why}</div>}
                  {p.withheld && <div className="hi-held">Held back: {p.withheld}</div>}
                  {p.facts.length > 0 && <div className="hi-quiet">Built on: {p.facts.join(' · ')}</div>}
                  {p.generic && <div className="hi-quiet">A general plan: there was no specific fact to build on.</div>}
                </li>
              ))}
            </ul>
          )}
          <h4>Lined up to go out</h4>
          {view.plans_made.lined_up.length === 0 ? <div className="hi-empty">No message is lined up from today onwards.</div> : (
            <ul className="hi-msgs">{view.plans_made.lined_up.map((m, i) => (
              <li key={i}>
                <div className="hi-msg-top"><span className="hi-chip">{m.logic}</span><span>{m.channel}</span><span className="hi-status">{m.status.replace(/_/g, ' ')}</span><span className="hi-quiet">{m.day}{m.between ? `, ${m.between}` : ''}</span></div>
                <div className="hi-msg-text">{m.text}</div>
                {m.because && <div><b>Because</b> {m.because}</div>}
                {m.held && <div className="hi-held">Held back: {m.held}</div>}
              </li>
            ))}</ul>
          )}
          <h4>Calls planned</h4>
          {view.plans_made.rm_calls.length === 0 ? <div className="hi-empty">No RM call is planned for this CSP from today.</div> : (
            <ul className="hi-issues">{view.plans_made.rm_calls.map((c, i) => (
              <li key={i}><b>{c.day}</b> — {c.rm ?? 'RM'} to call{c.priority ? ` (${c.priority})` : ''}, {c.status}
                {c.why.length > 0 && <div className="hi-quiet">Why: {c.why.join(' · ')}</div>}
                {c.say.length > 0 && <div className="hi-quiet">To say: {c.say.join(' · ')}</div>}
              </li>
            ))}</ul>
          )}
        </div>
      )}

      <div className="hi-block"><h3>The plan and why</h3>
        {view.focus ? (
          <div className="hi-plan">
            <div><b>Focus product:</b> {view.focus.product ?? 'none chosen'}</div>
            {view.focus.why && <div><b>Why:</b> {view.focus.why}</div>}
            {view.focus.rationale && <div className="hi-quiet">{view.focus.rationale}</div>}
            {view.focus.considered.length > 0 && <div className="hi-quiet">Looked at: {view.focus.considered.map((c) => `${c.product ?? '?'}${c.pace_status ? ` (${c.pace_status})` : ''}`).join(', ')}</div>}
          </div>
        ) : <div className="hi-empty">The agent has not planned for this CSP yet.</div>}
        {view.goals.length > 0 && <ul className="hi-goals">{view.goals.map((g) => <li key={g.id}><span>{g.title}</span><b>{Math.round(g.progress_value)} / {Math.round(g.target_value)}</b>{g.pace_status && <em>{g.pace_status}</em>}</li>)}</ul>}
      </div>

      <div className="hi-block"><h3>What went out, and which logic sent it</h3>
        {view.messages.length === 0 ? <div className="hi-empty">No message has been made for this CSP yet.</div> : (
          <ul className="hi-msgs">{view.messages.map((m) => (
            <li key={m.id}>
              <div className="hi-msg-top"><span className={`hi-chip hi-chip--${m.logic}`}>{m.logic_words}</span><span>{m.channel}</span><span className="hi-status">{m.status}</span><span className="hi-quiet">{when(m.at)}</span></div>
              {m.text && <div className="hi-msg-text">{m.text}</div>}
              {m.because && <div><b>Because</b> {m.because}</div>}
              {m.held && <div className="hi-held">Held back: {m.held}</div>}
              {m.basis && (
                <details className="hi-basis">
                  <summary>On what basis it was made and sent</summary>
                  <ul>
                    {m.basis.plan && <li><b>The plan:</b> {m.basis.plan}</li>}
                    {m.basis.signals.length > 0 && <li><b>Facts it was built on:</b> {m.basis.signals.join(' · ')}</li>}
                    {m.basis.numbers && <li><b>The numbers:</b> {m.basis.product ?? 'goal'} {Math.round(m.basis.numbers.progress)} of {Math.round(m.basis.numbers.target)}{m.basis.numbers.days_left !== null ? `, ${m.basis.numbers.days_left} days left` : ''}{m.basis.numbers.deadline ? ` (until ${m.basis.numbers.deadline})` : ''}</li>}
                    {m.basis.ask && <li><b>What it asks:</b> {m.basis.ask}</li>}
                    <li><b>Channel and timing:</b> {m.basis.channel_chosen ?? m.channel}{m.basis.priority ? `, ${m.basis.priority} priority` : ''}{m.basis.send_between ? `, sent between ${m.basis.send_between}` : ''}{m.basis.scheduled_for ? ` on ${m.basis.scheduled_for}` : ''}</li>
                    <li><b>Approved by:</b> {m.basis.approved_by ?? 'not yet'}{m.basis.generic_fallback ? ' (a general message, not built on this CSP\'s own facts)' : ''}</li>
                    {m.basis.made_by && <li><b>Made by:</b> {m.basis.made_by}</li>}
                  </ul>
                </details>
              )}
            </li>
          ))}</ul>
        )}
        {view.outputs && view.outputs.length > 0 && (
          <div className="hi-outputs" data-testid="csp-outputs">
            <h4>What E.Y.E.S, Eric and SARA did for this CSP</h4>
            <ul className="hi-msgs">{view.outputs.map((o) => (
              <li key={o.id}>
                <div className="hi-msg-top"><span className={`hi-chip hi-chip--${o.logic}`}>{o.logic_words}</span><span>to the {o.audience === 'csp' ? 'CSP' : o.audience.toUpperCase()} by {o.channel}</span><span className="hi-status">{o.status}</span><span className="hi-quiet">{when(o.at)}</span></div>
                <div><b>Because</b> {o.because}</div>
                {Object.keys(o.facts).filter((k) => k !== 'because').length > 0 && <div className="hi-quiet">Context it gave this agent: {Object.entries(o.facts).filter(([k]) => k !== 'because').map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`).join(' · ')}</div>}
              </li>
            ))}</ul>
          </div>
        )}
        {view.logic_records.length > 0 && <ul className="hi-records">{view.logic_records.map((r, i) => <li key={i}><span className={`hi-chip hi-chip--${r.logic}`}>{r.logic_words}</span> {r.what} <span className="hi-quiet">{when(r.at)}</span></li>)}</ul>}
      </div>

      <div className="hi-block"><h3>RM and DC</h3>
        {view.rm.length === 0 ? <div className="hi-empty">The RM has no call planned for this CSP.</div> : (
          <ul className="hi-records">{view.rm.map((r) => <li key={r.date}><b>{r.rm}</b> to call on {r.date} ({r.priority}, {r.outcome === 'open' ? 'not marked yet' : r.outcome}): {r.why[0] ?? 'on the list'}</li>)}</ul>
        )}
      </div>

      <div className="hi-block"><h3>What it knows</h3>
        <div className="hi-quiet">Agents above it: {view.agents_above.map((a) => `${a.name} (${LEVEL_WORDS[a.level] ?? a.level})`).join(' · ')}</div>
        {view.context.length > 0 && <ul className="hi-records">{view.context.map((c) => <li key={c.id}><b>{c.source}</b> from {c.from}: {typeof c.payload.text === 'string' ? c.payload.text : c.kind}</li>)}</ul>}
        {view.sheet_calls.length > 0 && <div>Last calls: {view.sheet_calls.map((c) => `${c.call_date} ${c.status ?? ''}${c.remarks ? ` (${c.remarks})` : ''}`).join('; ')}</div>}
        {view.growth.length > 0 && <div>Growth: {view.growth.map((g) => `${g.month} ${g.status}${g.growth_pct !== null ? ` ${g.growth_pct}%` : ''}`).join('; ')}</div>}
        {view.opportunities.length > 0 && <div>Could earn more: {view.opportunities.map((o) => `${o.lever_key} ${inr(o.monthly_inr)}/month`).join('; ')}</div>}
      </div>

      {view.fed.length > 0 && (
        <div className="hi-block"><h3>How things you fed reached it</h3>
          {view.fed.map((j) => <div key={j.feed_id} className="hi-fed"><b>“{j.message}”</b> — {j.hops.map((h) => h.agent ?? h.event).join(' › ')} <span className="hi-chip">{j.state}</span></div>)}
        </div>
      )}
    </Card>
  );
}

/** The hierarchy of one business: every part with its own agent, how many CSPs sit under it, who to reach, and what still needs fixing. */
interface SbiParam { key: string; group: string; name: string; marks: number; tara: 'yes' | 'partly' | 'no'; how: string }
interface SbiView {
  total: number; first_grading: string; annexure_pending: boolean; fed: boolean;
  grades: Array<{ name: string; min: number }>;
  params: SbiParam[]; negative: Array<{ key: string; name: string; rule: string; max: number; tara: string }>;
  marks_tara_can_measure: number; marks_tara_cannot_measure: number;
  schemes: Array<{ scheme: string; name: string; marks: number; marks_at_stake: number; factor: number; sbi_budget_sep: number; tara_target_this_month: number | null; standing: { pct: number; zone: string } }>;
  live: { inactive: { total: number; over7: number; over30: number; over90: number; pct30: number; max_pct: number; data_through: string | null; stale: boolean } };
  nominee: { active: boolean; days_left: number; until_label: string; incentive_inr: number; target_pct: number };
}
const TARA_WORDS: Record<string, string> = { yes: 'TARA can measure', partly: 'partly', no: 'TARA cannot' };

/** What SBI told the BCs, as one card: the monthly grading with its marks, what TARA can and cannot measure, and where the business stands now. */
function SbiCard({ businessId }: { businessId: string }) {
  const [v, setV] = useState<SbiView | null>(null);
  useEffect(() => {
    let live = true;
    setV(null);
    apiRequest<SbiView>('/org/sbi', { query: { businessId } }).then((r) => { if (live && r && Array.isArray(r.params)) setV(r); }).catch(() => { /* the card is optional: it stays hidden */ });
    return () => { live = false; };
  }, [businessId]);
  if (!v) return null;
  const inact = v.live.inactive;
  const over = inact.total > 0 && inact.pct30 > inact.max_pct;
  return (
    <Card title="SBI scorecard (EASE 9.0)" testid="sbi-card" right={<span className="hi-note">first grading on {v.first_grading} data</span>}>
      {v.annexure_pending && <div className="hi-warn" role="note">SBI's scoring matrix (Annexure I) has not been received, so marks are not worked out here. These are the parameters and what each is worth.</div>}
      <ul className="hi-records">
        <li><b>Out of {v.total}:</b> TARA can measure {v.marks_tara_can_measure} marks (some only partly); {v.marks_tara_cannot_measure} marks are things TARA has no data for.</li>
        {inact.total > 0 && <li><b>Inactive CSPs:</b> {inact.over30} of {inact.total} ({inact.pct30}%) have had no transaction for over 30 days, {inact.over7} for over 7 days; SBI's limit is {inact.max_pct}%. <Badge tone={over ? 'warn' : 'good'}>{over ? 'over the limit' : 'within the limit'}</Badge></li>}
        {v.nominee.active && <li><b>Nominee campaign:</b> ₹{v.nominee.incentive_inr} for every nominee updated in a BSBD account until {v.nominee.until_label} ({v.nominee.days_left} days left); SBI wants {v.nominee.target_pct}% done.</li>}
        <li><b>How the plan weighs the schemes:</b> {v.schemes.map((s) => `${s.name} ${s.marks} marks, ${s.standing.zone} (${s.standing.pct}%), weight ${s.factor}`).join(' · ')}</li>
      </ul>
      <table className="hi-table" aria-label="SBI scorecard parameters">
        <thead><tr><th>Parameter</th><th>Marks</th><th>In TARA</th></tr></thead>
        <tbody>
          {v.params.map((p) => <tr key={p.key} title={p.how}><td>{p.name}</td><td>{p.marks}</td><td><span className={`hi-chip hi-chip--${p.tara}`}>{TARA_WORDS[p.tara]}</span></td></tr>)}
          {v.negative.map((n) => <tr key={n.key} title={n.rule}><td>{n.name} ({n.rule})</td><td>{n.max}</td><td><span className={`hi-chip hi-chip--${n.tara}`}>{TARA_WORDS[n.tara]}</span></td></tr>)}
        </tbody>
      </table>
      <div className="hi-note">{v.grades.map((g) => `${g.name} ${g.min}+`).join(' · ')}</div>
    </Card>
  );
}

interface CalendarView {
  as_of: number; note: string; fed: boolean; fed_at: number | null; agents_holding?: number; items?: number; usual_weekday_txns: number;
  kinds: Array<{ key: string; name: string; ratio: number | null; observed_days: number; used: string }>;
  holidays: Array<{ date: string; name: string; kind: string; certain: boolean; source: string; ratio: number | null; observed_txns: number | null; past: boolean }>;
  ahead: Array<{ date: string; weekday: string; name: string; kind: string; certain: boolean; factor: number; note: string | null }>;
  declared: Array<{ date: string; name: string }>;
  not_listed: string[];
  used_by: Array<{ who: string; how: string }>;
}
const pctOf = (r: number | null) => (r === null ? 'not measured yet' : `${Math.round(r * 100)}% of a normal day`);

/** The calendar the agents hold: public holidays, festivals and bank closings, what each has really done to activity, and how the projections use them. */
function CalendarCard({ businessId }: { businessId: string }) {
  const [v, setV] = useState<CalendarView | null>(null);
  useEffect(() => {
    let live = true;
    setV(null);
    apiRequest<CalendarView>('/org/calendar', { query: { businessId } }).then((r) => { if (live && r && Array.isArray(r.kinds)) setV(r); }).catch(() => { /* optional: stays hidden */ });
    return () => { live = false; };
  }, [businessId]);
  if (!v) return null;
  return (
    <Card title="Calendar: holidays and bank closings" testid="calendar-card" right={<span className="hi-note">{v.fed ? `held by ${(v.agents_holding ?? 0).toLocaleString('en-IN')} agents` : 'not fed to the agents yet'}</span>}>
      <p className="hi-note">{v.note}</p>
      <h4 className="hi-h">What each kind of day has done (a normal weekday is {v.usual_weekday_txns.toLocaleString('en-IN')} transactions)</h4>
      <table className="hi-table" aria-label="Effect of each kind of day">
        <thead><tr><th>Day</th><th>Measured effect</th><th>Days measured</th><th>Used in the projection</th></tr></thead>
        <tbody>
          {v.kinds.map((k) => <tr key={k.key}><td>{k.name}</td><td>{pctOf(k.ratio)}</td><td>{k.observed_days}</td><td>{k.used}</td></tr>)}
          {v.holidays.filter((h) => h.past).map((h) => <tr key={h.date}><td>{h.name} ({h.date})</td><td>{pctOf(h.ratio)}</td><td>1</td><td>{h.certain ? 'Listed holiday' : 'Listed, date to confirm'}</td></tr>)}
        </tbody>
      </table>
      <h4 className="hi-h">Quiet days ahead</h4>
      <table className="hi-table" aria-label="Quiet days ahead">
        <thead><tr><th>Date</th><th>Day</th><th>Counted at</th><th>Sure of the date?</th></tr></thead>
        <tbody>
          {v.ahead.length === 0 && <tr><td colSpan={4}>None in the next 60 days.</td></tr>}
          {v.ahead.map((a) => <tr key={a.date}><td>{a.date} ({a.weekday})</td><td>{a.name}</td><td>{a.note ?? `${Math.round(a.factor * 100)}% of a normal day`}</td><td>{a.certain ? 'Yes' : 'Confirm: sources differ'}</td></tr>)}
        </tbody>
      </table>
      <h4 className="hi-h">Holidays the business has declared</h4>
      <p className="hi-note">{v.declared.length ? v.declared.map((d) => `${d.date} ${d.name}`).join(' · ') : 'None yet. Declare state festivals under Calls, RM calls today.'}</p>
      <h4 className="hi-h">Not in the calendar</h4>
      <ul className="hi-records">{v.not_listed.map((x, i) => <li key={i}>{x}</li>)}</ul>
      <h4 className="hi-h">Who uses it</h4>
      <ul className="hi-records">{v.used_by.map((u) => <li key={u.who}><b>{u.who}:</b> {u.how}</li>)}</ul>
    </Card>
  );
}

export function HierarchyPage() {
  const { businessId, picker } = useBusinessScope();
  const [tree, setTree] = useState<Tree | null>(null);
  const [side, setSide] = useState<Side>('bank');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<NodeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cspCode, setCspCode] = useState<string | null>(null);
  const [cspView, setCspView] = useState<CspView | null>(null);

  useEffect(() => {
    setCspView(null);
    if (!businessId || !cspCode) return;
    apiRequest<CspView>('/org/csp', { query: { businessId, code: cspCode } }).then(setCspView).catch((e) => setError(e.message));
  }, [businessId, cspCode]);

  useEffect(() => {
    setTree(null); setSelected(null); setDetail(null); setCspCode(null); setError(null);
    if (!businessId) return;
    apiRequest<Tree>('/org/tree', { query: { businessId } }).then(setTree).catch((e) => setError(e.message));
  }, [businessId]);

  useEffect(() => {
    setDetail(null);
    if (!businessId || !selected) return;
    apiRequest<NodeDetail>('/org/node', { query: { businessId, id: selected } }).then(setDetail).catch((e) => setError(e.message));
  }, [businessId, selected]);

  const cfg = SIDES.find((s) => s.key === side) as (typeof SIDES)[number];
  const kids = useMemo(() => {
    const m = new Map<string, OrgNode[]>();
    for (const n of tree?.nodes ?? []) { if (n.parent_id) { if (!m.has(n.parent_id)) m.set(n.parent_id, []); m.get(n.parent_id)?.push(n); } }
    return m;
  }, [tree]);
  const roots = useMemo(() => (tree?.nodes ?? []).filter((n) => cfg.root.includes(n.level)), [tree, cfg]);

  const toggle = (id: string) => setOpen((o) => { const x = new Set(o); if (x.has(id)) x.delete(id); else x.add(id); return x; });

  const Row = ({ n, depth }: { n: OrgNode; depth: number }) => {
    const children = (kids.get(n.id) ?? []).filter((c) => cfg.kids.includes(c.level));
    const isOpen = open.has(n.id) || (depth === 0 && !open.has(`closed:${n.id}`) && side === 'bank');
    return (
      <li>
        <div className={`hi-row ${selected === n.id ? 'hi-row--on' : ''}`} style={{ paddingLeft: 8 + depth * 18 }}>
          {children.length > 0 ? <button type="button" className="hi-twist" aria-label={isOpen ? `Close ${n.name}` : `Open ${n.name}`} onClick={() => toggle(n.id)}>{isOpen ? '▾' : '▸'}</button> : <span className="hi-twist hi-twist--none" />}
          <button type="button" className="hi-name" onClick={() => setSelected(n.id)}>
            <span className="hi-level">{LEVEL_WORDS[n.level] ?? n.level}</span>
            <b>{n.name}</b>
            {n.status === 'unknown' && <Badge tone="warn">name not verified</Badge>}
          </button>
          <span className="hi-count" title="CSPs under this part">{n.csp_count}</span>
        </div>
        {isOpen && children.length > 0 && <ul className="hi-tree">{children.map((c) => <Row key={c.id} n={c} depth={depth + 1} />)}</ul>}
      </li>
    );
  };

  return (
    <div className="cd cd-light hi-page" data-testid="hierarchy-page">
      <div className="cd-bar"><h1 className="hi-title">Hierarchy</h1><span className="cd-bar-sub">every part of the bank and of the field team, each with its own agent</span><span className="hi-picker">{picker}</span></div>
      {error && <div className="hi-error" role="alert">{error}</div>}
      {!businessId ? <Card><div className="hi-empty">Pick a business first.</div></Card> : !tree ? <Card><div className="hi-empty">Loading…</div></Card> : (
        <>
          <div className="cd-grid4">
            <KpiCard icon="🏦" label="Parts of the hierarchy" value={tree.totals.parts} badge="Circles, RBOs, branches …" badgeTone="info" sub={`${tree.totals.levels.circle ?? 0} circles · ${tree.totals.levels.rbo ?? 0} RBOs · ${tree.totals.levels.branch ?? 0} branches`} />
            <KpiCard icon="🤖" label="Agents" value={tree.totals.agents} badge="One per part" badgeTone="good" sub="each passes information down to its CSPs" />
            <KpiCard icon="🏪" label="CSPs placed" value={tree.totals.csps} badge="Each in every chain" badgeTone="good" sub={`${tree.totals.levels.ao ?? 0} AOs · ${tree.totals.levels.rm ?? 0} RMs · ${tree.totals.levels.dc ?? 0} DCs`} />
            <KpiCard icon="🛠️" label="To fix" value={tree.issues.reduce((n, i) => n + i.count, 0)} badge={tree.issues.length ? 'See the list' : 'Nothing'} badgeTone={tree.issues.length ? 'warn' : 'good'} sub="things the data could not match" />
          </div>

          <div className="hi-cols">
            <Card title="The tree" testid="hierarchy-tree" right={<span className="hi-note">{cfg.note}</span>}>
              <div className="hi-sides" role="tablist">
                {SIDES.map((s) => <button key={s.key} type="button" role="tab" aria-selected={side === s.key} className={`hi-side ${side === s.key ? 'hi-side--on' : ''}`} onClick={() => setSide(s.key)}>{s.label}</button>)}
              </div>
              <ul className="hi-tree hi-tree--root">{roots.map((n) => <Row key={n.id} n={n} depth={0} />)}</ul>
            </Card>

            <div className="hi-right">
              <Card title={detail ? detail.name : 'Pick a part'} testid="hierarchy-detail">
                {!detail ? <div className="hi-empty">Click any part of the tree to see its agent, who to reach and the CSPs under it.</div> : (
                  <>
                    <div className="hi-crumbs">{detail.above.map((a) => <span key={a.id}>{a.name} ›</span>)}<b>{detail.name}</b></div>
                    <dl className="hi-facts">
                      <div><dt>Level</dt><dd>{LEVEL_WORDS[detail.level] ?? detail.level}</dd></div>
                      <div><dt>Its agent</dt><dd>{detail.agent ?? '—'}</dd></div>
                      <div><dt>CSPs under it</dt><dd>{detail.csp_count} ({detail.active_count} active)</dd></div>
                      {detail.below.length > 0 && <div><dt>Passes down to</dt><dd>{detail.below.slice(0, 12).map((b) => b.name).join(', ')}{detail.below.length > 12 ? ` and ${detail.below.length - 12} more` : ''}</dd></div>}
                    </dl>
                    {detail.contacts.length > 0 && (
                      <div className="hi-block"><h3>Who to reach</h3>
                        {detail.contacts.map((c) => <div key={c.role} className="hi-contact"><b>{c.name ?? c.role}</b> <span>{[c.email, c.mobile].filter(Boolean).join(' · ') || '—'}</span></div>)}
                      </div>
                    )}
                    {detail.csps.length > 0 && (
                      <div className="hi-block"><h3>CSPs under it ({detail.csps.length}{detail.csps.length >= 300 ? '+' : ''})</h3>
                        <ul className="hi-csps">{detail.csps.map((c) => <li key={c.code} className={`${c.active ? '' : 'hi-off'} ${cspCode === c.code ? 'hi-csp--on' : ''}`}><button type="button" className="hi-csp-btn" onClick={() => setCspCode(c.code)} aria-label={`Open the agent of ${c.name}`}>{c.name}</button> <span>{c.code}{c.active ? '' : ' · inactive'}</span></li>)}</ul>
                      </div>
                    )}
                  </>
                )}
              </Card>

              {(detail?.campaigns ?? []).map((cp) => (
                <Card key={cp.campaign.id} title={`Campaign: ${cp.campaign.name}`} testid="node-campaign" right={<span className="hi-note">{cp.scope_csps} CSPs under {detail?.name}</span>}>
                  <p className="hi-note">{cp.campaign.status === 'draft' ? 'Draft: nothing has been sent or scheduled yet. ' : ''}Every CSP is asked for the same each day, so this is how the CSPs under {detail?.name} are doing against it. A message and an AI call go to each CSP.</p>
                  <p className="hi-campaign-headline">{cp.headline}</p>
                  <CampaignProgressBody prog={cp} />
                </Card>
              ))}
              {detail && <TellAgent businessId={businessId} nodeId={detail.id} label={`the ${detail.name} agent`} />}
              {cspCode && !cspView && <Card><div className="hi-empty">Loading the agent…</div></Card>}
              {cspView && <CspAgentCard view={cspView} onClose={() => setCspCode(null)} />}
              {cspView && (cspView.instructions ?? []).length > 0 && (
                <Card title="Because of your instruction" testid="csp-instructions">
                  <ul className="hi-issues">{(cspView.instructions ?? []).map((i) => <li key={i.id}><b>{KIND_WORDS[i.kind]}</b>{i.product ? ` ${i.product}` : ''}{i.until ? ` until ${i.until}` : ''}: {i.text} <span className="hi-note">(from {i.from})</span></li>)}</ul>
                </Card>
              )}
              {cspView && (cspView.chain ?? []).length > 0 && (
                <Card title="How it reached this CSP" testid="csp-chain">
                  <ol className="hi-issues">{(cspView.chain ?? []).map((c, i) => <li key={`${c.instruction_id}-${i}`}><b>{c.agent}</b> — {c.note} <span className="hi-note">("{c.text}")</span></li>)}</ol>
                </Card>
              )}
              {cspView && (cspView.insights ?? []).length > 0 && (
                <Card title="What the Insights agent found" testid="csp-insights" right={<span className="hi-note">read from its daily numbers, once a day</span>}>
                  <ul className="hi-issues">
                    {(cspView.insights ?? []).map((i) => (
                      <li key={i.product}><b>{i.product}: {i.title}.</b> {i.assessment}
                        {i.evidence.length > 0 && <div className="hi-note">{i.evidence.join(' ')}</div>}
                        <div className="hi-note">{i.recommendation ? `Asks for: ${i.recommendation}` : 'Nothing to send: a message cannot fix this, or nothing needs fixing.'}</div>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
              {cspView && (cspView.campaign ?? []).map((cc) => (
                <Card key={cc.campaign.id} title={`Campaign: ${cc.campaign.name}`} testid="csp-campaign" right={<span className="hi-note">{cc.days_met} of {cc.days.length} days on target</span>}>
                  <table className="hi-table" aria-label="This CSP's campaign days">
                    <thead><tr><th>Day</th><th>Asked</th><th>Did</th><th>Message</th><th>AI call</th></tr></thead>
                    <tbody>
                      {cc.days.map((d) => (
                        <tr key={d.date} data-testid={`csp-campaign-day-${d.date}`}>
                          <td><b>{d.date.slice(8, 10)}/{d.date.slice(5, 7)}</b><div className="hi-note">{d.state === 'today' ? 'today' : d.state === 'past' ? '' : 'ahead'}</div></td>
                          <td>{['apy', 'pmjjby', 'pmsby'].filter((k) => (d.targets[k] ?? 0) > 0).map((k) => `${k.toUpperCase()} ${d.targets[k]}`).join(', ')}</td>
                          <td>{d.done === null ? <span className="hi-note">counted the morning after</span> : <>{['apy', 'pmjjby', 'pmsby'].filter((k) => (d.targets[k] ?? 0) > 0).map((k) => `${k.toUpperCase()} ${d.done?.[k] ?? 0}`).join(', ')} <Badge tone={d.met ? 'good' : 'warn'}>{d.met ? 'met' : 'short'}</Badge></>}</td>
                          <td>{d.message.sent ? `${d.message.sent} sent` : d.state === 'upcoming' ? 'not yet' : 'none sent'}{d.message.line ? <div className="hi-note">{d.message.line}</div> : null}</td>
                          <td>{d.call ? `${d.call.status}${d.call.result ? ', result back' : ''}` : d.state === 'upcoming' ? 'scheduled' : 'none'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {cc.reasons.length > 0 && <><h4 className="hi-h">Why it is short</h4><ul className="hi-issues">{cc.reasons.map((r) => <li key={r}>{r}</li>)}</ul></>}
                </Card>
              ))}
              {cspView && cspView.month_plan && (
                <Card title="This month's plan" testid="csp-month-plan" right={<span className="hi-note">{cspView.month_plan.month}</span>}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                    <span className="hi-chip">Share ₹{cspView.month_plan.share_inr.toLocaleString('en-IN')}</span>
                    <span className="hi-chip">Target {cspView.month_plan.target_txns.toLocaleString('en-IN')} transactions</span>
                    <span className="hi-chip">Done {cspView.month_plan.mtd_txns.toLocaleString('en-IN')}{cspView.month_plan.pct_done !== null ? ` (${cspView.month_plan.pct_done}%)` : ''}</span>
                    <span className="hi-chip">Needs {cspView.month_plan.per_day_txns.toLocaleString('en-IN')} a day for {cspView.month_plan.days_left} days</span>
                  </div>
                  <p className="hi-note">{cspView.month_plan.words}</p>
                </Card>
              )}
              {cspView && (cspView.product_agents ?? []).length > 0 && (
                <Card title="Product agents under this CSP" testid="csp-product-agents">
                  <ul className="hi-issues">{(cspView.product_agents ?? []).map((p) => (
                    <li key={p.goal_id}>
                      <b>{p.product}</b>{p.is_focus ? ' (focus)' : ''}: {p.insight}{p.plan ? <span className="hi-note"> Plan: {p.plan}</span> : null}
                      {(p.received ?? []).length > 0 && (
                        <ul className="hi-records">{(p.received ?? []).map((r, i) => <li key={i}><span className="hi-note">{r.from} told it:</span> {r.text} <span className="hi-note">({r.note})</span></li>)}</ul>
                      )}
                    </li>
                  ))}</ul>
                </Card>
              )}
              {cspView && (cspView.logic_agents ?? []).length > 0 && (
                <Card title="E.Y.E.S, Eric and SARA: straight to this CSP" testid="csp-logic-agents">
                  <div className="hi-note">They are not in the chain above. Each acts on this CSP directly, and every message is recorded here.</div>
                  <ul className="hi-issues">{(cspView.logic_agents ?? []).map((a) => (
                    <li key={a.logic}>
                      <b>{a.name}</b>: {a.does} {a.messages === 0 ? 'Nothing sent to this CSP yet.' : `${a.sent} sent, ${a.not_sent} not sent.`}
                      {a.last ? <span className="hi-note"> Last: {a.last.status} by {a.last.channel}, because {a.last.because}.</span> : null}
                      {a.held_now ? <span className="hi-note"> {a.held_now}</span> : null}
                      {a.never_held ? <span className="hi-note"> Never held by an instruction.</span> : null}
                    </li>
                  ))}</ul>
                </Card>
              )}
              {cspView && cspCode && <TellAgent businessId={businessId} cspCode={cspCode} label={`${cspView.csp.name}'s agent`} />}

              <SbiCard businessId={businessId} />
              <CalendarCard businessId={businessId} />

              <Card title="Things to fix" testid="hierarchy-issues">
                {tree.issues.length === 0 ? <div className="hi-empty">Everything matched.</div> : (
                  <ul className="hi-issues">{tree.issues.map((i) => <li key={i.kind}><b>{i.count}</b> {i.words}</li>)}</ul>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default HierarchyPage;
