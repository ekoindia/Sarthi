'use strict';

// After the planner has run, every message made today is checked again against the dashboard data. Real finding, 26 Oct 2026: 344 of 997 messages stated a higher
// target than the goal's own and a bigger gap, and 264 had already gone out before anyone saw it.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { messageAccuracy } = require('../checks');

const NOON = Date.parse('2026-10-27T06:30:00Z'); // 12:00 IST on 27 Oct
const MORNING = Date.parse('2026-10-27T04:00:00Z'); // 09:30 IST

function world(text, { status = 'planned' } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: '1A850247', full_name: 'Abhishek Kumar', phone_e164: '+919812345678' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY', kind: 'product' });
  const goalId = seedGoal(db, businessId, meId, paId);
  db.prepare("UPDATE goal SET target_value = 20, progress_value = 12, current_period_start = '2026-10-01', current_period_end = '2026-10-31', updated_at = ? WHERE id = ?").run(NOON, goalId);
  const planId = crypto.randomUUID();
  db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, acknowledged_at, acknowledged_by, grounded_in, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, 1, 'verified', '2026-10-27', 'plan', 'whatsapp', 0, 0, ?, ?, 'system:auto-ack-agent', '[]', ?, 'seed', ?, 'seed')`).run(planId, businessId, goalId, meId, NOON, NOON, NOON, NOON);
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, 'whatsapp', ?, 'why', 'cta', '2026-10-27', 'normal', 'hi', ?, ?, 'seed', ?, 'seed')`).run(crypto.randomUUID(), businessId, planId, goalId, meId, text, status, NOON - 3600e3, NOON);
  return { db, businessId, goalId };
}

test('a message that states a higher target than the goal\'s own, or the wrong amount left, raises a warning with the count and an example', () => {
  const { db } = world("You're 13 short of this 2026-10 25 PMSBY target with 5 day(s) left.");
  const f = messageAccuracy({ db, nowMs: NOON });
  assert.equal(f.length, 1);
  assert.equal(f[0].key, 'message_accuracy');
  assert.equal(f[0].severity, 'warn');
  assert.equal(f[0].title, '1 of 1 messages made today disagree with the dashboard data');
  assert.match(f[0].detail, /1A850247: target says 25, the goal's target is 20/);
  assert.match(f[0].detail, /1 x target says N, the goal's target is N; 1 x it says N short, the goal has N left to its target/);
});

test('correct messages raise nothing, whether still to go or already sent', () => {
  for (const status of ['planned', 'included_in_export']) {
    const { db } = world("You're 8 short of this 2026-10 20 PMSBY target with 5 day(s) left.", { status });
    assert.deepEqual(messageAccuracy({ db, nowMs: NOON }), [], status);
  }
});

test('it waits for the planner (nothing before 11:00 IST), and reads the messages at most every three hours', () => {
  const { db } = world("You're 13 short of this 2026-10 25 PMSBY target with 5 day(s) left.");
  assert.deepEqual(messageAccuracy({ db, nowMs: MORNING }), []);
  const first = messageAccuracy({ db, nowMs: NOON });
  assert.equal(first.length, 1);
  db.prepare('DELETE FROM nudge').run();
  assert.strictEqual(messageAccuracy({ db, nowMs: NOON + 2 * 3600_000 }), first, 'the same answer within three hours');
  assert.deepEqual(messageAccuracy({ db, nowMs: NOON + 3 * 3600_000 }), [], 'read again three hours later: nothing left to disagree');
});

test('yesterday\'s messages are not today\'s concern', () => {
  const { db } = world("You're 13 short of this 2026-10 25 PMSBY target with 5 day(s) left.");
  db.prepare('UPDATE nudge SET created_at = ?').run(NOON - 30 * 3600e3);
  assert.deepEqual(messageAccuracy({ db, nowMs: NOON }), []);
});

test('an E.Y.E.S inactivity message that carries a SARA tag is judged as an ordinary message, not as a scheme digest', () => {
  const { db } = world('Brij Bala जी, आपका outlet 3 दिन से inactive है');
  db.prepare("UPDATE nudge SET logic = 'sara', export_shape = 'sara_digest'").run();
  assert.deepEqual(messageAccuracy({ db, nowMs: NOON }), []);
});
