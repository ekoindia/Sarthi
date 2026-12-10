'use strict';

// Real SQL against a real (in-memory) migrated DB. Covers the new
// GET /dashboard/agent-effectiveness (per explicit user request
// 2026-09-16: "outcome and all of all agents should be visible to human,
// the effectiveness") — per-agent message volume plus a real outcome
// signal (did the partner record any progress within the window after
// being messaged), not just delivery counts.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('../index');

const OPERATOR = { role: 'operator', userId: 'op-1' };
const DAY_MS = 86400000;

function seedPlan(db, { businessId, goalId, meId }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', '2026-09-10', 'test', 'sms', 0, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, status, sentAt }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'whatsapp', 'test', 'test', 'test', '2026-09-10', 'normal', 'hi', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, status, sentAt, now, now);
  return id;
}

function seedStandaloneAction(db, table, extraCols, extraVals, { businessId, meId, action, createdAt }) {
  const id = crypto.randomUUID();
  const cols = ['id', 'business_id', 'micro_entrepreneur_id', ...extraCols, 'action', 'created_at', 'created_by'];
  const placeholders = cols.map(() => '?').join(',');
  db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${placeholders})`).run(
    id,
    businessId,
    meId,
    ...extraVals,
    action,
    createdAt,
    'seed'
  );
  return id;
}

function seedProgressEvent(db, { businessId, goalId, meId, recordedAt }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, '2026-09-10', ?, 1, 'delta', 'count', '2026-09', 'manual', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, recordedAt, recordedAt, recordedAt);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, meId, paId, goalId };
}

// Real click-through added 2026-09-28 ("we should be able to see full
// detail by clicking") — each row now carries an `agent` key matching
// GET /dashboard/message-log's own `source` filter values, so the frontend
// can link a row straight to its own filtered message list.
test('each agent row carries the real `agent` key matching message-log\'s own `source` values', () => {
  const db = openDb(':memory:');
  setup(db);
  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  const byLabel = Object.fromEntries(result.agents.map((a) => [a.label, a.agent]));
  assert.deepEqual(byLabel, {
    'Ordinary nudge agent': 'nudge',
    'SARA (scheme digest)': 'scheme_digest',
    'Eric (rural commission)': 'rural_commission',
    'E.Y.E.S (inactivity check-in)': 'inactivity_checkin',
  });
});

test('ordinary nudge agent: a sent nudge followed by real progress within the window counts as acted-on', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const sentAt = Date.now() - 3 * DAY_MS;
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent', sentAt });
  seedProgressEvent(db, { businessId, goalId, meId, recordedAt: sentAt + DAY_MS });

  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  const nudgeAgent = result.agents.find((a) => a.label === 'Ordinary nudge agent');
  assert.equal(nudgeAgent.messages_sent, 1);
  assert.equal(nudgeAgent.outcome_acted, 1);
  assert.equal(nudgeAgent.outcome_rate, 100);
});

test('ordinary nudge agent: progress recorded BEFORE the nudge was sent does not count as outcome', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const sentAt = Date.now() - 3 * DAY_MS;
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent', sentAt });
  seedProgressEvent(db, { businessId, goalId, meId, recordedAt: sentAt - DAY_MS });

  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  const nudgeAgent = result.agents.find((a) => a.label === 'Ordinary nudge agent');
  assert.equal(nudgeAgent.messages_sent, 1);
  assert.equal(nudgeAgent.outcome_acted, 0);
  assert.equal(nudgeAgent.outcome_rate, 0);
});

test('ordinary nudge agent: progress recorded past the outcome window does not count', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const sentAt = Date.now() - 20 * DAY_MS;
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent', sentAt });
  seedProgressEvent(db, { businessId, goalId, meId, recordedAt: sentAt + 10 * DAY_MS }); // window is 7 days

  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  const nudgeAgent = result.agents.find((a) => a.label === 'Ordinary nudge agent');
  assert.equal(nudgeAgent.outcome_acted, 0);
});

test('a failed nudge is counted separately and never contributes to the outcome denominator', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const sentAt = Date.now() - 3 * DAY_MS;
  seedNudge(db, { businessId, planId, goalId, meId, status: 'send_failed', sentAt });

  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  const nudgeAgent = result.agents.find((a) => a.label === 'Ordinary nudge agent');
  assert.equal(nudgeAgent.messages_sent, 0);
  assert.equal(nudgeAgent.messages_failed, 1);
  assert.equal(nudgeAgent.outcome_rate, null, 'no sent messages means no meaningful rate, not a false 0%');
});

test('SARA/Eric/E.Y.E.S: outcome is checked at the partner level (any goal), since their audit tables have no goal_id', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const createdAt = Date.now() - 2 * DAY_MS;
  seedStandaloneAction(db, 'csp_focus_digest_action', ['day_key', 'focus_product'], ['2026-09-14', 'APY'], {
    businessId,
    meId,
    action: 'messaged',
    createdAt,
  });
  seedProgressEvent(db, { businessId, goalId, meId, recordedAt: createdAt + DAY_MS });

  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  const sara = result.agents.find((a) => a.label === 'SARA (scheme digest)');
  assert.equal(sara.messages_sent, 1);
  assert.equal(sara.outcome_acted, 1);
});

test('plans_created counts real agent_plan rows in scope, shared across all 4 agents', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  seedPlan(db, { businessId, goalId, meId });

  const result = dashboard.getAgentEffectiveness(db, OPERATOR, { business_ids: 'all' });
  assert.equal(result.plans_created, 1);
  assert.equal(result.window_days, 7);
});

test('a business_admin never sees another Business\'s agent-effectiveness data', () => {
  const db = openDb(':memory:');
  const a = setup(db);
  const b = setup(db);
  const planA = seedPlan(db, { businessId: a.businessId, goalId: a.goalId, meId: a.meId });
  seedNudge(db, { businessId: a.businessId, planId: planA, goalId: a.goalId, meId: a.meId, status: 'sent', sentAt: Date.now() });
  const planB = seedPlan(db, { businessId: b.businessId, goalId: b.goalId, meId: b.meId });
  seedNudge(db, { businessId: b.businessId, planId: planB, goalId: b.goalId, meId: b.meId, status: 'sent', sentAt: Date.now() });

  const actorA = { role: 'business_admin', userId: 'admin-a', businessId: a.businessId };
  const result = dashboard.getAgentEffectiveness(db, actorA, {});
  const nudgeAgent = result.agents.find((agent) => agent.label === 'Ordinary nudge agent');
  assert.equal(nudgeAgent.messages_sent, 1);
  assert.equal(result.plans_created, 1);
});
