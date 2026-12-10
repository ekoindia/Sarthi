// The agents on the floor: how each one walks, when it arrives at a station, and what it says there.
// Pure functions, no DOM, so the walking and the speech can be tested exactly.

export interface SpeechData {
  goalsActive: number | null;
  plans: number | null;
  plansVerified: number | null;
  plansParked: number | null;
  focusPlans: number | null;
  handedOff: number | null; // messages sent or handed to the sender
  sendFailed: number | null;
  insightRuns: number | null;
  csps: number | null; // CSPs checked just now
  rmCalls: number | null;
}

export interface WorkerDef {
  id: string;
  name: string;
  glyph: string;
  color: string;
  y: number; // the walkway it uses
  from: number; // x of the station at one end
  to: number; // x of the station at the other end
  legSec: number; // seconds to walk one way
  startAfter: number; // seconds before it first sets off
}

export interface WorkerState {
  dir: 0 | 1; // 0 = walking from -> to, 1 = walking back
  t: number; // seconds into the current leg
  pauseLeft: number; // seconds left standing at a station
  waitLeft: number; // seconds left before the very first step
  arrivals: [number, number]; // how many times it has arrived at the `from` end / the `to` end
}

export const PAUSE_SEC = 3.6; // how long a worker stands at a station, talking

export const initialState = (def: WorkerDef): WorkerState => ({ dir: 0, t: 0, pauseLeft: 0, waitLeft: def.startAfter, arrivals: [0, 0] });

export function positionOf(def: WorkerDef, st: WorkerState): number {
  const k = Math.min(1, Math.max(0, st.t / def.legSec));
  const eased = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // gentle start and stop
  return st.dir === 0 ? def.from + (def.to - def.from) * eased : def.to + (def.from - def.to) * eased;
}

// Advance one worker by dt seconds. Returns the new state, where it is, and the end it just arrived at (0 = `from`, 1 = `to`) if any.
export function stepWorker(def: WorkerDef, st: WorkerState, dt: number): { state: WorkerState; x: number; arrivedAt: 0 | 1 | null } {
  let s: WorkerState = { ...st, arrivals: [...st.arrivals] as [number, number] };
  if (s.waitLeft > 0) {
    s.waitLeft = Math.max(0, s.waitLeft - dt);
    return { state: s, x: positionOf(def, s), arrivedAt: null };
  }
  if (s.pauseLeft > 0) {
    const xEnd = positionOf(def, s); // standing at the end of the leg it just finished
    s.pauseLeft = Math.max(0, s.pauseLeft - dt);
    if (s.pauseLeft === 0) s = { ...s, dir: s.dir === 0 ? 1 : 0, t: 0 }; // turn round and set off
    return { state: s, x: xEnd, arrivedAt: null };
  }
  s.t += dt;
  if (s.t >= def.legSec) {
    const end: 0 | 1 = s.dir === 0 ? 1 : 0;
    s.arrivals[end] += 1;
    s.t = def.legSec;
    s.pauseLeft = PAUSE_SEC;
    return { state: s, x: positionOf(def, s), arrivedAt: end };
  }
  return { state: s, x: positionOf(def, s), arrivedAt: null };
}

const n = (v: number | null, fallback = 'all') => (v === null ? fallback : v.toLocaleString('en-IN'));

// What each worker says on reaching each end of its walk. Several lines per end, so it is never the same twice in a row;
// the numbers are the live ones where they exist.
const SAYS: Record<string, [Array<(d: SpeechData) => string>, Array<(d: SpeechData) => string>]> = {
  'w-planner': [
    [
      (d) => `Reading today's sheets and SBI reports for ${n(d.goalsActive, 'every')} active goals.`,
      () => 'The 8 daily sheets are in: PMJDY, APY, PMJJBY, PMSBY, transactions, login days, passbook, mATM.',
      () => 'Fresh numbers each morning, so the plans start from what really happened yesterday.',
    ],
    [
      (d) => `Handing ${n(d.plans)} plans to the Focus Agent. One plan per product for every CSP.`,
      (d) => `${n(d.plansVerified)} plans checked and ready.`,
      (d) => (d.plansParked ? `${n(d.plansParked)} plans are parked on purpose, waiting for the right moment.` : 'No plan is stuck. Everything is moving.'),
    ],
  ],
  'w-focus': [
    [
      () => 'Asking the Planner for every product plan of each CSP.',
      () => 'A CSP with 8 goals gets 8 plans. I must pick just one to push.',
      () => 'Looking at who is furthest behind on their target.',
    ],
    [
      (d) => `Handing today's pick for ${n(d.focusPlans)} CSPs to the Nudge Sender.`,
      () => 'One clear ask per CSP, not eight messages at once.',
      () => 'Where a slab is close, I pick the product that unlocks it.',
    ],
  ],
  'w-sender': [
    [
      () => 'Collecting the products picked for today.',
      () => 'Checking each CSP has had enough rest since the last message.',
      () => 'Turning plans into short Hindi messages.',
    ],
    [
      (d) => `${n(d.handedOff)} messages handed to WhatsApp so far.`,
      (d) => (d.sendFailed ? `${n(d.sendFailed)} could not be sent. I will not repeat them blindly.` : 'Nothing failed to send today.'),
      () => 'The daily WhatsApp batch goes out at 11:10 in the morning.',
    ],
  ],
  'w-insights': [
    [
      () => 'Checking which messages the CSPs actually acted on.',
      (d) => `${n(d.insightRuns)} reviews done so far. I look for what really helped.`,
      () => 'A message only counts if the CSP number went up within a week.',
    ],
    [
      () => 'Sending my advice back to the Focus Agent.',
      () => 'Tip for Focus: push less where a message did nothing last time.',
      () => 'The Focus Agent decides what to change. I only advise.',
    ],
  ],
  'w-growth': [
    [
      () => "Comparing every CSP with its own usual month.",
      () => 'Scoring who grew, who stayed and who fell.',
      () => 'Commission posts a month late, so I score the last posted month.',
    ],
    [
      () => 'Passing the biggest fallers to the RM Planner.',
      () => 'A fall of ₹5,000 or more is marked urgent for the RMs.',
      () => 'The worst falls get called first.',
    ],
  ],
  'w-rm': [
    [
      () => 'Reading how much is still on the table: balance slab, DFS slab, win-backs.',
      () => 'The biggest lever is the average-balance slab.',
      () => 'I only count what past months say can really be won.',
    ],
    [
      (d) => `Today's call list has ${n(d.rmCalls)} calls for the RMs.`,
      () => 'Each call comes with what to say and what to ask for.',
      () => 'Sundays and holidays carry no calls and no target.',
    ],
  ],
};

export function speech(workerId: string, end: 0 | 1, arrivalNo: number, data: SpeechData): string {
  const lines = SAYS[workerId]?.[end] ?? [];
  if (!lines.length) return '';
  // arrivalNo counts from 1; rotate through the lines so each visit says something different
  return lines[(Math.max(1, arrivalNo) - 1) % lines.length](data);
}
