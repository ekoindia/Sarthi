'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedPlan(db, { businessId, goalId, meId, version = 1, status = 'running', rationale = 'test rationale', acknowledgedBy = null, acknowledgedAt = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_by, acknowledged_at,
      acknowledged_version, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, '2026-08-17', ?, 'email', 0, 0, ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id, businessId, goalId, meId, version, status, rationale,
    acknowledgedBy, acknowledgedAt, acknowledgedAt ? version : null, now, now, now
  );
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', status = 'sent', sendError = null, withheldReason = null, updatedAt = null }) {
  const id = crypto.randomUUID();
  const now = updatedAt ?? Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, withheld_reason, sent_at, send_error, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'w', 'y', 'z', '2026-08-17', 'normal', 'en', ?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, status, withheldReason, status === 'sent' ? now : null, sendError, now, now);
  return id;
}

function seedFocusPlan(db, { businessId, meId, focusGoalId, version = 1, focusReason = 'furthest_behind', rationale = 'focus rationale' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO csp_focus_plan (
      id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id, focus_reason,
      rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 'running', '2026-08-17', ?, ?, ?, '[]', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, meId, version, focusGoalId, focusReason, rationale, now, now, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh' });
  const paId = seedProductActivity(db, businessId, { name: 'PMJDY' });
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, actor, meId, goalId };
}

test('returns null (not throw) for a CSP outside this actor\'s business scope', () => {
  const db = openDb(':memory:');
  const { meId } = setup(db);
  const otherBusiness = seedBusiness(db);
  const result = dashboard.getCspJourney(db, { role: 'business_admin', userId: 'x', businessId: otherBusiness }, { micro_entrepreneur_id: meId });
  assert.equal(result, null);
});

test('builds a chronological narrative: planned -> acknowledged -> sent, each quoting the real stored rationale', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  // acknowledgedAt is set explicitly well after "now" — real acknowledgments
  // always land minutes/hours after a plan's own last_planned_at, but two
  // Date.now() calls a few statements apart in a fast test could otherwise
  // land in either order and make this assertion flaky.
  const planId = seedPlan(db, {
    businessId,
    goalId,
    meId,
    rationale: 'At risk of missing target — recommend a warm email nudge.',
    acknowledgedBy: 'system:auto-ack-agent',
    acknowledgedAt: Date.now() + 60_000,
  });
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent', updatedAt: Date.now() + 120_000 });

  const result = dashboard.getCspJourney(db, actor, { micro_entrepreneur_id: meId });

  assert.equal(result.micro_entrepreneur.name, 'Ramesh');
  const actors = result.steps.map((s) => s.actor);
  assert.deepEqual(actors, ['Per-Goal Planner', 'Auto-Ack Agent', 'Nudge Sender']);
  assert.match(result.steps[0].detail, /At risk of missing target/);
  assert.match(result.steps[1].detail, /Auto-acknowledged/);
  assert.equal(result.steps[2].meta.ok, true);
});

test('a withheld sibling nudge shows up as the CSP Focus Agent\'s own step, not the Nudge Sender\'s', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, acknowledgedBy: 'op-1', acknowledgedAt: Date.now() });
  seedNudge(db, { businessId, planId, goalId, meId, status: 'withheld', withheldReason: 'not_focus_this_period' });

  const result = dashboard.getCspJourney(db, actor, { micro_entrepreneur_id: meId });
  const withheldStep = result.steps.find((s) => s.title.startsWith('Withheld'));
  assert.equal(withheldStep.actor, 'CSP Focus Agent');
  assert.match(withheldStep.detail, /Not this period/);
});

test('includes the CSP Focus Agent\'s own focus-pick rationale as a step', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  seedFocusPlan(db, { businessId, meId, focusGoalId: goalId, focusReason: 'slab_unlock', rationale: 'APY is 1 short of Slab-2 — unlocks a ₹500 bonus.' });

  const result = dashboard.getCspJourney(db, actor, { micro_entrepreneur_id: meId });
  const focusStep = result.steps.find((s) => s.title.includes('Chose this month'));
  assert.ok(focusStep);
  assert.match(focusStep.detail, /₹500 bonus/);
});

test('surfaces a failed Insights run as its own step, quoting the real error', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  db.prepare(
    `INSERT INTO agent_insight_run (id, business_id, micro_entrepreneur_id, run_at, status, summary_json, error, created_at, created_by)
     VALUES (?, ?, ?, ?, 'failed', '{}', ?, ?, 'system:insights-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now(), 'Failed to authenticate: OAuth session expired', Date.now());

  const result = dashboard.getCspJourney(db, actor, { micro_entrepreneur_id: meId });
  const insightStep = result.steps.find((s) => s.actor === 'Insights Agent');
  assert.match(insightStep.detail, /OAuth session expired/);
});

test('hierarchy lays out data/decide/gate/deliver/oversee layers and reports empty layers as "none"', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, acknowledgedBy: 'system:auto-ack-agent', acknowledgedAt: Date.now() });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'included_in_export' });

  const { hierarchy } = dashboard.getCspJourney(db, actor, { micro_entrepreneur_id: meId });
  assert.deepEqual(hierarchy.layers.map((l) => l.key), ['data', 'decide', 'gate', 'deliver', 'oversee']);
  const by = (layer, name) => hierarchy.layers.find((l) => l.key === layer).items.find((i) => i.name.startsWith(name));

  assert.equal(by('data', 'Calling Sheet snapshot').state, 'none');
  assert.equal(by('decide', 'Per-Goal Planner').state, 'ok');
  assert.equal(by('decide', 'CSP Focus Agent').state, 'none');
  assert.match(by('gate', 'Auto-Ack').detail, /1 of 1 current plans acknowledged \(1 by auto-ack/);
  assert.match(by('deliver', 'Latest nudge').detail, /Handed to the external platform/);
  assert.equal(by('deliver', 'External send run').state, 'none');
  assert.equal(by('oversee', 'Ops Watchdog').state, 'ok');
});
