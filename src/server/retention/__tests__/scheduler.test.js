'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const { createScheduler, lastDueAt } = require('../scheduler');
const retention = require('..');
const schedule = require('../../schedule');

// 2026-10-31 is a Saturday; the tidy-up is due Saturday 22:00 UTC (Sunday 03:30 IST)
const SAT_2200 = Date.parse('2026-10-31T22:00:00Z');
const DAY = 86400e3;

test('the due moment is the most recent Saturday 22:00 UTC', () => {
  assert.equal(lastDueAt(SAT_2200 + 5 * 60000), SAT_2200);
  assert.equal(lastDueAt(SAT_2200 - 60000), SAT_2200 - 7 * DAY, 'a minute before: still last week\'s');
  assert.equal(lastDueAt(SAT_2200 + 4 * DAY), SAT_2200, 'midweek: still the last Saturday');
});

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const me = seedMicroEntrepreneur(db, businessId, { external_ref: 'T1', phone_e164: '+919812345678' });
  const goal = seedGoal(db, businessId, me, seedProductActivity(db, businessId, { name: 'APY', kind: 'product' }));
  let version = 0;
  const plan = (ageDays, nowMs, sup = null) => {
    version += 1;
    const id = crypto.randomUUID();
    const at = nowMs - ageDays * DAY;
    db.prepare(`INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by, superseded_by)
                VALUES (?, ?, ?, ?, ?, 'verified', '2026-10-01', 'r', 'whatsapp', 0, 0, ?, ?, 's', ?, 's', ?)`).run(id, businessId, goal, me, version, at, at, at, sup);
    return id;
  };
  return { db, businessId, plan };
}

test('it runs once in the week it is due, records what it removed, and does not repeat', () => {
  const { db, businessId, plan } = setup();
  const now = SAT_2200 + 10 * 60000;
  const cur = plan(1, now); plan(60, now, cur); plan(70, now, cur);
  const s = createScheduler({ db, now: () => new Date(now) });
  s.tick(); s.tick();
  const rows = db.prepare('SELECT status, plans, snapshots, trigger FROM retention_run WHERE business_id = ?').all(businessId);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { status: 'completed', plans: 2, snapshots: 0, trigger: 'scheduled' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_plan').get().n, 1);
});

test('a run that would delete more than the safety limit stops, says so, and deletes nothing', () => {
  const { db, businessId, plan } = setup();
  const now = SAT_2200 + 60000;
  const cur = plan(1, now); plan(60, now, cur); plan(61, now, cur); plan(62, now, cur);
  const orig = retention.MAX_PLANS_PER_RUN;
  assert.ok(orig >= 150_000);
  // a fake limit through the recorded run itself: three old versions against a limit of two
  process.env.RETENTION_MAX_PLANS = '2';
  delete require.cache[require.resolve('..')];
  const limited = require('..');
  const r = limited.runRecorded(db, { businessId, nowMs: now });
  delete process.env.RETENTION_MAX_PLANS;
  delete require.cache[require.resolve('..')];
  assert.equal(r.status, 'skipped');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_plan').get().n, 4, 'nothing deleted');
  assert.match(db.prepare('SELECT error FROM retention_run').get().error, /safety limit/);
});

test('the Schedule page lists it weekly, in India time (Sunday 3:30 am)', () => {
  const db = openDb(':memory:');
  const item = schedule.build(db, { nowMs: SAT_2200 - 3600e3, rackText: '' }).items.find((i) => i.key === 'retention');
  assert.equal(item.when_text, 'Every Sunday at 3:30 am');
  assert.equal(item.next_run_at, SAT_2200);
});
