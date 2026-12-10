'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedRun(db, { businessId, meId, status = 'applied', error = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_insight_run (id, business_id, micro_entrepreneur_id, run_at, status, summary_json, error, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, '{}', ?, ?, 'system:insights-agent')`
  ).run(id, businessId, meId, now, status, error, now);
  return id;
}

function seedKnowledge(db, { businessId, meId, productActivityId, runId, assessment = 'trending well', severity = 'low', instruction = null, directiveType = null }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_insight_knowledge (
      id, business_id, micro_entrepreneur_id, product_activity_id, insight_run_id,
      assessment, severity, recommendation_instruction, recommendation_directive_type, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system:insights-agent')`
  ).run(id, businessId, meId, productActivityId, runId, assessment, severity, instruction, directiveType, Date.now());
  return id;
}

function seedFeedback(db, { businessId, goalId, instruction, status = 'active', effectiveUntil = '2026-08-30' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_feedback (
      id, business_id, scope, goal_id, instruction, directive_type, status, effective_from, effective_until,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, 'goal', ?, ?, 'priority_change', ?, '2026-08-19', ?, ?, 'system:insights-agent', ?, 'system:insights-agent')`
  ).run(id, businessId, goalId, instruction, status, effectiveUntil, now, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh' });
  const paId = seedProductActivity(db, businessId, { name: 'APY' });
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, actor, meId, paId, goalId };
}

test('returns null for an unknown run id', () => {
  const db = openDb(':memory:');
  const { actor } = setup(db);
  assert.equal(dashboard.getInsightRunDetail(db, actor, 'nope'), null);
});

test('a business_admin cannot read another Business\'s insight review', () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  const runId = seedRun(db, { businessId, meId });
  const otherBusiness = seedBusiness(db);
  assert.throws(
    () => dashboard.getInsightRunDetail(db, { role: 'business_admin', userId: 'x', businessId: otherBusiness }, runId),
    /outside your business scope/
  );
});

test('an evaluation with no recommendation is marked not applied', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, paId } = setup(db);
  const runId = seedRun(db, { businessId, meId, status: 'no_recommendation' });
  seedKnowledge(db, { businessId, meId, productActivityId: paId, runId, assessment: 'steady', severity: 'low' });

  const detail = dashboard.getInsightRunDetail(db, actor, runId);
  assert.equal(detail.recipient.name, 'Ramesh');
  assert.equal(detail.evaluations.length, 1);
  assert.equal(detail.evaluations[0].recommendation, null);
  assert.equal(detail.evaluations[0].applied, false);
});

test('a recommendation that WAS applied is matched to its real, currently-active agent_feedback row', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, paId, goalId } = setup(db);
  const runId = seedRun(db, { businessId, meId, status: 'applied' });
  seedKnowledge(db, {
    businessId,
    meId,
    productActivityId: paId,
    runId,
    assessment: 'Stalled, at risk',
    severity: 'high',
    instruction: 'Raise priority',
    directiveType: 'priority_change',
  });
  seedFeedback(db, { businessId, goalId, instruction: 'Raise priority (insights agent, APY: few sends)', status: 'active' });

  const detail = dashboard.getInsightRunDetail(db, actor, runId);
  const evalRow = detail.evaluations[0];
  assert.equal(evalRow.applied, true);
  assert.equal(evalRow.feedback_status, 'active');
  assert.equal(evalRow.effective_until, '2026-08-30');
});

test('a recommendation that was evaluated but NOT selected (ranked out) shows applied: false', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, paId } = setup(db);
  const runId = seedRun(db, { businessId, meId, status: 'applied' });
  seedKnowledge(db, {
    businessId,
    meId,
    productActivityId: paId,
    runId,
    assessment: 'Mildly behind',
    severity: 'low',
    instruction: 'Soften the tone',
    directiveType: 'tone',
  });
  // no matching agent_feedback row was ever written for this one — it lost the ranking

  const detail = dashboard.getInsightRunDetail(db, actor, runId);
  assert.equal(detail.evaluations[0].applied, false);
});
