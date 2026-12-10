'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const ExcelJS = require('exceljs');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const commission = require('..');
const { parseSheet } = require('../parse');

// Monday 2 Nov 2026, 12:00 IST: November has begun and has no data yet; October ended and its sheet has not come
const NOW = Date.parse('2026-11-02T06:30:00Z');
const NO_SOURCE = () => ({ sourceDb: null, sourceMeta: { error: 'none' } });
const csv = (text) => Buffer.from(text).toString('base64');
const OCT_SHEET = 'CSP Code,Product,Commission\nC1,APY,2000000\nC2,ABM,2200000\nC3,APY,1500000\nC4,ABM,1000000\nC5,APY,1400000\n';

function setup({ november = false } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const rm = { C1: 'Vandana', C2: 'Vandana', C3: 'Shiwani', C4: 'Shiwani', C5: 'Amuda' };
  for (const [code, name] of Object.entries(rm)) {
    const me = seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: `Csp ${code}`, phone_e164: `+9190000${code.replace(/\D/g, '').padStart(5, '0')}` });
    db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(name, me);
  }
  const detail = { latest_posted: 'Sep-26', band_pct: 4, backtest: { month: 'Sep-26', from: 'Aug-26', predicted_inr: 8270460, actual_inr: 8331188, error_pct: -0.73 }, months: [], stable_inr: 4_000_000, variable_inr: 4_300_000, month_weights: { 'Sep-26': 20, 'Oct-26': 20, 'Nov-26': 18, 'Dec-26': 21 } };
  db.prepare("INSERT INTO forecast_run (id, business_id, trigger, started_at, finished_at, status, detail) VALUES ('r1', ?, 'scheduled', ?, ?, 'completed', ?)").run(businessId, NOW - 3600e3, NOW - 3500e3, JSON.stringify(detail));
  const daily = db.prepare('INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, ?, ?, ?, ?, 1000, ?, 1100, ?, 1)');
  for (const [date, accrued] of [['2026-10-29', 7_900_000], ['2026-10-30', 8_100_000]]) {
    daily.run(businessId, 'Oct-26', date, 'business', 'business', accrued, 8_400_000);
    daily.run(businessId, 'Oct-26', date, 'rm', 'Vandana', accrued * 0.5, 4_200_000);
    daily.run(businessId, 'Oct-26', date, 'rm', 'Shiwani', accrued * 0.3, 2_500_000);
    daily.run(businessId, 'Oct-26', date, 'rm', 'Amuda', accrued * 0.2, 1_700_000);
  }
  daily.run(businessId, 'Sep-26', '2026-09-30', 'business', 'business', 8_270_460, 8_270_460);
  if (november) {
    daily.run(businessId, 'Nov-26', '2026-11-01', 'business', 'business', 250_000, 7_900_000);
    daily.run(businessId, 'Nov-26', '2026-11-01', 'rm', 'Vandana', 125_000, 3_950_000);
  }
  const fm = db.prepare('INSERT INTO forecast_month (business_id, month, level, node_key, estimate_inr, estimated_at, actual_inr, error_pct, actual_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  fm.run(businessId, 'Sep-26', 'business', 'business', 8270460, 1, 8331188, -0.73, 2);
  fm.run(businessId, 'Oct-26', 'business', 'business', 8_000_000, 5, null, null, null);
  fm.run(businessId, 'Oct-26', 'rm', 'Vandana', 4_000_000, 5, null, null, null);
  fm.run(businessId, 'Oct-26', 'rm', 'Shiwani', 2_400_000, 5, null, null, null);
  fm.run(businessId, 'Oct-26', 'rm', 'Amuda', 1_600_000, 5, null, null, null);
  // the daily SBI numbers: five CSPs, September and October
  const sd = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0)');
  for (const code of Object.keys(rm)) { sd.run(businessId, code, '2026-09-15', 1, 2, 3, 1, 100, 10000); sd.run(businessId, code, '2026-10-15', 2, 2, 1, 1, 90, 9000); sd.run(businessId, code, '2026-10-16', 1, 1, 0, 0, 90, 9000); }
  db.prepare("INSERT INTO csp_month_plan (business_id, month, csp_code, rm_name, usual_inr, share_inr, rps, target_txns, mtd_txns, mtd_source, days_left, per_day_txns, generated_at) VALUES (?, '2026-10', 'C1', 'Vandana', 1900000, 2000000, 5000, 400, 300, 'dashboard', 0, 0, 1)").run(businessId);
  return { db, businessId };
}

test('the page leads with the month that has begun: no data yet, so a starting estimate from the month before, scaled by the calendar, with every input shown', () => {
  const { db, businessId } = setup();
  const o = commission.overview(db, { businessId, nowMs: NOW, source: NO_SOURCE });
  assert.equal(o.current_month, 'Nov-26');
  assert.ok(o.starting, 'November has no day of data, so it has a starting estimate');
  // stable 4,000,000 + activity (8,000,000 - 4,000,000) x 18/20 = 7,600,000
  assert.equal(o.starting.estimate_inr, 7_600_000);
  assert.deepEqual(o.starting.from, { month: 'Oct-26', estimate_inr: 8_000_000, stable_inr: 4_000_000, activity_inr: 4_000_000, calendar_weight_before: 20, calendar_weight_now: 18, ratio: 0.9 });
  assert.equal(o.starting.band_pct, 6, 'the range is wider than a running month: nothing of it has been seen');
  assert.ok(o.starting.low_inr < o.starting.estimate_inr && o.starting.high_inr > o.starting.estimate_inr);
  assert.equal(o.starting.gap_to_target_inr, o.target_inr - 7_600_000);
  assert.ok(o.starting.by_rm.reduce((a, r) => a + r.estimate_inr, 0) > 7_000_000, 'the RM split is carried over from October, scaled');
});

test('October shows its activity against September, the plan result and the commission waiting for its sheet', () => {
  const { db, businessId } = setup();
  const o = commission.overview(db, { businessId, nowMs: NOW, source: NO_SOURCE });
  const s = o.previous.summary;
  assert.equal(s.month, 'Oct-26');
  assert.equal(s.previous_month, 'Sep-26');
  assert.equal(s.transactions.value, 900, '5 CSPs x (90 + 90)');
  assert.equal(s.transactions.previous, 500, '5 CSPs x 100 in September');
  assert.equal(s.transactions.change_pct, 80);
  assert.equal(s.active_csps, 5);
  assert.deepEqual(s.schemes.map((x) => [x.scheme, x.value, x.previous]), [['PMJDY', 5, 15], ['PMJJBY', 15, 5], ['PMSBY', 15, 10], ['APY', 5, 5]]);
  assert.deepEqual(s.by_rm.map((r) => [r.rm, r.csps, r.txns]), [['Vandana', 2, 360], ['Shiwani', 2, 360], ['Amuda', 1, 180]]);
  assert.deepEqual(s.plan, { csps: 1, target_txns: 400, done_txns: 300, done_pct: 75, target_inr: 2_000_000 });
  assert.equal(o.previous.commission.status, 'awaiting_actual');
  assert.equal(o.previous.commission.estimate_inr, 8_000_000);
});

test('October is waiting for its sheet, with the estimate that was frozen, and September shows how close the last estimate was', () => {
  const { db, businessId } = setup();
  const o = commission.overview(db, { businessId, nowMs: NOW, source: NO_SOURCE });
  assert.deepEqual(o.months.map((m) => m.month), ['Oct-26', 'Sep-26'], 'newest first');
  const oct = o.months[0];
  assert.equal(oct.status, 'awaiting_actual');
  assert.equal(oct.estimate_inr, 8_000_000);
  assert.equal(oct.actual_inr, null);
  assert.match(oct.frozen_note, /frozen/);
  assert.deepEqual(oct.by_rm.map((r) => [r.rm, r.estimate_inr, r.actual_inr]), [['Vandana', 4_000_000, null], ['Shiwani', 2_400_000, null], ['Amuda', 1_600_000, null]]);
  const sep = o.months[1];
  assert.equal(sep.status, 'posted');
  assert.equal(sep.error_pct, -0.73);
  assert.equal(sep.actual_source, 'sbi');
});

test('once November has data it is the running month with its own projection, and the starting estimate steps aside', () => {
  const { db, businessId } = setup({ november: true });
  const o = commission.overview(db, { businessId, nowMs: NOW, source: NO_SOURCE });
  assert.equal(o.starting, null);
  const nov = o.months.find((m) => m.month === 'Nov-26');
  assert.equal(nov.status, 'running');
  assert.equal(nov.projected_inr, 7_900_000);
  assert.equal(nov.gap_to_target_inr, o.target_inr - 7_900_000);
});

test('a sheet is read by its headings, with the amounts cleaned, totals rows skipped and the mapping shown', async () => {
  const p = await parseSheet(Buffer.from('Monthly commission report\nCSP Code,Product,Commission (Rs),Month\nC1,APY,"1,200.50",Oct-26\nC1,PMSBY,300,Oct-26\nC2,APY,"(100)",Oct-26\nTotal,,1400.50,\n'), 'oct.csv');
  assert.equal(p.ok, true);
  assert.deepEqual(p.mapping, { code: 'CSP Code', commission: 'Commission (Rs)', product: 'Product', month: 'Month' });
  assert.equal(p.rows.length, 3);
  assert.equal(p.total_inr, 1400.5, 'the bracketed amount is a minus, and the Total row is not counted again');
  assert.deepEqual(p.months, ['Oct-26']);
  assert.equal(p.products[0].product, 'APY');
  const bad = await parseSheet(Buffer.from('Name,Phone\nA,1\n'), 'x.csv');
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.headings, ['Name', 'Phone'], 'it says which headings it saw');
});

test('an Excel sheet works the same way as a CSV', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Oct');
  ws.addRow(['BC Code', 'Commission Type', 'Commission Amount']);
  ws.addRow(['C1', 'APY', 1000]);
  ws.addRow(['C3', 'AVERAGE BALANCE MAINTENANCE', 2500.25]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const p = await parseSheet(buf, 'oct.xlsx');
  assert.equal(p.ok, true);
  assert.equal(p.total_inr, 3500.25);
  assert.deepEqual(p.mapping, { code: 'BC Code', commission: 'Commission Amount', product: 'Commission Type', month: null });
});

test('the preview sets the sheet beside the estimate for the business and for each RM, and saves nothing', async () => {
  const { db, businessId } = setup();
  const p = await commission.preview(db, { businessId, filename: 'oct.csv', data: csv(OCT_SHEET), month: 'Oct-26' });
  assert.equal(p.ok, true);
  assert.equal(p.total_inr, 8_100_000);
  assert.equal(p.estimate_inr, 8_000_000);
  assert.equal(p.error_pct, -1.23, 'the estimate was 1.2% below the real figure');
  assert.deepEqual(p.by_rm.map((r) => [r.rm, r.actual_inr, r.estimate_inr, r.error_pct]), [['Vandana', 4_200_000, 4_000_000, -4.76], ['Shiwani', 2_500_000, 2_400_000, -4], ['Amuda', 1_400_000, 1_600_000, 14.29]]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM commission_sheet').get().n, 0, 'a preview saves nothing');
  const noMonth = await commission.preview(db, { businessId, filename: 'oct.csv', data: csv(OCT_SHEET) });
  assert.equal(noMonth.ok, false);
  assert.match(noMonth.error, /which month/);
});

test('accepting the sheet records the actual and the error for the business and each RM; October then reads as posted, from the sheet; a newer sheet replaces it', async () => {
  const { db, businessId } = setup();
  const r = await commission.accept(db, { businessId, filename: 'oct.csv', data: csv(OCT_SHEET), month: 'Oct-26', actor: 'op@eko', nowMs: NOW });
  assert.equal(r.saved, true);
  const o = commission.overview(db, { businessId, nowMs: NOW, source: NO_SOURCE });
  const oct = o.months.find((m) => m.month === 'Oct-26');
  assert.equal(oct.status, 'posted');
  assert.equal(oct.actual_inr, 8_100_000);
  assert.equal(oct.error_pct, -1.23);
  assert.equal(oct.actual_source, 'sheet');
  assert.equal(oct.sheet.filename, 'oct.csv');
  assert.deepEqual(oct.products.map((p) => [p.product, p.inr]), [['APY', 4_900_000], ['ABM', 3_200_000]]);
  assert.deepEqual(oct.by_rm.map((x) => [x.rm, x.actual_inr, x.error_pct]), [['Vandana', 4_200_000, -4.76], ['Shiwani', 2_500_000, -4], ['Amuda', 1_400_000, 14.29]]);
  assert.equal(o.previous.commission.actual_inr, 8_100_000, 'the October summary picks the actual up');
  await commission.accept(db, { businessId, filename: 'oct-corrected.csv', data: csv(OCT_SHEET.replace('2000000', '2100000')), month: 'Oct-26', actor: 'op@eko', nowMs: NOW + 1000 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM commission_sheet WHERE status = 'active'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM commission_sheet WHERE status = 'replaced'").get().n, 1);
  assert.equal(commission.overview(db, { businessId, nowMs: NOW, source: NO_SOURCE }).months.find((m) => m.month === 'Oct-26').actual_inr, 8_200_000);
});

test('the page is for operators and admins only, and a path the server does not hand over is not matched', async () => {
  const { db, businessId } = setup();
  const handle = commission.createHandler(db);
  const call = async (method, path, auth, body) => {
    const res = { status: null, body: '', writeHead(s) { this.status = s; return this; }, end(b) { this.body = b; } };
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, url: `${path}?businessId=${businessId}`, auth });
    await handle(req, res);
    return { status: res.status, body: res.body ? JSON.parse(res.body) : null };
  };
  assert.equal(commission.matches('/api/v1/commission'), true);
  assert.equal(commission.matches('/api/v1/commission/sheet'), true);
  assert.equal(commission.matches('/api/v1/commission/other'), false);
  assert.equal((await call('GET', '/api/v1/commission', null)).status, 401);
  assert.equal((await call('GET', '/api/v1/commission', { role: 'standard_user', userId: 'u' })).status, 403);
  const ok = await call('GET', '/api/v1/commission', { role: 'operator', userId: 'op' });
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.months));
  const up = await call('POST', '/api/v1/commission/sheet/preview', { role: 'operator', userId: 'op' }, { businessId, filename: 'a.csv', data: csv('Nope,Nada\n1,2\n'), month: 'Oct-26' });
  assert.equal(up.status, 200, 'a sheet that cannot be read is an answer, not a failed request');
  assert.equal(up.body.ok, false);
  assert.deepEqual(up.body.headings, ['Nope', 'Nada']);
});

test('when the month changes the page rolls over by itself: December leads, November becomes the summary, and October stays visible while its sheet is still missing', () => {
  const { db, businessId } = setup();
  // November is over by 2 Dec: it has its days, a frozen estimate, and the run knows the weight of December
  const daily = db.prepare('INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, ?, ?, ?, ?, 1000, ?, 1100, ?, 1)');
  daily.run(businessId, 'Nov-26', '2026-11-30', 'business', 'business', 8_100_000, 8_100_000);
  db.prepare("INSERT INTO forecast_month (business_id, month, level, node_key, estimate_inr, estimated_at) VALUES (?, 'Nov-26', 'business', 'business', 8_100_000, 5)").run(businessId);
  const sd = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 1, 1, 1, 1, 0, 80, 8000, 0)');
  sd.run(businessId, 'C1', '2026-11-10');
  const DEC = Date.parse('2026-12-02T06:30:00Z');
  const o = commission.overview(db, { businessId, nowMs: DEC, source: NO_SOURCE });
  assert.equal(o.current_month, 'Dec-26');
  assert.ok(o.starting, 'December has no data yet, so it has a starting estimate');
  assert.equal(o.starting.from.month, 'Nov-26', 'it starts from November now');
  assert.equal(o.starting.from.ratio, 1.167, 'December 21 against November 18');
  assert.equal(o.previous.month, 'Nov-26', 'November is the summary');
  assert.equal(o.previous.commission.status, 'awaiting_actual');
  assert.equal(o.previous.summary.month, 'Nov-26');
  assert.deepEqual(o.awaiting.map((m) => m.month), ['Oct-26'], 'October is not forgotten: it is still waiting for its sheet');
  assert.equal(o.awaiting[0].estimate_inr, 8_000_000);
});

test('SBI\'s "CSP wise, transaction type wise" layout is read: the transaction type is the product, and the amounts are the Commission column, not the counts', async () => {
  const csv = 'Circle,Circle Name,BC Code,CSP Code,CSP Name,Transaction Type,Num Txns / Avg Bal,Commission\n'
    + '2,Mumbai,1A85,1A850367,Balaso,AVERAGE BALANCE MAINTENANCE,5582.82,7711.27\n'
    + '2,Mumbai,1A85,1A850367,Balaso,AEPS ONUS WITHDRAWAL,117,1448\n'
    + '2,Mumbai,1A85,1A850400,Chand,AEPS ONUS WITHDRAWAL,10,100\n';
  const p = await parseSheet(Buffer.from(csv), 'oct.csv');
  assert.equal(p.ok, true);
  assert.equal(p.mapping.product, 'Transaction Type');
  assert.equal(p.mapping.commission, 'Commission');
  assert.equal(p.csps, 2);
  assert.ok(Math.abs(p.total_inr - 9259.27) < 0.01);
  assert.deepEqual(p.products.map((x) => x.product), ['AVERAGE BALANCE MAINTENANCE', 'AEPS ONUS WITHDRAWAL']);
  assert.equal(p.products[1].inr, 1548);
});
