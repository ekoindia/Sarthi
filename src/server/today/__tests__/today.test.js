'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../db');
const today = require('..');

const NOW = Date.parse('2026-10-19T08:00:00Z'); // 13:30 IST on 19 Oct 2026
const operator = { userId: 'u1', role: 'operator', businessId: null };

function setup() {
  const db = openDb(':memory:');
  const now = Date.now();
  for (const [id, name] of [['b1', 'SBI Kiosk'], ['b2', 'Other Co']]) {
    db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, name, now, now);
  }
  return db;
}

function forecast(db, bid, accrued, projected, asOf = '2026-10-18') {
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, 'Oct 2026', ?, 'business', 'all', 0, ?, 0, ?, 1)").run(bid, asOf, accrued, projected);
}

test('month block: behind the goal says how far short, and by how much', () => {
  const db = setup();
  forecast(db, 'b1', 45_00_000, 85_00_000);
  const r = today.route({ db, actor: operator, now: NOW }, { businessId: 'b1' });
  assert.equal(r.status, 200);
  const m = r.body.month;
  assert.equal(m.available, true);
  assert.equal(m.status, 'behind');
  assert.equal(m.gap_inr, 15_00_000);
  assert.equal(m.pct_of_target, 85);
  assert.match(m.headline, /15\.0 lakh short/);
  assert.ok(m.how.length >= 3 && m.how[0].includes('2026-10-18'), 'every number is explained in plain words');
});

test('month block: on or above the goal is on_track; no data this month is simply unavailable', () => {
  const db = setup();
  forecast(db, 'b1', 50_00_000, 1_02_00_000);
  assert.equal(today.build(db, 'b1', NOW).month.status, 'on_track');
  forecast(db, 'b2', 10, 20, '2026-09-30'); // last month's row only
  assert.equal(today.build(db, 'b2', NOW).month.available, false);
});

test('waiting + top actions: approvals first, problems next, at most three, each with a link', () => {
  const db = setup();
  forecast(db, 'b1', 40_00_000, 80_00_000);
  db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES ('s1', 'b1', 't', 'u1', 1, 1)").run();
  db.prepare("INSERT INTO workspace_proposal (id, session_id, action, args, summary, status, created_at) VALUES ('p1', 's1', 'start_login_day', '{}', 'x', 'pending', 1)").run();
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('f1', 'b1', 'emailSend', 'crit', 'Email did not send', '', 1, 1)").run();
  db.prepare("INSERT INTO opportunity (business_id, as_of, lever_key, title, monthly_inr, realistic_inr, csp_count, basis, how, detail, computed_at) VALUES ('b1', '2026-10-18', 'k', 'Revive dormant CSPs', 900000, 400000, 120, 'data', 'Call them', '{}', 1)").run();
  const d = today.build(db, 'b1', NOW);
  assert.equal(d.waiting.proposals, 1);
  assert.deepEqual(d.actions.map((a) => a.key), ['approve', 'health', 'opportunity']);
  assert.ok(d.actions.every((a) => a.link.startsWith('/')));
});

test('another business’s approvals and problems never show up', () => {
  const db = setup();
  db.prepare("INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES ('s2', 'b2', 't', 'u1', 1, 1)").run();
  db.prepare("INSERT INTO workspace_proposal (id, session_id, action, args, summary, status, created_at) VALUES ('p2', 's2', 'start_login_day', '{}', 'x', 'pending', 1)").run();
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('f2', 'b2', 'k', 'crit', 'Other problem', '', 1, 1)").run();
  const d = today.build(db, 'b1', NOW);
  assert.equal(d.waiting.proposals, 0);
  assert.deepEqual(d.waiting.findings, []);
  assert.deepEqual(d.actions, []);
});

test('access: operator must name a business; a business admin gets only their own; others are refused', () => {
  const db = setup();
  assert.equal(today.route({ db, actor: operator, now: NOW }, {}).status, 400);
  assert.equal(today.route({ db, actor: null, now: NOW }, {}).status, 401);
  const admin = { userId: 'u2', role: 'business_admin', businessId: 'b1' };
  assert.equal(today.route({ db, actor: admin, now: NOW }, { businessId: 'b2' }).body.business.id, 'b1'); // the client's choice is ignored
  for (const role of ['rm', 'standard_user', 'workspace_guest']) {
    assert.equal(today.route({ db, actor: { userId: 'u3', role, businessId: 'b1' }, now: NOW }, { businessId: 'b1' }).status, 403);
  }
  assert.equal(today.route({ db, actor: operator, now: NOW }, { businessId: 'nope' }).status, 404);
});

test('"This week": messages per day for the last 7 days, calls, decisions and what was earned, only for this business', () => {
  const db = setup();
  const DAY = 86400e3;
  const T0 = Math.floor((NOW + 5.5 * 3600e3) / DAY) * DAY - 5.5 * 3600e3; // IST midnight on 19 Oct
  const { seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
  const meId = seedMicroEntrepreneur(db, 'b1', {});
  const paId = seedProductActivity(db, 'b1', { name: 'PMJJBY', kind: 'product' });
  const goalId = seedGoal(db, 'b1', meId, paId);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap1', 'b1', ?, ?, 1, 'verified', '2026-10-19', 'r', 'whatsapp', 0, 0, 1, 1, 'x', 1, 'x')").run(goalId, meId);
  const nudge = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', 'ap1', ?, ?, 'whatsapp', 'w', 'y', 'c', '2026-10-19', 'normal', 'hi', 'sent', ?, 1, 'x', ?, 'x')");
  nudge.run('n1', goalId, meId, T0 + 3600e3, T0 + 3600e3);          // today
  nudge.run('n2', goalId, meId, T0 + 7200e3, T0 + 7200e3);          // today
  nudge.run('n3', goalId, meId, T0 - 2 * DAY + 3600e3, 1);          // two days ago
  nudge.run('n4', goalId, meId, T0 - 9 * DAY, 1);                   // too old
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES ('b1', 'Oct 2026', '2026-10-12', 'business', 'all', 0, 3000000, 0, 0, 1)").run();
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES ('b1', 'Oct 2026', '2026-10-18', 'business', 'all', 0, 4500000, 0, 8500000, 1)").run();
  db.prepare("INSERT INTO activity_log (id, business_id, actor_user_id, actor_role, action, summary, created_at) VALUES ('l1', 'b1', 'op', 'operator', 'proposal.applied', 'x', ?)").run(NOW - 3600e3);
  db.prepare("INSERT INTO activity_log (id, business_id, actor_user_id, actor_role, action, summary, created_at) VALUES ('l2', 'b2', 'op', 'operator', 'proposal.applied', 'x', ?)").run(NOW - 3600e3);
  const w = today.build(db, 'b1', NOW).week;
  assert.equal(w.messages_total, 3);
  assert.equal(w.messages_by_day.length, 7);
  assert.deepEqual([w.messages_by_day[6].messages, w.messages_by_day[4].messages, w.messages_by_day[0].messages], [2, 1, 0]);
  assert.equal(w.messages_by_day[6].date, '2026-10-19');
  assert.equal(w.decisions_made, 1, 'the other business\'s decision is not counted');
  assert.equal(w.commission_earned_inr, 1_500_000);
});

test('"This week" says nothing earned when there is no update from a week ago to compare with', () => {
  const db = setup();
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES ('b1', 'Oct 2026', '2026-10-18', 'business', 'all', 0, 4500000, 0, 8500000, 1)").run();
  assert.equal(today.build(db, 'b1', NOW).week.commission_earned_inr, null);
});
