'use strict';

// Real SQL against a real (in-memory) migrated DB — same style as
// dashboard/__tests__/agentPipeline.test.js. Covers the real 2026-09-10 fix:
// a plan withheld for 'missing_contact' (no consented, business-allowed,
// contactable channel on file for this partner AT ALL) can never send no
// matter how many times the agent re-plans it, so it's excluded from the
// Review Queue entirely — per explicit user request, "the persons whose
// number is not there remove it from plan".

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const { buildPlanWhere, findPlanRow, planDetailBody } = require('../plansRouter');

const OPERATOR = { role: 'operator', userId: 'op-1' };

function seedPlan(db, { businessId, goalId, meId, status, withheldReason = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, withheld_reason, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, ?, ?, '2026-09-10', 'test', 'sms', 0, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, status, withheldReason, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, status = 'planned', sentAt = null, sendError = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, send_error, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'whatsapp', 'test message', 'test why', 'test cta', '2026-09-15', 'normal', 'hi', ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, status, sentAt, sendError, now, now);
  return id;
}

function listPlanIds(db, actor, query) {
  const { where, params } = buildPlanWhere(db, actor, query);
  return db.prepare(`SELECT ap.id AS id FROM agent_plan ap JOIN goal g ON g.id = ap.goal_id JOIN micro_entrepreneur me ON me.id = ap.micro_entrepreneur_id ${where}`)
    .all(...params)
    .map((r) => r.id);
}

test('a plan withheld for missing_contact never shows up in the Review Queue list, even unfiltered', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  // Two separate Goals — a real (non-superseded) plan is unique PER Goal
  // (ux_agent_plan_current_per_goal), so two plans on the same partner need
  // two Goals; two active Goals for the same ME need two different Products
  // too (ux_goal_active_triple), same as a real partner working two targets.
  const paId1 = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  const paId2 = seedProductActivity(db, businessId, { external_ref: 'PA-2' });
  const goalId1 = seedGoal(db, businessId, meId, paId1, { external_ref: 'G-1' });
  const goalId2 = seedGoal(db, businessId, meId, paId2, { external_ref: 'G-2' });

  const noContactPlanId = seedPlan(db, { businessId, goalId: goalId1, meId, status: 'failed', withheldReason: 'missing_contact' });
  const otherFailedPlanId = seedPlan(db, { businessId, goalId: goalId2, meId, status: 'failed', withheldReason: 'quiet_hours' });

  const ids = listPlanIds(db, OPERATOR, { business_ids: 'all' });
  assert.ok(!ids.includes(noContactPlanId), 'the missing_contact plan is excluded');
  assert.ok(ids.includes(otherFailedPlanId), 'a failed plan withheld for a DIFFERENT, real reason still shows');
});

test('a missing_contact plan is excluded even when explicitly filtering to status=failed', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);

  const noContactPlanId = seedPlan(db, { businessId, goalId, meId, status: 'failed', withheldReason: 'missing_contact' });

  const ids = listPlanIds(db, OPERATOR, { business_ids: 'all', status: 'failed' });
  assert.ok(!ids.includes(noContactPlanId));
});

test('a verified/running plan is never excluded by this rule, even if withheld_reason happens to be set', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);

  // Real shape: withheld_reason is only meaningful for parked/failed plans
  // (rowToSummary nulls it out otherwise) — this just proves the new clause
  // is specifically `status = 'failed' AND withheld_reason = 'missing_contact'`,
  // not a bare `withheld_reason = 'missing_contact'` that could accidentally
  // catch an unrelated row.
  const runningPlanId = seedPlan(db, { businessId, goalId, meId, status: 'running', withheldReason: 'missing_contact' });

  const ids = listPlanIds(db, OPERATOR, { business_ids: 'all' });
  assert.ok(ids.includes(runningPlanId));
});

// Real 2026-09-15 fix: "whenever i see plan section everything is seen as
// parked" — live data showed fatigue_cap + goal_already_achieved parked
// plans alone were 71% of everything (2,295 of 3,223), drowning out the
// Failed/Running plans a reviewer actually needs to see. Unlike
// missing_contact (permanently excluded above), these are routine/expected
// states — hidden only from the DEFAULT view, still fully visible the
// moment someone explicitly asks for Parked.
test('routine parked plans (fatigue_cap, goal_already_achieved) are hidden from the default (unfiltered) view', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId1 = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  const paId2 = seedProductActivity(db, businessId, { external_ref: 'PA-2' });
  const paId3 = seedProductActivity(db, businessId, { external_ref: 'PA-3' });
  const goalId1 = seedGoal(db, businessId, meId, paId1, { external_ref: 'G-1' });
  const goalId2 = seedGoal(db, businessId, meId, paId2, { external_ref: 'G-2' });
  const goalId3 = seedGoal(db, businessId, meId, paId3, { external_ref: 'G-3' });

  const fatiguePlanId = seedPlan(db, { businessId, goalId: goalId1, meId, status: 'parked', withheldReason: 'fatigue_cap' });
  const achievedPlanId = seedPlan(db, { businessId, goalId: goalId2, meId, status: 'parked', withheldReason: 'goal_already_achieved' });
  const otherParkedPlanId = seedPlan(db, { businessId, goalId: goalId3, meId, status: 'parked', withheldReason: 'quiet_hours' });

  const ids = listPlanIds(db, OPERATOR, { business_ids: 'all' });
  assert.ok(!ids.includes(fatiguePlanId), 'fatigue_cap parked plan is hidden by default');
  assert.ok(!ids.includes(achievedPlanId), 'goal_already_achieved parked plan is hidden by default');
  assert.ok(ids.includes(otherParkedPlanId), 'a parked plan for a different reason still shows by default');
});

test('routine parked plans reappear the moment status=parked is explicitly requested', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);

  const fatiguePlanId = seedPlan(db, { businessId, goalId, meId, status: 'parked', withheldReason: 'fatigue_cap' });

  const ids = listPlanIds(db, OPERATOR, { business_ids: 'all', status: 'parked' });
  assert.ok(ids.includes(fatiguePlanId));
});

// Real 2026-09-15 fix, second half: "no one can find messages changing...
// this message will be sent and this was the previous message" — the Plan
// Detail timeline needs a real "was this actually sent" timestamp per
// nudge, not just `scheduled_for` (a bare date that can't tell an
// already-sent message from one still pending). `sent_at` was already a
// real column (db/migrations/0019) but rowToNudge silently dropped it.
test('a plan detail exposes each nudge\'s real sent_at, not just scheduled_for', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const planId = seedPlan(db, { businessId, goalId, meId, status: 'verified' });
  const sentAtMs = 1_757_000_000_000;
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent', sentAt: sentAtMs });
  seedNudge(db, { businessId, planId, goalId, meId, status: 'planned' });

  const row = findPlanRow(db, OPERATOR, planId);
  const detail = planDetailBody(db, row);

  const sentNudge = detail.nudges.find((n) => n.status === 'sent');
  const plannedNudge = detail.nudges.find((n) => n.status === 'planned');
  assert.equal(sentNudge.sent_at, new Date(sentAtMs).toISOString());
  assert.equal(plannedNudge.sent_at, null, 'a not-yet-sent nudge has no sent_at');
});
