'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const {
  retryFailedNudges,
  reconcileOrphanedNudges,
  listRetryableFailedPlans,
  retryFailedPlans,
  retryFailedInsights,
  MAX_RETRIES,
} = require('../runner');

// Defaults to an acknowledged, current plan — the state nudgeSender's own
// listSendableNudges() requires — since most tests here exist to confirm a
// nudge IS re-sendable after retry. Tests for the orphaned/unreachable case
// pass acknowledgedAt: null or seed a superseding row explicitly.
function seedAgentPlan(db, businessId, goalId, meId, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = Date.now();
  const acknowledgedAt = overrides.acknowledgedAt === undefined ? now : overrides.acknowledgedAt;
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_at, acknowledged_by, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, '2026-08-20', 'test rationale', 'email', 0, 1, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    goalId,
    meId,
    overrides.version ?? 1,
    overrides.status || 'failed',
    acknowledgedAt,
    acknowledgedAt ? 'seed' : null,
    now,
    now,
    now
  );
  return id;
}

// Seeds a chain of `count` failed plan versions for one Goal, each
// superseded by the next, so only the last is "current" (superseded_by IS
// NULL) — mirrors the real chain a repeated failing sweep would leave
// behind. Uses deferred FK checking (same pattern sqliteDataStore's real
// insertPlan uses) since each row's superseded_by references a row that
// doesn't exist yet at insert time.
function seedFailedPlanChain(db, businessId, goalId, meId, count) {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  const now = Date.now();
  db.exec('BEGIN');
  db.exec('PRAGMA defer_foreign_keys = ON');
  for (let i = 0; i < count; i += 1) {
    db.prepare(
      `INSERT INTO agent_plan (
        id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
        recommended_channel, nudge_count_in_window, is_new_since_review, superseded_by, last_planned_at,
        created_at, created_by, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, 'failed', '2026-08-20', 'test rationale', 'email', 0, 1, ?, ?, ?, 'seed', ?, 'seed')`
    ).run(ids[i], businessId, goalId, meId, i + 1, ids[i + 1] || null, now, now, now);
  }
  db.exec('COMMIT');
  return ids;
}

function seedNudge(db, businessId, planId, goalId, meId, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, send_error, retry_count,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'email', 'what', 'why', 'cta', '2026-08-20', 'normal', 'hi', ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    planId,
    goalId,
    meId,
    overrides.status || 'send_failed',
    overrides.sent_at === undefined ? now : overrides.sent_at,
    overrides.send_error ?? 'PRE_DISPATCH: credential error, message was never sent (bad tag)',
    overrides.retry_count ?? 0,
    now,
    now
  );
  return id;
}

function seedInsightRun(db, businessId, meId, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = overrides.run_at ?? Date.now();
  db.prepare(
    `INSERT INTO agent_insight_run (id, business_id, micro_entrepreneur_id, run_at, status, summary_json, error, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, '{}', ?, ?, 'seed')`
  ).run(id, businessId, meId, now, overrides.status || 'failed', overrides.error || 'llm error', now);
  return id;
}

test('retryFailedNudges requeues a PRE_DISPATCH failure back to planned, and bumps retry_count', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified' });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId);

  const requeued = retryFailedNudges(db, Date.now());
  assert.equal(requeued, 1);

  const row = db.prepare('SELECT status, retry_count, send_error FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(row.status, 'planned');
  assert.equal(row.retry_count, 1);
  assert.equal(row.send_error, null);
});

test('retryFailedNudges also requeues the legacy pre-tag credential error string (backlog from before adapters.js tagged PRE_DISPATCH)', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified' });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId, {
    send_error: 'Unsupported state or unable to authenticate data',
  });

  const requeued = retryFailedNudges(db, Date.now());
  assert.equal(requeued, 1);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
});

test('retryFailedNudges never requeues a nudge whose plan is no longer acknowledged — nudgeSender would never pick it up, so requeuing it just creates an orphan', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified', acknowledgedAt: null });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId);

  const requeued = retryFailedNudges(db, Date.now());
  assert.equal(requeued, 0);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'send_failed');
});

test('retryFailedNudges never requeues a nudge whose plan has since been superseded by a newer version', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  // Two plan versions, v1 already superseded by v2 — same deferred-FK
  // pattern as seedFailedPlanChain, since v1.superseded_by references v2
  // before v2 exists.
  const v1PlanId = crypto.randomUUID();
  const v2PlanId = crypto.randomUUID();
  const now = Date.now();
  db.exec('BEGIN');
  db.exec('PRAGMA defer_foreign_keys = ON');
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_at, acknowledged_by, superseded_by, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', '2026-08-20', 'r', 'email', 0, 1, ?, 'seed', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(v1PlanId, businessId, goalId, meId, now, v2PlanId, now, now, now);
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_at, acknowledged_by, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 2, 'verified', '2026-08-20', 'r', 'email', 0, 1, ?, 'seed', ?, ?, 'seed', ?, 'seed')`
  ).run(v2PlanId, businessId, goalId, meId, now, now, now, now);
  db.exec('COMMIT');
  const nudgeId = seedNudge(db, businessId, v1PlanId, goalId, meId);

  const requeued = retryFailedNudges(db, Date.now());
  assert.equal(requeued, 0);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'send_failed');
});

test('reconcileOrphanedNudges reclassifies a "planned" nudge whose plan is stale as send_failed, truthfully', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified', acknowledgedAt: null });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId, { status: 'planned', send_error: null });

  const reclassified = reconcileOrphanedNudges(db, Date.now());
  assert.equal(reclassified, 1);

  const row = db.prepare('SELECT status, send_error FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(row.status, 'send_failed');
  assert.match(row.send_error, /superseded or unacknowledged/);
});

test('reconcileOrphanedNudges leaves a genuinely sendable "planned" nudge alone', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified' });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId, { status: 'planned', send_error: null });

  const reclassified = reconcileOrphanedNudges(db, Date.now());
  assert.equal(reclassified, 0);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
});

test('retryFailedNudges never touches a failure that was not tagged PRE_DISPATCH (may have already reached the provider)', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified' });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId, { send_error: 'sender reported failure' });

  const requeued = retryFailedNudges(db, Date.now());
  assert.equal(requeued, 0);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'send_failed');
});

test('retryFailedNudges stops once a nudge has hit MAX_RETRIES', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified' });
  const nudgeId = seedNudge(db, businessId, planId, goalId, meId, { retry_count: MAX_RETRIES });

  const requeued = retryFailedNudges(db, Date.now());
  assert.equal(requeued, 0);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'send_failed');
});

test('listRetryableFailedPlans finds a Goal whose current plan version failed', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  seedAgentPlan(db, businessId, goalId, meId, { status: 'failed', version: 1 });

  const failed = listRetryableFailedPlans(db);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].goal_id, goalId);
});

test('listRetryableFailedPlans excludes a Goal with MAX_RETRIES consecutive failed versions behind its current failed version', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  seedFailedPlanChain(db, businessId, goalId, meId, MAX_RETRIES);

  assert.deepEqual(listRetryableFailedPlans(db), []);
});

// Note: whether the retry actually clears 'failed' depends on real Goal
// data (e.g. a partner with no consented contact channel legitimately fails
// every time, by design — see agent/domain/gate.js) — this only asserts the
// retry pass genuinely re-ran planning and left a fresh, real, versioned
// attempt behind, not that every failure is fixable.
test('retryFailedPlans re-plans the failed Goal via the real engine, producing a new current version', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const [firstId] = seedFailedPlanChain(db, businessId, goalId, meId, 1);

  const retried = await retryFailedPlans(db, '2026-08-20');
  assert.equal(retried, 1);

  const current = db.prepare('SELECT id, version, status FROM agent_plan WHERE goal_id = ? AND superseded_by IS NULL').get(goalId);
  assert.ok(current, 'a new current plan version exists');
  assert.notEqual(current.id, firstId, 'the retry produced a fresh version, not the same failed row');
  assert.equal(current.version, 2);
});

function seedSentNudgeHistory(db, { businessId, goalId, meId }) {
  const planId = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'running', '2026-08-18', 'test', 'email', 0, 1, ?, ?, 'seed', ?, 'seed')`
  ).run(planId, businessId, goalId, meId, now, now, now);
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'email', 'w', 'w', 'c', '2026-08-18', 'normal', 'en', 'sent', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, planId, goalId, meId, now, now);
}

function fakeLlm(evaluation) {
  return { evaluateProduct: async () => ({ raw: 'raw envelope', text: JSON.stringify(evaluation) }) };
}

test('retryFailedInsights re-runs only the CSPs whose latest insight run failed, past the cooldown', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  seedSentNudgeHistory(db, { businessId, goalId, meId });
  const now = Date.now();
  seedInsightRun(db, businessId, meId, { status: 'failed', run_at: now - 60 * 60 * 1000 });

  const llm = fakeLlm({ assessment: 'ok', severity: 'low', recommendation: null });
  const retried = await retryFailedInsights(db, now, { llmClient: llm });
  assert.equal(retried, 1);

  const runs = db.prepare('SELECT * FROM agent_insight_run WHERE micro_entrepreneur_id = ? ORDER BY run_at DESC').all(meId);
  assert.equal(runs.length, 2, 'a fresh run was recorded');
  assert.equal(runs[0].status, 'no_recommendation');
});

test('retryFailedInsights leaves a CSP with no failed run untouched', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  seedInsightRun(db, businessId, meId, { status: 'no_recommendation' });

  const retried = await retryFailedInsights(db, Date.now(), {});
  assert.equal(retried, 0);
});

test('retryFailedInsights respects the cooldown — a failure that just happened is not retried yet', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const now = Date.now();
  seedInsightRun(db, businessId, meId, { status: 'failed', run_at: now - 60 * 1000 });

  const retried = await retryFailedInsights(db, now, {});
  assert.equal(retried, 0);
});

test('a nudge parked as orphaned is requeued once its plan is current and acknowledged again (today), but not when its day is long past', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedAgentPlan(db, businessId, goalId, meId, { status: 'verified' });
  const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  const fresh = seedNudge(db, businessId, planId, goalId, meId, { status: 'send_failed', sent_at: null, send_error: 'plan superseded or unacknowledged before it could be sent' });
  const old = seedNudge(db, businessId, planId, goalId, meId, { status: 'send_failed', sent_at: null, send_error: 'plan superseded or unacknowledged before it could be sent' });
  db.prepare('UPDATE nudge SET scheduled_for = ? WHERE id = ?').run(today, fresh);
  db.prepare("UPDATE nudge SET scheduled_for = '2020-01-01' WHERE id = ?").run(old);
  retryFailedNudges(db, Date.now());
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(fresh).status, 'planned');
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(old).status, 'send_failed');
});
