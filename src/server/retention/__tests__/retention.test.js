'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const retention = require('..');

const NOW = Date.parse('2026-10-29T06:00:00Z');
const DAY = 86400e3;

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const me = seedMicroEntrepreneur(db, businessId, { external_ref: 'T1', phone_e164: '+919812345678' });
  const goal = seedGoal(db, businessId, me, seedProductActivity(db, businessId, { name: 'APY', kind: 'product' }));
  let version = 0;
  const plan = (ageDays, supersededBy = null) => {
    version += 1;
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by, superseded_by)
                VALUES (?, ?, ?, ?, ?, 'verified', '2026-10-01', 'r', 'whatsapp', 0, 0, ?, ?, 's', ?, 's', ?)`).run(id, businessId, goal, me, version, NOW - ageDays * DAY, NOW - ageDays * DAY, NOW - ageDays * DAY, supersededBy);
    return id;
  };
  const item = (kind, expiredDaysAgo) => {
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO context_item (id, business_id, csp_code, source_agent, kind, payload, priority, must_notify, valid_from, valid_until, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)')
      .run(id, businessId, 'T1', 'planner', kind, '{}', 'normal', NOW - 60 * DAY, expiredDaysAgo === null ? null : NOW - expiredDaysAgo * DAY, 's', NOW - 60 * DAY);
    return id;
  };
  return { db, businessId, me, goal, plan, item };
}

test('old unused superseded plan versions go; the current plan, recent ones and ones a message was made from stay', () => {
  const { db, businessId, goal, me, plan } = setup();
  const current = plan(1);                       // current: superseded_by NULL
  const recent = plan(5, current);               // superseded but recent
  const old = plan(60, recent);                  // old and unused: goes
  const oldUsed = plan(70, recent);              // old but a message was made from it: stays
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('n1', ?, ?, ?, ?, 'whatsapp', 'w', 'y', 'c', '2026-10-01', 'normal', 'hi', 'sent', ?, 's', ?, 's')`).run(businessId, oldUsed, goal, me, NOW, NOW);
  const dry = retention.run(db, { businessId, nowMs: NOW });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.plans, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_plan').get().n, 4, 'a dry run deletes nothing');
  retention.run(db, { businessId, nowMs: NOW, dryRun: false });
  assert.deepEqual(db.prepare('SELECT id FROM agent_plan ORDER BY created_at').all().map((r) => r.id).sort(), [current, recent, oldUsed].sort());
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_plan WHERE id = ?').get(old).n, 0);
});

test('a plan that a kept plan names as its successor is kept, so no link is ever broken', () => {
  const { db, businessId, plan } = setup();
  const current = plan(1);
  const mid = plan(50, current);        // old, unused
  const first = plan(80, mid);          // old, unused, and names mid
  const keeper = plan(100, mid);        // names mid too, but stays because a message will exist for it
  const { goal, me } = { goal: db.prepare('SELECT id FROM goal').get().id, me: db.prepare('SELECT id FROM micro_entrepreneur').get().id };
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('n2', ?, ?, ?, ?, 'whatsapp', 'w', 'y', 'c', '2026-10-01', 'normal', 'hi', 'sent', ?, 's', ?, 's')`).run(businessId, keeper, goal, me, NOW, NOW);
  const r = retention.run(db, { businessId, nowMs: NOW, dryRun: false });
  assert.equal(r.plans, 1, 'only "first" is free to go; mid is named by the kept plan');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_plan WHERE id IN (?, ?)').get(mid, keeper).n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_plan WHERE id = ?').get(first).n, 0);
});

test('expired daily snapshots go after two weeks; instructions, directives and unexpired items never do', () => {
  const { db, businessId, item } = setup();
  const oldSnap = item('goal_progress', 20);
  const freshSnap = item('goal_progress', 3);
  const live = item('scheme_status', null);
  const instruction = item('instruction', 90);
  const directive = item('sbi_directive', 90);
  const r = retention.run(db, { businessId, nowMs: NOW, dryRun: false });
  assert.equal(r.snapshots, 1);
  const left = new Set(db.prepare('SELECT id FROM context_item').all().map((x) => x.id));
  assert.ok(!left.has(oldSnap));
  for (const keep of [freshSnap, live, instruction, directive]) assert.ok(left.has(keep));
});
