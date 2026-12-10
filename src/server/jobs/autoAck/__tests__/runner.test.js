'use strict';

// Exercises the auto-ack "safe bar" against a real DB — same in-memory-DB
// pattern as jobs/nudgeSender/__tests__/runner.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { runAutoAck } = require('../runner');

function seedPlan(db, { businessId, goalId, meId, status = 'running', channel = 'email', groundedIn = [{ signal: 'pace_vs_target' }], isGenericFallback = 0, rationale = 'test rationale' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_by, acknowledged_at,
      acknowledged_version, superseded_by, last_planned_at, created_at, created_by, updated_at, updated_by,
      grounded_in, is_generic_fallback
    ) VALUES (?, ?, ?, ?, 1, ?, '2026-08-18', ?, ?, 0, 1, NULL, NULL, NULL, NULL, ?, ?, 'seed', ?, 'seed', ?, ?)`
  ).run(id, businessId, goalId, meId, status, rationale, channel, now, now, now, JSON.stringify(groundedIn), isGenericFallback);
  return id;
}

function setup(db, paOverrides = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId, paOverrides);
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, meId, goalId };
}

test('acknowledges a safe plan: grounded, non-fallback, non-call, non-compliance product', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  const planId = seedPlan(db, { businessId, goalId, meId });

  const result = await runAutoAck(db);

  assert.equal(result.acknowledged, 1);
  assert.equal(result.skipped_unsafe, 0);
  const row = db.prepare('SELECT status, acknowledged_by, acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.status, 'verified');
  assert.equal(row.acknowledged_by, 'system:auto-ack-agent');
  assert.ok(row.acknowledged_at);
});

test('skips a generic-fallback plan — stays unacknowledged', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  const planId = seedPlan(db, { businessId, goalId, meId, isGenericFallback: 1 });

  const result = await runAutoAck(db);

  // is_generic_fallback=1 is filtered at the SQL level, so it never even
  // reaches the JS-side isSafe() check ("considered").
  assert.equal(result.considered, 0);
  assert.equal(result.acknowledged, 0);
  const row = db.prepare('SELECT acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.acknowledged_at, null);
});

test('skips a plan with no grounded citations — stays unacknowledged', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  const planId = seedPlan(db, { businessId, goalId, meId, groundedIn: [] });

  const result = await runAutoAck(db);

  assert.equal(result.acknowledged, 0);
  const row = db.prepare('SELECT acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.acknowledged_at, null);
});

test('skips a `call` channel plan — stays unacknowledged', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  const planId = seedPlan(db, { businessId, goalId, meId, channel: 'call' });

  const result = await runAutoAck(db);

  assert.equal(result.acknowledged, 0);
  const row = db.prepare('SELECT acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.acknowledged_at, null);
});

test('skips a compliance-flavored plan (one_time Activity with a due date) — stays unacknowledged', async () => {
  const db = openDb(':memory:');
  // seedGoal's fixed defaults are goal_type='one_time' + due_date='2099-01-01'; pairing
  // that with an 'activity' product is exactly domain/escalation.js#isCompliance's rule.
  const { businessId, meId, goalId } = setup(db, { kind: 'activity' });
  const planId = seedPlan(db, { businessId, goalId, meId });

  const result = await runAutoAck(db);

  assert.equal(result.acknowledged, 0);
  assert.equal(result.skipped_unsafe, 1);
  const row = db.prepare('SELECT acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.acknowledged_at, null);
});

test('does not re-consider an already-acknowledged or non-running plan', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  seedPlan(db, { businessId, goalId, meId, status: 'parked' });

  const result = await runAutoAck(db);

  assert.equal(result.considered, 0);
  assert.equal(result.acknowledged, 0);
});

test('auto-acknowledges a goal_already_achieved parked plan without forcing it to "verified" — nothing to send, just clears the queue', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  const planId = seedPlan(db, {
    businessId,
    goalId,
    meId,
    status: 'parked',
    rationale: 'Plan parked (goal_already_achieved): already hit target. 100% of target, pace achieved, 12 day(s) left.',
  });

  const result = await runAutoAck(db);

  assert.equal(result.acknowledged, 1);
  const row = db.prepare('SELECT status, acknowledged_by, acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.status, 'parked'); // real status preserved — never misrepresented as ready-to-send
  assert.equal(row.acknowledged_by, 'system:auto-ack-agent');
  assert.ok(row.acknowledged_at);
});

test('a goal_already_achieved parked plan is auto-acked even with no grounding and a call channel — none of the send-safety checks apply when nothing is being sent', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db, { kind: 'product' });
  const planId = seedPlan(db, {
    businessId,
    goalId,
    meId,
    status: 'parked',
    rationale: 'Plan parked (goal_already_achieved): already hit target. 100% of target, pace achieved, 12 day(s) left.',
    channel: 'call',
    groundedIn: [],
  });

  const result = await runAutoAck(db);

  assert.equal(result.acknowledged, 1);
  assert.equal(result.skipped_unsafe, 0);
  const row = db.prepare('SELECT acknowledged_at FROM agent_plan WHERE id = ?').get(planId);
  assert.ok(row.acknowledged_at);
});
