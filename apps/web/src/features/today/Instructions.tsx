import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { Badge, Card, type Tone } from '../../ui/cards';

// "Instruct an agent": anyone signed in (a view-only leader too) writes what an agent should do; an admin accepts, marks done or declines it,
// with an answer the writer sees. An instruction does not change an agent by itself.
interface Instruction { id: string; author: string; agent: string; agent_name: string; text: string; status: 'new' | 'accepted' | 'done' | 'declined'; answer: string | null; answered_by: string | null; ai_status: 'waiting_for_ai' | 'drafted' | 'failed'; ai_draft: string | null; created_at: number }
interface AgentOpt { key: string; name: string }

const STATUS: Record<Instruction['status'], { word: string; tone: Tone }> = {
  new: { word: 'Waiting for an answer', tone: 'warn' },
  accepted: { word: 'Accepted, being done', tone: 'info' },
  done: { word: 'Done', tone: 'good' },
  declined: { word: 'Declined', tone: 'bad' },
};

export function Instructions({ businessId, canAnswer, viewOnly, prefill }: { businessId: string; canAnswer: boolean; viewOnly: boolean; prefill?: { agent: string; text: string; n: number } | null }) {
  const [rows, setRows] = useState<Instruction[]>([]);
  const [agents, setAgents] = useState<AgentOpt[]>([]);
  const [agent, setAgent] = useState('');
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const load = () => {
    apiRequest<{ data: Instruction[]; agents: AgentOpt[] }>('/instructions', { query: { businessId } })
      .then((r) => { setRows(r.data ?? []); setAgents(r.agents ?? []); })
      .catch(() => undefined);
  };
  useEffect(load, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (prefill) { setAgent(prefill.agent); setText(prefill.text); setMsg('Check the wording, then send it.'); } }, [prefill]);

  const send = () => {
    if (!agent || !text.trim()) { setMsg('Choose the agent and write the instruction.'); return; }
    setBusy(true);
    apiRequest('/instructions', { method: 'POST', query: { businessId }, body: { agent, text } })
      .then(() => { setText(''); setMsg('Sent. An admin will answer it here.'); load(); })
      .catch((e: Error) => setMsg(e.message))
      .finally(() => setBusy(false));
  };
  const answer = (id: string, status: Instruction['status']) => {
    apiRequest('/instructions', { method: 'POST', query: { businessId }, body: { id, status, answer: answers[id] ?? '' } }).then(load).catch((e: Error) => setMsg(e.message));
  };

  return (
    <Card title="Instruct an agent" right={rows.filter((r) => r.status === 'new').length ? <Badge tone="warn">{rows.filter((r) => r.status === 'new').length} new</Badge> : undefined}>
      {viewOnly && <p className="cd-text">This is a view-only login: you can see everything, and you change things by writing an instruction here.</p>}
      <p className="cd-text">Tell an agent what you want. It is not applied by itself: an admin accepts it and makes the change, or says why not.</p>
      <div className="cd-note">
        <select aria-label="Which agent" value={agent} onChange={(e) => setAgent(e.target.value)} style={{ padding: 6, marginBottom: 6, maxWidth: '100%' }}>
          <option value="">Choose the agent…</option>
          {agents.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
        </select>
        <textarea aria-label="Instruction" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: this week put every Godda CSP on the RM call list." style={{ width: '100%', boxSizing: 'border-box', padding: 8 }} />
        <button type="button" className="cd-cta" disabled={busy} onClick={send}>Send instruction</button>
        {msg && <p className="cd-text">{msg}</p>}
      </div>
      {rows.map((r) => (
        <div className="cd-note" key={r.id}>
          <small>{r.agent_name} · {r.author} · {new Date(r.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
          {r.text}
          {r.status !== 'done' && r.status !== 'declined' && r.ai_status === 'waiting_for_ai' && <p className="cd-text"><small>TARA will work out a plan for this once its AI is switched on.</small></p>}
          {r.ai_draft && <details><summary>TARA's plan for this (not applied until an admin approves)</summary><p className="cd-text" style={{ whiteSpace: 'pre-line' }}>{r.ai_draft}</p></details>}
          <div><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].word}</Badge>{r.answer && <span className="cd-text"> {r.answer}{r.answered_by ? ` (${r.answered_by})` : ''}</span>}</div>
          {canAnswer && r.status !== 'done' && r.status !== 'declined' && (
            <div>
              <input aria-label="Answer" placeholder="Answer (optional)" value={answers[r.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [r.id]: e.target.value })} style={{ width: '100%', boxSizing: 'border-box', padding: 6, margin: '6px 0' }} />
              {r.status === 'new' && <><button type="button" className="cd-cta" onClick={() => answer(r.id, 'accepted')}>Accept</button>{' '}</>}
              <button type="button" className="cd-cta" onClick={() => answer(r.id, 'done')}>Mark done</button>{' '}
              <button type="button" className="cd-cta" onClick={() => answer(r.id, 'declined')}>Decline</button>
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}
