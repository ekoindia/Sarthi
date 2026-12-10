'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const rmMails = require('../rmMails');
const mailReply = require('../../mailReply');
const report = require('../dailyLeaderReport');

const NOW = Date.parse('2026-12-03T06:30:00Z'); // 12:00 IST, Thursday 3 Dec

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare("INSERT INTO org_node (id, business_id, level, key, name, status) VALUES ('n1', ?, 'rm', 'rm1', 'Vandana', 'active')").run(businessId);
  db.prepare("INSERT INTO org_contact (business_id, node_id, role, name, email) VALUES (?, 'n1', 'rm', 'Vandana', 'vandana@example.com')").run(businessId);
  for (const [d, working] of [['2026-12-02', 1], ['2026-12-03', 1]]) {
    db.prepare('INSERT INTO rm_day_target (business_id, plan_date, rm_name, is_working_day, day_note, working_days_in_month, working_days_left, monthly_target_inr, monthly_target_txns, mtd_txns, est_mtd_inr, daily_target_txns, daily_target_inr, csp_count, calls_planned, potential_inr, generated_at) VALUES (?, ?, ?, ?, NULL, 26, 24, 5000000, 180000, 0, 0, 7000, 200000, 195, 3, 0, 1)').run(businessId, d, 'Vandana', working);
  }
  db.prepare("INSERT INTO rm_day_target (business_id, plan_date, rm_name, is_working_day, day_note, working_days_in_month, working_days_left, monthly_target_inr, monthly_target_txns, mtd_txns, est_mtd_inr, daily_target_txns, daily_target_inr, csp_count, calls_planned, potential_inr, generated_at) VALUES (?, '2026-12-03', 'Amuda', 1, NULL, 26, 24, 1, 1, 0, 0, 3000, 1, 10, 0, 0, 1)").run(businessId);
  let i = 0;
  for (const [d, st] of [['2026-12-02', 'open'], ['2026-12-02', 'open'], ['2026-12-02', 'done'], ['2026-12-03', 'open'], ['2026-12-03', 'open'], ['2026-12-03', 'open']]) {
    i += 1;
    db.prepare("INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at) VALUES (?, ?, ?, 'Vandana', ?, ?, ?, 'urgent', 10, 100, 100, ?, '[]', 'hi', ?, 1)").run(`p${i}`, businessId, d, `C${i}`, `Csp ${i}`, i, JSON.stringify([`PMJJBY (life insurance): this CSP still needs 4 more this month (product agent, approved by the owner). Ask for 3 today.`]), st);
  }
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, rm_name, created_at, created_by, updated_at, updated_by) VALUES ('m1', ?, 'S1', 'Shop One', 'active', 'Vandana', 1, 's', 1, 's')").run(businessId);
  db.prepare("INSERT INTO src_daily (business_id, code, date, txn_count) VALUES (?, 'S1', '2026-12-02', 5600)").run(businessId);
  return { db, businessId };
}

test('the morning mail gives the RM their target, call count and first calls with the agent\'s reason, and a reply button', () => {
  const { db, businessId } = setup();
  const r = rmMails.build(db, businessId, Date.parse('2026-12-03T04:30:00Z'), { kind: 'morning', baseUrl: 'https://x.test/o' });
  assert.equal(r.mails.length, 1);
  const m = r.mails[0];
  assert.equal(m.email, 'vandana@example.com');
  assert.match(m.subject, /Your plan for Thursday 3 Dec: 3 calls, 14,197 transactions/);
  assert.ok(!/product agent, approved by the owner/.test(m.html), 'the call list is numbers only, no sentences');
  assert.match(m.html, /Target today: txns/);
  assert.match(m.html, /https:\/\/x\.test\/o\/api\/v1\/mail-reply\?t=/);
  assert.deepEqual(r.skipped.map((s) => s.rm), ['Amuda'], 'an RM with no address is skipped, never guessed');
  assert.match(r.skipped[0].why, /no email address/);
});

test('the noon mail reports yesterday: calls marked and not marked, transactions against target, and asks why', () => {
  const { db, businessId } = setup();
  const r = rmMails.build(db, businessId, NOW, { kind: 'noon', baseUrl: 'https://x.test/o' });
  const m = r.mails[0];
  assert.match(m.html, /Wednesday 2 Dec/);
  assert.match(m.html, /Planned: <b>3<\/b>\. Marked: <b>1<\/b>/);
  assert.match(m.html, /Not marked: 2/);
  assert.match(m.html, /Target <b>14,197<\/b>, actual <b>5,600<\/b> \(<b[^>]*>39%/, 'actual against her share of the team plan (all of it here: every CSP is hers)');
  assert.match(m.html, /Please tell me why/);
  assert.match(m.subject, /1 of 3 calls marked, transactions 39% of target/);
});

test('a reply link works once signed, is refused when altered or expired, and the reply lands in the leaders\' report', () => {
  const { db, businessId } = setup();
  const t = mailReply.sign({ b: businessId, a: 'rm', w: 'Vandana', k: 'rm_noon', d: '2026-12-02' }, NOW);
  assert.ok(mailReply.verify(t, NOW));
  assert.equal(mailReply.verify(t.slice(0, -2) + 'xx', NOW), null, 'a changed signature');
  const [body] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ b: businessId, a: 'rm', w: 'Amuda', k: 'rm_noon', d: '2026-12-02', exp: NOW + 1e9 })).toString('base64url');
  assert.equal(mailReply.verify(`${forged}.${t.split('.')[1]}`, NOW), null, 'a changed person');
  assert.equal(mailReply.verify(t, NOW + 4 * 86400e3), null, 'expired after 3 days');
  assert.equal(mailReply.store(db, 'nope', { text: 'x' }, NOW).status, 403);
  assert.equal(mailReply.store(db, t, { text: '' }, NOW).status, 422);
  const ok = mailReply.store(db, t, { text: 'Network was down in Patna', items: [{ q: 'Csp 1 (urgent)', a: 'Phone off <script>' }] }, NOW);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.saved, 2);
  src(db, businessId);
  const rep = report.build(db, businessId, NOW + 1000);
  assert.match(rep.html, /Replies received in the last 24 hours \(2\)/);
  assert.match(rep.html, /Network was down in Patna/);
  assert.ok(!/<script>/.test(rep.html), 'what people type is escaped before it goes into a mail');
});

function src(db, businessId) {
  db.prepare("INSERT INTO src_daily (business_id, code, date, txn_count) VALUES (?, 'S9', '2026-12-02', 100)").run(businessId);
}

test('the public reply page shows what to explain, accepts a reply with no login, and refuses a bad link', async () => {
  const http = require('node:http');
  const { db, businessId } = setup();
  const server = http.createServer(async (req, res) => { if (!(await mailReply.createHandler(db)(req, res))) res.writeHead(404).end(); });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}${mailReply.BASE_PATH}`;
  try {
    const t = mailReply.sign({ b: businessId, a: 'rm', w: 'Vandana', k: 'rm_noon', d: '2026-12-02' });
    const page = await fetch(`${base}?t=${encodeURIComponent(t)}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Hello Vandana/);
    assert.match(html, /<b>Csp 1<\/b>/, 'every call of the day is listed, with a status and a remarks box');
    assert.match(html, /placeholder="Remarks"/);
    assert.equal((await fetch(`${base}?t=garbage`)).status, 403);
    const post = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t, text: 'Phone network was down', items: [] }) });
    assert.equal(post.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_reply').get().n, 1);
    const bad = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: 'x.y', text: 'hi' }) });
    assert.equal(bad.status, 403);
  } finally {
    server.close();
  }
});


test('the morning mail lists EVERY call with the number to dial and a Remarks column, and the reply page saves the result and remark of each call onto the call itself', async () => {
  const { db, businessId } = setup();
  const m = rmMails.build(db, businessId, NOW, { kind: 'morning', baseUrl: 'https://x.test' }).mails.find((x) => x.rm === 'Vandana');
  const total = db.prepare("SELECT COUNT(*) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = 'Vandana'").get(businessId, '2026-12-03').n;
  assert.ok(m, 'Vandana has a mail');
  assert.equal((m.html.match(/<tr><td style="[^"]*text-align:right">\d+<\/td>/g) || []).length, total, 'one row per call, none left out');
  assert.match(m.html, />Remarks</);
  assert.match(m.html, /Record my calls and remarks/);

  const t = mailReply.sign({ b: businessId, a: 'rm', w: 'Vandana', k: 'rm_morning', d: '2026-12-03' });
  const ids = db.prepare("SELECT id FROM rm_daily_plan WHERE business_id = ? AND plan_date = '2026-12-03' AND rm_name = 'Vandana' ORDER BY rank").all(businessId).map((r) => r.id);
  const r = mailReply.store(db, t, { calls: [{ id: ids[0], status: 'done', note: 'Will push PMJJBY this week' }, { id: ids[1], status: 'unreachable', note: '' }, { id: ids[2], status: 'open', note: '' }, { id: 'not-a-call-of-hers', status: 'done', note: 'x' }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.calls_recorded, 2, 'a blank open row is skipped and a foreign id is refused');
  const rows = db.prepare('SELECT id, status, note FROM rm_daily_plan WHERE id IN (?, ?, ?)').all(ids[0], ids[1], ids[2]);
  const by = Object.fromEntries(rows.map((x) => [x.id, x]));
  assert.equal(by[ids[0]].status, 'done');
  assert.equal(by[ids[0]].note, 'Will push PMJJBY this week');
  assert.equal(by[ids[1]].status, 'unreachable');
  assert.equal(by[ids[2]].status, 'open');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_reply WHERE kind = 'rm_morning' AND topic IS NOT NULL").get().n, 1, 'only the call with a remark is shown to the leaders as a reply');
  // another RM's token cannot touch Vandana's calls
  const other = mailReply.sign({ b: businessId, a: 'rm', w: 'Amuda', k: 'rm_morning', d: '2026-12-03' });
  assert.equal(mailReply.store(db, other, { calls: [{ id: ids[2], status: 'done', note: 'sneaky' }] }).body.calls_recorded, 0);
});

test('the morning mail is the kiosk team report cut to the RM: her share of the same plan, yesterday plan against actual, month so far, today, and who to call', () => {
  const { db, businessId } = setup();
  // a second RM's CSP did a quarter of last month's transactions, so Vandana's share of the team plan is three quarters
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, rm_name, created_at, created_by, updated_at, updated_by) VALUES ('m2', ?, 'S2', 'Shop Two', 'active', 'Amuda', 1, 's', 1, 's')").run(businessId);
  db.prepare("INSERT INTO src_daily (business_id, code, date, txn_count, pmjjby) VALUES (?, 'S1', '2026-11-10', 300, 30), (?, 'S2', '2026-11-10', 100, 10)").run(businessId, businessId);
  db.prepare("UPDATE src_daily SET pmjjby = 2 WHERE code = 'S1' AND date = '2026-12-02'").run();
  const m = rmMails.build(db, businessId, Date.parse('2026-12-03T04:30:00Z'), { kind: 'morning', baseUrl: 'https://x.test' }).mails.find((x) => x.rm === 'Vandana');
  const plan = report.loadPlan('2026-12');
  const d2 = plan.days.find((d) => d.date === '2026-12-02');
  const d3 = plan.days.find((d) => d.date === '2026-12-03');
  const share = (v) => Math.round(v * 0.75).toLocaleString('en-IN');
  assert.match(m.html, /what was planned, and what your CSPs did/);
  assert.match(m.html, new RegExp(`Transactions</td><td[^>]*>${share(d2.txns)}</td><td[^>]*><b>5,600</b>`), 'yesterday: her share of the team plan against what her CSPs did');
  assert.match(m.html, new RegExp(`PMJJBY .life insurance.</td><td[^>]*>${share(d2.pmjjby)}</td><td[^>]*><b>2</b>`));
  assert.match(m.html, /The month so far/);
  assert.match(m.html, new RegExp(`Today, Thursday 3 Dec: your target[^]*Transactions</td><td[^>]*><b>${share(d3.txns)}</b>`));
  assert.match(m.html, /Your calls marked<\/td><td[^>]*>3<\/td><td[^>]*><b>1<\/b>/);
  assert.match(m.html, /Who to call today \(3\)/);
  assert.match(m.html, />Remarks</);
});
