'use strict';

// "As the Target is created it should make the plan" — a newly-created Goal
// used to sit with no AgentPlan until tomorrow's 07:00 sweep. controller.js's
// create() now fires the same markDirty→drain path immediately (fire-and-
// forget, so create() itself stays synchronous and every existing caller is
// unaffected). This tests that wiring directly.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');
const repository = require('../repository');
const validation = require('../validation');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  return { db, businessId, meId, paId };
}

function adminCtx(db, businessId) {
  return { db, auth: { role: 'business_admin', userId: 'admin-1', businessId } };
}

test('planNewGoalNow produces a real AgentPlan for a Goal, in isolation from create()', async () => {
  // Goes straight through the repository (bypassing controller.create's own
  // fire-and-forget call) so this test exercises planNewGoalNow on its own,
  // with no ambiguity about which call actually wrote the Plan.
  const { db, businessId, meId, paId } = setup();
  const { value } = validation.validateCreate(
    {
      external_ref: 'G-1',
      micro_entrepreneur_id: meId,
      product_activity_id: paId,
      title: 'Aug GTV target',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 50000,
      unit: 'inr',
    },
    { db, businessId }
  );
  const goal = repository.create(db, value, businessId, 'admin-1');

  const before = db.prepare('SELECT COUNT(*) c FROM agent_plan WHERE goal_id = ?').get(goal.id);
  assert.equal(before.c, 0);

  await controller.planNewGoalNow(db, businessId, 'admin-1', goal.id);

  const after = db.prepare('SELECT COUNT(*) c FROM agent_plan WHERE goal_id = ?').get(goal.id);
  assert.equal(after.c, 1);
});

test('create() itself wires the fire-and-forget call — a Plan shows up shortly after, with no caller having to await anything', async () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-2',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Sep GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 20000,
    unit: 'inr',
  });
  assert.equal(result.status, 201);

  // create() never returns a promise for the planning work — flush the
  // microtask queue a few times to let the already-in-flight fire-and-forget
  // call settle (no real network I/O happens in offline/deterministic mode,
  // so this needs no real delay, just a few event-loop turns).
  for (let i = 0; i < 20; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
    const row = db.prepare('SELECT COUNT(*) c FROM agent_plan WHERE goal_id = ?').get(result.body.id);
    if (row.c > 0) break;
  }

  const finalRow = db.prepare('SELECT COUNT(*) c FROM agent_plan WHERE goal_id = ?').get(result.body.id);
  assert.equal(finalRow.c, 1);
});

test('a Goal created as non-active never gets an immediate plan', async () => {
  const { db, businessId, meId, paId } = setup();
  const result = controller.create(adminCtx(db, businessId), {
    external_ref: 'G-3',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'Paused target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 10000,
    unit: 'inr',
    status: 'paused',
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.status, 'paused');

  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
  }

  const row = db.prepare('SELECT COUNT(*) c FROM agent_plan WHERE goal_id = ?').get(result.body.id);
  assert.equal(row.c, 0);
});
