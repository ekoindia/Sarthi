'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../entities/jobs/db');
const pp = require('..');

// A small stand-in for the rack's csp_data.db. Two partners; days 1-21 of October (latest data 21 Oct) and 1-30 of September.
//   A1: 2 APY, 4 PMJJBY, 20 transactions a day in September; in October 1 APY, 4 PMJJBY, 20 transactions
//   A2: 1 APY, 1 PMJJBY, 10 transactions a day in September; nothing in October
function makeSource() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-'));
  const file = path.join(dir, 'csp_data.db');
  const s = new DatabaseSync(file);
  s.exec(`CREATE TABLE daily_ftd (code TEXT, date TEXT, pmjjby INT, pmsby INT, pmjdy INT, apy INT, passbook INT, txn_count INT, txn_gtv REAL, matm INT);
          CREATE TABLE monthly_targets (code TEXT, month TEXT, pmjjby INT, pmsby INT, pmjdy INT, apy INT, passbook INT, rd INT, fd INT, matm INT, comm_target REAL, updated_at TEXT);
          CREATE TABLE monthly_achievements (code TEXT, month TEXT, pmjjby INT, pmsby INT, pmjdy INT, apy INT, passbook INT, rd INT, fd INT, matm INT, txn_count INT, txn_gtv REAL, commission REAL, updated_at TEXT);
          CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, txns INT, commission REAL, updated_at TEXT);
          CREATE TABLE csp_master (code TEXT, name TEXT, category TEXT, rm_name TEXT, district TEXT, branch_code TEXT, branch_name TEXT, state TEXT, mobile TEXT, circle TEXT, updated_at TEXT);`);
  const ins = s.prepare('INSERT INTO daily_ftd VALUES (?,?,?,?,?,?,?,?,?,?)');
  const day = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  for (let d = 1; d <= 30; d += 1) { ins.run('A1', day(2026, 9, d), 4, 0, 0, 2, 0, 20, 1000, 0); ins.run('A2', day(2026, 9, d), 1, 0, 0, 1, 0, 10, 500, 0); }
  for (let d = 1; d <= 21; d += 1) ins.run('A1', day(2026, 10, d), 4, 0, 0, 1, 0, 20, 1000, 0);
  s.exec("INSERT INTO monthly_targets VALUES ('A1','Oct-26',100,0,0,60,0,5,0,0,0,''), ('A2','Oct-26',50,0,0,40,0,0,0,0,0,'')");
  s.exec("INSERT INTO monthly_achievements VALUES ('A1','Oct-26',84,0,0,21,0,2,0,0,0,0,0,''), ('A2','Oct-26',0,0,0,0,0,1,0,0,0,0,0,'')");
  // September's published commission: 9,000 + 90 of penalty that must not count => 9,000 over 900 transactions = 10 a transaction
  s.exec("INSERT INTO bc_products VALUES ('A1','Sep-26','AEPS',500,6000,''), ('A2','Sep-26','MONEY TRANSFER',300,3000,''), ('A1','Sep-26','PENALTY X',1,90,'')");
  s.exec("INSERT INTO csp_master (code, name, rm_name) VALUES ('A1','Asha','Vandana'), ('A2','Bhola','Amuda')");
  s.close();
  return file;
}

function appDb() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b3']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  const me = (id, biz, ref) => db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 'x', ?, 'x')").run(id, biz, ref, ref, t, t);
  me('m1', 'b1', 'A1'); me('m2', 'b1', 'A2'); me('m3', 'b3', 'Z9'); // b3's partner is not in this database
  return db;
}
const get = (r, k) => r.items.find((i) => i.key === k);

test('every product is listed with target, so far, same days last month, pace, projection and what it would take (calendar days, as the daily dashboard)', () => {
  const r = pp.build(appDb(), { businessId: 'b1', sourcePath: makeSource() });
  assert.equal(r.available, true);
  assert.equal(r.as_of, '2026-10-21');
  assert.deepEqual(r.days, { elapsed: 21, left: 10, in_month: 31, last_month: 30 });
  assert.deepEqual(r.items.map((i) => i.key), ['pmjjby', 'pmsby', 'pmjdy', 'apy', 'passbook', 'matm', 'txn_count', 'txn_gtv', 'rd', 'fd']);
  const apy = get(r, 'apy');
  assert.equal(apy.target, 100);
  assert.equal(apy.mtd, 21);
  assert.equal(apy.same_days_last_month, 63);
  assert.equal(apy.prev_month_total, 90);
  assert.equal(apy.vs_same_days_pct, -66.7);
  assert.deepEqual(apy.pace, { month: 1, last7: 1, last_month: 3 });
  assert.equal(apy.projected, 31, '21 so far / 21 days x 31 days');
  assert.equal(apy.pct_of_target, 31);
  assert.equal(apy.needed_per_day, 7.9, '(100 - 21) / 10 days left');
  assert.equal(apy.active_partners, 1);
  assert.equal(apy.active_partners_same_days_last_month, 2);
  assert.equal(apy.trend, 'down');
  assert.equal(apy.status, 'behind');
  const rd = get(r, 'rd');
  assert.equal(rd.has_daily, false);
  assert.equal(rd.mtd, 3);
});

test('the commission projection follows the daily dashboard exactly: rate from the last published month without penalties, transactions from the daily numbers', () => {
  const r = pp.build(appDb(), { businessId: 'b1', sourcePath: makeSource() });
  const c = r.commission;
  assert.equal(c.available, true);
  assert.equal(c.last_bc_month, 'Sep-26');
  assert.equal(c.last_month_commission_actual, 9000, 'the penalty line is left out');
  assert.equal(c.last_month_txns_actual, 900);
  assert.equal(c.commission_per_txn_last_month, 10);
  assert.equal(c.this_month_txns_so_far, 420);
  assert.equal(c.projected_full_month_txns, 620, '420 / 21 x 31');
  assert.equal(c.projected_commission_this_month, 6200);
  assert.equal(c.pct_change_vs_last_month_actual, -31.1);
  assert.equal(c.same_day_window_last_month_txns, 630);
  assert.equal(c.pace_pct_change_vs_same_window_last_month, -33.3);
  assert.equal(c.estimated_commission_earned_so_far, 4200);
  assert.equal(c.days_remaining, 10);
  assert.equal(c.current_daily_transaction_pace, 20);
  assert.match(c.feasibility, /Not realistically achievable|stretch|Achievable/i);
  assert.ok(c.method.includes('÷ day of the month'));
  assert.ok(c.caveat.includes('not a bank-confirmed figure'));
});

test('the pace basis changes only the projection; last month and last 7 days are real alternatives', () => {
  const db = appDb();
  const src = makeSource();
  const ref = get(pp.build(db, { businessId: 'b1', basis: 'reference', sourcePath: src }), 'apy');
  const last = get(pp.build(db, { businessId: 'b1', basis: 'lastmonth', sourcePath: src }), 'apy');
  const l7 = get(pp.build(db, { businessId: 'b1', basis: 'last7', sourcePath: src }), 'apy');
  assert.equal(ref.mtd, last.mtd);
  assert.equal(last.projected, 51, '21 + last month\'s 3 a day x 10 days');
  assert.equal(l7.projected, 31, 'a steady October: the last 7 days equal the month so far');
  assert.equal(pp.route({ db, actor: { role: 'operator', userId: 'o' }, sourcePath: src }, { businessId: 'b1', basis: 'nonsense' }).body.basis, 'reference', 'an unknown basis falls back to the daily dashboard way');
});

test('the detail of one product: cumulative days this and last month, who slowed and who went quiet', () => {
  const d = pp.build(appDb(), { businessId: 'b1', product: 'apy', sourcePath: makeSource() }).detail;
  assert.equal(d.this_month.length, 21);
  assert.equal(d.this_month[20], 21);
  assert.equal(d.last_month[20], 63);
  assert.equal(d.went_quiet_count, 1);
  assert.equal(d.went_quiet[0].name, 'Bhola');
  assert.equal(d.slowed[0].name, 'Asha', 'both dropped by 21; the one who sold more before comes first');
  assert.equal(d.slowed[0].drop, 21);
  assert.equal(d.top_now[0].name, 'Asha');
});

test('a business whose partners are not in this database gets a plain "no numbers", never someone else\'s', () => {
  const r = pp.build(appDb(), { businessId: 'b3', sourcePath: makeSource() });
  assert.equal(r.available, false);
  assert.match(r.reason, /no daily product numbers for this business/);
});

test('access: only operators and business admins; an unreadable source is said plainly', () => {
  const db = appDb();
  assert.equal(pp.route({ db, actor: null }, {}).status, 401);
  assert.equal(pp.route({ db, actor: { role: 'standard_user', userId: 'u' } }, { businessId: 'b1' }).status, 403);
  assert.equal(pp.route({ db, actor: { role: 'operator', userId: 'o' } }, {}).status, 400);
  assert.equal(pp.route({ db, actor: { role: 'operator', userId: 'o' } }, { businessId: 'nope' }).status, 404);
  const gone = pp.route({ db, actor: { role: 'operator', userId: 'o' }, sourcePath: '/nonexistent/x.db' }, { businessId: 'b1' });
  assert.equal(gone.status, 200);
  assert.equal(gone.body.available, false);
});

test('a day with transactions but no scheme at all is reported as a hole in the data', () => {
  const src = makeSource();
  const s = new DatabaseSync(src);
  s.exec("UPDATE daily_ftd SET pmjjby = 0, apy = 0 WHERE date = '2026-09-04'");
  s.close();
  assert.equal(pp.build(appDb(), { businessId: 'b1', sourcePath: src }).data_gaps.last_month, 1);
});
