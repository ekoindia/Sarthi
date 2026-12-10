import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../entities/api/http';
import { dayInWords } from '../../ui/format';
import { Instructions } from './Instructions';
import { Welcome } from './Welcome';
import { useShellSession } from '../../app/session';
import { Badge, Card, InfoPop, KpiCard, LineChart, MeterRow, ScaleBar, ThemeButton, useCardTheme, type Tone } from '../../ui/cards';

interface Biz { id: string; name: string; status: string }
interface Month {
  available: boolean; label: string | null; target_inr: number; accrued_inr?: number; projected_inr?: number; gap_inr?: number;
  pct_of_target?: number; pct_accrued?: number; days_in_month: number; day_of_month: number; status?: 'on_track' | 'close' | 'behind';
  headline?: string; how?: string[]; as_of?: string; ahead_of_straight_line_inr?: number;
}
interface Action { key: string; severity: 'decision' | 'problem' | 'growth' | 'routine'; title: string; detail: string; link: string }
interface TodayData {
  business: { id: string; name: string }; today: string; month: Month;
  waiting: { proposals: number; findings: Array<{ severity: string; title: string }>; login_day_calls: number; rm_calls_open: number; nudges_today: Record<string, number> };
  sent_today?: { whatsapp: number; email: number; failed: number; total: number; waiting: number };
  actions: Action[]; recent_agent_notes: Array<{ message: string; created_at: number }>;
  briefing?: { did: Array<{ agent: string; text: string }>; stuck: Array<{ agent: string; text: string }>; growth: Array<{ title: string; worth: string; how: string }>; limits: string[]; competition?: { researched_on: string; note: string; items: Array<{ who: string; what: string; why_it_matters: string; sure: string }> } | null; scorecard?: { window_days: number; agents: Array<{ agent: string; autonomy: { pct: number | null; text: string }; improving: { verdict: string; text: string } }> } | null };
  week?: { span?: number; from: string; to: string; messages_total: number; messages_by_day: Array<{ date: string; messages: number; whatsapp?: number; email?: number }>; calls_handed_over: number; decisions_made: number; opt_outs: number; commission_earned_inr: number | null };
}

const SEVERITY_LABEL: Record<Action['severity'], string> = { decision: 'Needs your decision', problem: 'Needs attention', growth: 'Biggest opportunity', routine: 'Today' };
const STATUS_WORD = { on_track: 'On track', close: 'Close', behind: 'Behind' } as const;
const TONE_OF: Record<string, Tone> = { on_track: 'good', close: 'warn', behind: 'bad' };

export const inrShort = (n: number): string => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} cr` : n >= 1e5 ? `₹${(n / 1e5).toFixed(1)} lakh` : `₹${Math.round(n).toLocaleString('en-IN')}`);

function greeting(): string {
  const h = new Date(Date.now() + 5.5 * 3600e3).getUTCHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const openFind = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

interface Decision { id: string; agent_key: string; kind: string; title: string; audience_size: number; expected_units: number; reasoning: string[]; status: string; action?: { message?: string; executed?: { what: string } } }

// What the product agents thought through and decided today. They only propose: nothing goes to CSPs, DCs or RMs until the owner approves it here.
function AgentDecisions({ businessId, canDecide = true }: { businessId: string; canDecide?: boolean }) {
  const [rows, setRows] = useState<Decision[] | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => {
    apiRequest<{ day: string | null; decisions: Decision[] }>('/agent-decisions', { query: { businessId } })
      .then((r) => { setRows(r.decisions ?? []); setDay(r.day); })
      .catch(() => setRows(null));
  };
  useEffect(load, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps
  const answer = (id: string, action: 'approve' | 'reject') => {
    setBusy(id);
    apiRequest('/agent-decisions', { method: 'POST', query: { businessId }, body: { id, action } }).then(load).catch(() => undefined).finally(() => setBusy(null));
  };
  if (!rows || rows.length === 0) return null;
  const acts = rows.filter((d) => d.kind !== 'hold');
  const holds = rows.filter((d) => d.kind === 'hold');
  return (
    <Card title="What your product agents decided" right={day ? <Badge tone="info">{day}</Badge> : undefined}>
      <p className="cd-text">Each agent looked at its product's numbers, weighed its options and chose. Nothing is sent until you approve.</p>
      {acts.map((d) => (
        <div className="cd-note" key={d.id}>
          <small>{d.status === 'proposed' ? 'Waiting for you' : d.status}{d.audience_size ? ` · ${d.audience_size} CSPs` : ''}</small>
          <b>{d.title}</b>
          {d.action?.message && <blockquote className="cd-text"><small>The exact message that will be sent if you approve:</small><br />{d.action.message}</blockquote>}
          {d.action?.executed && <p className="cd-text"><b>Done:</b> {d.action.executed.what}.</p>}
          <details><summary>Why it decided this</summary>{d.reasoning.map((r, i) => <p className="cd-text" key={i}>{r}</p>)}</details>
          {(d.status === 'proposed' && canDecide) && (
            <div>
              <button type="button" className="cd-cta" disabled={busy === d.id} onClick={() => answer(d.id, 'approve')}>Approve</button>{' '}
              <button type="button" className="cd-cta" disabled={busy === d.id} onClick={() => answer(d.id, 'reject')}>Reject</button>
            </div>
          )}
        </div>
      ))}
      {holds.length > 0 && <p className="cd-text"><b>Decided to hold:</b> {holds.map((d) => d.title).join(' · ')}</p>}
    </Card>
  );
}

export function TodayPage() {
  const [businesses, setBusinesses] = useState<Biz[]>([]);
  const [businessId, setBusinessId] = useState('');
  const [data, setData] = useState<TodayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [days, setDays] = useState(7);
  const [channel, setChannel] = useState<'all' | 'whatsapp' | 'email'>('all');
  const [theme, toggleTheme] = useCardTheme();
  const sess = useShellSession();
  const role = sess.status === 'authed' ? sess.session.role : null;
  const viewOnly = role === 'standard_user';
  const [prefill, setPrefill] = useState<{ agent: string; text: string; n: number } | null>(null);

  useEffect(() => {
    apiRequest<{ data: Biz[] }>('/businesses', { query: { limit: 200 } })
      .then((r) => {
        const active = r.data.filter((b) => b.status !== 'archived');
        setBusinesses(active);
        let saved = '';
        try { saved = localStorage.getItem('tara.today.business') ?? ''; } catch { /* private window: just pick the first */ }
        setBusinessId(active.find((b) => b.id === saved)?.id ?? active[0]?.id ?? '');
        if (active.length === 0) setLoading(false);
      })
      .catch((e: Error) => { setError(e.message); setLoading(false); });
  }, []);

  useEffect(() => {
    if (!businessId) return;
    setLoading(true);
    setError(null);
    apiRequest<TodayData>('/today', { query: { businessId, days } })
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [businessId, tick, days]);

  const pick = (id: string) => {
    setBusinessId(id);
    try { localStorage.setItem('tara.today.business', id); } catch { /* not remembering is fine */ }
  };

  const m = data?.month;
  const st = data?.sent_today;
  const w = data?.week;
  const trend = w ? w.messages_by_day.map((d) => d.messages) : undefined;
  const money = Boolean(m?.available && m.accrued_inr !== undefined && m.projected_inr !== undefined);

  const chart = (() => {
    if (!w) return null;
    const labels = w.messages_by_day.map((d) => shortDay(d.date));
    const wa = w.messages_by_day.map((d) => d.whatsapp ?? 0);
    const em = w.messages_by_day.map((d) => d.email ?? 0);
    const series = channel === 'whatsapp' ? [{ key: 'wa', label: 'WhatsApp', color: 'var(--cd-green)', values: wa }]
      : channel === 'email' ? [{ key: 'em', label: 'Email', color: 'var(--cd-blue)', values: em }]
      : [{ key: 'wa', label: 'WhatsApp', color: 'var(--cd-green)', values: wa }, { key: 'em', label: 'Email', color: 'var(--cd-blue)', values: em }];
    return { labels, series };
  })();

  return (
    <div className={`cd cd-${theme}`} data-testid="today-page">
      <header className="cd-bar">
        <div>
          <h1>{greeting()}</h1>
          <div className="cd-bar-sub">{data ? `${data.business.name} · ${data.today}` : 'Loading your day…'}</div>
        </div>
        <button type="button" className="cd-search" onClick={openFind} aria-label="Find a page (Ctrl+K)">🔍 <span>Find a page…</span></button>
        <div className="cd-bar-space" />
        {businesses.length > 1 && (
          <label className="cd-pick">
            <span>Business</span>
            <select className="cd-select" value={businessId} onChange={(e) => pick(e.target.value)} aria-label="Business">
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <label className="cd-pick">
          <span>Period</span>
          <select className="cd-select" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
            <option value={7}>Last 7 days</option>
            <option value={14}>Last 14 days</option>
            <option value={30}>Last 30 days</option>
          </select>
        </label>
        <button type="button" className="cd-round" onClick={() => setTick((t) => t + 1)} disabled={loading} aria-label="Refresh" title="Refresh">↻</button>
        <ThemeButton theme={theme} onToggle={toggleTheme} />
      </header>

      {error && <div className="cd-error" role="alert">{error}</div>}
      {businessId && <Welcome businessId={businessId} onUse={(x) => { setPrefill({ ...x, n: Date.now() }); try { document.getElementById('instruct')?.scrollIntoView({ behavior: 'smooth' }); } catch { /* old browser */ } }} />}
      {loading && !data && <div className="cd-skel" aria-busy="true" aria-label="Loading"><i /><i /><i /></div>}
      {!loading && !error && businesses.length === 0 && <div className="cd-empty">No business yet. Add one in Onboard, then your day appears here.</div>}

      {data && m && (
        <>
          <div className="cd-grid4">
            <KpiCard icon="₹" label="Earned so far this month" value={money ? inrShort(m.accrued_inr as number) : '—'}
              badge={m.status ? STATUS_WORD[m.status] : undefined} badgeTone={m.status ? TONE_OF[m.status] : undefined}
              sub={money ? `${Math.round(m.pct_accrued ?? 0)}% of the ${inrShort(m.target_inr)} goal · counted up to ${dayInWords(m.as_of)}` : 'Not in yet'} to="/rm-plan" testid="tile-earned" spark={m.pct_accrued !== undefined ? [0, (m.pct_accrued as number) * 0.25, (m.pct_accrued as number) * 0.5, (m.pct_accrued as number) * 0.8, m.pct_accrued as number] : undefined} />
            <KpiCard icon="💬" label="Messages sent today" value={(st?.total ?? 0).toLocaleString('en-IN')} testid="tile-sent" to="/messages?date=today" spark={trend}
              aria={`${(st?.total ?? 0).toLocaleString('en-IN')} messages sent today. Open today's messages.`}
              badge={st && st.failed > 0 ? 'Some failed' : 'All going out'} badgeTone={st && st.failed > 0 ? 'bad' : 'good'}
              sub={st ? `${st.whatsapp.toLocaleString('en-IN')} WhatsApp · ${st.email.toLocaleString('en-IN')} email${st.failed > 0 ? ` · ${st.failed} failed` : ''}${st.waiting > 0 ? ` · ${st.waiting} waiting` : ''}` : undefined} />
            <KpiCard icon="✋" label="Waiting for approval" value={data.waiting.proposals} testid="tile-approval" to="/workspace"
              aria={`${data.waiting.proposals} waiting for approval. Open the Workspace.`}
              badge={data.waiting.proposals > 0 ? 'Needs you' : 'Clear'} badgeTone={data.waiting.proposals > 0 ? 'warn' : 'good'} sub="Nothing happens until you approve" />
            <KpiCard icon="📞" label="RM calls still open today" value={data.waiting.rm_calls_open.toLocaleString('en-IN')} testid="tile-rm" to="/rm-plan"
              aria={`${data.waiting.rm_calls_open} RM calls still open. Open the RM plan.`} badge="Today" badgeTone="info" sub="From today's call plan" />
          </div>

          <div className="cd-split">
            <Card title={`Messages sent, last ${w?.span ?? days} days`} testid="chart-card" right={
              <select className="cd-select small" value={channel} onChange={(e) => setChannel(e.target.value as 'all' | 'whatsapp' | 'email')} aria-label="Channel">
                <option value="all">WhatsApp and email</option>
                <option value="whatsapp">WhatsApp only</option>
                <option value="email">Email only</option>
              </select>
            }>
              <div className="cd-big">{(w?.messages_total ?? 0).toLocaleString('en-IN')}</div>
              {chart && w && <LineChart labels={chart.labels} series={chart.series} ariaLabel={`Messages sent each day: ${w.messages_by_day.map((d) => `${d.date} ${d.messages}`).join(', ')}`} />}
            </Card>

            <Card title="This month's momentum" right={m.status ? <Badge tone={TONE_OF[m.status]}>{STATUS_WORD[m.status]}</Badge> : undefined}>
              {money ? (
                <>
                  <div className="cd-big">{Math.round(m.pct_of_target ?? 0)}% <small style={{ fontSize: 14, fontWeight: 400 }}>of the goal at this pace</small></div>
                  <p className="cd-text">{m.headline}</p>
                  <ScaleBar pct={Math.min(100, (m.pct_of_target ?? 0) / 1.2)} left="Far behind" mid="On the goal" right="Ahead" />
                  <div className="cd-meters">
                    <MeterRow label="Earned" value={m.pct_accrued ?? 0} max={100} shown={`${Math.round(m.pct_accrued ?? 0)}%`} />
                    <MeterRow label="Heading for" value={m.pct_of_target ?? 0} max={100} tone={TONE_OF[m.status ?? 'close']} shown={`${Math.round(m.pct_of_target ?? 0)}%`} />
                    <MeterRow label="Month gone" value={m.day_of_month} max={m.days_in_month} tone="mute" shown={`${Math.round((m.day_of_month / m.days_in_month) * 100)}%`} />
                    <MeterRow label="Still to find" value={m.gap_inr ?? 0} max={m.target_inr} tone={m.gap_inr ? 'bad' : 'good'} shown={m.gap_inr ? inrShort(m.gap_inr) : 'covered'} />
                  </div>
                  <div className="cd-mini">
                    <div><span>days left this month</span><b>{m.days_in_month - m.day_of_month}</b></div>
                    <div><span>earned per day so far</span><b>{inrShort((m.accrued_inr as number) / Math.max(1, m.day_of_month - 1))}</b></div>
                    <div>
                      <span>{m.gap_inr ? 'extra needed every day to close the gap' : 'ahead of the goal by'}</span>
                      <b>{m.gap_inr ? `${inrShort(m.gap_inr / Math.max(1, m.days_in_month - m.day_of_month))} daily` : inrShort(Math.abs(m.ahead_of_straight_line_inr ?? 0))}</b>
                      {m.gap_inr ? <span>on top of the forecast pace. In all about {inrShort(Math.max(0, m.target_inr - (m.accrued_inr as number)) / Math.max(1, m.days_in_month - m.day_of_month))} a day, against {inrShort((m.accrued_inr as number) / Math.max(1, m.day_of_month - 1))} now.</span> : null}
                    </div>
                  </div>
                  {m.how && (
                    <InfoPop label="How is this worked out?" title="How this month is worked out">
                      <ul style={{ margin: 0, paddingLeft: 18 }}>{m.how.map((line) => <li key={line}>{line}</li>)}</ul>
                    </InfoPop>
                  )}
                </>
              ) : (
                <p className="cd-text">This month's numbers are not in yet. They appear after the next daily update.</p>
              )}
            </Card>
          </div>

          <div className="cd-grid4">
            <KpiCard icon="🎯" label="Heading for this month" value={money ? inrShort(m.projected_inr as number) : '—'} badge={m.status ? STATUS_WORD[m.status] : undefined} badgeTone={m.status ? TONE_OF[m.status] : undefined} sub={money ? `the goal is ${inrShort(m.target_inr)}` : undefined} />
            <KpiCard icon="🧭" label={m.gap_inr ? 'still to find' : 'goal covered'} value={m.gap_inr ? inrShort(m.gap_inr) : '✓'} badge={m.gap_inr ? 'Gap' : 'Covered'} badgeTone={m.gap_inr ? 'bad' : 'good'} sub="at the pace the forecast expects" />
            <KpiCard icon="🤖" label="Login Day calls to go" value={data.waiting.login_day_calls} testid="tile-login-day" to="/login-day" aria={`${data.waiting.login_day_calls} Login Day calls to go. Open Login Day.`} badge="Voice AI" badgeTone="info" sub="Placed between 9 am and 7 pm" />
            <KpiCard icon="🛡️" label="System problems" value={data.waiting.findings.length} testid="tile-problems" to="/watchdog" aria={`${data.waiting.findings.length} system problems. Open the watchdog.`}
              badge={data.waiting.findings.length ? 'Look at this' : 'Healthy'} badgeTone={data.waiting.findings.length ? 'bad' : 'good'} sub="Checked by the watchdog" />
          </div>

          <div className="cd-grid3">
            <Card title="What to do first">
              {data.actions.length === 0 ? (
                <div className="cd-clear">Nothing needs you right now. The agent is handling the routine work.</div>
              ) : (
                <ol className="cd-alerts">
                  {data.actions.map((a) => (
                    <li key={a.key} className={`cd-alert ${a.severity}`}>
                      <Link to={a.link}>
                        <small>{SEVERITY_LABEL[a.severity]}</small>
                        <strong>{a.title}</strong>
                        {a.detail && <span>{a.detail}</span>}
                        <em aria-hidden="true">Open →</em>
                      </Link>
                    </li>
                  ))}
                </ol>
              )}
            </Card>

            <Card title={`Last ${w?.span ?? days} days`} right={w ? <Badge tone="info">{`${shortDay(w.from)} – ${shortDay(w.to)}`}</Badge> : undefined}>
              {w && (
                <div className="cd-mini">
                  <div><span>messages sent</span><b>{w.messages_total.toLocaleString('en-IN')}</b></div>
                  <div><span>calls handed to the voice AI</span><b>{w.calls_handed_over}</b></div>
                  <div><span>approvals decided</span><b>{w.decisions_made}</b></div>
                  <div><span>commission earned</span><b>{w.commission_earned_inr === null ? '—' : inrShort(w.commission_earned_inr)}</b></div>
                </div>
              )}
              <Link to="/messages" className="cd-cta">Open all messages</Link>
            </Card>

            <div id="instruct"><Instructions businessId={businessId} canAnswer={role === 'operator' || role === 'business_admin'} viewOnly={viewOnly} prefill={prefill} /></div>

            <AgentDecisions businessId={businessId} canDecide={!viewOnly} />

            {data.briefing && (
              <Card title="What your agents did in the last 24 hours">
                {data.briefing.did.length === 0 ? <p className="cd-text">Nothing recorded in the last 24 hours.</p> : data.briefing.did.map((x, i) => <div className="cd-note" key={`d${i}`}><small>{x.agent}</small>{x.text}</div>)}
                {data.briefing.stuck.length > 0 && <p className="cd-text"><b>Stuck or needs a look</b></p>}
                {data.briefing.stuck.map((x, i) => <div className="cd-note" key={`s${i}`}><small>{x.agent}</small>{x.text}</div>)}
                {data.briefing.growth.length > 0 && <p className="cd-text"><b>Biggest ways to grow</b></p>}
                {data.briefing.growth.map((x, i) => <div className="cd-note" key={`g${i}`}><small>{x.worth}</small>{x.title}</div>)}
                <p className="cd-text"><b>What TARA cannot do yet</b></p>
                {data.briefing.competition && data.briefing.competition.items.length > 0 && <p className="cd-text"><b>Competition watch (researched {data.briefing.competition.researched_on}, not a live feed)</b></p>}
                {data.briefing.competition?.items.map((x, i) => <div className="cd-note" key={`cp${i}`}><small>{x.who}</small>{x.what}<br /><b>Why it matters:</b> {x.why_it_matters} <i>({x.sure})</i></div>)}
                {data.briefing.scorecard && data.briefing.scorecard.agents.length > 0 && <p className="cd-text"><b>Agent scorecard (last {data.briefing.scorecard.window_days} days): working alone, and getting better</b></p>}
                {data.briefing.scorecard?.agents.map((x, i) => <div className="cd-note" key={`sc${i}`}><small>{x.agent}</small><b>Autonomy {x.autonomy.pct === null ? 'n/a' : `${x.autonomy.pct}%`}</b>: {x.autonomy.text}<br /><b>Improving: {x.improving.verdict}</b>. {x.improving.text}</div>)}
                {data.briefing.limits.map((x, i) => <div className="cd-note" key={`l${i}`}>{x}</div>)}
              </Card>
            )}

            <Card title="From the agent">
              {data.recent_agent_notes.length > 0 ? (
                <>
                  <p className="cd-text">{data.recent_agent_notes[0].message}</p>
                  {data.recent_agent_notes.slice(1).map((n) => <div className="cd-note" key={n.created_at}><small>Earlier</small>{n.message}</div>)}
                </>
              ) : (
                <p className="cd-text">No notes from the agent yet. When it learns something worth knowing, it appears here.</p>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
