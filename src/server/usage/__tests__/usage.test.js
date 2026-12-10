'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const usage = require('..');
const settings = require('../../businessSettings/store');
const { seedDemo, BUSINESS_ID } = require('../../demo/seed');

const NOW = Date.parse('2026-10-19T08:00:00Z'); // 19 Oct 2026, 13:30 IST
const OP = { role: 'operator', userId: 'op1', businessId: null };

function setup() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  return db;
}

test('six months, oldest first, all zero for a business that has sent nothing', () => {
  const db = setup();
  const u = usage.build(db, 'b1', NOW);
  assert.deepEqual(u.months.map((m) => m.month), ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
  assert.ok(u.months.every((m) => m.total === 0 && m.cost_inr === null));
  assert.equal(u.rates.set, false);
  assert.equal(u.totals.cost_inr, null);
});

test('counts each channel from every real source, by month in India time, only for this business', () => {
  const db = setup();
  const { seedMicroEntrepreneur, seedProductActivity, seedGoal, seedCallDay } = require('../../entities/jobs/__tests__/helpers');
  const me = seedMicroEntrepreneur(db, 'b1', {});
  const pa = seedProductActivity(db, 'b1', { name: 'P', kind: 'product' });
  const goal = seedGoal(db, 'b1', me, pa);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap', 'b1', ?, ?, 1, 'verified', '2026-10-01', 'r', 'whatsapp', 0, 0, 1, 1, 'x', 1, 'x')").run(goal, me);
  const nudge = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', 'ap', ?, ?, ?, 'w', 'y', 'c', '2026-10-01', 'normal', 'hi', ?, ?, 1, 'x', 1, 'x')");
  const oct = Date.parse('2026-10-05T06:00:00Z');
  const sep = Date.parse('2026-09-10T06:00:00Z');
  nudge.run('n1', goal, me, 'whatsapp', 'sent', oct);
  nudge.run('n2', goal, me, 'whatsapp', 'sent', oct + 1000);
  nudge.run('n3', goal, me, 'email', 'sent', oct);
  nudge.run('n4', goal, me, 'whatsapp', 'sent', sep);
  nudge.run('n5', goal, me, 'whatsapp', 'send_failed', oct); // a failed send is not usage
  // the boundary: 31 Aug 20:00 UTC is 1 Sep 01:30 in India, so it counts in September
  nudge.run('n6', goal, me, 'whatsapp', 'sent', Date.parse('2026-08-31T20:00:00Z'));
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES ('s1', 'b1', ?, '2026-10-05', 'PMJJBY', 'messaged', ?, 'x')").run(me, oct);
  db.prepare("INSERT INTO csp_inactivity_action (id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, escalated, created_at, created_by) VALUES ('i1', 'b1', ?, 5, 6, 'messaged', 0, ?, 'x')").run(me, oct);
  seedCallDay(db, { id: 'ld', businessId: 'b1', circle: 'C', loginDate: '2026-10-05', callDate: '2026-10-05', status: 'done', createdBy: 'x' });
  const call = db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, scheme_name, call_id, status, planned_at, handed_at) VALUES ('c1', 'ld', 'b1', ?, 'R1', 'A', 'S', 'LD-1', 'queued', 1, ?)");
  call.run(me, oct);
  // another business's activity is not counted
  const me2 = seedMicroEntrepreneur(db, 'b2', {});
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES ('s2', 'b2', ?, '2026-10-05', 'X', 'messaged', ?, 'x')").run(me2, oct);

  const u = usage.build(db, 'b1', NOW);
  const m = Object.fromEntries(u.months.map((x) => [x.month, x]));
  assert.deepEqual([m['2026-10'].whatsapp, m['2026-10'].email, m['2026-10'].call, m['2026-10'].total], [3, 2, 1, 6]); // 2 nudges + 1 digest; 1 nudge email + 1 inactivity; 1 call
  assert.equal(m['2026-09'].whatsapp, 2, 'one in September plus the one that is 1 Sep in India time');
  assert.equal(m['2026-08'].whatsapp, 0);
  assert.equal(u.totals.total, 8);
});

test('costs appear only when the business has entered what each message or call costs', () => {
  const db = setup();
  seedDemo(db, { now: NOW, actor: OP });
  const before = usage.build(db, BUSINESS_ID, NOW);
  assert.equal(before.rates.set, false);
  assert.equal(before.totals.cost_inr, null);
  settings.set(db, BUSINESS_ID, { cost_whatsapp_inr: 0.8, cost_email_inr: 0.1, cost_call_inr: 3 }, 'op');
  const after = usage.build(db, BUSINESS_ID, NOW);
  assert.equal(after.rates.set, true);
  const t = after.totals;
  assert.equal(after.totals.cost_inr, Math.round((t.whatsapp * 0.8 + t.email * 0.1 + t.call * 3) * 100) / 100);
  assert.ok(t.total > 20);
});

test('cost settings are checked, and access follows the usual rules', () => {
  const db = setup();
  assert.throws(() => settings.set(db, 'b1', { cost_call_inr: -1 }, 'op'), /0 to 1000/);
  assert.throws(() => settings.set(db, 'b1', { cost_email_inr: 'lots' }, 'op'), /0 to 1000/);
  const r = (actor, q) => usage.route({ db, actor, now: NOW }, q);
  assert.equal(r(OP, { businessId: 'b1' }).status, 200);
  assert.equal(r(OP, {}).status, 400);
  assert.equal(r(OP, { businessId: 'nope' }).status, 404);
  assert.equal(r({ userId: 'a', role: 'business_admin', businessId: 'b2' }, { businessId: 'b1' }).body.business.id, 'b2');
  for (const role of ['rm', 'standard_user', 'workspace_guest']) assert.equal(r({ userId: 'u', role, businessId: 'b1' }, { businessId: 'b1' }).status, 403);
  assert.equal(r(null, {}).status, 401);
});

test('a monthly limit: none by default; "near" at 80%, "over" at 100%, and it shows on Today as something to look at', () => {
  const db = setup();
  const today = require('../../today');
  seedDemo(db, { now: NOW, actor: OP });
  assert.equal(usage.build(db, BUSINESS_ID, NOW).limit.state, 'none');
  const used = usage.build(db, BUSINESS_ID, NOW).limit.used_this_month;
  assert.ok(used > 10, 'the demo has activity this month');
  settings.set(db, BUSINESS_ID, { monthly_message_limit: used * 10 }, 'op');
  assert.equal(usage.build(db, BUSINESS_ID, NOW).limit.state, 'ok');
  assert.ok(!today.build(db, BUSINESS_ID, NOW).actions.some((a) => a.key === 'usage-limit'));
  settings.set(db, BUSINESS_ID, { monthly_message_limit: Math.ceil(used / 0.85) }, 'op');
  const near = usage.build(db, BUSINESS_ID, NOW).limit;
  assert.equal(near.state, 'near');
  assert.ok(near.pct >= 80 && near.pct < 100);
  const a = today.build(db, BUSINESS_ID, NOW).actions.find((x) => x.key === 'usage-limit');
  assert.match(a.title, /% of this month's limit is used/);
  settings.set(db, BUSINESS_ID, { monthly_message_limit: used }, 'op');
  assert.equal(usage.build(db, BUSINESS_ID, NOW).limit.state, 'over');
  assert.match(today.build(db, BUSINESS_ID, NOW).actions.find((x) => x.key === 'usage-limit').title, /passed this month's limit/);
  assert.throws(() => settings.set(db, BUSINESS_ID, { monthly_message_limit: -5 }, 'op'), /0 to 10,000,000/);
});
