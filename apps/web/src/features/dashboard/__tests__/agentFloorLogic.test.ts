import { describe, expect, it } from 'vitest';
import { PAUSE_SEC, initialState, speech, stepWorker, type SpeechData, type WorkerDef } from '../components/agentFloorLogic';

const W: WorkerDef = { id: 'w-sender', name: 'Nudge Sender', glyph: 'S', color: '#17a673', y: 204, from: 100, to: 500, legSec: 4, startAfter: 1 };
const DATA: SpeechData = { goalsActive: 4100, plans: 3252, plansVerified: 3200, plansParked: 12, focusPlans: 509, handedOff: 4121, sendFailed: 40, insightRuns: 480, csps: 512, rmCalls: 167 };

// walk a worker forward in small steps, collecting where it arrived
function walk(def: WorkerDef, seconds: number, dt = 0.05) {
  let st = initialState(def);
  const events: Array<{ at: number; end: 0 | 1; x: number }> = [];
  const xs: number[] = [];
  for (let t = 0; t < seconds; t += dt) {
    const r = stepWorker(def, st, dt);
    st = r.state;
    xs.push(r.x);
    if (r.arrivedAt !== null) events.push({ at: Math.round(t * 100) / 100, end: r.arrivedAt, x: r.x });
  }
  return { events, xs, st };
}

describe('a worker walking between two stations', () => {
  it('waits, walks to the far station, stands there for a while, then walks back and arrives at the first', () => {
    const { events } = walk(W, 30);
    expect(events[0].end).toBe(1); // first arrival is at the `to` station
    expect(events[0].x).toBe(500);
    expect(events[0].at).toBeGreaterThanOrEqual(4.9); // 1 s wait + 4 s walk
    expect(events[0].at).toBeLessThanOrEqual(5.2);
    expect(events[1].end).toBe(0); // then back at the `from` station
    expect(events[1].x).toBe(100);
    // the second arrival is one stand (3.6 s) plus one walk (4 s) later
    expect(events[1].at - events[0].at).toBeGreaterThanOrEqual(PAUSE_SEC + 4 - 0.15);
    expect(events[1].at - events[0].at).toBeLessThanOrEqual(PAUSE_SEC + 4 + 0.15);
  });

  it('stands still at the station while it talks, and never leaves the walkway between the two stations', () => {
    const { events, xs } = walk(W, 20);
    const i = Math.round(events[0].at / 0.05);
    expect(new Set(xs.slice(i + 1, i + 60).map((x) => Math.round(x))).size).toBe(1); // still for ~3 s
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(100);
    expect(Math.max(...xs)).toBeLessThanOrEqual(500);
  });
});

describe('what a worker says', () => {
  it('says something different at every arrival at the same station, using the live numbers', () => {
    const said = [1, 2, 3].map((n) => speech('w-sender', 1, n, DATA));
    expect(new Set(said).size).toBe(3);
    expect(said[0]).toContain('4,121 messages handed to WhatsApp');
    expect(said[1]).toContain('40 could not be sent');
    expect(speech('w-sender', 1, 4, DATA)).toBe(said[0]); // then it comes round again
  });

  it('talks about different things at its two ends, and every worker has something to say', () => {
    expect(speech('w-planner', 0, 1, DATA)).toContain('4,100 active goals');
    expect(speech('w-planner', 1, 1, DATA)).toContain('3,252 plans');
    expect(speech('w-focus', 1, 1, DATA)).toContain('509 CSPs');
    expect(speech('w-rm', 1, 1, DATA)).toContain('167 calls');
    expect(speech('w-insights', 0, 2, DATA)).toContain('480 reviews');
    for (const id of ['w-planner', 'w-focus', 'w-sender', 'w-insights', 'w-growth', 'w-rm']) {
      for (const end of [0, 1] as const) {
        for (let n = 1; n <= 3; n += 1) expect(speech(id, end, n, DATA).length).toBeGreaterThan(10);
      }
    }
  });

  it('does not invent numbers when it does not have them', () => {
    const none: SpeechData = { goalsActive: null, plans: null, plansVerified: null, plansParked: null, focusPlans: null, handedOff: null, sendFailed: null, insightRuns: null, csps: null, rmCalls: null };
    expect(speech('w-rm', 1, 1, none)).toBe("Today's call list has all calls for the RMs.");
    expect(speech('w-sender', 1, 2, none)).toBe('Nothing failed to send today.');
  });
});
