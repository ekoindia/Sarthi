'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../../entities/jobs/__tests__/helpers');
const dfs = require('../dfs');
const engine = require('../engine');
const { runCommissionForecast, overview } = require('../../commissionForecast/runner');

const TARGET_KEY = 'DFS Slab\n Target'; // the real header contains a line break

test('slab labels are parsed with their rupee value, and the dictionary is learned from the sheet', () => {
  assert.deepEqual(dfs.parseSlabLabel('Slab-2 (₹1,500)'), { name: 'Slab-2', inr: 1500, abm_pct: 90, n: 2, label_inr: 1500 });
  assert.equal(dfs.parseSlabLabel('Super Slab (₹5,000)').inr, 5000);
  // the sheet's label says Slab-4 is ₹2,100; SBI's table and the posted payouts say ₹2,200 - the table wins
  const s4 = dfs.parseSlabLabel('Slab-4 (₹2,100)');
  assert.equal(s4.inr, 2200);
  assert.equal(s4.label_inr, 2100);
  assert.equal(dfs.parseSlabLabel('—'), null);
  const dict = dfs.buildSlabDictionary([
    { [TARGET_KEY]: 'Slab-1 (₹1,200)' },
    { [TARGET_KEY]: 'Slab-4 (₹2,100)' },
    { [TARGET_KEY]: 'Super Slab (₹5,000)' },
    { [TARGET_KEY]: '—' },
  ]);
  assert.equal(dict.get('Slab-4'), 2200);
  assert.equal(dict.size, 5);
});

test('what slab a CSP reached in a month is read from the sheet column for that month; "No Slab" and a missing column differ', () => {
  assert.equal(dfs.achievedKey('2026-09'), "MTD Achievement September'26 :: Slab");
  assert.equal(dfs.achievedInr({ "MTD Achievement September'26 :: Slab": 'Slab-4' }, '2026-09'), 2200);
  assert.equal(dfs.achievedInr({ "MTD Achievement September'26 :: Slab": 'No Slab' }, '2026-09'), 0);
  assert.equal(dfs.achievedInr({}, '2026-09'), null, 'no column for that month: unknown, not zero');
});

function fixture() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const a = seedMicroEntrepreneur(db, businessId, { external_ref: 'A', full_name: 'Asha' });
  const b = seedMicroEntrepreneur(db, businessId, { external_ref: 'B', full_name: 'Bala' });
  const snap = (ref, meId, data) =>
    db.prepare('INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at) VALUES (?, ?, ?, ?, 1, 1)').run(businessId, ref, meId, JSON.stringify(data));
  // A: targeted Slab-2 (1,500), got 1,200 in August; reached Slab-4 in September.  B: targeted Slab-4 (2,100), got nothing; reached nothing.
  snap('A', a, { [TARGET_KEY]: 'Slab-2 (₹1,500)', "MTD Achievement September'26 :: Slab": 'Slab-4' });
  snap('B', b, { [TARGET_KEY]: 'Slab-4 (₹2,100)', "MTD Achievement September'26 :: Slab": 'No Slab' });
  return { db, businessId };
}

function source() {
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE csp_master (code TEXT, rm_name TEXT)');
  s.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL, txns INT)');
  s.exec('CREATE TABLE daily_ftd (code TEXT, date TEXT, txn_count INT)');
  s.prepare('INSERT INTO csp_master VALUES (?, ?)').run('A', 'Vandana');
  s.prepare('INSERT INTO csp_master VALUES (?, ?)').run('B', 'Shiwani');
  const bc = (code, month, product, c, t = 0) => s.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, ?)').run(code, month, product, c, t);
  for (const m of ['Jun-26', 'Jul-26', 'Aug-26']) {
    bc('A', m, 'AEPS ONUS WITHDRAWAL', 3000, 100);
    bc('B', m, 'AEPS ONUS WITHDRAWAL', 2000, 100);
  }
  bc('A', 'Jul-26', 'DFS PRIORITIES INCENTIVE', 1200, 1); // grew into the slab in July...
  bc('A', 'Aug-26', 'DFS PRIORITIES INCENTIVE', 1200, 1); // ...and kept it
  const tx = (code, date, n) => s.prepare('INSERT INTO daily_ftd VALUES (?, ?, ?)').run(code, date, n);
  for (const [ym, n] of [['2026-06', 30], ['2026-07', 31], ['2026-08', 31], ['2026-09', 30]]) {
    for (let i = 1; i <= n; i += 1) {
      const d = `${ym}-${String(i).padStart(2, '0')}`;
      tx('A', d, 10);
      tx('B', d, 10);
    }
  }
  return { sourceDb: s, sourceMeta: { mtimeMs: 1 } };
}

test('the focus-products lever is what the target slab pays beyond what was earned last month, per CSP', () => {
  const { db, businessId } = fixture();
  const { levers, perCsp } = engine.computeLevers({ db, sourceDb: source().sourceDb, businessId });
  const l = levers.find((x) => x.lever_key === 'dfs_slab');
  // A: 1,500 - 1,200 = 300 ; B: 2,200 - 0 = 2,200 (Slab-4 pays 2,200)
  assert.equal(l.monthly_inr, 2500);
  assert.equal(l.csp_count, 2);
  assert.equal(l.basis, 'sheet');
  assert.match(l.title, /3 of PMJDY, PMJJBY, PMSBY, APY/);
  assert.deepEqual(perCsp.find((c) => c.lever_key === 'dfs_slab' && c.external_ref === 'B').detail, { target_slab: 'Slab-4', target_inr: 2200, target_abm_pct: 100, last_inr: 0, last_slab: null, incentive_gain: 2200, abm_gain: 0 });
  assert.ok(l.realistic_inr <= l.monthly_inr);
  assert.match(l.realistic_note, /slab incentive is earned than the month before/);
});

test('the September estimate prices the DFS incentive from the slabs the sheet shows (the posted August amount is replaced)', () => {
  const { db, businessId } = fixture();
  const NOW = Date.parse('2026-10-07T07:00:00Z');
  const without = (() => {
    // same data but the sheet has no September slab column: the old behaviour (August repeats)
    db.prepare("UPDATE csp_sheet_snapshot SET data = json_remove(data, '$.\"MTD Achievement September''26 :: Slab\"')").run();
    runCommissionForecast(db, { businessId, nowMs: NOW, source: source });
    return overview(db, { businessId, nowMs: NOW }).months.find((m) => m.month === 'Sep-26').projected_inr;
  })();

  const f = fixture();
  const res = runCommissionForecast(f.db, { businessId: f.businessId, nowMs: NOW, source: source });
  const withSheet = overview(f.db, { businessId: f.businessId, nowMs: NOW }).months.find((m) => m.month === 'Sep-26').projected_inr;
  const sep = res.months.find((m) => m.month === 'Sep-26');
  assert.deepEqual(sep.dfs_from_sheet, { adjusted: 2, before_inr: 1200, after_inr: 2200 });
  // A moves from 1,200 to Slab-4 2,200 (+1,000); B stays at 0
  assert.ok(Math.abs(withSheet - without - 1000) < 2, `sheet-priced ${withSheet} vs repeat-August ${without}`);
});

// ---- the rule itself: at least 3 of 4 schemes meeting a slab column (checked against SBI's payouts) ----

test('the slab rule reproduces real August payouts: 3 of 4 schemes in the column, not all four', () => {
  const g = (jdy, jjby, sby, apy) => ({ pmjdy: jdy, pmjjby: jjby, pmsby: sby, apy });
  // [counts] -> what SBI actually paid that CSP in Aug-26 (from the posted DFS PRIORITIES INCENTIVE)
  assert.equal(dfs.slabFromCounts(g(8, 12, 16, 3)).inr, 1200); // 1A850247: PMSBY short, three others meet Slab-1
  assert.equal(dfs.slabFromCounts(g(5, 18, 37, 6)).inr, 2200); // 1A850238: PMJDY short, three meet Slab-4
  assert.equal(dfs.slabFromCounts(g(42, 3, 21, 3)).inr, 1200); // 1A852402
  assert.equal(dfs.slabFromCounts(g(15, 0, 35, 6)).inr, 2200); // 1A850633
  assert.equal(dfs.slabFromCounts(g(8, 13, 3, 3)).inr, 1200); // 1A850244
  assert.equal(dfs.slabFromCounts(g(0, 0, 0, 0)), null);
  assert.equal(dfs.slabFromCounts(g(30, 50, 100, 0)).name, 'Super Slab'); // three of four is enough for the Super Slab too
  assert.equal(dfs.slabFromCounts(g(30, 50, 0, 0)), null, 'two of four is not enough');
  assert.equal(dfs.slabFromCounts(g(14, 18, 0, 0)), null, 'two schemes at Slab-4 level and nothing else pays nothing');
});

test('the table: incentive and average-balance commission % by slab', () => {
  assert.deepEqual(dfs.SLABS.map((s) => [s.name, s.inr, s.abm_pct]), [['Slab-1', 1200, 85], ['Slab-2', 1500, 90], ['Slab-3', 1800, 95], ['Slab-4', 2200, 100], ['Super Slab', 5000, 100]]);
  assert.equal(dfs.byInr(2200).name, 'Slab-4');
  assert.equal(dfs.byInr(999), null);
});

test('planToSlab names the cheapest three schemes and how many more each needs', () => {
  const have = { pmjdy: 8, pmjjby: 11, pmsby: 4, apy: 4 };
  const plan = dfs.planToSlab(have, dfs.byName('Slab-2')); // needs jdy 10, jjby 14, sby 25, apy 4
  assert.equal(plan.already, false);
  assert.deepEqual(plan.pick.map((r) => [r.scheme, r.more]), [['apy', 0], ['pmjdy', 2], ['pmjjby', 3]]);
  assert.equal(plan.extra_total, 5, 'PMSBY (21 more) is not chosen when three cheaper schemes will do');
  assert.equal(dfs.planToSlab({ pmjdy: 10, pmjjby: 14, pmsby: 0, apy: 4 }, dfs.byName('Slab-2')).already, true);
});
