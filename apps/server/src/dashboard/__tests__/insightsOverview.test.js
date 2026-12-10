'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedRun(db, { businessId, meId, status = 'applied' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_insight_run (id, business_id, micro_entrepreneur_id, run_at, status, summary_json, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, '{}', ?, 'system:insights-agent')`
  ).run(id, businessId, meId, now, status, now);
  return id;
}

function seedKnowledge(db, { businessId, meId, productActivityId, runId, assessment, severity = 'medium', instruction = null, directiveType = null, createdAt }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_insight_knowledge (
      id, business_id, micro_entrepreneur_id, product_activity_id, insight_run_id,
      assessment, severity, recommendation_instruction, recommendation_directive_type, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system:insights-agent')`
  ).run(id, businessId, meId, productActivityId, runId, assessment, severity, instruction, directiveType, createdAt ?? Date.now());
  return id;
}

test('lists every CSP that got an insight, by real name, newest first', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const me1 = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh Kumar' });
  const me2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Sunita Devi' });
  const pa1 = seedProductActivity(db, businessId, { name: 'APY' });
  const pa2 = seedProductActivity(db, businessId, { name: 'PMJDY' });

  const run1 = seedRun(db, { businessId, meId: me1 });
  seedKnowledge(db, { businessId, meId: me1, productActivityId: pa1, runId: run1, assessment: 'stalled', severity: 'high', instruction: 'raise priority', directiveType: 'priority_change', createdAt: 1000 });

  const run2 = seedRun(db, { businessId, meId: me2 });
  seedKnowledge(db, { businessId, meId: me2, productActivityId: pa2, runId: run2, assessment: 'trending well', severity: 'low', createdAt: 2000 });

  const result = dashboard.getInsightsOverview(db, actor, {});

  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].micro_entrepreneur_name, 'Sunita Devi'); // newest first
  assert.equal(result.data[0].product_name, 'PMJDY');
  assert.equal(result.data[0].recommendation, null);
  assert.equal(result.data[1].micro_entrepreneur_name, 'Ramesh Kumar');
  assert.deepEqual(result.data[1].recommendation, { directive_type: 'priority_change', instruction: 'raise priority' });
});

test('search filters by CSP name or code', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const me1 = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh Kumar' });
  const me2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Sunita Devi' });
  const pa1 = seedProductActivity(db, businessId);
  const run1 = seedRun(db, { businessId, meId: me1 });
  seedKnowledge(db, { businessId, meId: me1, productActivityId: pa1, runId: run1, assessment: 'x' });
  const run2 = seedRun(db, { businessId, meId: me2 });
  seedKnowledge(db, { businessId, meId: me2, productActivityId: pa1, runId: run2, assessment: 'y' });

  const result = dashboard.getInsightsOverview(db, actor, { q: 'Sunita' });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].micro_entrepreneur_name, 'Sunita Devi');
});

test('a business_admin never sees another Business\'s insights', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  const paA = seedProductActivity(db, businessA);
  const paB = seedProductActivity(db, businessB);
  const runA = seedRun(db, { businessId: businessA, meId: meA });
  seedKnowledge(db, { businessId: businessA, meId: meA, productActivityId: paA, runId: runA, assessment: 'x' });
  const runB = seedRun(db, { businessId: businessB, meId: meB });
  seedKnowledge(db, { businessId: businessB, meId: meB, productActivityId: paB, runId: runB, assessment: 'y' });

  const result = dashboard.getInsightsOverview(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, {});
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].micro_entrepreneur_name, 'InBusinessA');
});
