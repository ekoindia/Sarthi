'use strict';

// Real SQL against a real (in-memory) migrated DB — same style as
// agentPipeline.test.js. Covers a real bug found live 2026-08-27: the
// Dashboard's "Partners nudged today" and channel-mix/fatigue counts used
// `nudge.status != 'withheld'`, which wrongly counted a nudge that FAILED to
// send (status='send_failed') as if it had reached the partner — on
// production this showed "475 partners nudged today" when the true number
// of partners actually reached that day was 0 (every one of the 475 had
// status='send_failed').

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function today() {
  return new Date().toISOString().slice(0, 10);
}

function seedPlan(db, { businessId, goalId, meId }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'running', ?, 'test', 'email', 0, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, today(), now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', status }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, send_error, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'x', 'y', 'z', ?, 'normal', 'en', ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    planId,
    goalId,
    meId,
    channel,
    today(),
    status,
    status === 'sent' ? now : null,
    status === 'send_failed' ? 'provider rejected' : null,
    now,
    now
  );
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, pa);
  const planId = seedPlan(db, { businessId, goalId, meId });
  return { businessId, meId, planId, goalId };
}

test('a nudge that FAILED to send is not counted as a partner "nudged today" — the real bug found live', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, status: 'send_failed' });

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 0, 'a failed send never reached this partner');
});

test('a nudge stuck in "planned" (not yet attempted) is not counted as nudged today', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, status: 'planned' });

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 0);
});

test('a nudge that actually sent IS counted as nudged today', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent' });

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 1);
});

test('a nudge exported for a human to send by SMS/Call IS counted as nudged today (a real channel, not a failure)', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'sms', status: 'included_in_export' });

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 1);
});

test('channel_mix only counts genuinely-reached nudges, not failed ones', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'send_failed' });

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.channel_mix.email, 0);
});

test('the nudge-fatigue guardrail count only counts genuinely-reached nudges, not failed ones', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, status: 'send_failed' });

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  // With zero real sends, this partner is nowhere near any frequency cap.
  assert.equal(summary.fatigue_pct, 0);
});

// Standalone-agent real sends (2026-08-27): SARA/Eric/E.Y.E.S's own audit
// tables (csp_focus_digest_action / csp_rural_commission_action /
// csp_inactivity_action), from a standalone run outside the nudge/
// agent_plan pipeline — a genuinely reached CSP, just recorded elsewhere.
// The exact real incident this fixes: SARA's 2026-08-27 standalone run
// reached 353 real CSPs but "Partners Nudged Today" read 0.

test('a real SARA (csp_focus_digest_action) send today counts toward Partners Nudged Today and channel_mix.whatsapp', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, 'pmsby', 'messaged', NULL, 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, today(), Date.now());

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 1);
  assert.equal(summary.channel_mix.whatsapp, 1);
});

test('a real Eric (csp_rural_commission_action) send today counts toward Partners Nudged Today and channel_mix.email', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare(
    `INSERT INTO csp_rural_commission_action (
      id, business_id, micro_entrepreneur_id, month_key, phase, login_days, login_target,
      txn_count, txn_target, eligible, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08', 'month_start', 10, 21, 40, 100, 0, 'messaged', NULL, ?, 'system:eric-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 1);
  assert.equal(summary.channel_mix.email, 1);
});

test('a real E.Y.E.S (csp_inactivity_action) send today counts toward Partners Nudged Today', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare(
    `INSERT INTO csp_inactivity_action (
      id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, detail, escalated, created_at, created_by
    ) VALUES (?, ?, ?, 3, 3, 'messaged', NULL, 0, ?, 'system:eyes-agent')`
  ).run(crypto.randomUUID(), businessId, meId, Date.now());

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 1);
});

test('a skipped/failed standalone-agent action does NOT count as a real reach', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, 'pmsby', 'send_failed', 'provider rejected', 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, today(), Date.now());

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 0);
});

test('the SAME CSP reached via both a real Nudge AND a real standalone-agent send today is only counted once', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId } = setup(db);
  seedNudge(db, { businessId, planId, goalId, meId, status: 'sent' });
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, 'pmsby', 'messaged', NULL, 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), businessId, meId, today(), Date.now());

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 1, 'the SAME real partner reached twice is still one real partner reached');
});

test('a standalone-agent send from a DIFFERENT business never counts toward this business\'s KPIs', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const otherBusinessId = seedBusiness(db);
  const otherMeId = seedMicroEntrepreneur(db, otherBusinessId);
  db.prepare(
    `INSERT INTO csp_focus_digest_action (
      id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail,
      variant_key, progress_value_at_send, created_at, created_by
    ) VALUES (?, ?, ?, ?, 'pmsby', 'messaged', NULL, 'v1', 5, ?, 'system:sara-agent')`
  ).run(crypto.randomUUID(), otherBusinessId, otherMeId, today(), Date.now());

  const summary = dashboard.getSummary(db, { role: 'operator' }, { business_id: businessId });
  assert.equal(summary.entrepreneurs_nudged_count, 0);
});
