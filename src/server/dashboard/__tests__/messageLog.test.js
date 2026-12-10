'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedPlan(db, { businessId, goalId, meId }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, acknowledged_by, acknowledged_at,
      last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'running', '2026-08-17', 'test', 'email', 0, 0, 'op-1', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, now, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', status = 'sent', sendError = null, updatedAt }) {
  const id = crypto.randomUUID();
  const now = updatedAt || Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, send_error, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'You are close to your target.', 'Progress is behind pace.', 'Keep going', '2026-08-17', 'normal', 'en', ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, status, status === 'sent' ? now : null, sendError, now, now);
  return id;
}

function seedProgressEvent(db, { businessId, goalId, meId, recordedAt, value = 3 }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, '2026-08-17', ?, ?, 'delta', 'count', '2026-08', 'manual', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, recordedAt, value, recordedAt, recordedAt);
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

test('lists sent/failed messages newest-first, with recipient name and a real content preview', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent', updatedAt: 1000 });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'send_failed', sendError: 'goinfinito rejected', updatedAt: 2000 });

  const result = dashboard.getMessageLog(db, actor, {});

  assert.equal(result.data.length, 2);
  assert.equal(result.data[0].channel, 'whatsapp'); // newest (updated_at 2000) first
  assert.equal(result.data[0].status, 'send_failed');
  assert.equal(result.data[0].error, 'goinfinito rejected');
  assert.equal(result.data[0].recipient.name, 'Ramesh');
  assert.match(result.data[0].preview, /WhatsApp template:/);

  assert.equal(result.data[1].channel, 'email');
  assert.ok(result.data[1].subject && result.data[1].subject.length > 0);
  assert.match(result.data[1].preview, /टारगेट|नमस्ते/); // real Hindi content, not the English seed text
});

test('never includes a planned-but-not-yet-sent nudge — only terminal send states', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  db.prepare(
    `INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
       scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'email', 'w', 'w', 'c', '2026-08-17', 'normal', 'en', 'planned', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, planId, goalId, meId, Date.now(), Date.now());

  const result = dashboard.getMessageLog(db, actor, {});
  assert.equal(result.data.length, 0);
});

test('filters by channel', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent' });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'sent' });

  const result = dashboard.getMessageLog(db, actor, { channel: 'whatsapp' });
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].channel, 'whatsapp');
});

test('filters by status, hiding failed sends when only sent is requested', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'sent' });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'send_failed' });

  const sentOnly = dashboard.getMessageLog(db, actor, { status: 'sent' });
  assert.equal(sentOnly.data.length, 1);
  assert.equal(sentOnly.data[0].status, 'sent');

  const failedOnly = dashboard.getMessageLog(db, actor, { status: 'send_failed' });
  assert.equal(failedOnly.data.length, 1);
  assert.equal(failedOnly.data[0].status, 'send_failed');

  const all = dashboard.getMessageLog(db, actor, {});
  assert.equal(all.data.length, 2);
});

// Real click-through added 2026-09-28: Agent Effectiveness rows link here as
// /messages?source=X — the backend filter that makes that a real, filtered
// view instead of a dead link.
test('filters by source (agent), same key Agent Effectiveness rows carry', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'sent' });
  seedFocusDigestAction(db, { businessId, meId });

  const nudgeOnly = dashboard.getMessageLog(db, actor, { source: 'nudge' });
  assert.equal(nudgeOnly.data.length, 1);
  assert.equal(nudgeOnly.data[0].source, 'nudge');

  const digestOnly = dashboard.getMessageLog(db, actor, { source: 'scheme_digest' });
  assert.equal(digestOnly.data.length, 1);
  assert.equal(digestOnly.data[0].source, 'scheme_digest');

  const all = dashboard.getMessageLog(db, actor, {});
  assert.equal(all.data.length, 2);
});

// Real "who grew how much" detail added 2026-09-28 behind Agent
// Effectiveness's binary acted/not-acted signal.
test('getMessageLogDetail reports the real progress_event(s) recorded for this partner within the outcome window after the message', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const sentAt = 10_000_000;
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent', updatedAt: sentAt });
  seedProgressEvent(db, { businessId, goalId, meId, recordedAt: sentAt + 60_000, value: 5 });

  const detail = dashboard.getMessageLogDetail(db, actor, nudgeId);
  assert.equal(detail.progress_since_sent.length, 1);
  assert.equal(detail.progress_since_sent[0].value, 5);
  assert.equal(detail.progress_since_sent[0].value_kind, 'delta');
  assert.equal(detail.progress_since_sent[0].unit, 'count');
});

test('getMessageLogDetail reports an empty progress_since_sent (not undefined/missing) when nothing real was recorded', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent' });

  const detail = dashboard.getMessageLogDetail(db, actor, nudgeId);
  assert.deepEqual(detail.progress_since_sent, []);
});

test('a business_admin never sees another Business\'s sent messages', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  const paA = seedProductActivity(db, businessA);
  const paB = seedProductActivity(db, businessB);
  const goalA = seedGoal(db, businessA, meA, paA);
  const goalB = seedGoal(db, businessB, meB, paB);
  const planA = seedPlan(db, { businessId: businessA, goalId: goalA, meId: meA });
  const planB = seedPlan(db, { businessId: businessB, goalId: goalB, meId: meB });
  seedNudge(db, { businessId: businessA, planId: planA, goalId: goalA, meId: meA, status: 'sent' });
  seedNudge(db, { businessId: businessB, planId: planB, goalId: goalB, meId: meB, status: 'sent' });

  const result = dashboard.getMessageLog(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, {});
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].recipient.name, 'InBusinessA');
});

test('getMessageLogDetail returns the full reconstructed email content (subject + html + text)', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent' });

  const detail = dashboard.getMessageLogDetail(db, actor, nudgeId);

  assert.equal(detail.channel, 'email');
  assert.equal(detail.recipient.name, 'Ramesh');
  assert.ok(detail.content.subject.length > 0);
  assert.match(detail.content.html, /^<!doctype html>/i);
  assert.ok(detail.content.text.length > 0);
});

test('getMessageLogDetail returns the real WhatsApp templateInfo when a template is registered, and a clear error when not', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp', status: 'sent' });

  const noTemplate = dashboard.getMessageLogDetail(db, actor, nudgeId);
  assert.equal(noTemplate.content, null);
  assert.match(noTemplate.content_error, /no WhatsApp template registered/);

  db.prepare(
    `INSERT INTO whatsapp_template (id, business_id, name, template_id, variables, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'one_time_progress_template', '1789532', '["Name","Product","Gap amount","Deadline"]', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, Date.now(), Date.now());

  const withTemplate = dashboard.getMessageLogDetail(db, actor, nudgeId);
  assert.match(withTemplate.content.template_info, /^1789532~/);
  // Voice-note script preview (per explicit user request 2026-09-11) —
  // real spoken Hindi text, sent alongside the template_info even though
  // the actual audio send isn't wired up yet (pending goinfinito's media
  // API details).
  assert.match(withTemplate.content.voice_note_script, /नमस्ते/);
});

test('a message that no longer has a live Goal/partner record still returns basic status, not a crash', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent' });
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM goal WHERE id = ?').run(goalId);
  db.exec('PRAGMA foreign_keys = ON');

  const detail = dashboard.getMessageLogDetail(db, actor, nudgeId);
  assert.equal(detail.content, null);
  assert.match(detail.content_error, /no longer exists/);
});

// ---------------------------------------------------------------------------
// Per explicit user request 2026-08-30 ("there are many places... take them
// all at one place and their log too"): the unified log now also covers
// SARA's scheme digest, Eric's rural commission email, and both of E.Y.E.S's
// real sends (CSP check-in + DC/RM escalation) — not just the ordinary
// nudge pipeline.
// ---------------------------------------------------------------------------

function seedFocusDigestAction(db, { businessId, meId, action = 'messaged', focusProduct = 'pmsby', variantKey = 'v1', createdAt = Date.now(), detail = null }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail, variant_key, created_at, created_by)
     VALUES (?, ?, ?, '2026-08-30', ?, ?, ?, ?, ?, 'seed')`
  ).run(id, businessId, meId, focusProduct, action, detail, variantKey, createdAt);
  return id;
}

function seedRuralCommissionAction(db, { businessId, meId, action = 'messaged', phase = 'month_start', eligible = 0, createdAt = Date.now(), detail = null }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO csp_rural_commission_action (
      id, business_id, micro_entrepreneur_id, month_key, phase, login_days, login_target, txn_count, txn_target, eligible, action, detail, created_at, created_by
    ) VALUES (?, ?, ?, '2026-08', ?, 15, 21, 8, 21, ?, ?, ?, ?, 'seed')`
  ).run(id, businessId, meId, phase, eligible, action, detail, createdAt);
  return id;
}

function seedInactivityAction(db, { businessId, meId, action = 'messaged', checkpointDays = 7, daysInactive = 8, createdAt = Date.now(), detail = null }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO csp_inactivity_action (id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, detail, escalated, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'seed')`
  ).run(id, businessId, meId, checkpointDays, daysInactive, action, detail, createdAt);
  return id;
}

function seedInactivityEscalation(db, { businessId, meId, action = 'messaged', checkpointDays = 30, escalatedTo = 'dc', contactName = 'District Coordinator Ravi', contactEmail = 'dc@example.com', createdAt = Date.now(), detail = null }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO csp_inactivity_escalation (id, business_id, micro_entrepreneur_id, checkpoint_days, escalated_to, contact_name, contact_email, action, detail, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')`
  ).run(id, businessId, meId, checkpointDays, escalatedTo, contactName, contactEmail, action, detail, createdAt);
  return id;
}

test('the unified log includes every real source — nudge, scheme digest, rural commission, inactivity check-in, and escalation — tagged with which one sent it', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent', updatedAt: 1000 });
  seedFocusDigestAction(db, { businessId, meId, createdAt: 2000 });
  seedRuralCommissionAction(db, { businessId, meId, createdAt: 3000 });
  seedInactivityAction(db, { businessId, meId, createdAt: 4000 });
  seedInactivityEscalation(db, { businessId, meId, createdAt: 5000 });

  const result = dashboard.getMessageLog(db, actor, {});
  assert.equal(result.data.length, 5);
  assert.deepEqual(
    result.data.map((r) => r.source),
    ['inactivity_escalation', 'inactivity_checkin', 'rural_commission', 'scheme_digest', 'nudge'],
  );
  // ids are prefixed so the 5 sources can never collide
  for (const row of result.data) assert.match(row.id, /^[a-z_]+:/);

  const escalationRow = result.data[0];
  assert.equal(escalationRow.recipient.name, 'District Coordinator Ravi');
  assert.equal(escalationRow.about.name, 'Ramesh');
});

test('a send_failed row from a standalone source is a real, distinct status with its real error, not silently dropped', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedRuralCommissionAction(db, { businessId, meId, action: 'send_failed', detail: 'SMTP timeout' });

  const result = dashboard.getMessageLog(db, actor, {});
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].status, 'send_failed');
  assert.equal(result.data[0].error, 'SMTP timeout');
});

test('a skipped (never-attempted) standalone-source row is excluded, same as a planned nudge', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedInactivityAction(db, { businessId, meId, action: 'skipped_no_consent' });

  const result = dashboard.getMessageLog(db, actor, {});
  assert.equal(result.data.length, 0);
});

test('channel filter correctly excludes standalone sources on the other channel', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  seedFocusDigestAction(db, { businessId, meId }); // whatsapp
  seedRuralCommissionAction(db, { businessId, meId }); // email

  const whatsappOnly = dashboard.getMessageLog(db, actor, { channel: 'whatsapp' });
  assert.equal(whatsappOnly.data.length, 1);
  assert.equal(whatsappOnly.data[0].source, 'scheme_digest');

  const emailOnly = dashboard.getMessageLog(db, actor, { channel: 'email' });
  assert.equal(emailOnly.data.length, 1);
  assert.equal(emailOnly.data[0].source, 'rural_commission');
});

test("getMessageLogDetail exactly replays Eric's rural commission email from the row's own stored inputs", () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  const id = seedRuralCommissionAction(db, { businessId, meId, phase: 'month_start', eligible: 0 });

  const detail = dashboard.getMessageLogDetail(db, actor, `rural_commission:${id}`);
  assert.equal(detail.source, 'rural_commission');
  assert.equal(detail.channel, 'email');
  assert.ok(detail.content.subject.length > 0);
  assert.match(detail.content.text, /₹2,000/);
});

test("getMessageLogDetail exactly replays E.Y.E.S's inactivity check-in email from the row's own stored inputs", () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  const id = seedInactivityAction(db, { businessId, meId, checkpointDays: 7, daysInactive: 9 });

  const detail = dashboard.getMessageLogDetail(db, actor, `inactivity_checkin:${id}`);
  assert.equal(detail.source, 'inactivity_checkin');
  assert.match(detail.content.text, /9 दिन/);
});

test('getMessageLogDetail for an escalation is honest about not storing the exact message, rather than guessing', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId } = setup(db);
  const id = seedInactivityEscalation(db, { businessId, meId, escalatedTo: 'rm', contactName: 'RM Priya' });

  const detail = dashboard.getMessageLogDetail(db, actor, `inactivity_escalation:${id}`);
  assert.equal(detail.source, 'inactivity_escalation');
  assert.equal(detail.recipient.name, 'RM Priya');
  assert.equal(detail.content, null);
  assert.match(detail.content_error, /isn't stored/);
});

test('getMessageLogDetail is backward-compatible with an un-prefixed (bare) nudge id', () => {
  const db = openDb(':memory:');
  const { businessId, actor, meId, goalId } = setup(db);
  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'email', status: 'sent' });

  const detail = dashboard.getMessageLogDetail(db, actor, nudgeId);
  assert.equal(detail.source, 'nudge');
  assert.ok(detail.content.subject.length > 0);
});
