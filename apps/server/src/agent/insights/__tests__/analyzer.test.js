'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { buildCspHistorySummary, getProductKnowledgeHistory } = require('../analyzer');

function seedPlan(db, { businessId, goalId, meId }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'running', '2026-08-18', 'test', 'email', 0, 1, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel, status = 'sent' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'what', 'why', 'cta', '2026-08-18', 'normal', 'en', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, status, now, now);
}

test('summarizes one CSP\'s products and send counts by channel', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId, { kind: 'product', name: 'AePS Cash-out' });
  const goalId = seedGoal(db, businessId, meId, paId);
  const planId = seedPlan(db, { businessId, goalId, meId });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'email' });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'email' });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp' });

  const summary = buildCspHistorySummary(db, businessId, meId);

  assert.equal(summary.products.length, 1);
  assert.equal(summary.products[0].product_name, 'AePS Cash-out');
  assert.equal(summary.products[0].sent_total, 3);
  assert.deepEqual(summary.products[0].sent_by_channel, { sms: 0, whatsapp: 1, email: 2, call: 0 });
  assert.deepEqual(summary.products[0].existing_feedback, []);
});

test('each product sees its own goal-scoped feedback, plus business-global, but not another Goal\'s', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  const otherPaId = seedProductActivity(db, businessId, { external_ref: 'PA-2' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'G-1' });
  const otherGoalId = seedGoal(db, businessId, meId, otherPaId, { external_ref: 'G-2' });
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_feedback (id, business_id, scope, goal_id, instruction, directive_type, effective_from, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'goal', ?, 'boost this one', 'priority_change', '2026-08-01', 'active', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, goalId, now, now);
  db.prepare(
    `INSERT INTO agent_feedback (id, business_id, scope, goal_id, instruction, directive_type, effective_from, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'goal', ?, 'irrelevant to G-1', 'tone', '2026-08-01', 'active', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, otherGoalId, now, now);
  db.prepare(
    `INSERT INTO agent_feedback (id, business_id, scope, instruction, directive_type, effective_from, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'global', 'always-on tone', 'tone', '2026-08-01', 'active', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, now, now);

  const summary = buildCspHistorySummary(db, businessId, meId);
  const p1 = summary.products.find((p) => p.product_activity_id === paId);

  assert.equal(p1.existing_feedback.length, 2); // the global one + its own goal-scoped one
  assert.ok(p1.existing_feedback.some((fb) => fb.instruction === 'boost this one'));
  assert.ok(p1.existing_feedback.some((fb) => fb.instruction === 'always-on tone'));
  assert.ok(!p1.existing_feedback.some((fb) => fb.instruction === 'irrelevant to G-1'));
});

test('getProductKnowledgeHistory returns this product\'s past entries, newest first', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  const otherPaId = seedProductActivity(db, businessId, { external_ref: 'PA-OTHER' });
  const runId = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_insight_run (id, business_id, micro_entrepreneur_id, run_at, status, summary_json, created_at, created_by)
     VALUES (?, ?, ?, ?, 'no_recommendation', '{}', ?, 'seed')`
  ).run(runId, businessId, meId, now, now);

  db.prepare(
    `INSERT INTO agent_insight_knowledge (id, business_id, micro_entrepreneur_id, product_activity_id, insight_run_id, assessment, severity, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'older', 'low', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, meId, paId, runId, now - 1000);
  db.prepare(
    `INSERT INTO agent_insight_knowledge (id, business_id, micro_entrepreneur_id, product_activity_id, insight_run_id, assessment, severity, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'newer', 'high', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, meId, paId, runId, now);
  db.prepare(
    `INSERT INTO agent_insight_knowledge (id, business_id, micro_entrepreneur_id, product_activity_id, insight_run_id, assessment, severity, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'other product', 'low', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, meId, otherPaId, runId, now);

  const history = getProductKnowledgeHistory(db, meId, paId);

  assert.equal(history.length, 2);
  assert.deepEqual(history.map((h) => h.assessment), ['newer', 'older']);
});
