'use strict';

// Real SQL against a real (in-memory) migrated DB. Covers the voice-call
// context handoff (db/migrations/0045, per explicit user request 2026-09-23):
// a token scoped to exactly one real Nudge, never broader access.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const { issueVoiceCallToken, getVoiceCallContext, TOKEN_TTL_MS } = require('../voiceCallContext');

function seedPlan(db, { businessId, goalId, meId }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', '2026-09-23', 'test', 'whatsapp', 0, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, why, cta }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'whatsapp', 'test message', ?, ?, '2026-09-23', 'normal', 'hi', 'sent', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, why, cta, now, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh Kumar', external_ref: '1A850001' });
  const paId = seedProductActivity(db, businessId, { name: 'APY', kind: 'product' });
  const goalId = seedGoal(db, businessId, meId, paId);
  // seedGoal hardcodes target_value=100/unit='inr' in its INSERT; overwrite to real test values.
  db.prepare('UPDATE goal SET target_value = 10, progress_value = 4, progress_pct = 40, pace_status = ? WHERE id = ?').run('at_risk', goalId);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, why: 'Behind on APY this period.', cta: 'Enroll 6 more customers before the deadline.' });
  return { businessId, meId, goalId, planId, nudgeId };
}

test('issueVoiceCallToken then getVoiceCallContext returns the real Data Block for exactly that partner', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);

  const { token, expires_at } = issueVoiceCallToken(db, { businessId, nudgeId, actorId: 'op-1' });
  assert.ok(token);
  assert.ok(new Date(expires_at).getTime() > Date.now());

  const context = getVoiceCallContext(db, token);
  assert.equal(context.name, 'Ramesh Kumar');
  assert.equal(context.partner_code, '1A850001');
  assert.equal(context.product, 'APY');
  assert.equal(context.progress, '₹4/₹10');
  assert.equal(context.percent, 40);
  assert.equal(context.pace_status, 'at_risk');
  assert.equal(context.gap, '₹6');
  assert.equal(context.reason, 'Behind on APY this period.');
  assert.equal(context.suggested_action, 'Enroll 6 more customers before the deadline.');
});

test('a token for a nudge in a DIFFERENT business is refused, not silently scoped down', () => {
  const db = openDb(':memory:');
  const { nudgeId } = setup(db);
  const otherBusinessId = seedBusiness(db);

  assert.throws(() => issueVoiceCallToken(db, { businessId: otherBusinessId, nudgeId, actorId: 'op-1' }), /outside your business scope/);
});

test('an unknown nudge id is refused with 404, never issues a token for nothing', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  assert.throws(() => issueVoiceCallToken(db, { businessId, nudgeId: 'does-not-exist', actorId: 'op-1' }), /No such nudge/);
});

test('getVoiceCallContext returns null for an unknown token — never a fallback/default partner', () => {
  const db = openDb(':memory:');
  setup(db);
  assert.equal(getVoiceCallContext(db, 'not-a-real-token'), null);
  assert.equal(getVoiceCallContext(db, null), null);
  assert.equal(getVoiceCallContext(db, ''), null);
});

test('an expired token resolves to null, even though the row still exists', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);
  const { token } = issueVoiceCallToken(db, { businessId, nudgeId, actorId: 'op-1' });

  // Simulate real time passing past the TTL.
  db.prepare('UPDATE voice_call_token SET expires_at = ? WHERE token = ?').run(Date.now() - 1000, token);

  assert.equal(getVoiceCallContext(db, token), null);
});

test('a token only ever resolves the ONE nudge it was issued for — a second real nudge for the same partner is not reachable through it', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, nudgeId } = setup(db);
  const paId2 = seedProductActivity(db, businessId, { name: 'PMJDY', kind: 'product', external_ref: 'PA-2' });
  const goalId2 = seedGoal(db, businessId, meId, paId2);
  db.prepare('UPDATE goal SET target_value = 5 WHERE id = ?').run(goalId2);
  seedNudge(db, { businessId, planId, goalId: goalId2, meId, why: 'Different goal.', cta: 'Different action.' });

  const { token } = issueVoiceCallToken(db, { businessId, nudgeId, actorId: 'op-1' });
  // Sanity: this token's context is about the FIRST nudge/product (APY), never PMJDY.
  const context = getVoiceCallContext(db, token);
  assert.equal(context.product, 'APY');
  assert.notEqual(context.product, 'PMJDY');
});
