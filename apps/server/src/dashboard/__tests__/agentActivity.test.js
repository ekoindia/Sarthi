'use strict';

// Real SQL against a real (in-memory) migrated DB — same style as
// jobs/nudgeSender/__tests__/runner.test.js, since dashboard/index.js has no
// existing test file/convention of its own to mirror (a pre-existing gap,
// not introduced here).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const dashboard = require('..');

function seedPlan(db, { businessId, goalId, meId, status = 'running' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, ?, '2026-08-17', 'test', 'email', 0, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, status, now, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', status = 'sent' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 'x', 'y', 'z', '2026-08-17', 'normal', 'en', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, status, status === 'sent' ? now : null, now, now);
  return id;
}

test('reports total messages sent, by channel, and current achievement for messaged CSPs', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const paId = seedProductActivity(db, businessId);
  const paId2 = seedProductActivity(db, businessId, { id: 'PA2', external_ref: 'PA-2' });

  // CSP 1: two active agents (goals, different products), one message sent
  // via email, that goal now achieved.
  const me1 = seedMicroEntrepreneur(db, businessId, { full_name: 'Alice' });
  const g1a = seedGoal(db, businessId, me1, paId, { id: 'G1A' });
  const g1b = seedGoal(db, businessId, me1, paId2, { id: 'G1B' });
  db.prepare("UPDATE goal SET pace_status = 'achieved' WHERE id = ?").run(g1a);
  const p1a = seedPlan(db, { businessId, goalId: g1a, meId: me1 });
  seedPlan(db, { businessId, goalId: g1b, meId: me1 });
  seedNudge(db, { businessId, planId: p1a, goalId: g1a, meId: me1, channel: 'email' });

  // CSP 2: one active agent, one message sent via whatsapp, goal still at_risk.
  const me2 = seedMicroEntrepreneur(db, businessId, { full_name: 'Bob' });
  const g2 = seedGoal(db, businessId, me2, paId, { id: 'G2' });
  db.prepare("UPDATE goal SET pace_status = 'at_risk' WHERE id = ?").run(g2);
  const p2 = seedPlan(db, { businessId, goalId: g2, meId: me2 });
  seedNudge(db, { businessId, planId: p2, goalId: g2, meId: me2, channel: 'whatsapp' });

  const result = dashboard.getAgentActivity(db, actor, {});

  assert.equal(result.summary.messages_sent_total, 2);
  assert.equal(result.summary.csps_messaged, 2);
  assert.deepEqual(
    result.summary.messages_by_channel.sort((a, b) => a.channel.localeCompare(b.channel)),
    [{ channel: 'email', count: 1 }, { channel: 'whatsapp', count: 1 }]
  );
  assert.equal(result.summary.achievement_after_send.achieved, 1);
  assert.equal(result.summary.achievement_after_send.at_risk, 1);

  const alice = result.csps.find((c) => c.name === 'Alice');
  assert.equal(alice.active_agent_count, 2);
  assert.equal(alice.messages_sent_count, 1);

  const bob = result.csps.find((c) => c.name === 'Bob');
  assert.equal(bob.active_agent_count, 1);
  assert.equal(bob.messages_sent_count, 1);
});

test('a business_admin never sees another Business\'s CSPs or message counts', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const paA = seedProductActivity(db, businessA);
  const paB = seedProductActivity(db, businessB);

  const meA = seedMicroEntrepreneur(db, businessA, { full_name: 'InBusinessA' });
  const goalA = seedGoal(db, businessA, meA, paA);
  const planA = seedPlan(db, { businessId: businessA, goalId: goalA, meId: meA });
  seedNudge(db, { businessId: businessA, planId: planA, goalId: goalA, meId: meA });

  const meB = seedMicroEntrepreneur(db, businessB, { full_name: 'InBusinessB' });
  const goalB = seedGoal(db, businessB, meB, paB);
  const planB = seedPlan(db, { businessId: businessB, goalId: goalB, meId: meB });
  seedNudge(db, { businessId: businessB, planId: planB, goalId: goalB, meId: meB });

  const result = dashboard.getAgentActivity(db, { role: 'business_admin', userId: 'admin-a', businessId: businessA }, {});

  assert.equal(result.summary.messages_sent_total, 1);
  assert.equal(result.csps.length, 1);
  assert.equal(result.csps[0].name, 'InBusinessA');
});

test('a Goal whose plan is parked (fatigue cap, already achieved, etc.) still counts as an assigned agent', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  const paId = seedProductActivity(db, businessId);
  const paId2 = seedProductActivity(db, businessId, { id: 'PA2', external_ref: 'PA-2' });
  const paId3 = seedProductActivity(db, businessId, { id: 'PA3', external_ref: 'PA-3' });

  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Chandra' });
  const gRunning = seedGoal(db, businessId, meId, paId, { id: 'G-RUN' });
  const gParked = seedGoal(db, businessId, meId, paId2, { id: 'G-PARKED' });
  const gFailed = seedGoal(db, businessId, meId, paId3, { id: 'G-FAILED' });
  seedPlan(db, { businessId, goalId: gRunning, meId, status: 'running' });
  seedPlan(db, { businessId, goalId: gParked, meId, status: 'parked' });
  seedPlan(db, { businessId, goalId: gFailed, meId, status: 'failed' });

  const result = dashboard.getAgentActivity(db, actor, {});

  const chandra = result.csps.find((c) => c.name === 'Chandra');
  // All 3 active Goals count — one agent is assigned to each product
  // regardless of whether that agent's current plan happens to be parked
  // or failed right now.
  assert.equal(chandra.active_agent_count, 3);
});

test('a CSP with no active agents and no messages still appears with zero counts', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const actor = { role: 'business_admin', userId: 'admin-1', businessId };
  seedMicroEntrepreneur(db, businessId, { full_name: 'Untouched' });

  const result = dashboard.getAgentActivity(db, actor, {});
  assert.equal(result.csps.length, 1);
  assert.equal(result.csps[0].active_agent_count, 0);
  assert.equal(result.csps[0].messages_sent_count, 0);
});
