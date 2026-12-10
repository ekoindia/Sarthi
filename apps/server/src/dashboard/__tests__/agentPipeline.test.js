'use strict';

// Real SQL against a real (in-memory) migrated DB — same style as
// agentActivity.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedPlan(db, { businessId, goalId, meId, status = 'running', acknowledgedBy = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_by, acknowledged_at,
      last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, ?, '2026-08-17', 'test', 'email', 0, 0, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, status, acknowledgedBy, acknowledgedBy ? now : null, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', status = 'sent', sendError = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, send_error, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'x', 'y', 'z', '2026-08-17', 'normal', 'en', ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, status, status === 'sent' ? now : null, sendError, now, now);
  return id;
}

function seedFocusPlan(db, { businessId, meId, focusGoalId, focusReason = 'furthest_behind' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO csp_focus_plan (
      id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id, focus_reason,
      rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, 1, 'running', '2026-08-17', ?, ?, 'test', '[]', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, meId, focusGoalId, focusReason, now, now, now);
  return id;
}

function seedInsightRun(db, { businessId, meId, status = 'applied', error = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_insight_run (
      id, business_id, micro_entrepreneur_id, run_at, status, summary_json, error, created_at, created_by
    ) VALUES (?, ?, ?, ?, ?, '{}', ?, ?, 'system:insights-agent')`
  ).run(id, businessId, meId, now, status, error, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, actor, meId, goalId };
}

test('overview reports live counts per pipeline stage, not historical snapshots', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);

  seedPlan(db, { businessId, goalId, meId, status: 'running', acknowledgedBy: 'system:auto-ack-agent' });
  seedFocusPlan(db, { businessId, meId, focusGoalId: goalId });
  seedInsightRun(db, { businessId, meId, status: 'failed', error: 'Failed to authenticate: OAuth session expired' });

  const result = dashboard.getAgentPipelineOverview(db, actor, {});

  assert.equal(result.goals_active, 1);
  assert.equal(result.plans_by_status.running, 1);
  assert.equal(result.plans_acknowledged, 1);
  assert.equal(result.plans_auto_acknowledged, 1);
  assert.equal(result.focus_plans_current, 1);
  assert.equal(result.insight_runs_by_status.failed, 1);
  assert.ok(result.insights_last_run_at);
  // All 3 seeded rows just got inserted, so they fall inside the "changing now" window.
  assert.equal(result.agents_changing_now, 3);
});

test('agents_changing_now only counts recent activity, not the full historical total', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);

  const planId = seedPlan(db, { businessId, goalId, meId, status: 'running' });
  const oldTs = Date.now() - 10 * 60 * 1000;
  db.prepare('UPDATE agent_plan SET updated_at = ? WHERE id = ?').run(oldTs, planId);

  const result = dashboard.getAgentPipelineOverview(db, actor, {});

  assert.equal(result.plans_by_status.running, 1);
  assert.equal(result.agents_changing_now, 0);
});

test('overview surfaces a 100%-failed Insights agent distinctly from a healthy one', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);

  seedInsightRun(db, { businessId, meId, status: 'failed' });
  seedInsightRun(db, { businessId, meId, status: 'failed' });
  seedInsightRun(db, { businessId, meId, status: 'failed' });

  const result = dashboard.getAgentPipelineOverview(db, actor, {});

  assert.equal(result.insight_runs_by_status.failed, 3);
  assert.equal(result.insight_runs_by_status.applied, undefined);
});

test('activity feed merges events from every agent, newest first, tagged with who did it', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);

  const planId = seedPlan(db, { businessId, goalId, meId, status: 'running', acknowledgedBy: 'system:auto-ack-agent' });
  seedFocusPlan(db, { businessId, meId, focusGoalId: goalId, focusReason: 'slab_unlock' });
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent' });
  seedInsightRun(db, { businessId, meId, status: 'failed', error: 'Failed to authenticate: OAuth session expired' });

  const result = dashboard.getAgentPipelineActivity(db, actor, {});

  const agents = result.events.map((e) => e.agent);
  assert.ok(agents.includes('Per-Goal Planner'));
  assert.ok(agents.includes('Auto-Ack Agent'));
  assert.ok(agents.includes('CSP Focus Agent'));
  assert.ok(agents.includes('Nudge Sender'));
  assert.ok(agents.includes('Insights Agent'));

  const insightEvent = result.events.find((e) => e.agent === 'Insights Agent');
  assert.equal(insightEvent.ok, false);
  assert.match(insightEvent.text, /OAuth session expired/);

  const sentEvent = result.events.find((e) => e.agent === 'Nudge Sender');
  assert.equal(sentEvent.ok, true);
  assert.match(sentEvent.text, /Ramesh/);
});

test('a business_admin never sees another Business\'s pipeline activity', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  seedInsightRun(db, { businessId: businessA, meId: meA, status: 'applied' });
  seedInsightRun(db, { businessId: businessB, meId: meB, status: 'applied' });

  const result = dashboard.getAgentPipelineActivity(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, {});

  assert.ok(result.events.every((e) => !e.text.includes('InBusinessB')));
});

test('a Supervisor tick that checked CSPs but wrote nothing counts as agents_checked_now, not agents_changing_now', () => {
  const db = openDb(':memory:');
  const { businessId, actor } = setup(db);
  const heartbeat = require('../../jobs/supervisor/heartbeat');

  heartbeat.recordTick({ checked: 5, staleCount: 0, rotationCount: 5, reconciled: 0 });

  const result = dashboard.getAgentPipelineOverview(db, actor, {});

  assert.equal(result.agents_checked_now, 5);
  assert.equal(result.agents_changing_now, 0, 'a check that changed nothing is not "changing"');
  assert.ok(result.supervisor_last_tick);
  assert.equal(result.supervisor_last_tick.checked, 5);
  assert.equal(result.supervisor_last_tick.reconciled, 0);
});

test('agent map returns one goal-planner cell per current plan, state mapped from the real status', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);

  seedPlan(db, { businessId, goalId, meId, status: 'failed' });

  const result = dashboard.getAgentMap(db, actor, {});

  const cell = result.cells.find((c) => c.agent_type === 'goal-planner');
  assert.ok(cell);
  assert.equal(cell.state, 'failed');
  assert.equal(cell.subject_label, 'Ramesh');
  assert.ok(cell.product_name);
});

test('agent map derives waiting/paused/blocked from the real withheld_reason on the plan\'s own nudge', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, status: 'parked' });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, status: 'withheld' });

  db.prepare("UPDATE nudge SET withheld_reason = 'fatigue_cap' WHERE id = ?").run(nudgeId);
  let result = dashboard.getAgentMap(db, actor, {});
  assert.equal(result.cells.find((c) => c.agent_type === 'goal-planner').state, 'waiting');

  db.prepare("UPDATE nudge SET withheld_reason = 'operator_suppressed' WHERE id = ?").run(nudgeId);
  result = dashboard.getAgentMap(db, actor, {});
  assert.equal(result.cells.find((c) => c.agent_type === 'goal-planner').state, 'paused');

  db.prepare("UPDATE nudge SET withheld_reason = 'missing_contact' WHERE id = ?").run(nudgeId);
  result = dashboard.getAgentMap(db, actor, {});
  assert.equal(result.cells.find((c) => c.agent_type === 'goal-planner').state, 'blocked');
});

test('agent map includes csp-focus-agent, nudge-sender and insights-agent cells, each a real row', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, status: 'running' });
  seedFocusPlan(db, { businessId, meId, focusGoalId: goalId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, status: 'send_failed' });
  // The map's nudge cells only look back 1 day; seedNudge's default
  // scheduled_for is a fixed fixture date, so bring it into that window.
  db.prepare("UPDATE nudge SET scheduled_for = date('now') WHERE id = ?").run(nudgeId);
  seedInsightRun(db, { businessId, meId, status: 'applied' });

  const result = dashboard.getAgentMap(db, actor, {});
  const types = result.cells.map((c) => c.agent_type).sort();
  assert.deepEqual(types, ['csp-focus-agent', 'goal-planner', 'insights-agent', 'nudge-sender']);

  assert.equal(result.cells.find((c) => c.agent_type === 'nudge-sender').state, 'failed');
  assert.equal(result.cells.find((c) => c.agent_type === 'insights-agent').state, 'idle');
  assert.equal(result.cells.find((c) => c.agent_type === 'csp-focus-agent').state, 'running');
});

test('agent map excludes a superseded plan version, keeping only the current one', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);

  // The partial unique index (one non-superseded row per goal) only allows
  // this if the old row is marked superseded BEFORE the new row is
  // inserted — same supersede-then-insert order sqliteDataStore.js's own
  // insertPlan uses, with FK checks deferred to commit since superseded_by
  // must point at a row that doesn't exist yet at UPDATE time.
  const oldPlanId = seedPlan(db, { businessId, goalId, meId, status: 'verified' });
  const newPlanId = crypto.randomUUID();
  db.exec('BEGIN');
  db.exec('PRAGMA defer_foreign_keys = ON');
  db.prepare('UPDATE agent_plan SET superseded_by = ? WHERE id = ?').run(newPlanId, oldPlanId);
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 2, 'running', '2026-08-17', 'test', 'email', 0, 1, ?, ?, 'seed', ?, 'seed')`
  ).run(newPlanId, businessId, goalId, meId, Date.now(), Date.now(), Date.now());
  db.exec('COMMIT');

  const result = dashboard.getAgentMap(db, actor, {});

  assert.equal(result.count, 1);
  assert.equal(result.cells[0].state, 'running');
});

test('a business_admin never sees another Business\'s cells in the agent map', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  const paA = seedProductActivity(db, businessA);
  const paB = seedProductActivity(db, businessB);
  const goalA = seedGoal(db, businessA, meA, paA);
  const goalB = seedGoal(db, businessB, meB, paB);
  seedPlan(db, { businessId: businessA, goalId: goalA, meId: meA, status: 'running' });
  seedPlan(db, { businessId: businessB, goalId: goalB, meId: meB, status: 'running' });

  const result = dashboard.getAgentMap(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, {});

  assert.equal(result.count, 1);
  assert.equal(result.cells[0].subject_label, 'InBusinessA');
});

test('a stale Supervisor tick (outside the working-now window) does not inflate the count', () => {
  const db = openDb(':memory:');
  const { actor } = setup(db);
  const heartbeat = require('../../jobs/supervisor/heartbeat');

  heartbeat.recordTick({ checked: 5, staleCount: 0, rotationCount: 5, reconciled: 0 });
  const realNow = Date.now;
  Date.now = () => realNow() + 10 * 60 * 1000; // 10 minutes later — well outside the 2-min window
  try {
    const result = dashboard.getAgentPipelineOverview(db, actor, {});
    assert.equal(result.agents_checked_now, 0);
  } finally {
    Date.now = realNow;
  }
});

// Real standalone-agent sends (2026-08-27): "Nudges Sent" on the Plans
// review queue reads nudges_by_status.sent — before this fix it counted
// ONLY the nudge table, so SARA's/Eric's/E.Y.E.S's real standalone-run
// sends (outside nudge/agent_plan entirely) never showed up. The exact
// real incident: this KPI read "3" the same day SARA's own standalone run
// alone had reached 353 real CSPs.

test('nudges_by_status.sent includes real standalone SARA/Eric/E.Y.E.S sends, all-time, not just the nudge table', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);

  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08-27', 'pmsby', 'messaged', NULL, 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());
  db.prepare(
    `INSERT INTO csp_rural_commission_action (
      id, business_id, micro_entrepreneur_id, month_key, phase, login_days, login_target,
      txn_count, txn_target, eligible, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08', 'month_start', 10, 21, 40, 100, 0, 'messaged', NULL, ?, 'system:eric-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());
  db.prepare(
    `INSERT INTO csp_inactivity_action (
      id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, detail, escalated, created_at, created_by
    ) VALUES (?, ?, ?, 3, 3, 'messaged', NULL, 0, ?, 'system:eyes-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());

  const result = dashboard.getAgentPipelineOverview(db, actor, {});
  assert.equal(result.nudges_by_status.sent, 3);
});

test('a skipped/failed standalone-agent action does not inflate nudges_by_status.sent', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);

  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08-27', 'pmsby', 'send_failed', 'provider rejected', 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());

  const result = dashboard.getAgentPipelineOverview(db, actor, {});
  assert.equal(result.nudges_by_status.sent, 0);
});

test('a real Nudge sent AND a real standalone-agent send both add up — this is an all-time total count, not a dedup of unique CSPs', () => {
  const db = openDb(':memory:');
  const { businessId, actor, goalId, meId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, status: 'running', acknowledgedBy: 'op-1' });
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent' });
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08-27', 'pmsby', 'messaged', NULL, 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());

  const result = dashboard.getAgentPipelineOverview(db, actor, {});
  assert.equal(result.nudges_by_status.sent, 2);
});
