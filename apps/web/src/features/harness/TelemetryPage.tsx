import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Card } from '../../ui/cards';
import { num, when } from './HarnessPage';
import '../../ui/cards.css';
import './harness.css';

interface Job {
  key: string; name: string; when: string; state: 'ok' | 'late' | 'failed' | 'stuck' | 'no_history';
  last_started?: number; last_finished?: number | null; last_ok?: number | null; duration_ms?: number | null;
  runs_7d?: number; failed_7d?: number; late_by_hours?: number | null; note?: string; p50_ms?: number | null; p95_ms?: number | null; timed_runs?: number;
}
interface Slo {
  key: string; name: string; promise: string; target_pct: number; good: number; total: number; pct: number | null; status: 'met' | 'at_risk' | 'breached' | 'no_data';
  budget: { allowed: number; used: number; left: number }; days: Array<{ date: string; ok: boolean | null }>;
}
interface Told {
  at: number; agent: string | null; message: string; decided_by: 'ai' | 'rules' | 'ai_unusable' | 'ai_failed' | 'ai_not_set_up'; action: string | null; product: string | null; until: string | null; reason: string | null;
  latency_ms: number | null; error: string | null; passed_down: string | null; instruction_status: string | null; state: string | null; applied: number | null; csps: number | null; outcome: string | null;
  steps: Array<{ title: string; detail?: string }>;
}
interface Solved { check_key: string; severity: string; title: string; detail: string | null; first_seen_at: number; resolved_at: number; resolution: string | null; fix_note: string | null; times_seen: number; owner?: string; runbook?: string[] }
interface SendDay { date: string; claimed: number; sent: number; failed: number }
interface Telemetry {
  as_of: number; today: string;
  headline: { jobs_ok: number; jobs_total: number; jobs_with_problem: number; critical: number; warnings: number; last_send: { date: string; sent: number; failed: number } | null; held: number | null };
  running: { jobs: Job[] };
  slos?: Slo[];
  did: { days: string[]; sends: Array<{ channel: string; series: SendDay[] }>; rm: Array<{ date: string; planned: number; worked: number }>; today_nudges: Array<{ status: string; n: number }>; login_calls: Array<{ status: string; n: number }> };
  worked: {
    outcome: { as_of: string; messages_sent: number; messages_failed: number; matured: number; acted: number; acted_pct: number | null; base_windows: number; base_acted: number; base_pct: number | null; lift_points: number | null } | null;
    rm_outcomes: Array<{ status: string; n: number }>;
    voice: { handed_over: number | null; results: number | null; questions: number | null };
  };
  told?: Told[];
  right: { open: Array<{ check_key: string; severity: string; title: string; first_seen_at: number; last_seen_at: number; owner?: string; runbook?: string[] }>; resolved_7d: number | null; solved?: Solved[]; held: { n: number | null; attempts: number | null }; sync_issues: Array<{ kind: string; n: number }> };
}

const STATE: Record<Job['state'], { label: string; tone: string }> = {
  ok: { label: 'Running', tone: 'ok' }, late: { label: 'Late', tone: 'warn' }, failed: { label: 'Failed', tone: 'bad' }, stuck: { label: 'Stuck', tone: 'bad' }, no_history: { label: 'No record', tone: 'mute' },
};
const NICE: Record<string, string> = {
  included_in_export: 'sent', send_failed: 'failed to send', planned: 'waiting', withheld: 'held back', queued: 'handed over', failed: 'failed', skipped: 'skipped', claimed: 'claimed',
  done: 'done', promised: 'promised', unreachable: 'not reachable', spoke: 'spoke', will_do: 'will do',
  junk_partner: 'junk partners', name_differs: 'names differ', rm_differs: 'RM differs', scheme_count_differs: 'scheme counts differ', csp_missing_in_tara: 'CSPs missing in TARA', not_in_source: 'not in the source',
};
const DECIDER: Record<Told['decided_by'], string> = { ai: 'Decided by the AI', rules: 'Plain word rules', ai_unusable: 'AI answer unusable: word rules used', ai_failed: 'AI not reached: word rules used', ai_not_set_up: 'AI not set up: word rules used' };
const SLO_WORD: Record<Slo['status'], { label: string; tone: string }> = {
  met: { label: 'Kept', tone: 'ok' }, at_risk: { label: 'At risk', tone: 'warn' }, breached: { label: 'Broken', tone: 'bad' }, no_data: { label: 'Not measured yet', tone: 'mute' },
};

/** The promises TARA makes about its own day, and whether it kept them: the target, what was measured, how many misses are still allowed, and each of the last 14 days. */
function Promises({ slos }: { slos: Slo[] }) {
  return (
    <div className="tl-slos" data-testid="tl-slos">
      {slos.map((s) => (
        <div key={s.key} className={`tl-slo ${SLO_WORD[s.status].tone}`} data-testid={`slo-${s.key}`}>
          <div className="tl-slo-top"><b>{s.name}</b><span className={`tl-state ${SLO_WORD[s.status].tone}`}>{SLO_WORD[s.status].label}</span></div>
          <p className="tl-slo-promise">{s.promise}</p>
          <div className="tl-slo-num"><strong>{s.pct === null ? '—' : `${s.pct}%`}</strong><span>target {s.target_pct}%</span></div>
          <div className="tl-slo-days" role="img" aria-label={`Last 4 weeks: ${s.days.filter((d) => d.ok === true).length} kept, ${s.days.filter((d) => d.ok === false).length} missed`}>
            {s.days.map((d) => <i key={d.date} className={d.ok === null ? 'na' : d.ok ? 'yes' : 'no'} title={`${day(d.date)}: ${d.ok === null ? 'not counted' : d.ok ? 'kept' : 'missed'}`} />)}
          </div>
          <small>{s.total === 0 ? 'Nothing counted yet.' : `${num(s.good)} of ${num(s.total)} ${s.key === 'delivery' ? 'messages' : 'days'} kept · ${s.budget.left >= 0 ? `${num(s.budget.left)} of ${num(s.budget.allowed)} allowed misses left` : `${num(-s.budget.left)} over the allowed ${num(s.budget.allowed)} misses`}`}</small>
        </div>
      ))}
    </div>
  );
}

/** One plain paragraph under a section's title: where the numbers come from and what to read into them. */
const How = ({ children }: { children: React.ReactNode }) => <p className="tl-how" data-testid="tl-how"><b>How this works.</b> {children}</p>;

const nice = (k: string) => NICE[k] ?? k.replace(/_/g, ' ');
const took = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60000)} min`);
const day = (d: string) => `${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;

/** Two-part bars per day: the good part and the bad part, with the numbers readable from the chart itself. */
function Bars({ title, days, good, bad, goodLabel, badLabel }: { title: string; days: string[]; good: number[]; bad: number[]; goodLabel: string; badLabel: string }) {
  const max = Math.max(1, ...days.map((_, i) => good[i] + bad[i]));
  const W = 560; const H = 120; const gap = 6; const bw = (W - gap * (days.length - 1)) / days.length;
  const total = good.reduce((a, b) => a + b, 0); const totalBad = bad.reduce((a, b) => a + b, 0);
  return (
    <figure className="tl-chart" data-testid={`chart-${title}`}>
      <figcaption><b>{title}</b><span>{num(total)} {goodLabel}, {num(totalBad)} {badLabel} in 14 days</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label={`${title}: ${goodLabel} and ${badLabel} per day over 14 days`}>
        {days.map((d, i) => {
          const x = i * (bw + gap);
          const g = (good[i] / max) * H; const b = (bad[i] / max) * H;
          return (
            <g key={d}>
              <title>{`${day(d)}: ${good[i]} ${goodLabel}, ${bad[i]} ${badLabel}`}</title>
              <rect x={x} y={H - g} width={bw} height={g} rx="2" className="tl-good" />
              <rect x={x} y={H - g - b} width={bw} height={b} rx="2" className="tl-bad" />
              {(i === 0 || i === days.length - 1 || i === 6) && <text x={x + bw / 2} y={H + 13} textAnchor="middle" className="tl-axis">{day(d)}</text>}
            </g>
          );
        })}
      </svg>
      <div className="tl-key"><span><i className="tl-good" />{goodLabel}</span><span><i className="tl-bad" />{badLabel}</span></div>
    </figure>
  );
}

const Chips = ({ rows, empty }: { rows: Array<{ status?: string; kind?: string; n: number }>; empty: string }) => (
  rows.length === 0 ? <span className="hn-note">{empty}</span> : <div className="hn-chips">{rows.map((r) => <span key={r.status ?? r.kind} className="hn-chip"><b>{num(r.n)}</b> {nice((r.status ?? r.kind) as string)}</span>)}</div>
);

/** What TARA is doing right now, read from what it recorded about itself: is it running, what did it do, did it work, is it right. */
export function TelemetryPage() {
  const { businessId, picker } = useBusinessScope();
  const [t, setT] = useState<Telemetry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!businessId) return;
    apiRequest<Telemetry>('/org/telemetry', { query: { businessId } }).then((r) => { setT(r); setError(null); }).catch((e) => setError(e.message));
  }, [businessId]);
  useEffect(() => { setT(null); setError(null); load(); const id = setInterval(load, 60_000); return () => clearInterval(id); }, [load]);

  const wa = t?.did.sends.find((s) => s.channel === 'whatsapp'); const em = t?.did.sends.find((s) => s.channel === 'email');
  const o = t?.worked.outcome ?? null;
  const v = t?.worked.voice;
  return (
    <div className="cd cd-light hn-page" data-testid="telemetry-page">
      <div className="cd-bar"><h1 className="hn-title">Telemetry</h1><span className="cd-bar-sub">what TARA is doing right now, read from what it recorded about itself</span><span className="hn-picker">{picker}</span></div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {!businessId ? <Card><div className="hn-empty">Pick a business first.</div></Card> : !t ? <Card><div className="hn-empty">Loading…</div></Card> : (
        <>
          <div className="tl-strip" data-testid="tl-headline">
            <div className={`tl-stat ${t.headline.jobs_with_problem ? 'warn' : 'ok'}`}><span>Jobs running</span><b>{t.headline.jobs_ok} of {t.headline.jobs_total}</b><small>{t.headline.jobs_with_problem ? `${t.headline.jobs_with_problem} late, failed or stuck` : 'all on time'}</small></div>
            <div className={`tl-stat ${t.headline.critical ? 'bad' : t.headline.warnings ? 'warn' : 'ok'}`}><span>Open alerts</span><b>{t.headline.critical} critical · {t.headline.warnings} warnings</b><small>from the watchdog</small></div>
            <div className="tl-stat"><span>Last WhatsApp send</span><b>{t.headline.last_send ? `${num(t.headline.last_send.sent)} sent` : '—'}</b><small>{t.headline.last_send ? `${day(t.headline.last_send.date)} · ${num(t.headline.last_send.failed)} failed` : 'none recorded'}</small></div>
            <div className={`tl-stat ${t.headline.held ? 'warn' : 'ok'}`}><span>Held by the last check</span><b>{num(t.headline.held)}</b><small>messages that disagreed with the data</small></div>
          </div>

          {(t.slos ?? []).length > 0 && (
            <Card title="Promises we keep" testid="tl-promises" right={<span className="hn-note">last 4 weeks · a target, and how many misses it allows</span>}>
              <How>Each promise is a target TARA sets for itself, such as messages delivered or jobs on time. Every day is counted as kept or missed from what TARA recorded, and the misses allowed show how much room is left before the promise is broken.</How>
              <Promises slos={t.slos ?? []} />
            </Card>
          )}

          <Card title="1. Is it running?" testid="tl-running" right={<span className="hn-note">last run of each job</span>}>
            <How>Every background job writes down when it starts and finishes. A job is Late when it has not finished within its usual time, Failed when its last run ended in an error, and Stuck when it started and never finished. Usually / slow are the typical and the slowest of its last runs.</How>
            <table className="hn-table" aria-label="Jobs and their last run">
              <thead><tr><th>Job</th><th>Should run</th><th>State</th><th>Last finished</th><th>Took last</th><th>Usually / slow</th><th>Last 7 days</th></tr></thead>
              <tbody>
                {t.running.jobs.map((j) => (
                  <tr key={j.key} data-testid={`job-${j.key}`}>
                    <td><b>{j.name}</b></td>
                    <td>{j.when}</td>
                    <td><span className={`tl-state ${STATE[j.state].tone}`}>{STATE[j.state].label}</span>{j.late_by_hours ? <div className="hn-sub">{j.late_by_hours} h overdue</div> : null}{j.note ? <div className="hn-sub">{j.note}</div> : null}</td>
                    <td>{j.last_finished ? when(j.last_finished, t.as_of) : j.last_started ? `started ${when(j.last_started, t.as_of)}` : '—'}</td>
                    <td className="hn-n">{took(j.duration_ms)}</td>
                    <td className="hn-n" title={j.timed_runs ? `from the last ${j.timed_runs} runs` : undefined}>{j.p50_ms === null || j.p50_ms === undefined ? '—' : `${took(j.p50_ms)} / ${took(j.p95_ms)}`}</td>
                    <td>{j.runs_7d === undefined ? '—' : `${j.runs_7d} runs${j.failed_7d ? `, ${j.failed_7d} failed` : ''}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title="2. What did it do?" testid="tl-did" right={<span className="hn-note">last 14 days</span>}>
            <How>The bars count what TARA actually handed to WhatsApp and email each day, and what the RMs worked from their call lists. Sent is confirmed by the sender, not just claimed, so a claimed batch that never went out shows as failed.</How>
            <div className="tl-charts">
              {wa && <Bars title="WhatsApp" days={wa.series.map((s) => s.date)} good={wa.series.map((s) => s.sent)} bad={wa.series.map((s) => s.failed)} goodLabel="sent" badLabel="failed" />}
              {em && <Bars title="Email" days={em.series.map((s) => s.date)} good={em.series.map((s) => s.sent)} bad={em.series.map((s) => s.failed)} goodLabel="sent" badLabel="failed" />}
              <Bars title="RM calls" days={t.did.rm.map((s) => s.date)} good={t.did.rm.map((s) => s.worked)} bad={t.did.rm.map((s) => Math.max(0, s.planned - s.worked))} goodLabel="worked" badLabel="not yet worked" />
            </div>
            <div className="tl-rows">
              <div><h4>Today's messages</h4><Chips rows={t.did.today_nudges} empty="Nothing planned for today." /></div>
              <div><h4>Login Day calls (all time)</h4><Chips rows={t.did.login_calls} empty="No Login Day calls yet." /></div>
            </div>
          </Card>

          <Card title="3. Did it work?" testid="tl-worked" right={<span className="hn-note">what happened after we acted</span>}>
            <How>For each CSP and week, TARA checks whether progress rose after a message and compares it with weeks in which no message was sent. The difference in points is the first signal, not proof: the full comparison is in Impact.</How>
            {o ? (
              <div className="tl-outcome" data-testid="tl-outcome">
                <div className="tl-pair">
                  <div><span>Acted after a message</span><b>{o.acted_pct === null ? '—' : `${o.acted_pct}%`}</b><small>{num(o.acted)} of {num(o.matured)} weeks</small></div>
                  <div><span>Acted with no message</span><b>{o.base_pct === null ? '—' : `${o.base_pct}%`}</b><small>{num(o.base_acted)} of {num(o.base_windows)} weeks</small></div>
                  <div className={o.lift_points !== null && o.lift_points < 0 ? 'bad' : 'ok'}><span>Difference</span><b>{o.lift_points === null ? '—' : `${o.lift_points > 0 ? '+' : ''}${o.lift_points} points`}</b><small>as of {day(o.as_of)}</small></div>
                </div>
                {o.lift_points !== null && o.lift_points < 0 && <p className="tl-warn" role="note">CSPs acted less often in the week after a message than in weeks with none. That can mean messages go to CSPs who were already slipping, so this is not proof the messages hurt, but it is not evidence they help either. Treat it as the first thing to investigate.</p>}
                <p className="hn-note">{num(o.messages_sent)} messages sent and {num(o.messages_failed)} failed over all time. A week counts as acted when the CSP's progress rose.</p>
              </div>
            ) : <p className="hn-note">The outcome check has not run yet.</p>}
            <div className="tl-rows">
              <div><h4>What RMs recorded (14 days)</h4><Chips rows={t.worked.rm_outcomes} empty="No outcomes recorded." /></div>
              <div>
                <h4>Voice platform (Login Day)</h4>
                <div className="hn-chips">
                  <span className="hn-chip"><b>{num(v?.handed_over ?? null)}</b> handed over</span>
                  <span className={`hn-chip ${v?.results === 0 ? 'tl-chip-bad' : ''}`}><b>{num(v?.results ?? null)}</b> results received</span>
                  <span className={`hn-chip ${v?.questions === 0 ? 'tl-chip-bad' : ''}`}><b>{num(v?.questions ?? null)}</b> questions asked of TARA</span>
                </div>
                {v?.results === 0 && (v?.handed_over ?? 0) > 0 && <p className="tl-warn" role="note">Calls have been handed to the voice platform but nothing has come back, so what CSPs said cannot be recorded.</p>}
              </div>
            </div>
          </Card>

          {t.told && (
            <Card title="5. What you told the agents, and how it worked out" testid="tl-told" right={<span className="hn-note">messages written to an LHO, RBO, Branch or RM agent</span>}>
              <How>When you write to a shared agent, the AI reads the message and decides what it means. If the AI cannot be reached or its answer is unusable, plain word rules decide, and the reason is shown. What was decided is then passed down to the CSPs and applied, step by step.</How>
              {t.told.length === 0 ? <p className="hn-note">Nothing has been written to a shared agent yet.</p> : (
                <ul className="tl-told" aria-label="What you told the agents">
                  {t.told.map((d) => (
                    <li key={`${d.at}-${d.message}`} className={d.decided_by === 'ai' ? 'ok' : 'warn'}>
                      <div><b>{d.agent ?? 'Agent'}</b> <small>{when(d.at, t.as_of)}</small></div>
                      <div className="tl-told-msg">“{d.message}”</div>
                      <div><span className={`tl-state ${d.decided_by === 'ai' ? 'ok' : 'warn'}`}>{DECIDER[d.decided_by]}</span>{d.latency_ms !== null && <small> {Math.round(d.latency_ms / 100) / 10}s</small>}</div>
                      <div>{d.action && d.action !== 'none' ? <>Decided: <b>{d.action}{d.product ? ` ${d.product.toUpperCase()}` : ''}{d.until ? ` until ${d.until}` : ''}</b>{d.reason ? ` · ${d.reason}` : ''}</> : <>Decided: nothing to pass down{d.reason ? ` · ${d.reason}` : ''}</>}</div>
                      {d.error && <div className="hn-note">Why the AI was not used: {d.error}</div>}
                      {d.passed_down && <div>Passed down: “{d.passed_down}”</div>}
                      {d.instruction_status && <div>{d.outcome ?? 'Applied.'}{d.applied !== null && d.csps !== null ? ` (${num(d.applied)} ${d.state === 'done' ? 'done' : 'in progress'} across ${num(d.csps)} CSPs)` : ''} · {d.instruction_status}</div>}
                      {d.steps.length > 0 && (
                        <details className="tl-runbook">
                          <summary>How it was applied, step by step</summary>
                          <ol>{d.steps.map((st, i) => <li key={i}><b>{st.title}</b>{st.detail ? `: ${st.detail}` : ''}</li>)}</ol>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="hn-note">This shows what was decided and how it was applied. Whether it moved the numbers is measured in Impact, not here.</p>
            </Card>
          )}

          <Card title="6. Problems solved" testid="tl-solved" right={<span className="hn-note">kept so a problem that returns can be read against the last fix</span>}>
            <How>Each time the watchdog sees a problem end, it keeps the problem, how long it was open and how it ended. When someone fixes it by hand, the note of what was done is stored with it. A problem that returns opens a new row, so the count shows how often it recurs.</How>
            {(t.right.solved ?? []).length === 0 ? <p className="hn-note">Nothing has been solved and recorded yet.</p> : (
              <ul className="tl-solved" aria-label="Problems solved">
                {(t.right.solved ?? []).map((f) => (
                  <li key={`${f.check_key}-${f.resolved_at}`}>
                    <div><b>{f.title}</b>{f.times_seen > 1 && <span className="tl-again">seen {f.times_seen} times</span>}</div>
                    <small>Solved {when(f.resolved_at, t.as_of)} · {f.resolution ?? 'The check passed again.'}</small>
                    {f.fix_note && <div className="tl-fixnote">What was done: {f.fix_note}</div>}
                    {f.detail && <details className="tl-runbook"><summary>What the problem was</summary><p className="hn-note">{f.detail}</p></details>}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="4. Is it right?" testid="tl-right" right={<span className="hn-note">{num(t.right.resolved_7d)} problems fixed in the last 7 days</span>}>
            <How>The watchdog re-checks the data and the sends every few minutes, against the source copies and the live numbers. A problem stays open until its check passes again; it then moves to Problems solved below with how it ended.</How>
            {t.right.open.length === 0 ? <p className="hn-note">No open alerts.</p> : (
              <ul className="tl-alerts" aria-label="Open alerts">
                {t.right.open.map((f) => (
                  <li key={f.check_key} className={f.severity === 'crit' ? 'bad' : 'warn'}>
                    <span className="tl-sev">{f.severity === 'crit' ? 'Critical' : 'Warning'}</span>
                    <b>{f.title}</b>
                    <small>open for {when(f.first_seen_at, t.as_of).replace(' ago', '')}</small>
                    {f.runbook && f.runbook.length > 0 && (
                      <details className="tl-runbook">
                        <summary>Who and what to check{f.owner ? ` · ${f.owner}` : ''}</summary>
                        <ol>{f.runbook.map((step, i) => <li key={i}>{step}</li>)}</ol>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="tl-rows">
              <div><h4>Held by the last check</h4><p className="hn-note">{num(t.right.held.n)} messages held, {num(t.right.held.attempts)} attempts. A held message disagreed with the live data and was not sent.</p></div>
              <div><h4>Where the source copies disagreed (last copy)</h4><Chips rows={t.right.sync_issues} empty="No disagreements." /></div>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

export default TelemetryPage;
