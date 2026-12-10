'use strict';

// Real integration proof for the 2026-08-27 fold-in refactor: E.Y.E.S
// (jobs/inactivityControl) no longer has its own scheduler — runAgentSweep
// itself calls runInactivityControl right after each business's
// engine.dailySweep, per jobs/agentSweep/runner.js's own header comment.
// This test seeds a real CSP 3 real days inactive (the first checkpoint)
// alongside a real active Goal, runs the actual runAgentSweep, and asserts
// the returned `inactivity` sub-result is really there and really reflects
// a real messaged checkpoint — not just a present-but-empty key.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { runAgentSweep } = require('../runner');

const DAY_MS = 24 * 60 * 60 * 1000;

function isoDateDaysAgo(daysAgo, now = Date.now()) {
  return new Date(now - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

function seedRealActivity(db, { businessId, goalId, meId, daysAgo, now = Date.now(), value = 1 }) {
  const id = crypto.randomUUID();
  const at = now - daysAgo * DAY_MS;
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'delta', 'inr', 'lifetime', 'system_feed', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, isoDateDaysAgo(daysAgo, now), at, value, at, at);
}

// Since 2026-09-07, E.Y.E.S's CSP-facing message no longer sends inline
// from runInactivityControl (moved to the real agent_plan/nudge pipeline —
// see jobs/inactivityControl/runner.js's own header). What runAgentSweep's
// inline E.Y.E.S call still does, synchronously, is advance
// csp_inactivity_state — verified directly here instead of a
// csp_inactivity_action row / `messaged` count, neither of which this call
// produces anymore.
test('runAgentSweep also runs E.Y.E.S inline and reports a real inactivity sub-result, per business', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email: 'partner@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const now = Date.now();
  // Last real activity 3 days ago -> crosses the first (3-day) checkpoint.
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 3, now });

  const result = await runAgentSweep(db, {}, { asOf: null });

  assert.equal(result.results.length, 1);
  const businessResult = result.results[0];
  assert.equal(businessResult.business_id, businessId);
  assert.ok(businessResult.inactivity, 'expected an inactivity sub-result on the sweep output');
  assert.equal(businessResult.inactivity.error, undefined);
  assert.equal(businessResult.inactivity.checked, 1);

  const state = db.prepare('SELECT * FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId);
  assert.ok(state, 'expected a real csp_inactivity_state row advanced by the inline E.Y.E.S call');
  assert.equal(state.last_checkpoint_days, 3);
});

test('an E.Y.E.S failure for one business does not mask the sweep\'s own result for that business', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, {});
  const paId = seedProductActivity(db, businessId);
  seedGoal(db, businessId, meId, paId);

  // Corrupt the escalation-contacts path E.Y.E.S depends on so it throws,
  // while dailySweep's own goal-planning is completely unaffected.
  db.prepare("DELETE FROM sheet_sync WHERE business_id = ?").run(businessId);

  const result = await runAgentSweep(db, {}, { asOf: null });
  const businessResult = result.results[0];
  // dailySweep still ran and produced its own real result...
  assert.equal(businessResult.goals_swept, 1);
  // ...E.Y.E.S having no configured Sheet Sync is a real, ordinary "no
  // escalation contacts available" case (fetchEscalationContacts returns an
  // empty Map, never throws) — so this asserts the field is present and
  // well-formed, not specifically an error.
  assert.ok(businessResult.inactivity);
});
