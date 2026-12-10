'use strict';

// Ask, with the rack server's csp_data.db available: scheme counts compared with the same dates
// last month (and whether the gap is reachable), zero-transaction days, which business lines
// stopped, and a per-CSP projection for the month.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../jobs/__tests__/helpers');
const usersRepository = require('../../users/repository');
const password = require('../../users/password');
const controller = require('../controller');
const cspFacts = require('../cspFacts');

const NOW = Date.parse('2026-10-07T07:00:00Z'); // 7 Oct 2026, 12:30 IST; daily data runs to 6 Oct
const REF = '1A850247';

function days(ym, n) {
  return Array.from({ length: n }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
}

function source() {
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE csp_master (code TEXT, rm_name TEXT)');
  s.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL, txns INT)');
  s.exec('CREATE TABLE daily_ftd (code TEXT, date TEXT, pmjdy INT, pmjjby INT, pmsby INT, apy INT, passbook INT, matm INT, txn_count INT, txn_gtv REAL)');
  s.exec('CREATE TABLE monthly_targets (code TEXT, month TEXT, pmjdy INT, pmjjby INT, pmsby INT, apy INT, passbook INT, matm INT, comm_target REAL)');
  s.exec('CREATE TABLE transaction_details (code TEXT, month TEXT, txn_type TEXT, txn_count INT, txn_gtv REAL)');
  s.prepare('INSERT INTO csp_master VALUES (?, ?)').run(REF, 'Vandana');
  for (const m of ['Jun-26', 'Jul-26', 'Aug-26']) {
    s.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, 0)').run(REF, m, 'AVERAGE BALANCE MAINTENANCE', 1000);
    s.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, 0)').run(REF, m, 'AEPS ONUS WITHDRAWAL', 3000);
  }
  const f = s.prepare('INSERT INTO daily_ftd VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 0)');
  // Jun-Sep: 10 transactions a day and one PMSBY on the 2nd of each month, so "same dates last month" has an answer
  for (const [ym, n] of [['2026-06', 30], ['2026-07', 31], ['2026-08', 31], ['2026-09', 30]]) {
    for (const d of days(ym, n)) f.run(REF, d, 0, 0, d.endsWith('-02') ? 1 : 0, 0, 10);
  }
  // October 1-6: two quiet days (no transactions), 2 PMSBY and 1 PMJDY done
  for (const [d, t, ms, jd] of [['2026-10-01', 10, 1, 0], ['2026-10-02', 0, 0, 0], ['2026-10-03', 10, 1, 1], ['2026-10-04', 0, 0, 0], ['2026-10-05', 10, 0, 0], ['2026-10-06', 10, 0, 0]]) f.run(REF, d, jd, 0, ms, 0, t);
  s.prepare('INSERT INTO monthly_targets VALUES (?, ?, 5, 4, 20, 3, 0, 0, 0)').run(REF, 'Oct-26');
  const td = (m, t, n) => s.prepare('INSERT INTO transaction_details VALUES (?, ?, ?, ?, 0)').run(REF, m, t, n);
  td('Sep-26', 'AEPS WITHDRAWAL', 100);
  td('Sep-26', 'MONEY TRANSFER', 40);
  td('Oct-26', 'AEPS WITHDRAWAL', 28); // 6 days of 30: expected ~20 -> healthy
  // MONEY TRANSFER: expected ~8 by now, did 0 -> stopped
  return { sourceDb: s, sourceMeta: { mtimeMs: 1 } };
}

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const id = seedMicroEntrepreneur(db, businessId, { external_ref: REF, full_name: 'Gajender Singh', phone_e164: '+919034258428' });
  db.prepare("UPDATE micro_entrepreneur SET rm_name = 'Vandana' WHERE id = ?").run(id);
  usersRepository.create(db, { id: 'rm-1', businessId, role: 'rm', email: 'rm.v@x', passwordHash: password.hash('x'), actorId: 'seed', rmName: 'Vandana' });
  db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator, growth_pct, delta, status, provisional, rank_in_parent, sibling_count, child_count, computed_at)
     VALUES (?, 'commission', 'Aug-26', 'csp', ?, ?, 'd', 'Vandana', 3000, 4000, 4000, -25, -1000, 'degrow', 0, 5, 10, 0, 1)`
  ).run(businessId, REF, REF);
  return { db, businessId, rm: { role: 'rm', userId: 'rm-1', businessId } };
}

const ask = (ctx, question) => controller.ask({ ...ctx, nowMs: NOW, openSource: source }, { question }).body;
const text = (r) => r.answer.flatMap((s) => [s.heading, ...s.lines]).join(' | ');

test('windows: this month so far versus the SAME day range last month, with days left', () => {
  const w = cspFacts.windows(source().sourceDb);
  assert.deepEqual(w.mtd, ['2026-10-01', '2026-10-06']);
  assert.deepEqual(w.lmtd, ['2026-09-01', '2026-09-06']);
  assert.equal(w.cur_month, 'Oct-26');
  assert.equal(w.prev_month, 'Sep-26');
  assert.equal(w.days_remaining, 25);
});

test('a scheme gap is judged against the pace actually kept: reachable, a stretch, or not realistic', () => {
  const r = cspFacts.productRow;
  assert.equal(r(5, 8, 0, 10, 20).feasibility, 'no target set');
  assert.equal(r(25, 8, 25, 10, 20).feasibility, 'target already met');
  assert.match(r(10, 8, 25, 0, 20).feasibility, /month is over/);
  assert.match(r(10, 8, 40, 10, 20).feasibility, /not realistic at this pace — it needs 3 a day against 0.5 so far/);
  assert.match(r(10, 8, 25, 10, 5).feasibility, /a stretch|reachable|not realistic/);
  assert.equal(r(20, 8, 30, 10, 10).feasibility, 'reachable at about the current pace');
});

test('"pmsby apy pmjdy" answers with so-far, the same dates last month, the target, the gap and a verdict', () => {
  const { db, rm } = setup();
  const t = text(ask({ db, auth: rm }, 'Gajender Singh pmsby apy pmjdy kitna hua'));
  // PMSBY: 2 so far, 1 on the same dates last month (Sep 1-6 has the 2nd), target 20 -> 18 to go
  assert.match(t, /PMSBY: 2 so far \(1 by the same date last month\), target 20, 18 to go — /);
  assert.match(t, /PMJDY: 1 so far \(0 by the same date last month\), target 5, 4 to go/);
  assert.match(t, /APY: 0 so far \(0 by the same date last month\), target 3, 3 to go/);
  assert.match(t, /25 days left in Oct-26/);
  assert.match(t, /not realistic at this pace|a stretch|reachable at about the current pace|needs/);
});

test('transactions: like-for-like with last month and the quiet days', () => {
  const { db, rm } = setup();
  const t = text(ask({ db, auth: rm }, 'Gajender Singh ne is mahine kitne transaction kiye'));
  assert.match(t, /Same dates last month \(1 to 6 Sep-26\) they did 60; so far this month 40/);
  assert.match(t, /2 days with no transaction this month so far \(0 in the same days last month\)/);
});

test('earnings: which business lines stopped, compared over the same number of days', () => {
  const { db, rm } = setup();
  const t = text(ask({ db, auth: rm }, 'Gajender Singh ki kamai kam kyun hui'));
  assert.match(t, /Stopped doing \(compared with Sep-26, same number of days\): money transfer \(was 40 a month\)/);
  assert.ok(!/aeps withdrawal \(was/.test(t), 'a line that kept its pace is not reported as stopped');
});

test('projection: counted so far, month-end estimate with a range, and the honest note', () => {
  const { db, rm } = setup();
  const r = ask({ db, auth: rm }, 'Gajender Singh is mahine kitna kamayenge month end tak');
  const t = text(r);
  assert.match(t, /For Oct-26: about ₹[\d,]+ counted so far \(day 6 of 31\) and on course for about ₹[\d,]+ by month end — likely ₹[\d,]+ to ₹[\d,]+/);
  assert.match(t, /Their usual is ₹4,000 a month; Aug-26 \(latest SBI has posted\) was ₹3,000/);
  assert.match(t, /SBI posts the real figure about a month later/);
  // month-end figure is the stable part (1,000) plus activity scaled by the pace: it must sit between zero activity and a full normal month
  const projected = Number(/on course for about ₹([\d,]+)/.exec(t)[1].replace(/,/g, ''));
  assert.ok(projected > 1000 && projected < 4000, `projected ${projected}`);
});

test('every answer carries the facts it was built from, so a figure can be traced', () => {
  const { db, rm } = setup();
  const r = ask({ db, auth: rm }, 'tell me about Gajender Singh');
  assert.equal(r.kind, 'csp');
  assert.deepEqual(r.facts.commission, { month: 'Aug-26', earned: 3000, usual: 4000, status: 'degrow', rank: 5, of: 10 });
  assert.equal(r.facts.schemes.pmsby.mtd, 2);
  assert.deepEqual(r.facts.zero_days, ['2026-10-02', '2026-10-04']);
  assert.ok(r.facts.projection.projected > 0);
  assert.match(r.data_note, /counted through 2026-10-06/);
  assert.match(r.data_note, /not posted yet is unknown, not zero/);
});

test('without the source database it still answers from TARA\'s own data and says nothing it cannot back', () => {
  const { db, rm } = setup();
  const r = controller.ask({ db, auth: rm, nowMs: NOW, openSource: () => ({ sourceDb: null }) }, { question: 'Gajender Singh pmsby' }).body;
  assert.equal(r.kind, 'csp');
  assert.ok(!/same date last month/.test(text(r)));
});
