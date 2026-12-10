'use strict';

// Auto-Acknowledge agent: the human "Acknowledge" click is the ONLY gate
// jobs/nudgeSender/runner.js checks before a planned Nudge can actually send
// (`AND p.acknowledged_at IS NOT NULL`) — that gate is a deliberate
// human-in-the-loop design (agent-planning-spec.md), so this agent only
// stands in for the human on plans that clear a "safe" bar, never all of
// them:
//   - status = 'running' (already passed the Ring C validator this cycle;
//     'parked'/'failed' never reach here, 'verified' is already acked)
//   - is_generic_fallback = 0 and grounded_in is a non-empty citation list —
//     the message is actually grounded in this partner's real data, not a
//     templated guess
//   - not a `call` channel — the one channel with no undo once placed
//   - not "compliance-flavored" (domain/escalation.js#isCompliance: a
//     one_time Activity goal with a hard due_date) — those keep the
//     higher-scrutiny human review planning-spec §4.4 calls for
// Anything that doesn't clear this bar is left exactly as before: sitting
// unacknowledged, waiting for a human on the Plans screen.
//
// One more case is unconditionally safe regardless of the above: a plan
// `parked` with withheld_reason `goal_already_achieved`. Nothing is being
// sent — there's no message to ground-check or escalate — so making a human
// click "Acknowledge" on every already-achieved Goal, every cycle, is pure
// queue clutter with zero review value. Those are auto-acknowledged outright.

const { SqliteAgentDataStore } = require('../../agent');
const { isCompliance } = require('../../agent/domain/escalation');

// `agent_plan` has no `withheld_reason` column (only `nudge` does) — the
// planner only ever records the reason inside the free-text `rationale`
// (planner.js#withheldRationale: `Plan parked (goal_already_achieved): ...`),
// so that's the only durable signal available here.
const GOAL_ALREADY_ACHIEVED_RE = /\(goal_already_achieved\):/;

function findCandidates(db) {
  return db
    .prepare(
      `SELECT ap.id AS plan_id, ap.business_id, ap.grounded_in, ap.status, ap.rationale,
              g.goal_type, g.due_date, pa.kind AS product_kind
       FROM agent_plan ap
       JOIN goal g ON g.id = ap.goal_id
       JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE ap.acknowledged_at IS NULL
         AND ap.superseded_by IS NULL
         AND (
           (ap.status = 'running' AND ap.is_generic_fallback = 0 AND ap.recommended_channel != 'call')
           OR (ap.status = 'parked' AND ap.rationale LIKE '%(goal_already_achieved):%')
         )`
    )
    .all();
}

function isGoalAlreadyAchieved(row) {
  return row.status === 'parked' && GOAL_ALREADY_ACHIEVED_RE.test(row.rationale || '');
}

function isSafe(row) {
  if (isGoalAlreadyAchieved(row)) return true;
  if (isCompliance({ goal_type: row.goal_type, due_date: row.due_date }, row.product_kind)) return false;
  let grounded;
  try {
    grounded = JSON.parse(row.grounded_in || '[]');
  } catch {
    return false; // unparseable grounding never defaults to safe
  }
  return Array.isArray(grounded) && grounded.length > 0;
}

async function runAutoAck(db, { actorId = 'system:auto-ack-agent' } = {}) {
  const candidates = findCandidates(db);
  const stores = new Map();
  let acknowledged = 0;
  let skippedUnsafe = 0;

  for (const row of candidates) {
    if (!isSafe(row)) {
      skippedUnsafe += 1;
      continue;
    }
    if (!stores.has(row.business_id)) {
      stores.set(row.business_id, new SqliteAgentDataStore(db, row.business_id, actorId));
    }
    const store = stores.get(row.business_id);
    if (isGoalAlreadyAchieved(row)) {
      store.acknowledgeWithoutStatusChange(row.plan_id, actorId);
    } else {
      store.setPlanAck(row.plan_id, actorId);
    }
    acknowledged += 1;
  }

  return { considered: candidates.length, acknowledged, skipped_unsafe: skippedUnsafe };
}

module.exports = { runAutoAck, isSafe, findCandidates };
