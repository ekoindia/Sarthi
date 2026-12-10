'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const engine = require('../engine');
const { runOpportunities, overview, perCspMap } = require('../runner');
const { createScheduler } = require('../scheduler');

const NOW = Date.parse('2026-10-08T06:30:00Z');

test('the sheet\'s own balance-slab message is parsed into a current and a possible figure', () => {
  assert.deepEqual(
    engine.parseSlabMessage("Aug'26 mein aapne avg balance se ₹7,236 kamaye hain, lekin aap ₹11,000 tak kama sakte hain."),
    { current: 7236, potential: 11000 }
  );
  assert.equal(engine.parseSlabMessage('Aap ₹1,500 commission ke liye eligible hain.'), null);
  assert.equal(engine.parseSlabMessage("₹9,000 kamaye hain ... ₹4,000 tak kama sakte"), null, 'no uplift when the "possible" is not higher');
  assert.equal(engine.parseSlabMessage(undefined), null);
});

function fixtureDb() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const a = seedMicroEntrepreneur(db, businessId, { external_ref: 'A', full_name: 'Asha' });
  const b = seedMicroEntrepreneur(db, businessId, { external_ref: 'B', full_name: 'Bala' });
  const snap = (ref, meId, data) =>
    db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at) VALUES (?, ?, ?, ?, 1, 1)").run(businessId, ref, meId, JSON.stringify(data));
  snap('A', a, { Message: "Namaste! avg balance se ₹1,000 kamaye hain, lekin aap ₹1,800 tak kama sakte hain.", 'Amount to be deposited (for eligiblity/higher slab)': '50000', 'mATM Status (Yes/No)': 'Yes', 'Passbook Printer Status': 'Yes' });
  snap('B', b, { Message: 'no slab text', 'mATM Status (Yes/No)': 'No', 'Passbook Printer Status': 'No' });
  // growth scores for the latest posted month (Aug-26)
  const gs = (level, key, rev, comp) =>
    db.prepare(
      `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator, growth_pct, delta, status, provisional, rank_in_parent, sibling_count, child_count, computed_at)
       VALUES (?, 'commission', 'Aug-26', ?, ?, ?, NULL, NULL, ?, ?, ?, 0, 0, 'degrow', 0, 1, 1, 1, 1)`
    ).run(businessId, level, key, key, rev, comp, comp);
  gs('business', 'business', 5000, 6000);
  gs('csp', 'A', 800, 1000);
  gs('csp', 'B', 4200, 4200);
  // PMJJBY goal for A: target 10, done 4
  const pa = seedProductActivity(db, businessId, { external_ref: 'pmjjby', name: 'PMJJBY' });
  const g = seedGoal(db, businessId, a, pa, { external_ref: 'g-pm-a' });
  db.prepare('UPDATE goal SET target_value = 10, progress_value = 4 WHERE id = ?').run(g);
  return { db, businessId };
}

function fixtureSource() {
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL, txns INT)');
  const row = (code, month, product, c, t = 0) => s.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, ?)').run(code, month, product, c, t);
  // A: steady avg balance, falling AEPS (a shortfall that partly recovers), bonus earned in Jul but not Aug
  for (const [m, aeps] of [['Apr-26', 3000], ['May-26', 3000], ['Jun-26', 2500], ['Jul-26', 2000], ['Aug-26', 1800]]) {
    row('A', m, 'AVERAGE BALANCE MAINTENANCE', 1000, 300);
    row('A', m, 'AEPS ONUS WITHDRAWAL', aeps, 100);
    row('B', m, 'AEPS ONUS WITHDRAWAL', 4200, 400);
  }
  row('A', 'Jul-26', 'RURAL COMMISSION', 2000);
  row('A', 'Aug-26', 'PMJJBY', 300, 10);
  row('A', 'Aug-26', 'CASH WITHDRAWAL', 600, 50);
  row('A', 'Aug-26', 'PASSBOOK PRINTING', 700, 140);
  return { sourceDb: s, sourceMeta: { mtimeMs: 1 } };
}

test('levers are valued from the data: slab uplift from the sheet, PMJJBY at the posted rate, lost bonus, hardware as indicative', () => {
  const { db, businessId } = fixtureDb();
  const { levers, perCsp } = engine.computeLevers({ db, sourceDb: fixtureSource().sourceDb, businessId });
  const by = (k) => levers.find((l) => l.lever_key === k);

  assert.equal(by('avg_balance_slab').monthly_inr, 800);
  assert.equal(by('avg_balance_slab').basis, 'sheet');
  assert.deepEqual(perCsp.find((c) => c.lever_key === 'avg_balance_slab').detail, { current: 1000, potential: 1800, deposit: 50000 });

  assert.equal(by('decline_recovery').monthly_inr, 200); // A: 1000 usual vs 800
  assert.equal(by('pmjjby').monthly_inr, 6 * 30); // 6 enrolments to go at the posted Rs 30
  assert.equal(by('rural_bonus').monthly_inr, 2000); // A earned it in Jul, not in Aug
  assert.equal(by('rural_bonus').csp_count, 1);
  assert.equal(by('matm_install').basis, 'indicative');
  assert.equal(by('matm_install').csp_count, 1);
  assert.equal(by('passbook_printer').monthly_inr, 700);
  assert.equal(by('product_losses').basis, 'diagnosis');
  assert.equal(by('product_losses').detail[0].product, 'AEPS ONUS WITHDRAWAL');
});

test('REALISTIC is never above the ceiling, hardware counts for nothing this month, and every figure says where it came from', () => {
  const { db, businessId } = fixtureDb();
  const { levers } = engine.computeLevers({ db, sourceDb: fixtureSource().sourceDb, businessId });
  for (const l of levers) {
    assert.ok(l.realistic_inr <= Math.max(l.monthly_inr, 0) + 1e-9, `${l.lever_key}: realistic ${l.realistic_inr} <= ceiling ${l.monthly_inr}`);
    assert.ok(typeof l.realistic_note === 'string', `${l.lever_key} explains its realistic figure`);
  }
  const by = (k) => levers.find((l) => l.lever_key === k);
  assert.equal(by('matm_install').realistic_inr, 0);
  assert.equal(by('passbook_printer').realistic_inr, 0);
  assert.equal(by('avg_balance_slab').realistic_inr, 0, 'balance slab did not move on its own in the history, so it is not counted');
  assert.equal(by('pmjjby').realistic_inr, 0, 'a normal month already delivers the target pace: nothing extra');
  assert.match(by('decline_recovery').realistic_note, /of CSPs' shortfalls were gone the next month/);
});

test('run-rate: the history of posted months and its monthly growth is kept as a diagnosis', () => {
  const { db, businessId } = fixtureDb();
  const { levers } = engine.computeLevers({ db, sourceDb: fixtureSource().sourceDb, businessId });
  const rr = levers.find((l) => l.lever_key === 'run_rate');
  assert.equal(rr.detail.months.length, 5);
  assert.equal(rr.detail.months[0].month, 'Apr-26');
  assert.equal(rr.detail.months[0].total_inr, 8200); // Apr: A 4,000 + B 4,200
  assert.equal(rr.detail.months[4].total_inr, 8600); // Aug
  assert.ok(Math.abs(rr.detail.monthly_growth_pct - (Math.pow(8600 / 8200, 1 / 4) - 1) * 100) < 0.01);
});

test('a run stores the levers (ceiling and realistic), serves them ranked with diagnoses last, and gives the planner per-CSP detail', () => {
  const { db, businessId } = fixtureDb();
  const res = runOpportunities(db, { businessId, nowMs: NOW, source: fixtureSource });
  assert.equal(res.status, 'completed');
  const o = overview(db, { businessId });
  assert.equal(o.as_of, '2026-10-08');
  const keys = o.levers.map((l) => l.lever_key);
  assert.ok(keys.indexOf('avg_balance_slab') < keys.indexOf('product_losses'), 'diagnoses come last');
  assert.ok(o.addressable_inr >= 800);
  assert.ok(o.realistic_inr <= o.addressable_inr + o.indicative_inr);
  assert.ok(o.run_rate && o.run_rate.months.length === 5);
  assert.equal(o.levers.find((l) => l.lever_key === 'matm_install').worked_by.who, 'Business');
  assert.equal(o.levers.find((l) => l.lever_key === 'avg_balance_slab').worked_by.who, 'RM calls');

  const m = perCspMap(db, { businessId });
  assert.equal(m.get('A').avg_balance_slab.monthly_inr, 800);
  assert.equal(m.get('A').rural_bonus.detail.missed_in, 'Aug-26');
  assert.ok(!m.has('B'));

  // running again the same day replaces, never duplicates
  runOpportunities(db, { businessId, nowMs: NOW + 60_000, source: fixtureSource });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM opportunity WHERE lever_key = ?').get('avg_balance_slab').n, 1);
});

test('an unreadable source is a recorded failure', () => {
  const { db, businessId } = fixtureDb();
  const res = runOpportunities(db, { businessId, nowMs: NOW, source: () => ({ sourceDb: null, sourceMeta: { error: 'not mounted' } }) });
  assert.equal(res.status, 'failed');
  assert.match(res.error, /not mounted/);
});

test('scheduler runs once after its time and retries a failure only after a gap', () => {
  const { db, businessId } = fixtureDb();
  const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
  sheetSyncsRepo.create(db, {
    name: 's', enabled: true, data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A2:FI', secretKey: 'k' }, conditions: null, identity_field: 'c',
    product_external_ref: 'p', product_name: 'p', metric: 'm', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly', target_value: 1, value_field: 'v', cadence: 'daily', time_of_day: '05:30',
  }, businessId, 'a');
  let calls = 0;
  let nowMs = Date.parse('2026-10-08T06:00:00Z');
  const sched = createScheduler({
    db, now: () => new Date(nowMs),
    runFn: (d, a) => { calls += 1; d.prepare("INSERT INTO opportunity_run (id, business_id, trigger, started_at, status) VALUES (?, ?, 's', ?, 'failed')").run(`o${calls}`, a.businessId, nowMs); },
  });
  sched.tick();
  assert.equal(calls, 0, 'before 06:07 UTC');
  nowMs = Date.parse('2026-10-08T06:10:00Z');
  sched.tick();
  assert.equal(calls, 1);
  nowMs += 60_000;
  sched.tick();
  assert.equal(calls, 1);
  nowMs += 31 * 60_000;
  sched.tick();
  assert.equal(calls, 2);
});
