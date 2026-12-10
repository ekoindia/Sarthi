import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { apiRequest } from '../../entities/api/http';
import * as dashboardApi from '../api/dashboard';
import type { AgentPipelineOverview, DashboardFilters } from '../types';
import { initialState, speech, stepWorker, type SpeechData, type WorkerDef, type WorkerState } from './agentFloorLogic';

/**
 * "Agents at work": the real agents, drawn as little workers who walk between stations carrying what they
 * make (plans, messages, advice) along the real hand-off chain. The numbers on the stations are live counts;
 * a station glows while the supervisor sees its agents changing something right now. The walking itself shows the
 * flow, it is not a timer of real work. Everything stops moving for people who ask for reduced motion.
 */

interface Station {
  key: string;
  label: string;
  sub: string;
  x: number;
  y: number;
  color: string;
  glyph: string;
  to: string;
  live?: boolean; // glows only when the pipeline reports agents changing now
}

const W = 1200;
const H = 420;
const SW = 176; // station width
const SH = 70;

const STATIONS: Station[] = [
  { key: 'data', label: 'Data sync', sub: 'sheets + SBI', x: 40, y: 110, color: '#5b6b7c', glyph: '▤', to: '/sheet-syncs' },
  { key: 'planner', label: 'Goal Planner', sub: 'plans', x: 280, y: 110, color: '#2b7de9', glyph: 'P', to: '/agent-pipeline', live: true },
  { key: 'focus', label: 'Focus Agent', sub: 'focus plans', x: 520, y: 110, color: '#7b55e0', glyph: 'F', to: '/agent-pipeline', live: true },
  { key: 'sender', label: 'Nudge Sender', sub: 'messages', x: 760, y: 110, color: '#17a673', glyph: 'S', to: '/messages', live: true },
  { key: 'csps', label: 'CSPs', sub: 'WhatsApp · call', x: 1000, y: 110, color: '#e8890c', glyph: '☺', to: '/messages' },
  { key: 'growth', label: 'Growth', sub: 'who grew', x: 280, y: 310, color: '#0e9aa7', glyph: 'G', to: '/growth' },
  { key: 'opps', label: 'Opportunities', sub: '₹ on the table', x: 520, y: 310, color: '#c2410c', glyph: 'O', to: '/rm-plan' },
  { key: 'rm', label: 'RM Planner', sub: 'calls today', x: 760, y: 310, color: '#d6409f', glyph: 'R', to: '/rm-plan' },
  { key: 'rms', label: 'RMs', sub: 'phone calls', x: 1000, y: 310, color: '#e8890c', glyph: '☎', to: '/rm-plan' },
];
const ST = Object.fromEntries(STATIONS.map((s) => [s.key, s])) as Record<string, Station>;

const cx = (k: string) => ST[k].x + SW / 2;
const cy = (k: string) => ST[k].y + SH / 2;
const rightOf = (k: string) => ({ x: ST[k].x + SW, y: cy(k) });
const leftOf = (k: string) => ({ x: ST[k].x, y: cy(k) });
const line = (a: string, b: string) => {
  const p = rightOf(a);
  const q = leftOf(b);
  return `M ${p.x} ${p.y} L ${q.x} ${q.y}`;
};

// the hand-offs: [from, to, what it carries]
const FLOWS: Array<{ id: string; from: string; to: string; kind: 'plan' | 'msg' | 'advice' | 'data'; d: string }> = [
  { id: 'f1', from: 'data', to: 'planner', kind: 'data', d: line('data', 'planner') },
  { id: 'f2', from: 'planner', to: 'focus', kind: 'plan', d: line('planner', 'focus') },
  { id: 'f3', from: 'focus', to: 'sender', kind: 'plan', d: line('focus', 'sender') },
  { id: 'f4', from: 'sender', to: 'csps', kind: 'msg', d: line('sender', 'csps') },
  { id: 'f5', from: 'growth', to: 'opps', kind: 'data', d: line('growth', 'opps') },
  { id: 'f6', from: 'opps', to: 'rm', kind: 'plan', d: line('opps', 'rm') },
  { id: 'f7', from: 'rm', to: 'rms', kind: 'msg', d: line('rm', 'rms') },
  // data also feeds the growth lane (elbow down from the data station)
  { id: 'f8', from: 'data', to: 'growth', kind: 'data', d: `M ${cx('data')} ${ST.data.y + SH} L ${cx('data')} ${cy('growth')} L ${leftOf('growth').x} ${cy('growth')}` },
  // insights hand findings back to the focus agent
  { id: 'f9', from: 'sender', to: 'focus', kind: 'advice', d: `M ${cx('sender')} ${ST.sender.y + SH} C ${cx('sender')} 215, ${cx('focus')} 215, ${cx('focus')} ${ST.focus.y + SH}` },
];
const KIND_COLOR = { plan: '#2b7de9', msg: '#17a673', advice: '#e8890c', data: '#7a8a9a' } as const;

// the workers walk a walkway under each row of stations, so they never cover a station's label
const walk = (x1: number, x2: number, y: number) => `M ${x1} ${y} L ${x2} ${y}`;

// the workers: who walks between which stations, how fast, and when each sets off
const WORKERS: WorkerDef[] = [
  { id: 'w-planner', name: 'Goal Planner', glyph: 'P', color: '#2b7de9', y: 204, from: cx('data'), to: cx('focus'), legSec: 5.5, startAfter: 0.4 },
  { id: 'w-focus', name: 'CSP Focus Agent', glyph: 'F', color: '#7b55e0', y: 204, from: cx('planner'), to: cx('sender'), legSec: 6, startAfter: 3 },
  { id: 'w-sender', name: 'Nudge Sender', glyph: 'S', color: '#17a673', y: 204, from: cx('focus'), to: cx('csps'), legSec: 5, startAfter: 6.5 },
  { id: 'w-insights', name: 'Insights Agent', glyph: 'I', color: '#e8890c', y: 217, from: cx('sender'), to: cx('focus'), legSec: 4.5, startAfter: 1.8 },
  { id: 'w-growth', name: 'Growth scoring', glyph: 'G', color: '#0e9aa7', y: 404, from: cx('growth'), to: cx('rm'), legSec: 6.5, startAfter: 2 },
  { id: 'w-rm', name: 'RM Planner', glyph: 'R', color: '#d6409f', y: 404, from: cx('opps'), to: cx('rms'), legSec: 6, startAfter: 5 },
];

const BUBBLE_MS = 3400; // how long a speech bubble stays

interface Bubble { id: string; name: string; color: string; text: string; x: number; y: number; key: number }


// The floor is decoration plus counts: if the overview cannot be had for any reason it just shows dashes.
const fetchOverview = (f: DashboardFilters): Promise<AgentPipelineOverview> => {
  try {
    return dashboardApi.getAgentPipelineOverview(f);
  } catch (err) {
    return Promise.reject(err);
  }
};

const nz = (n: number | undefined | null) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
const fmt = (n: number | null) => (n === null ? '–' : n.toLocaleString('en-IN'));
const sum = (o: Record<string, number | undefined> | undefined) => (o ? Object.values(o).reduce<number>((a, b) => a + (b || 0), 0) : null);

function GoTo({ to, children }: { to: string; children: React.ReactNode }) {
  const inRouter = useInRouterContext();
  return inRouter ? <Link to={to} className="mc-dp-go">{children}</Link> : <a href={to} className="mc-dp-go">{children}</a>;
}

// What a station shows when it is clicked: the numbers behind it, in plain words.
interface Fact { label: string; value: string; tone?: 'good' | 'bad' | 'mute' }
function factsFor(key: string, ov: AgentPipelineOverview | null, rmCalls: number | null): { intro: string; facts: Fact[] } {
  const by = (o: Record<string, number | undefined> | undefined, k: string) => nz(o?.[k]) ?? 0;
  const plans = ov?.plans_by_status as Record<string, number | undefined> | undefined;
  const nud = ov?.nudges_by_status as Record<string, number | undefined> | undefined;
  const ins = ov?.insight_runs_by_status as Record<string, number | undefined> | undefined;
  switch (key) {
    case 'data':
      return { intro: 'Every morning at 10:10 the daily sheets and SBI reports are read, so every plan starts from what really happened.', facts: [{ label: 'Active goals', value: fmt(nz(ov?.goals_active)) }, { label: 'Daily sheets', value: '8' }] };
    case 'planner':
      return { intro: 'One plan per product for every CSP, made from the data.', facts: [{ label: 'Verified', value: fmt(by(plans, 'verified')), tone: 'good' }, { label: 'Running', value: fmt(by(plans, 'running')) }, { label: 'Parked', value: fmt(by(plans, 'parked')), tone: 'mute' }, { label: 'Failed', value: fmt(by(plans, 'failed')), tone: by(plans, 'failed') ? 'bad' : 'mute' }, { label: 'Approved', value: fmt(nz(ov?.plans_acknowledged)) }, { label: 'Approved by the system', value: fmt(nz(ov?.plans_auto_acknowledged)) }] };
    case 'focus':
      return { intro: 'Picks the one product to push for each CSP. The Insights Agent hands its advice back here.', facts: [{ label: 'Current picks', value: fmt(nz(ov?.focus_plans_current)), tone: 'good' }, { label: 'Reviews by Insights', value: fmt(sum(ins)) }, { label: 'Advice applied', value: fmt(by(ins, 'applied')), tone: 'good' }, { label: 'No advice needed', value: fmt(by(ins, 'no_recommendation')), tone: 'mute' }, { label: 'Reviews failed', value: fmt(by(ins, 'failed')), tone: by(ins, 'failed') ? 'bad' : 'mute' }] };
    case 'sender':
      return { intro: 'Turns each pick into a short Hindi message and hands it to WhatsApp.', facts: [{ label: 'Sent', value: fmt(by(nud, 'sent')), tone: 'good' }, { label: 'Handed to the sender', value: fmt(by(nud, 'included_in_export')), tone: 'good' }, { label: 'Planned', value: fmt(by(nud, 'planned')) }, { label: 'Held back', value: fmt(by(nud, 'withheld')), tone: 'mute' }, { label: 'Failed to send', value: fmt(by(nud, 'send_failed')), tone: by(nud, 'send_failed') ? 'bad' : 'mute' }] };
    case 'csps':
      return { intro: 'The kiosk operators who receive the messages: on WhatsApp, by email or in a call.', facts: [{ label: 'Checked just now', value: fmt(nz(ov?.agents_checked_now)) }, { label: 'Agents changing something', value: fmt(nz(ov?.agents_changing_now)) }] };
    case 'growth':
      return { intro: 'Compares every CSP with its own usual month and marks who grew, stayed or fell. Commission posts a month late, so the last posted month is scored.', facts: [] };
    case 'opps':
      return { intro: 'Values every lever (balance slab, DFS slab, win-backs) as what is on the table and what can really be won.', facts: [] };
    case 'rm':
      return { intro: 'Builds each RM’s call list for the day, biggest earnings falls first, with what to say.', facts: [{ label: 'Calls planned today', value: fmt(rmCalls), tone: 'good' }] };
    default:
      return { intro: 'The RMs call the CSPs on today’s list and record what happened.', facts: [{ label: 'Calls planned today', value: fmt(rmCalls) }] };
  }
}

export function AgentFloor({ filters }: { filters: DashboardFilters }) {
  const [ov, setOv] = useState<AgentPipelineOverview | null>(null);
  const [rmCalls, setRmCalls] = useState<number | null>(null);
  const [reduced, setReduced] = useState(false);
  const businessId = filters.business_id;
  const [bubbles, setBubbles] = useState<Record<string, Bubble>>({});
  const [openKey, setOpenKey] = useState<string | null>(null);
  const workerEls = useRef<Record<string, SVGGElement | null>>({});
  const speechRef = useRef<SpeechData>({ goalsActive: null, plans: null, plansVerified: null, plansParked: null, focusPlans: null, handedOff: null, sendFailed: null, insightRuns: null, csps: null, rmCalls: null });

  useEffect(() => {
    const m = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (!m) return undefined;
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);

  useEffect(() => {
    if (!filters.business_id && !filters.business_ids?.length) return undefined;
    let alive = true;
    const load = () => {
      fetchOverview(filters).then((d) => alive && setOv(d)).catch(() => undefined);
      if (businessId) apiRequest<{ target?: { calls_planned?: number } }>('/agent/rm-plan', { query: { businessId } }).then((d) => alive && setRmCalls(nz(d?.target?.calls_planned))).catch(() => undefined);
    };
    load();
    const t = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, JSON.stringify(filters.business_ids)]);

  const counts = useMemo<Record<string, number | null>>(
    () => ({
      planner: sum(ov?.plans_by_status as Record<string, number | undefined> | undefined),
      focus: nz(ov?.focus_plans_current),
      sender: ov ? (ov.nudges_by_status.sent || 0) + (ov.nudges_by_status.included_in_export || 0) : null,
      rm: rmCalls,
    }),
    [ov, rmCalls]
  );
  speechRef.current = {
    goalsActive: nz(ov?.goals_active),
    plans: counts.planner,
    plansVerified: nz(ov?.plans_by_status?.verified),
    plansParked: nz(ov?.plans_by_status?.parked),
    focusPlans: counts.focus,
    handedOff: counts.sender,
    sendFailed: nz(ov?.nudges_by_status?.send_failed),
    insightRuns: sum(ov?.insight_runs_by_status as Record<string, number | undefined> | undefined),
    csps: nz(ov?.agents_checked_now),
    rmCalls: counts.rm,
  };

  // The walking: every frame each worker is moved; on arriving at a station it stops and says something, then walks back.
  useEffect(() => {
    if (reduced || typeof window === 'undefined') return undefined;
    const states: Record<string, WorkerState> = Object.fromEntries(WORKERS.map((w) => [w.id, initialState(w)]));
    let last = performance.now();
    let raf = 0;
    let key = 0;
    const rowFreeAt: Record<string, number> = { t: 0, b: 0 }; // agents on the same row take turns to talk
    const tick = (nowMs: number) => {
      const dt = Math.min(0.1, (nowMs - last) / 1000);
      last = nowMs;
      for (const w of WORKERS) {
        const r = stepWorker(w, states[w.id], dt);
        states[w.id] = r.state;
        workerEls.current[w.id]?.setAttribute('transform', `translate(${r.x.toFixed(1)} ${w.y})`);
        if (r.arrivedAt !== null) {
          const text = speech(w.id, r.arrivedAt, r.state.arrivals[r.arrivedAt], speechRef.current);
          if (text) {
            const row = w.y > 300 ? 'b' : 't';
            const startAt = Math.max(nowMs, rowFreeAt[row]);
            const delayMs = startAt - nowMs;
            rowFreeAt[row] = startAt + BUBBLE_MS + 250;
            // if it has to wait its turn, it keeps standing there until it has spoken
            if (delayMs > 0) states[w.id] = { ...states[w.id], pauseLeft: states[w.id].pauseLeft + delayMs / 1000 };
            key += 1;
            const k = key;
            const x = r.x;
            const show = () => {
              setBubbles((b) => ({ ...b, [w.id]: { id: w.id, name: w.name, color: w.color, text, x, y: w.y, key: k } }));
              window.setTimeout(() => setBubbles((b) => (b[w.id] && b[w.id].key === k ? Object.fromEntries(Object.entries(b).filter(([id]) => id !== w.id)) : b)), BUBBLE_MS);
            };
            if (delayMs > 0) window.setTimeout(show, delayMs);
            else show();
          }
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [reduced]);

  const changing = nz(ov?.agents_changing_now) ?? 0;
  const live = changing > 0;

  return (
    <section className="mc-floor" data-testid="agent-floor" aria-label="Agents at work">
      <div className="mc-floor-head">
        <h2>Agents at work</h2>
        <span className="mc-floor-live">
          <i className={live ? 'on' : ''} />
          {ov ? (live ? `${changing} agent${changing === 1 ? '' : 's'} changing something right now` : 'All quiet: every agent is up to date') : 'Connecting to the agents…'}
        </span>
        <span className="mc-floor-legend">
          <b style={{ background: KIND_COLOR.plan }} />plans <b style={{ background: KIND_COLOR.msg }} />messages <b style={{ background: KIND_COLOR.advice }} />advice <b style={{ background: KIND_COLOR.data }} />data
        </span>
      </div>

      <div className="mc-stage">
      <svg className="mc-floor-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="The agents hand work to each other: data, then Goal Planner, CSP Focus Agent, Nudge Sender and the CSPs; growth, opportunities and the RM Planner feed the RMs' calls.">
        <defs>
          <filter id="mc-soft" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="3" stdDeviation="5" floodColor="#0b3b57" floodOpacity="0.12" /></filter>
        </defs>

        {/* floor lanes */}
        <rect x="20" y="70" width={W - 40} height="150" rx="22" className="mc-lane" />
        <rect x="20" y="270" width={W - 40} height="150" rx="22" className="mc-lane" />
        <text x="44" y="64" className="mc-lane-t">MESSAGES TO CSPs</text>
        <text x="44" y="264" className="mc-lane-t">GROWTH AND RM CALLS</text>

        {/* the walkways under each row */}
        <line x1="40" x2={W - 40} y1="204" y2="204" className="mc-walk" />
        <line x1="40" x2={W - 40} y1="404" y2="404" className="mc-walk" />

        {/* the hand-off lines, with a flowing dash */}
        {FLOWS.map((f) => (
          <g key={f.id}>
            <path d={f.d} className="mc-flow-base" />
            <path d={f.d} className={`mc-flow ${reduced ? 'still' : ''}`} style={{ stroke: KIND_COLOR[f.kind] }} />
          </g>
        ))}

        {/* packets carried along the lines */}
        {!reduced && FLOWS.map((f, i) => (
          <g key={`p-${f.id}`}>
            {[0, 1].map((k) => (
              <circle key={k} r="5.5" fill={KIND_COLOR[f.kind]} opacity="0.95">
                <animateMotion dur={`${5 + (i % 3)}s`} begin={`${(i * 0.7 + k * 2.6).toFixed(1)}s`} repeatCount="indefinite" path={f.d} />
              </circle>
            ))}
          </g>
        ))}

        {/* stations */}
        {STATIONS.map((s) => {
          const on = Boolean(s.live && live);
          const count = counts[s.key];
          return (
            <g key={s.key} data-testid={`station-${s.key}`}>
              <foreignObject x={s.x} y={s.y} width={SW} height={SH} style={{ overflow: 'visible' }}>
                <button
                  type="button"
                  className={`mc-st-link${openKey === s.key ? ' sel' : ''}`}
                  aria-expanded={openKey === s.key}
                  aria-label={`${s.label}${count !== undefined && count !== null ? `, ${fmt(count)} ${s.sub}` : ''}. Click to see the numbers`}
                  onClick={() => setOpenKey(openKey === s.key ? null : s.key)}
                >
                  <div className={`mc-st ${on ? 'on' : ''}`} style={{ ['--st' as string]: s.color }}>
                    <span className="mc-st-ic">{s.glyph}</span>
                    <span className="mc-st-tx">
                      <b>{s.label}</b>
                      <small>{count !== undefined ? <><em>{fmt(count)}</em> {s.sub}</> : s.sub}</small>
                    </span>
                  </div>
                </button>
              </foreignObject>
            </g>
          );
        })}

        {/* the workers: moved by the loop above, so each one can stop and talk at a station */}
        {WORKERS.map((w) => (
          <g key={w.id} ref={(el) => { workerEls.current[w.id] = el; }} transform={`translate(${w.from} ${w.y})`}>
            <g className="mc-worker">
              <ellipse cx="0" cy="17" rx="11" ry="3.2" className="mc-shadow" />
              <g className={reduced ? '' : 'mc-bob'}>
                <circle r="15" fill={w.color} stroke="#fff" strokeWidth="3" filter="url(#mc-soft)" />
                <text y="5" textAnchor="middle" className="mc-w-g">{w.glyph}</text>
                <circle cx="-5" cy="-4" r="1.8" fill="#fff" />
                <circle cx="5" cy="-4" r="1.8" fill="#fff" />
              </g>
              <title>{w.name}</title>
            </g>
          </g>
        ))}

        {/* Security (the watchdog): it stays in one place, bottom-left, and is named */}
        <g className="mc-security" role="img" aria-label="Security: the watchdog checks every number against the source" data-testid="floor-security" transform="translate(128 330)">
          <title>Security: the watchdog checks every number against the source</title>
          <path d="M0 -26 L23 -16 L23 7 C23 19 11 28 0 33 C-11 28 -23 19 -23 7 L-23 -16 Z" fill="#1d4ed8" stroke="#fff" strokeWidth="3" filter="url(#mc-soft)" />
          <path d="M-9 3 L-2 10 L11 -7" stroke="#fff" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <text x="0" y="58" textAnchor="middle" className="mc-security-label">Security</text>
        </g>
      </svg>
      <div className="mc-bubbles" aria-live="polite">
        {Object.values(bubbles).map((b) => (
          <div key={`${b.id}-${b.key}`} className="mc-bubble" data-testid="floor-bubble" style={{ left: `${Math.min(88, Math.max(12, (b.x / W) * 100))}%`, top: `${((b.y - 30) / H) * 100}%`, ['--bc' as string]: b.color }}>
            <b>{b.name}</b>
            <span>{b.text}</span>
          </div>
        ))}
      </div>
      </div>
      {openKey && (() => {
        const st = ST[openKey];
        const info = factsFor(openKey, ov, rmCalls);
        return (
          <div className="mc-dp" data-testid="station-panel" style={{ ['--st' as string]: st.color }}>
            <div className="mc-dp-head">
              <span className="mc-st-ic">{st.glyph}</span>
              <b>{st.label}</b>
              <button type="button" className="mc-dp-x" aria-label="Close" onClick={() => setOpenKey(null)}>✕</button>
            </div>
            <p>{info.intro}</p>
            {info.facts.length > 0 && (
              <div className="mc-dp-facts">
                {info.facts.map((f) => (
                  <div key={f.label} className={f.tone ? `t-${f.tone}` : ''}><b>{f.value}</b><span>{f.label}</span></div>
                ))}
              </div>
            )}
            <GoTo to={st.to}>Open the full page →</GoTo>
          </div>
        );
      })()}
    </section>
  );
}
