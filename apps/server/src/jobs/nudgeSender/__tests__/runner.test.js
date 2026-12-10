'use strict';

// Exercises the real send-bridge against an in-memory DB. No channel setting
// is seeded for these test Businesses, so resolveMessageSender's real-vs-mock
// branch falls back to the safe local outboxSender (a DB row, no network) —
// same pattern jobs/playbooks/__tests__/runner.test.js relies on.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { runNudgeSender } = require('../runner');

function seedPlan(db, { businessId, goalId, meId, status = 'running', acknowledgedAt = Date.now(), channel = 'email' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_by, acknowledged_at,
      acknowledged_version, superseded_by, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, ?, '2026-08-17', 'test rationale', ?, 0, 0, ?, ?, ?, NULL, ?, ?, 'seed', ?, 'seed')`
  ).run(
    id,
    businessId,
    goalId,
    meId,
    status,
    channel,
    acknowledgedAt ? 'operator-1' : null,
    acknowledgedAt,
    acknowledgedAt ? 1 : null,
    now,
    now,
    now
  );
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', status = 'planned' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'You are close to your target.', 'Progress is behind pace.', 'Keep going', '2026-08-17', 'normal', 'en', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, status, now, now);
  return id;
}

function setup(db, overrides = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, overrides.me);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, meId, goalId };
}

// Per explicit user request (same externalization pattern as WhatsApp,
// 2026-09-23): email sending ALSO moved entirely to an external Gmail-
// sending platform, fed by agent/emailExport.js — this internal sender must
// never touch an email Nudge again either. The content-shape/audit-trail
// tests that used to live here (Eric/E.Y.E.S) now belong to
// emailExport.test.js instead, mirroring exactly how SARA's own test moved
// to whatsappExport.test.js.
test('an email nudge is ALSO left completely untouched by the internal sender now (still planned, never attempted)', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, channel: 'email' });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email' });

  const result = await runNudgeSender(db, businessId);

  assert.equal(result.attempted, 0);
  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
  const row = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(row.status, 'planned');
});

test('does not send a nudge whose plan has not been acknowledged yet', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, acknowledgedAt: null });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email' });

  const result = await runNudgeSender(db, businessId);

  assert.equal(result.attempted, 0);
  const row = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(row.status, 'planned');
});

// Per explicit user request 2026-09-23: WhatsApp sending moved entirely to
// the user's own external platform, fed by agent/whatsappExport.js — this
// internal sender must never touch a WhatsApp Nudge again (it used to race
// the export for the same 'planned' rows, see runner.js's header). The
// Meta-template-specific tests that used to live here now belong to
// whatsappExport.js instead.
test('a WhatsApp nudge is left completely untouched by the internal sender (still planned, never attempted)', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId, channel: 'whatsapp' });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp' });

  const result = await runNudgeSender(db, businessId);

  assert.equal(result.attempted, 0);
  assert.equal(result.sent, 0);
  assert.equal(result.failed, 0);
  const row = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(row.status, 'planned');
});

// SARA integration (2026-08-27, moved to agent/whatsappExport.js's own
// tests 2026-09-23 now that WhatsApp sending itself moved out of this
// internal sender — see whatsappExport.test.js for the current coverage of
// SARA's real digest content + audit trail).
//
// Eric/E.Y.E.S integration tests (2026-08-27/2026-09-07) likewise moved to
// agent/emailExport.test.js now that email sending ALSO moved to an external
// platform — see that file for the current coverage of Eric's/E.Y.E.S's real
// content + audit trail (csp_rural_commission_action/csp_inactivity_action).
