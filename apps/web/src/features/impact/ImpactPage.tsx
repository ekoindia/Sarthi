import React, { useEffect, useState } from 'react';
import { apiRequest } from '../entities/api/http';
import { useBusinessScope } from '../entities/components/BusinessScopeBar';
import { Card } from '../../ui/cards';
import '../../ui/cards.css';
import './impact.css';

type Verdict = 'helping' | 'no_effect' | 'against' | 'unknown';
type LaneKey = 'tara_only' | 'tara_rm' | 'rm_only' | 'neither';
interface Mover { code: string; name: string; before: number; now: number; change: number }
interface Lane {
  lane: LaneKey; name: string; verdict: Verdict; confidence: 'high' | 'medium' | 'low'; headline: string; plain?: string;
  csps: number; share_of_csps: number; share_of_txns: number | null;
  txns_pre: number; txns_post: number; enrol_pre: number; enrol_post: number;
  txn_change_pct: number | null; enrol_change_pct: number | null; adv_txn_pts: number | null; adv_enrol_pts: number | null;
  avg_msgs: number; avg_rm_plans: number; rm_recorded_share: number | null; dormant_share: number | null; avg_pre_txns: number;
  movers: { up: Mover[]; down: Mover[] };
  reasons: Array<{ tone: 'good' | 'bad' | 'warn' | 'mute'; title: string; text: string }>;
  working?: WorkingSection[];
}
interface WorkingSection {
  title: string; intro?: string; note?: string; formula?: string;
  facts?: Array<{ label: string; value: string; note?: string }>;
  table?: { head: string[]; rows: Array<Array<string | number>> };
  checks?: Array<{ test: string; value: string; needed: string; pass: boolean | null }>;
}
interface EraJudge { ok: boolean; reason?: string; change_pct?: number | null; enrol_change_pct?: number | null; ci_low?: number | null; ci_high?: number | null; significant?: boolean; against?: string }
interface EraParam extends EraJudge { key: string; label: string; per_day: number | null; unit: string }
interface EraMonth { month: string; working_days: number; txns_per_day: number; gtv_cr_per_day: number; enrol_per_day: number; active_per_day: number; commission_inr: number | null; partial: boolean }
interface Era { plain?: string; tone?: 'good' | 'bad' | 'mute'; tone_word?: string; params?: EraParam[]; key: 'before' | 'tara_only' | 'tara_rm'; name: string; from: string | null; to: string | null; working_days: number; txns_per_day: number | null; enrol_per_day: number | null; vs_before?: EraJudge; vs_previous?: EraJudge }
interface GroupParam { key: string; label: string; change_pct: number | null; network_pct: number | null; vs_network_pts: number | null }
interface GroupPart { key: string; label: string; pts: number | null; text: string; ci_low?: number | null; ci_high?: number | null; significant?: boolean }
interface Group { lane: LaneKey; name: string; csps: number; share_of_csps: number; params: GroupParam[]; tone: 'good' | 'bad' | 'mute'; tone_word: string; plain: string; breakdown?: { sample: string; total_pct: number; parts: GroupPart[] } }
interface Eras { months?: EraMonth[]; first_tara: string; first_rm: string | null; periods: Era[]; rm_alone: { available: boolean; csps: number; reason: string }; rm_recorded_share: number | null; caution: string }
interface Impact {
  available: boolean; reason?: string; as_of: string; computed_at: number; window_days: number; working_days?: { pre: number; post: number; pre2: number; scale: number };
  summary: { tara_pct: number | null; rm_adds_pts: number | null; tara_rm_pct: number | null; sentence: string; caution: string; working?: WorkingSection[]; thresholds?: { chance_draws?: number; chance_level?: number; window_days: number; min_group: number; min_control: number; effect_pts: number; before_after_pct: number } };
  network: { csps: number; txns_pre: number; txns_post: number; txn_change_pct: number | null; enrol_change_pct: number | null };
  window?: { mode: string; text: string; pre_days: number; post_days: number } | null;
  eras?: Eras | null;
  groups?: Group[] | null;
  lanes: Lane[]; assumptions: string[];
  history: Array<{ as_of: string; lane: LaneKey; adv_txn_pts: number | null; verdict: Verdict; change_pct: number | null }>;
}

const ICON: Record<LaneKey, string> = { tara_only: '🤖', tara_rm: '🤝', rm_only: '📞', neither: '⚪' };
const WHAT: Record<LaneKey, string> = {
  tara_only: 'Messages and AI calls only. No human involved.', tara_rm: 'TARA and an RM both. A human is also involved.', rm_only: 'An RM call but no TARA message.', neither: 'No TARA message and no RM call.',
};
const VERDICT: Record<Verdict, { label: string; tone: string }> = {
  helping: { label: 'Helping', tone: 'good' }, no_effect: { label: 'Not proven', tone: 'mute' }, against: { label: 'Working against', tone: 'bad' }, unknown: { label: 'Cannot tell', tone: 'mute' },
};
const n0 = (v: number) => Math.round(v).toLocaleString('en-IN');
const sgn = (v: number | null, unit = '') => (v === null ? '—' : `${v > 0 ? '+' : ''}${v}${unit}`);
const tone = (v: number | null) => (v === null ? 'mute' : v >= 1 ? 'good' : v <= -1 ? 'bad' : 'mute');
const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;

/** The working, step by step: what was looked at, who is in the group, what happened, how the judgement is made, with every number, threshold and check, so it can be verified by hand. */
function Working({ sections, start = 1 }: { sections: WorkingSection[]; start?: number }) {
  return (
    <ol className="im-steps" data-testid="im-working">
      {sections.map((sec, i) => (
        <li key={sec.title} className="im-step">
          <h4><span className="im-step-n">{start + i}</span>{sec.title}</h4>
          {sec.intro && <p className="im-step-intro">{sec.intro}</p>}
          {sec.facts && (
            <dl className="im-kv">
              {sec.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd><b>{f.value}</b>{f.note ? <small>{f.note}</small> : null}</dd></div>)}
            </dl>
          )}
          {sec.table && (
            <div className="im-scroll">
              <table className="im-table">
                <thead><tr>{sec.table.head.map((h, k) => <th key={`${h}-${k}`}>{h}</th>)}</tr></thead>
                <tbody>{sec.table.rows.map((row, r) => <tr key={r} className={String(row[row.length - 1]).startsWith('no: ') ? 'skipped' : undefined}>{row.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
          {sec.formula && <p className="im-formula">{sec.formula}</p>}
          {sec.checks && (
            <ul className="im-checks" aria-label="Checks">
              {sec.checks.map((c) => (
                <li key={c.test} className={c.pass === null ? 'na' : c.pass ? 'pass' : 'fail'}>
                  <span className="im-check-mark" aria-label={c.pass === null ? 'not applicable' : c.pass ? 'passed' : 'not met'}>{c.pass === null ? '–' : c.pass ? '✓' : '✗'}</span>
                  <span><b>{c.test}</b><small>found {c.value} · needs {c.needed}</small></span>
                </li>
              ))}
            </ul>
          )}
          {sec.note && <p className="im-step-note">{sec.note}</p>}
        </li>
      ))}
    </ol>
  );
}

function Dots({ level }: { level: Lane['confidence'] }) {
  const n = level === 'high' ? 3 : level === 'medium' ? 2 : 1;
  return <span className="im-dots" role="img" aria-label={`${level} confidence`} title={`${level} confidence`}>{[1, 2, 3].map((i) => <i key={i} className={i <= n ? 'on' : ''} />)}<small>{level} confidence</small></span>;
}

/** One group of CSPs, compared with everyone else over the same days: a verdict word, one sentence, and under "See every number" each parameter against the network. */
function GroupCard({ g }: { g: Group }) {
  return (
    <div className={`im-era ${g.tone}`} data-testid={`group-${g.lane}`}>
      <span className="im-era-name">{g.name}</span>
      <b className="im-era-big">{g.tone_word}</b>
      <small className="im-era-num">{n0(g.csps)} CSPs · {g.share_of_csps}% of all</small>
      <p className="im-era-plain" data-testid={`group-${g.lane}-plain`}>{g.plain}</p>
      {g.breakdown && (
        <div className="im-break" data-testid="im-breakdown">
          <h4>How much is TARA, how much is RM</h4>
          <p className="im-era-sub">The {sgn(g.breakdown.total_pct, '%')} change of CSPs that got both, taken apart ({g.breakdown.sample}):</p>
          <ul>
            {g.breakdown.parts.map((x) => (
              <li key={x.key} className={x.key === 'rm' && x.significant === false ? 'mute' : tone(x.pts)} data-testid={`part-${x.key}`}>
                <b>{sgn(x.pts, ' pts')}</b><span><strong>{x.label}</strong><small>{x.text}{x.key === 'rm' && x.ci_low !== undefined && x.ci_low !== null ? ` Range ${sgn(x.ci_low)} to ${sgn(x.ci_high ?? null)}${x.significant ? ': more than luck.' : ': includes zero, so it could be luck.'}` : ''}</small></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="im-era-more">
        <summary>See every number</summary>
        <table className="im-era-params" aria-label={`${g.name}: every parameter`}>
          <thead><tr><th>Change in the window</th><th>This group</th><th>Network</th><th>Difference</th></tr></thead>
          <tbody>
            {g.params.map((m) => (
              <tr key={m.key} data-testid={`group-${g.lane}-${m.key}`}>
                <td>{m.label}</td><td>{sgn(m.change_pct, '%')}</td><td>{sgn(m.network_pct, '%')}</td>
                <td className={tone(m.vs_network_pts)}>{sgn(m.vs_network_pts, ' pts')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** How each lane's reading has moved day by day: the line is its change against the network, and is rewritten once a day. */
function Trend({ points }: { points: Array<{ as_of: string; v: number }> }) {
  if (points.length < 2) return <p className="hn-note" data-testid="im-trend-empty">The history starts today and gains one point a day, so a trend shows once there are two days.</p>;
  const W = 420; const H = 90; const pad = 8;
  const vs = points.map((p) => p.v); const lo = Math.min(0, ...vs); const hi = Math.max(0, ...vs); const span = hi - lo || 1;
  const x = (i: number) => pad + (i / (points.length - 1)) * (W - 2 * pad); const y = (v: number) => pad + (1 - (v - lo) / span) * (H - 2 * pad);
  return (
    <figure className="im-trend" data-testid="im-trend">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Change against the network, day by day">
        <line x1={pad} x2={W - pad} y1={y(0)} y2={y(0)} className="zero" />
        <polyline points={points.map((p, i) => `${x(i)},${y(p.v)}`).join(' ')} fill="none" className="line" />
        {points.map((p, i) => <circle key={p.as_of} cx={x(i)} cy={y(p.v)} r="3" className="dot"><title>{`${dayLabel(p.as_of)}: ${sgn(p.v, ' points')} against the network`}</title></circle>)}
      </svg>
      <figcaption>{dayLabel(points[0].as_of)} to {dayLabel(points[points.length - 1].as_of)}: change against the network, in points</figcaption>
    </figure>
  );
}

function Movers({ title, rows, kind }: { title: string; rows: Mover[]; kind: 'up' | 'down' }) {
  return (
    <div className="im-movers">
      <h4>{title}</h4>
      {rows.length === 0 ? <p className="hn-note">None.</p> : (
        <ul>{rows.map((m) => <li key={m.code}><b>{m.name}</b> <span className="hn-code">{m.code}</span><span className={kind === 'up' ? 'good' : 'bad'}>{n0(m.before)} → {n0(m.now)} ({m.change > 0 ? '+' : ''}{n0(m.change)})</span></li>)}</ul>
      )}
    </div>
  );
}

/**
 * Who is moving the numbers: TARA alone, TARA with an RM call on top, an RM alone, or nothing. One judgement per group with a confidence, the sharp reasons it rests on
 * (open the group to read them), and the figures behind it, rewritten every day.
 */
export function ImpactPage() {
  const { businessId, picker } = useBusinessScope();
  const [d, setD] = useState<Impact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<LaneKey>('tara_rm');
  useEffect(() => {
    setD(null); setError(null);
    if (!businessId) return;
    let live = true;
    apiRequest<Impact>('/org/impact', { query: { businessId } }).then((r) => { if (live) setD(r); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [businessId]);

  const lane = d?.lanes?.find((l) => l.lane === sel) ?? d?.lanes?.[0];
  return (
    <div className="cd cd-light hn-page" data-testid="impact-page">
      <div className="cd-bar"><h1 className="hn-title">Impact</h1><span className="cd-bar-sub">who is moving the numbers: TARA alone, TARA with an RM, or neither</span><span className="hn-picker">{picker}</span></div>
      {error && <div className="hn-error" role="alert">{error}</div>}
      {!businessId ? <Card><div className="hn-empty">Pick a business first.</div></Card> : !d ? <Card><div className="hn-empty">Loading…</div></Card> : !d.available ? <Card><div className="hn-empty">{d.reason}</div></Card> : (
        <>
          <section className="im-hero" data-testid="im-summary">
            <p className="im-sentence">{d.summary.sentence}</p>
            <div className="im-est">
              <div className={`im-est-box ${tone(d.summary.tara_pct)}`}><span>TARA alone</span><b>{sgn(d.summary.tara_pct, '%')}</b><small>activity per working day, since it began messaging</small></div>
              <div className="im-plus" aria-hidden="true">+</div>
              <div className={`im-est-box ${tone(d.summary.rm_adds_pts)}`}><span>An RM call on top</span><b>{sgn(d.summary.rm_adds_pts, ' pts')}</b><small>same-size CSPs, with and without the call</small></div>
              <div className="im-plus" aria-hidden="true">=</div>
              <div className={`im-est-box ${tone(d.summary.tara_rm_pct)}`}><span>TARA + RM</span><b>{sgn(d.summary.tara_rm_pct, '%')}</b><small>the two added together</small></div>
            </div>
            <p className="im-caution">{d.summary.caution}</p>
            {d.summary.working && (
              <details className="im-how" data-testid="im-how">
                <summary>How is this worked out?</summary>
                <Working sections={d.summary.working} />
                {d.summary.thresholds && <p className="im-step-note">Settings used: a window of {d.summary.thresholds.window_days} days; a group needs {d.summary.thresholds.min_group}+ CSPs on each side to be compared; an untouched group needs {d.summary.thresholds.min_control}+ CSPs; a difference smaller than {d.summary.thresholds.effect_pts} points is "no visible lift"; a before-and-after counts as a lift from {d.summary.thresholds.before_after_pct}%{d.summary.thresholds.chance_draws ? `; a lift is only claimed when it is also more than chance: the data is re-drawn at random ${d.summary.thresholds.chance_draws.toLocaleString('en-IN')} times and the middle ${d.summary.thresholds.chance_level}% of answers must stay on one side of zero` : ''}.</p>}
              </details>
            )}
            <p className="im-asof">Updated daily. Numbers to {dayLabel(d.as_of)}: {d.window ? d.window.text : `the last ${d.window_days} days against the ${d.window_days} before`}, per working day{d.working_days ? ` (${d.working_days.post} working days against ${d.working_days.pre}${d.working_days.scale !== 1 ? `, so the last window is scaled by ${d.working_days.scale}` : ''})` : ''}. Whole network: {n0(d.network.txns_pre)} to {n0(d.network.txns_post)} transactions ({sgn(d.network.txn_change_pct, '%')}).</p>
          </section>

          {d.groups && (
            <section className="im-eras" data-testid="im-eras" aria-label="TARA alone, TARA plus RM, RM alone">
              <h2>How TARA alone, TARA + RM, and RM alone have each affected the business</h2>
              <p className="im-eras-how"><b>How this works.</b> Every CSP is put in the group of what it got in the judged days ({d.window ? d.window.text : `the last ${d.window_days} days`}): TARA only, TARA and an RM call, or an RM call only. The groups are compared over the same days, so the calendar and festivals hit all of them alike. Each is read against the whole network, and the TARA + RM group is taken apart into market, TARA and RM.</p>
              <div className="im-era-row">
                {d.groups.map((g) => <GroupCard key={g.lane} g={g} />)}
              </div>
              {d.eras && d.eras.months && d.eras.months.length > 0 && (
                <details className="im-era-more" data-testid="im-months">
                  <summary>The business month by month</summary>
                  <div className="im-scroll">
                    <table className="im-table" aria-label="The business month by month">
                      <thead><tr><th>Month</th><th>Working days</th><th>Transactions a day</th><th>Value a day</th><th>Enrolments a day</th><th>CSPs active a day</th><th>Commission SBI posted</th></tr></thead>
                      <tbody>{d.eras.months.map((m) => <tr key={m.month}><td>{m.month}{m.partial ? ' (part month)' : ''}</td><td>{m.working_days}</td><td>{n0(m.txns_per_day)}</td><td>₹{m.gtv_cr_per_day} cr</td><td>{m.enrol_per_day}</td><td>{n0(m.active_per_day)}</td><td>{m.commission_inr === null ? 'not posted yet' : `₹${n0(m.commission_inr / 1e5)} lakh`}</td></tr>)}</tbody>
                    </table>
                  </div>
                </details>
              )}
              <p className="im-caution">{d.eras?.caution ? 'Festivals and the season move activity whatever anyone does. ' : ''}RM lists are not random (they favour big and slipping CSPs), so the RM part is read between CSPs of the same size and recent trend. RMs have recorded an outcome for only {d.eras?.rm_recorded_share ?? '—'}% of planned calls, so a planned call is counted as made.</p>
            </section>
          )}

          <div className="im-lanes" role="tablist" aria-label="Groups of CSPs by what they got">
            {d.lanes.map((l) => {
              const v = VERDICT[l.verdict];
              return (
                <button key={l.lane} type="button" role="tab" aria-selected={sel === l.lane} className={`im-lane${sel === l.lane ? ' on' : ''}`} onClick={() => setSel(l.lane)} data-testid={`lane-${l.lane}`}>
                  <span className="im-lane-top"><span className="im-ico" aria-hidden="true">{ICON[l.lane]}</span><b>{l.name}</b><span className={`im-verdict ${v.tone}`}>{v.label}</span></span>
                  <span className="im-what">{WHAT[l.lane]}</span>
                  {l.plain && <span className="im-plain" data-testid={`plain-${l.lane}`}>{l.plain}</span>}
                  <span className="im-big">{sgn(l.txn_change_pct, '%')}<small> transactions</small></span>
                  <span className="im-adv"><span className={`im-chip ${tone(l.adv_txn_pts)}`}>{sgn(l.adv_txn_pts, ' pts')} against the network</span><span className={`im-chip ${tone(l.adv_enrol_pts)}`}>enrolments {sgn(l.enrol_change_pct, '%')}</span></span>
                  <span className="im-share"><span className="im-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, l.share_of_csps)}%` }} /></span>{n0(l.csps)} CSPs · {l.share_of_csps}% of all</span>
                  <Dots level={l.confidence} />
                  <span className="im-go" aria-hidden="true">Click for the full working →</span>
                </button>
              );
            })}
          </div>

          {lane && (
            <Card title={`${lane.name}: why we judge it this way`} testid="im-detail" right={<span className={`im-verdict ${VERDICT[lane.verdict].tone}`}>{VERDICT[lane.verdict].label}</span>}>
              <p className="im-headline">{lane.headline}</p>
              {lane.plain && <p className="im-plain-big">{lane.plain}</p>}
              <h4 className="im-h">In plain words</h4>
              <ul className="im-reasons" aria-label="Reasons">
                {lane.reasons.map((r) => (
                  <li key={r.title} className={r.tone}>
                    <b>{r.title}</b>
                    <span>{r.text}</span>
                  </li>
                ))}
              </ul>
              <div className="im-facts">
                <div><span>CSPs</span><b>{n0(lane.csps)}</b></div>
                <div><span>Messages each, 14 days</span><b>{lane.avg_msgs}</b></div>
                <div><span>RM list days each</span><b>{lane.avg_rm_plans}</b></div>
                <div><span>RM outcomes recorded</span><b>{lane.rm_recorded_share === null ? '—' : `${lane.rm_recorded_share}%`}</b></div>
                <div><span>Near-inactive before</span><b>{lane.dormant_share === null ? '—' : `${lane.dormant_share}%`}</b></div>
                <div><span>Typical size before</span><b>{n0(lane.avg_pre_txns)} txns</b></div>
              </div>
              <div className="im-two">
                <Movers title="Rising most" rows={lane.movers.up} kind="up" />
                <Movers title="Falling most" rows={lane.movers.down} kind="down" />
              </div>
              {lane.working && lane.working.length > 0 && (
                <>
                  <h4 className="im-h">The working, step by step</h4>
                  <Working sections={lane.working} />
                </>
              )}
              <h4 className="im-h">How this reading has moved</h4>
              <Trend points={d.history.filter((h) => h.lane === lane.lane && h.adv_txn_pts !== null).map((h) => ({ as_of: h.as_of, v: h.adv_txn_pts as number }))} />
            </Card>
          )}

          <Card title="What this assumes" testid="im-assumptions">
            <ul className="im-assume">{d.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </Card>
        </>
      )}
    </div>
  );
}

export default ImpactPage;
