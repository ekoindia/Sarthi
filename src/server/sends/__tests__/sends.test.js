'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const sends = require('..');
const today = require('../../today');
const usage = require('../../usage');
const dashboard = require('../../dashboard');

const NOW = Date.parse('2026-10-19T08:00:00Z'); // 19 Oct 2026, 13:30 IST
const OP = { role: 'operator', userId: 'op1', businessId: null };

function setup() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  return db;
}
const run = (db, id, biz, channel, date, claimed, sent, failed, startedAt) =>
  db.prepare("INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, unclassified, started_at, updated_at) VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, 0, ?, ?)").run(id, biz, channel, date, claimed, sent, failed, startedAt, startedAt);

test('the senders\' own reports are the truth: the last run of the day holds the day\'s total (the retry run replaces the first)', () => {
  const db = setup();
  run(db, 'r1', 'b1', 'email', '2026-10-19', 289, 210, 75, NOW - 2 * 3600e3);   // 11:20
  run(db, 'r2', 'b1', 'email', '2026-10-19', 286, 280, 5, NOW - 1 * 3600e3);    // 12:00 retry: includes the 210 already sent
  run(db, 'r3', 'b1', 'whatsapp', '2026-10-19', 993, 993, 0, NOW - 3 * 3600e3);
  run(db, 'r4', 'b2', 'whatsapp', '2026-10-19', 50, 50, 0, NOW - 3 * 3600e3);   // another business
  const t = sends.today(db, 'b1', NOW);
  assert.deepEqual([t.whatsapp, t.email, t.failed, t.total], [993, 280, 5, 1273]);
  assert.equal(sends.today(db, 'b2', NOW).total, 50);
});

test('SARA and the other agents are NOT added on top of a sender report (it already includes them); the old built-in sender is; waiting ignores a second email', () => {
  const db = setup();
  const me = seedMicroEntrepreneur(db, 'b1', {});
  const pa = seedProductActivity(db, 'b1', { name: 'P', kind: 'product' });
  const goal = seedGoal(db, 'b1', me, pa);
  run(db, 'r1', 'b1', 'whatsapp', '2026-10-19', 100, 100, 0, NOW);
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES ('d1', 'b1', ?, '2026-10-19', 'X', 'messaged', ?, 'x')").run(me, NOW);
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES ('d2', 'b1', ?, '2026-10-18', 'X', 'messaged', ?, 'x')").run(me, NOW - 86400e3);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap', 'b1', ?, ?, 1, 'verified', '2026-10-19', 'r', 'email', 0, 0, 1, 1, 'x', 1, 'x')").run(goal, me);
  const nudge = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', 'ap', ?, ?, ?, 'w', 'y', 'c', '2026-10-19', 'normal', 'hi', ?, ?, 1, 'x', ?, 'x')");
  nudge.run('n1', goal, me, 'email', 'sent', NOW, NOW);                 // really sent by the old built-in sender: counted
  nudge.run('n2', goal, me, 'email', 'included_in_export', null, NOW);  // handed to the sender
  nudge.run('n3', goal, me, 'email', 'planned', null, NOW);             // a second email for a partner already emailed today: never sent, not waiting
  const t = sends.today(db, 'b1', NOW);
  assert.deepEqual([t.whatsapp, t.email, t.waiting], [100, 1, 0], 'the digest is inside the sender report of 100, not added to it');
  // a day with NO sender report (before the senders moved to the rack): the agents own logs are the count
  const y = sends.sentByDay(db, 'b1', '2026-10-18', '2026-10-18')['2026-10-18'];
  assert.equal(y.whatsapp, 1);
});

test('Today shows the real totals and this week\'s bars from the same source', () => {
  const db = setup();
  run(db, 'r1', 'b1', 'whatsapp', '2026-10-19', 993, 993, 0, NOW);
  run(db, 'r2', 'b1', 'email', '2026-10-19', 286, 280, 5, NOW);
  run(db, 'r3', 'b1', 'whatsapp', '2026-10-17', 985, 985, 0, NOW - 2 * 86400e3);
  const d = today.build(db, 'b1', NOW);
  assert.equal(d.sent_today.total, 1273);
  assert.equal(d.sent_today.failed, 5);
  const bars = Object.fromEntries(d.week.messages_by_day.map((x) => [x.date, x.messages]));
  assert.equal(bars['2026-10-19'], 1273);
  assert.equal(bars['2026-10-17'], 985);
  assert.equal(d.week.messages_total, 1273 + 985);
});

test('Usage and the Agents overview use the same numbers', () => {
  const db = setup();
  run(db, 'r1', 'b1', 'whatsapp', '2026-10-19', 993, 993, 0, NOW);
  run(db, 'r2', 'b1', 'email', '2026-10-19', 286, 280, 5, NOW);
  run(db, 'r3', 'b1', 'email', '2026-09-30', 300, 250, 50, NOW - 20 * 86400e3);
  const u = usage.build(db, 'b1', NOW);
  const m = Object.fromEntries(u.months.map((x) => [x.month, x]));
  assert.deepEqual([m['2026-10'].whatsapp, m['2026-10'].email], [993, 280]);
  assert.equal(m['2026-09'].email, 250);
  const agents = require('../../agentsOverview').build(db, 'b1', NOW);
  const planner = agents.agents.find((a) => a.key === 'planner');
  assert.match(planner.headline, /1,273 sent today \(993 WhatsApp, 280 email\)/);
  assert.equal(planner.today.done, 1273);
});

test('MESSAGES LOG: messages delivered through the sender are listed as sent, with the exact email text; paging is bounded', () => {
  const db = setup();
  const me = seedMicroEntrepreneur(db, 'b1', { full_name: 'Sunita Devi' });
  const pa = seedProductActivity(db, 'b1', { name: 'PMJJBY', kind: 'product' });
  const goal = seedGoal(db, 'b1', me, pa);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap', 'b1', ?, ?, 1, 'verified', '2026-10-19', 'r', 'email', 0, 0, 1, 1, 'x', 1, 'x')").run(goal, me);
  const ins = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by, export_shape, export_meta) VALUES (?, 'b1', 'ap', ?, ?, ?, 'w', 'y', 'c', '2026-10-19', 'normal', 'hi', ?, NULL, 1, 'x', ?, 'x', 'monthly_progress', ?)");
  const meta = JSON.stringify({ subject: 'Is mahine ka update', message: 'Namaste Sunita ji, PMJJBY: 3 / 10 ho gaya.' });
  ins.run('e1', goal, me, 'email', 'included_in_export', NOW, meta);
  for (let i = 0; i < 300; i += 1) ins.run(`w${i}`, goal, me, 'whatsapp', 'included_in_export', NOW - i * 1000 - 5000, null);
  ins.run('f1', goal, me, 'email', 'send_failed', NOW - 999999, null);

  const log = dashboard.getMessageLog(db, OP, { business_id: 'b1', limit: 5 });
  assert.equal(log.data.length, 5, 'only the requested page is returned');
  assert.equal(log.page.total_count, 302, 'the true total is counted in the database');
  assert.ok(log.page.next_cursor);
  assert.equal(log.data[0].status, 'sent');
  assert.equal(log.data[0].id, 'nudge:e1');
  const failed = dashboard.getMessageLog(db, OP, { business_id: 'b1', status: 'send_failed', limit: 5 });
  assert.deepEqual(failed.data.map((r) => r.id), ['nudge:f1']);
  assert.equal(failed.page.total_count, 1);
  const sentOnly = dashboard.getMessageLog(db, OP, { business_id: 'b1', status: 'sent', channel: 'email', limit: 5 });
  assert.deepEqual(sentOnly.data.map((r) => r.id), ['nudge:e1']);

  const detail = dashboard.getMessageLogDetail(db, OP, 'nudge:e1');
  assert.equal(detail.status, 'sent');
  assert.equal(detail.content.subject, 'Is mahine ka update');
  assert.equal(detail.content.text, 'Namaste Sunita ji, PMJJBY: 3 / 10 ho gaya.');
  assert.equal(detail.content.exact, true);
});

test('MESSAGES LOG for one day: only that day\'s messages, with the day\'s real totals from the senders\' reports', () => {
  const db = setup();
  const me = seedMicroEntrepreneur(db, 'b1', {});
  const pa = seedProductActivity(db, 'b1', { name: 'P', kind: 'product' });
  const goal = seedGoal(db, 'b1', me, pa);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap', 'b1', ?, ?, 1, 'verified', '2026-10-19', 'r', 'email', 0, 0, 1, 1, 'x', 1, 'x')").run(goal, me);
  const ins = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', 'ap', ?, ?, 'whatsapp', 'w', 'y', 'c', '2026-10-19', 'normal', 'hi', 'included_in_export', NULL, 1, 'x', ?, 'x')");
  const today = Date.now(); // the log's own "today" is the real current India day
  const istDay = sends.istDate(today);
  ins.run('t1', goal, me, today);
  ins.run('t2', goal, me, today - 1000);
  ins.run('y1', goal, me, today - 36 * 3600e3); // a day and a half ago: another day
  run(db, 'r1', 'b1', 'whatsapp', istDay, 2, 2, 0, today);
  run(db, 'r2', 'b1', 'email', istDay, 10, 9, 1, today);
  const dayLog = dashboard.getMessageLog(db, OP, { business_id: 'b1', date: 'today', limit: 50 });
  assert.deepEqual(dayLog.data.map((r) => r.id).sort(), ['nudge:t1', 'nudge:t2']);
  assert.equal(dayLog.page.total_count, 2);
  assert.deepEqual([dayLog.summary.whatsapp, dayLog.summary.email, dayLog.summary.failed, dayLog.summary.total], [2, 9, 1, 11]);
  const all = dashboard.getMessageLog(db, OP, { business_id: 'b1', limit: 50 });
  assert.equal(all.page.total_count, 3);
  assert.equal(all.summary, null);
  const explicit = dashboard.getMessageLog(db, OP, { business_id: 'b1', date: istDay, limit: 50 });
  assert.equal(explicit.page.total_count, 2);
});

test('EXPORT: a partner already emailed today is never handed a second email (the 12:00 retry used to do this)', () => {
  const { buildEmailExportRows } = require('../../agent/emailExport');
  const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
  const db = openDb(':memory:');
  const biz = seedBusiness(db, {});
  const me = seedMicroEntrepreneur(db, biz, { email: 'sunita@example.com' });
  const pa1 = seedProductActivity(db, biz, { name: 'PMJJBY', kind: 'product' });
  const pa2 = seedProductActivity(db, biz, { name: 'PMSBY', kind: 'product' });
  const g1 = seedGoal(db, biz, me, pa1);
  const g2 = seedGoal(db, biz, me, pa2);
  const date = '2026-10-19';
  for (const [i, g] of [g1, g2].entries()) {
    db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, acknowledged_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 'verified', ?, 'r', 'email', 0, 0, 1, 1, 1, 'x', 1, 'x')").run(`ap${i}`, biz, g, me, date);
    db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 'email', 'w', 'y', 'c', ?, 'normal', 'hi', 'planned', ?, 'x', 1, 'x')").run(`n${i}`, biz, `ap${i}`, g, me, date, i + 1);
  }
  const first = buildEmailExportRows(db, biz, date, Date.parse('2026-10-19T05:50:00Z'));
  assert.equal(first.rows.length, 1, 'one email for the partner');
  const second = buildEmailExportRows(db, biz, date, Date.parse('2026-10-19T06:30:00Z')); // the 12:00 retry
  assert.equal(second.rows.length, 0, 'the partner is not handed a second email');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM nudge WHERE status = 'included_in_export'").get().n, 1);
});

test('MESSAGES LOG: a second email handed over to the same partner and day (never sent) is not listed as sent', () => {
  const db = setup();
  const me = seedMicroEntrepreneur(db, 'b1', { full_name: 'Sunita' });
  const pa = seedProductActivity(db, 'b1', { name: 'P', kind: 'product' });
  const goal = seedGoal(db, 'b1', me, pa);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap', 'b1', ?, ?, 1, 'verified', '2026-10-19', 'r', 'email', 0, 0, 1, 1, 'x', 1, 'x')").run(goal, me);
  const ins = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', 'ap', ?, ?, ?, 'w', 'y', 'c', '2026-10-19', 'normal', 'hi', 'included_in_export', NULL, 1, 'x', ?, 'x')");
  ins.run('first', goal, me, 'email', NOW);               // 11:20: the email that was sent
  ins.run('second', goal, me, 'email', NOW + 2400e3);     // 12:00: marked handed over, never sent
  ins.run('wa1', goal, me, 'whatsapp', NOW);              // WhatsApp: two messages per partner are legitimate (progress + scheme)
  ins.run('wa2', goal, me, 'whatsapp', NOW + 1000);
  const log = dashboard.getMessageLog(db, OP, { business_id: 'b1', limit: 50 });
  assert.deepEqual(log.data.map((r) => r.id).sort(), ['nudge:first', 'nudge:wa1', 'nudge:wa2']);
  assert.equal(log.page.total_count, 3);
});

test('MESSAGES LOG: a scheme (SARA) message is listed once, from its own log, not again as a nudge', () => {
  const db = setup();
  const me = seedMicroEntrepreneur(db, 'b1', { full_name: 'Sunita' });
  const pa = seedProductActivity(db, 'b1', { name: 'P', kind: 'product' });
  const goal = seedGoal(db, 'b1', me, pa);
  db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('ap', 'b1', ?, ?, 1, 'verified', '2026-10-19', 'r', 'whatsapp', 0, 0, 1, 1, 'x', 1, 'x')").run(goal, me);
  const ins = db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, sent_at, created_at, created_by, updated_at, updated_by, export_shape) VALUES (?, 'b1', 'ap', ?, ?, 'whatsapp', 'w', 'y', 'c', '2026-10-19', 'normal', 'hi', 'included_in_export', NULL, 1, 'x', ?, 'x', ?)");
  ins.run('p1', goal, me, NOW, 'monthly_progress');
  ins.run('s1', goal, me, NOW + 1000, 'sara_digest');
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES ('d1', 'b1', ?, '2026-10-19', 'PMJJBY', 'messaged', ?, 'x')").run(me, NOW + 1000);
  const log = dashboard.getMessageLog(db, OP, { business_id: 'b1', limit: 50 });
  assert.deepEqual(log.data.map((r) => r.id).sort(), ['nudge:p1', 'scheme_digest:d1']);
  assert.equal(log.page.total_count, 2);
});
