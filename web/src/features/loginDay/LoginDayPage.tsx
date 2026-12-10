import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { Badge, InfoPop, KpiCard, type Tone } from '../../ui/cards';
import '../../ui/cards.css';
import './login-day.css';

interface Biz { id: string; name: string; status: string }
interface Circle { circle: string; csps: number; callable: number }
interface Preview { circle: string; total: number; callable: number; skipped: number; sample: Array<{ name: string; mobile: string; csp_code: string; branch_name: string }>; skipped_list: Array<{ csp_code: string; name: string; reason: string }> }
interface LoginDay { id: string; circle: string; login_date: string; call_date: string; scheme_text: string; status: 'scheduled' | 'calling' | 'done' | 'cancelled'; calls: Record<string, number> }
interface CallDetail { call: { id: string; name: string; csp_code: string; status: string }; briefing: string | null; questions: Array<{ asked_at: number; question: string; understood: boolean; answer: string }> }
interface CallRow { id: string; questions: number; csp_code: string; name: string; mobile: string | null; branch_name: string | null; call_id: string; status: string; detail: string | null; batch_id: string | null }

const STATUS_LABEL: Record<LoginDay['status'], string> = { scheduled: 'Waiting for the call day', calling: 'Calls going out', done: 'Done', cancelled: 'Cancelled' };
const CALL_LABEL: Record<string, string> = { planned: 'waiting', claimed: 'being handed over', queued: 'handed to the voice AI', failed: 'failed', skipped: 'not called' };

const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

export function LoginDayPage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [circles, setCircles] = useState<Circle[]>([]);
  const [days, setDays] = useState<LoginDay[]>([]);
  const [defaultSchemes, setDefaultSchemes] = useState('PMJJBY aur PMSBY');
  const [circle, setCircle] = useState('');
  const [loginDate, setLoginDate] = useState('');
  const [callDate, setCallDate] = useState('');
  const [callDateTouched, setCallDateTouched] = useState(false);
  const [schemes, setSchemes] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        if (active.length === 1) setBusinessId(active[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<{ data: Circle[]; default_schemes: string }>('/login-day/circles', { query: { businessId } })
      .then((r) => { setCircles(r.data); setDefaultSchemes(r.default_schemes); })
      .catch((e: Error) => setError(e.message));
    apiRequest<{ data: LoginDay[] }>('/login-day', { query: { businessId } })
      .then((r) => setDays(r.data))
      .catch((e: Error) => setError(e.message));
  }, [businessId]);
  useEffect(load, [load]);

  // the calls usually go out on the login day itself: follow the login day until the call day is changed by hand
  useEffect(() => { if (!callDateTouched) setCallDate(loginDate); }, [loginDate, callDateTouched]);

  const ready = Boolean(businessId && circle && loginDate && callDate);

  // what is live (waiting for its call day, or calling now) stays in front; what is done or cancelled is history, opened on a click, as in the RM's own app
  const activeDays = days.filter((d) => d.status === 'scheduled' || d.status === 'calling');
  const pastDays = days.filter((d) => d.status === 'done' || d.status === 'cancelled');

  const doPreview = async () => {
    setError(null); setNote(null); setPreview(null); setBusy(true);
    try {
      setPreview(await apiRequest<Preview>('/login-day/preview', { method: 'POST', body: { businessId, circle } }));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const schedule = async () => {
    setError(null); setNote(null); setBusy(true);
    try {
      await apiRequest('/login-day', { method: 'POST', body: { businessId, circle, loginDate, callDate, schemeText: schemes } });
      setNote(`Done. ${circle} circle will be phoned on ${callDate} about its login day on ${loginDate}.`);
      setPreview(null);
      load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  // "Call now": prepare the list and start today. It shows the real count and asks once first — real calls cannot be recalled.
  const callNow = async () => {
    setError(null); setNote(null); setBusy(true);
    try {
      const day = loginDate || todayIst();
      const pv = await apiRequest<Preview>('/login-day/preview', { method: 'POST', body: { businessId, circle } });
      setPreview(pv);
      if (!window.confirm(`Phone ${pv.callable} CSPs of ${circle} now about their login day on ${day}? Calls cannot be recalled once they start.`)) return;
      const r = await apiRequest<{ starts?: string | null }>('/login-day', { method: 'POST', body: { businessId, circle, loginDate: day, callDate: todayIst(), schemeText: schemes } });
      setNote(`The list for ${circle} is ready (${pv.callable} CSPs). ${r.starts ?? ''}`.trim());
      setPreview(null);
      load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const cancel = async (id: string) => {
    setError(null); setNote(null);
    try {
      const r = await apiRequest<{ note?: string }>(`/login-day/${id}/cancel`, { method: 'POST', body: {} });
      setNote(`Cancelled. ${r.note ?? ''}`);
      load();
    } catch (e) { setError((e as Error).message); }
  };

  const retry = async (id: string) => {
    setError(null); setNote(null);
    try {
      const r = await apiRequest<{ requeued: number; note?: string }>(`/login-day/${id}/retry`, { method: 'POST', body: {} });
      setNote(`${r.requeued} call${r.requeued === 1 ? '' : 's'} queued again. ${r.note ?? ''}`);
      load();
    } catch (e) { setError((e as Error).message); }
  };

  const showCall = async (rowId: string) => {
    setError(null);
    try { setDetail(await apiRequest<CallDetail>(`/login-day/call/${rowId}`)); } catch (e) { setError((e as Error).message); }
  };

  const toggle = async (id: string) => {
    setDetail(null);
    if (open === id) { setOpen(null); return; }
    setOpen(id);
    try {
      const r = await apiRequest<{ calls: CallRow[] }>(`/login-day/${id}/calls`);
      setCalls(r.calls);
    } catch (e) { setError((e as Error).message); setCalls([]); }
  };

  // One login day with its actions and, when opened, its calls. Used by both lists below.
  const renderDay = (d: LoginDay) => (
          <div key={d.id} className={`ld-day ${d.status}`} data-testid="ld-day">
            <div className="ld-day-head">
              <b>{d.circle}</b>
              <span>login day {d.login_date}</span>
              <span>calls on {d.call_date}</span>
              <Badge tone={({ scheduled: 'info', calling: 'warn', done: 'good', cancelled: 'mute' } as Record<string, Tone>)[d.status]}>{STATUS_LABEL[d.status]}</Badge>
              <span className="ld-spacer" />
              <button type="button" className="ld-link" onClick={() => toggle(d.id)}>{open === d.id ? 'Hide' : 'See each call'}</button>
              {(d.calls.claimed || d.calls.failed) && d.status !== 'cancelled' && d.status !== 'scheduled' ? <button type="button" className="ld-link" onClick={() => retry(d.id)}>Place the calls again</button> : null}
              {(d.status === 'scheduled' || d.status === 'calling') && <button type="button" className="ld-link danger" onClick={() => cancel(d.id)}>Cancel</button>}
            </div>
            <div className="ld-day-sub">
              {d.scheme_text}
              {Object.keys(d.calls).length > 0 && ' · ' + Object.entries(d.calls).map(([k, n]) => `${n} ${CALL_LABEL[k] ?? k}`).join(' · ')}
            </div>
            {open === d.id && (
              <table className="ld-calls">
                <thead><tr><th>CSP</th><th>Branch</th><th>Status</th><th>Tracking ID</th></tr></thead>
                <tbody>
                  {calls.map((c) => (
                    <tr key={c.call_id} className={c.status}>
                      <td><button type="button" className="ld-link" onClick={() => showCall(c.id)} aria-label={`What the AI knows about ${c.name}`}>{c.name}</button> <small>({c.csp_code})</small>{c.questions > 0 && <small className="ld-asked"> · asked {c.questions}</small>}</td>
                      <td>{c.branch_name ?? '—'}</td>
                      <td>{CALL_LABEL[c.status] ?? c.status}{c.detail ? ` — ${c.detail}` : ''}</td>
                      <td><code>{c.call_id}</code></td>
                    </tr>
                  ))}
                  {calls.length === 0 && <tr><td colSpan={4} className="ld-empty">Calls are planned on the call day.</td></tr>}
                </tbody>
              </table>
            )}
            {open === d.id && detail && (
              <div className="ld-detail" data-testid="ld-detail">
                <b>What the AI knows about {detail.call.name} ({detail.call.csp_code})</b>
                <pre className="ld-briefing">{detail.briefing ?? 'No briefing could be prepared.'}</pre>
                <b>Questions asked during the call</b>
                {detail.questions.length === 0
                  ? <div className="ld-empty">None yet.</div>
                  : detail.questions.map((q) => (
                    <div key={q.asked_at + q.question} className="ld-qa">
                      <div>🗣️ {q.question}{!q.understood && <small> (could not be answered from data)</small>}</div>
                      <pre>{q.answer}</pre>
                    </div>
                  ))}
                <button type="button" className="ld-link" onClick={() => setDetail(null)}>Close</button>
              </div>
            )}
          </div>

  );

  return (
    <div className="cd cd-light ld" data-testid="login-day-page">
      <header className="cd-bar">
        <div>
          <h1>Login Day calls</h1>
          <div className="cd-bar-sub">The voice AI phones every CSP of a circle on its call day.</div>
        </div>
        <div className="cd-bar-space" />
        {businesses.length > 1 && (
          <label className="cd-pick"><span>Business</span>
            <select id="ld-biz" className="cd-select" value={businessId} onChange={(e) => setBusinessId(e.target.value)} aria-label="Business">
              <option value="">Choose…</option>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <InfoPop label="How it works" title="How Login Day calls work">
          <p>Tell TARA which circle has its login day. On the call day the voice AI (Voxbot) phones every CSP of that circle who has a phone number and informs them.</p>
          <p>Calls go out between 9 am and 7 pm, about 5 minutes after you start them.</p>
          <p>You can also just tell the agent in the Workspace: “Patna circle ka login day 20 Oct hai”.</p>
        </InfoPop>
      </header>

      <div className="cd-grid4" data-testid="ld-summary">
        <KpiCard icon="🗓️" label="Login days planned" value={days.filter((d) => d.status === 'scheduled' || d.status === 'calling').length} badge={days.some((d) => d.status === 'calling') ? 'Calling now' : days.some((d) => d.status === 'scheduled') ? 'Coming up' : 'None planned'} badgeTone={days.some((d) => d.status === 'calling') ? 'warn' : days.some((d) => d.status === 'scheduled') ? 'info' : 'mute'} sub="waiting for their day, or calling now" />
        <KpiCard icon="⏳" label="Calls waiting" value={days.reduce((n, d) => n + (d.calls.planned ?? 0) + (d.calls.claimed ?? 0), 0)} badge="To go" badgeTone="warn" sub="not yet handed to the voice AI" />
        <KpiCard icon="🤖" label="Handed to the voice AI" value={days.reduce((n, d) => n + (d.calls.queued ?? 0), 0)} badge="Placed" badgeTone="good" sub="across all login days" />
        <KpiCard icon="⚠️" label="Failed or skipped" value={days.reduce((n, d) => n + (d.calls.failed ?? 0) + (d.calls.skipped ?? 0), 0)} badge={days.some((d) => (d.calls.failed ?? 0) > 0) ? 'Look at these' : 'None'} badgeTone={days.some((d) => (d.calls.failed ?? 0) > 0) ? 'bad' : 'good'} sub="no usable number, or refused" />
      </div>

      {error && <div className="ld-error" role="alert">{error}</div>}
      {note && <div className="ld-note" data-testid="ld-note">{note}</div>}

      <section className="cd-card ld-card">
        <h3>Add a login day</h3>
        <div className="ld-form">
          <label>Circle
            <select value={circle} onChange={(e) => { setCircle(e.target.value); setPreview(null); }} aria-label="Circle" disabled={!businessId}>
              <option value="">Choose a circle…</option>
              {circles.map((c) => <option key={c.circle} value={c.circle}>{c.circle} — {c.callable} of {c.csps} CSPs can be phoned</option>)}
            </select>
          </label>
          <label>Login day
            <input type="date" value={loginDate} min={todayIst()} onChange={(e) => setLoginDate(e.target.value)} aria-label="Login day" />
          </label>
          <label>Call them on
            <input type="date" value={callDate} min={todayIst()} max={loginDate || undefined} onChange={(e) => { setCallDate(e.target.value); setCallDateTouched(true); }} aria-label="Call day" />
          </label>
          <label className="ld-wide">Schemes the call talks about
            <input type="text" value={schemes} placeholder={defaultSchemes} onChange={(e) => setSchemes(e.target.value)} aria-label="Schemes" />
          </label>
        </div>
        <div className="ld-actions">
          <button type="button" className="ld-btn" onClick={doPreview} disabled={!circle || busy}>Who will be called?</button>
          <button type="button" className="ld-btn" onClick={schedule} disabled={!ready || busy}>Schedule the calls</button>
          <button type="button" className="ld-btn primary" onClick={callNow} disabled={!circle || !businessId || busy}>Prepare the list and call now</button>
        </div>

        {preview && (
          <div className="ld-preview" data-testid="ld-preview">
            <b>{preview.callable} CSPs in {preview.circle} will be phoned</b>
            {preview.skipped > 0 && <span> · {preview.skipped} will not be (no usable phone number)</span>}
            <ul>
              {preview.sample.map((s) => <li key={s.csp_code}>{s.name} ({s.csp_code}) · {s.mobile} · {s.branch_name}</li>)}
              {preview.callable > preview.sample.length && <li className="ld-more">…and {preview.callable - preview.sample.length} more</li>}
            </ul>
          </div>
        )}
      </section>

      <section className="cd-card ld-card" data-testid="ld-planned">
        <h3>Planned login days</h3>
        {activeDays.length === 0 && <div className="ld-empty">Nothing planned right now.{pastDays.length > 0 ? ' Earlier login days are under History.' : ''}</div>}
        {activeDays.map(renderDay)}
      </section>

      <section className="cd-card ld-card" data-testid="ld-history">
        <button type="button" className="ld-history-toggle" onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory} data-testid="ld-history-toggle">
          <h3>History</h3>
          <span className="ld-history-count">{pastDays.length} past login day{pastDays.length === 1 ? '' : 's'}</span>
          <span className="ld-spacer" />
          <span className="ld-link">{showHistory ? 'Hide' : 'Show'}</span>
        </button>
        {showHistory && pastDays.length === 0 && <div className="ld-empty">No past login days yet.</div>}
        {showHistory && pastDays.map(renderDay)}
      </section>
    </div>
  );
}
