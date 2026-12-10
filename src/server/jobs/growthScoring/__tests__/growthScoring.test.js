'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness } = require('../../../entities/jobs/__tests__/helpers');
const scoring = require('../scoring');
const { runGrowthScoring, listNodes, openEscalations, latestRun } = require('../runner');
const { createScheduler } = require('../scheduler');
const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');

const idx = scoring.parseMonth;

test('month labels round-trip and garbage is rejected', () => {
  assert.equal(scoring.monthLabel(idx('Oct-26')), 'Oct-26');
  assert.equal(idx('2026-10'), null);
  assert.equal(idx('Foo-26'), null);
  assert.ok(idx('Jan-27') === idx('Dec-26') + 1);
});

test('baseline: median of 3 closed months; short or dormant history falls back to the last closed month', () => {
  const rev = new Map([[1, 100], [2, 300], [3, 200], [4, 0]]);
  assert.equal(scoring.baselineFor(rev, [3, 2, 1]), 200); // median(200,300,100)
  assert.equal(scoring.baselineFor(rev, [3, 2]), 200); // only 2 months -> last closed
  assert.equal(scoring.baselineFor(rev, [4, 3, 2]), 0); // dormant month in window -> last closed (0)
  assert.equal(scoring.baselineFor(rev, []), 0);
});

test('status needs BOTH the 2% band and the Rs 250 materiality', () => {
  assert.equal(scoring.statusFor(1030, 1000), 'stable'); // +3% but only Rs 30
  assert.equal(scoring.statusFor(10300, 10000), 'grow'); // +3% and Rs 300
  assert.equal(scoring.statusFor(10200, 10000), 'stable'); // exactly +2% is inside the band
  assert.equal(scoring.statusFor(12000, 10000), 'grow');
  assert.equal(scoring.statusFor(8000, 10000), 'degrow');
  assert.equal(scoring.statusFor(9900, 10000), 'stable');
  // materiality is per metric: 30 fewer transactions is real, 30 fewer rupees is not
  assert.equal(scoring.statusFor(70, 100, 10), 'degrow');
  assert.equal(scoring.statusFor(70, 100), 'stable');
});

function fixture() {
  const csps = [
    { code: 'A', name: 'Asha', rm_name: 'Ravi', district: 'Lko', circle: 'Lucknow' },
    { code: 'B', name: 'Bala', rm_name: 'Ravi', district: 'Lko', circle: 'Lucknow' },
    { code: 'C', name: 'Chand', rm_name: 'Sita', district: 'Gkp', circle: 'Lucknow' },
  ];
  const m = (a, b, c, d) => new Map([[idx('Jun-26'), a], [idx('Jul-26'), b], [idx('Aug-26'), c], [idx('Sep-26'), d]]);
  const history = new Map([
    ['A', m(1000, 1000, 1000, 2000)], // grows
    ['B', m(5000, 5000, 5000, 2000)], // falls
    ['C', m(3000, 3000, 3000, 3000)], // flat
  ]);
  const datasetMonths = [idx('Jun-26'), idx('Jul-26'), idx('Aug-26'), idx('Sep-26')];
  return { csps, history, datasetMonths };
}

test('closed month: per-CSP status, parent roll-up from sums, ranks by growth %', () => {
  const { csps, history, datasetMonths } = fixture();
  const rows = scoring.scoreMonth({ csps, history, datasetMonths, month: idx('Sep-26'), openMonthIdx: idx('Oct-26') });
  const get = (level, key) => rows.find((r) => r.level === level && r.node_key === key);

  assert.equal(get('csp', 'A').status, 'grow');
  assert.equal(get('csp', 'B').status, 'degrow');
  assert.equal(get('csp', 'C').status, 'stable');
  assert.equal(get('csp', 'A').provisional, 0);

  // Ravi = A+B: revenue 4000 vs baseline 6000 -> degrow, from the SUMS not the children
  assert.equal(get('rm', 'Ravi').revenue, 4000);
  assert.equal(get('rm', 'Ravi').baseline, 6000);
  assert.equal(get('rm', 'Ravi').status, 'degrow');
  assert.equal(get('business', 'business').revenue, 7000);
  assert.equal(get('district', 'Lucknow/Lko').child_count, 2);

  // ranked among siblings in the same district
  assert.equal(get('csp', 'A').rank_in_parent, 1);
  assert.equal(get('csp', 'B').rank_in_parent, 2);
  assert.equal(get('csp', 'B').sibling_count, 2);
});

test('open month is compared against the baseline scaled to elapsed days, and marked provisional', () => {
  const { csps, history, datasetMonths } = fixture();
  history.get('C').set(idx('Oct-26'), 1500); // half of the 3000 baseline, half the month gone
  datasetMonths.push(idx('Oct-26'));
  const rows = scoring.scoreMonth({ csps, history, datasetMonths, month: idx('Oct-26'), openMonthIdx: idx('Oct-26'), fraction: 0.5 });
  const c = rows.find((r) => r.level === 'csp' && r.node_key === 'C');
  assert.equal(c.provisional, 1);
  assert.equal(c.comparator, 1500);
  assert.equal(c.status, 'stable');
});

test('a CSP with no mapping lands under "Unmapped" instead of vanishing', () => {
  const rows = scoring.scoreMonth({
    csps: [{ code: 'Z', name: 'Z', rm_name: '', district: null, circle: null }],
    history: new Map(), datasetMonths: [idx('Sep-26')], month: idx('Sep-26'), openMonthIdx: idx('Oct-26'),
  });
  assert.equal(rows.find((r) => r.level === 'rm').node_key, 'Unmapped');
  assert.equal(rows.find((r) => r.level === 'circle').node_key, 'Unmapped');
});

test('tripwire needs two consecutive Degrow months', () => {
  assert.equal(scoring.tripwire(['degrow', 'degrow']), true);
  assert.equal(scoring.tripwire(['degrow', 'stable']), false);
  assert.equal(scoring.tripwire(['degrow']), false);
});

// ---- runner against a fake csp_data.db ----

// commission rows: [code, month, product, commission]; days: [code, 'YYYY-MM-DD', txn]
function fakeSource({ codes = ['A', 'B'], commission = [], days = [] }) {
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE csp_master (code TEXT, name TEXT, rm_name TEXT, district TEXT, circle TEXT)');
  s.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL)');
  s.exec('CREATE TABLE daily_ftd (code TEXT, date TEXT, txn_count INT)');
  for (const c of codes) s.prepare('INSERT INTO csp_master VALUES (?,?,?,?,?)').run(c, `CSP ${c}`, 'Ravi', 'Lko', 'Lucknow');
  for (const r of commission) s.prepare('INSERT INTO bc_products VALUES (?,?,?,?)').run(...r);
  for (const r of days) s.prepare('INSERT INTO daily_ftd VALUES (?,?,?)').run(...r);
  return { sourceDb: s, sourceMeta: { mtimeMs: 1 } };
}

const NOW = Date.parse('2026-10-16T08:00:00Z');

function commissionRows(bSep) {
  const rows = [];
  for (const m of ['May-26', 'Jun-26', 'Jul-26']) rows.push(['A', m, 'AEPS', 1000], ['B', m, 'AEPS', 5000]);
  rows.push(['A', 'Aug-26', 'AEPS', 1000], ['B', 'Aug-26', 'AEPS', 2000], ['B', 'Aug-26', 'RURAL', 0]);
  rows.push(['A', 'Sep-26', 'AEPS', 1000], ['B', 'Sep-26', 'AEPS', bSep]);
  return rows;
}

test('runner scores commission from bc_products (not monthly_achievements), opens a tripwire with a product ledger, and resolves it on recovery', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);

  const res = runGrowthScoring(db, { businessId, nowMs: NOW, source: () => fakeSource({ commission: commissionRows(1000) }) });
  assert.equal(res.status, 'completed');

  const sep = listNodes(db, businessId, { metric: 'commission', month: 'Sep-26', level: 'csp', parent: 'Lucknow/Lko' });
  assert.equal(sep.find((r) => r.node_key === 'B').status, 'degrow');
  assert.equal(sep.find((r) => r.node_key === 'A').status, 'stable');
  assert.equal(sep.find((r) => r.node_key === 'B').provisional, 0, 'posted commission is final');

  const esc = openEscalations(db, businessId, 'commission');
  const b = esc.find((e) => e.level === 'csp' && e.node_key === 'B');
  assert.ok(b, 'B degrew in Aug and Sep -> tripwire');
  assert.equal(b.ledger.months.length, 2);
  assert.equal(b.ledger.products[0].product, 'AEPS');
  assert.ok(!esc.find((e) => e.node_key === 'A'));

  runGrowthScoring(db, { businessId, nowMs: NOW + 1000, source: () => fakeSource({ commission: commissionRows(6000) }) });
  assert.ok(!openEscalations(db, businessId, 'commission').find((e) => e.node_key === 'B'));
  assert.equal(latestRun(db, businessId).status, 'completed');
});

test('activity: the open month is scored provisionally from the days of data present; a partial month is not used as a baseline', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const days = [];
  const fill = (ym, n, perDay, code) => { for (let d = 1; d <= n; d += 1) days.push([code, `${ym}-${String(d).padStart(2, '0')}`, perDay]); };
  fill('2026-06', 2, 100, 'A'); // partial month: only 2 days of data -> must not become a baseline
  for (const ym of ['2026-07', '2026-08', '2026-09']) fill(ym, ym === '2026-09' ? 30 : 31, 10, 'A');
  fill('2026-10', 15, 10, 'A'); // half the month, same daily pace as before

  runGrowthScoring(db, { businessId, nowMs: NOW, source: () => fakeSource({ codes: ['A'], days }) });
  const oct = listNodes(db, businessId, { metric: 'activity', month: 'Oct-26', level: 'csp' })[0];
  assert.equal(oct.provisional, 1);
  assert.equal(oct.revenue, 150);
  assert.equal(oct.baseline, 310); // median(Sep 300, Aug 310, Jul 310)
  assert.equal(Math.round(oct.comparator), Math.round((310 * 15) / 31));
  assert.equal(oct.status, 'stable');
  assert.ok(!listNodes(db, businessId, { metric: 'activity', month: 'Jun-26', level: 'csp' }).length, 'partial June is not scored');
});

test('runner records a failed run (and writes nothing) when the source database is unavailable', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = runGrowthScoring(db, { businessId, nowMs: NOW, source: () => ({ sourceDb: null, sourceMeta: { error: 'not mounted' } }) });
  assert.equal(res.status, 'failed');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM growth_score').get().n, 0);
  assert.match(latestRun(db, businessId).error, /not mounted/);
});

test('scheduler: runs once after its time, not before, and retries a failure only after the retry gap', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  sheetSyncsRepo.create(db, {
    name: 'sync', enabled: true, data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A2:FI', secretKey: 'k' },
    conditions: null, identity_field: 'cspCode', product_external_ref: 'pmjjby', product_name: 'PMJJBY', metric: 'txn_count', unit: 'count',
    goal_type: 'monthly_recurring', period: 'monthly', target_value: 5, value_field: 'x', cadence: 'daily', time_of_day: '05:30',
  }, businessId, 'a');
  let calls = 0;
  let nowMs = Date.parse('2026-10-16T05:00:00Z');
  const sched = createScheduler({
    db, now: () => new Date(nowMs), runFn: (d, args) => {
      calls += 1;
      d.prepare("INSERT INTO growth_run (id, business_id, trigger, started_at, status) VALUES (?, ?, 's', ?, 'failed')").run(`r${calls}`, args.businessId, nowMs);
    },
  });
  sched.tick();
  assert.equal(calls, 0, 'before 06:05 UTC');
  nowMs = Date.parse('2026-10-16T06:10:00Z');
  sched.tick();
  assert.equal(calls, 1);
  nowMs += 60_000;
  sched.tick();
  assert.equal(calls, 1, 'a failure is not retried every minute');
  nowMs += 31 * 60_000;
  sched.tick();
  assert.equal(calls, 2, 'retried after the gap');
});
