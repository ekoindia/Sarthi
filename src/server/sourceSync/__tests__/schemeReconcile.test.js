'use strict';

// The dashboard database (SBI's daily report: src_month_actual, src_month_target) is the truth for what a CSP has achieved in the four schemes.
// Real case, 26 Oct 2026: a CSP with 8 PMJJBY, 5 PMSBY, 4 APY and 2 PMJDY enrolments there had every goal at 0 and was messaged as having done nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const sheetSyncsRepo = require('../../entities/sheetSyncs/repository');
const meRepo = require('../../entities/microEntrepreneurs/repository');
const goalsRepo = require('../../entities/goals/repository');
const { runSheetSync } = require('../../jobs/sheetSync/runner');
const { reconcileSchemeGoals } = require('../schemeReconcile');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = () => { const d = new Date(Date.now() + 5.5 * 3600e3); return `${MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`; };

const syncValue = (ref, name) => ({
  name: `Daily ${name} sync`, enabled: true, data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A1:Z', secretKey: 'k' }, conditions: null,
  identity_field: 'CSP Code', full_name_field: 'CSP Name', phone_field: null, email_field: null,
  product_external_ref: ref, product_name: name, metric: 'txn_count', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly',
  target_value: null, target_field: 'Target', value_field: 'Achieved', cadence: 'manual', time_of_day: null,
});

async function world() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  // two CSPs with goals made the way production makes them: by the sheet syncs. The sheet says 2 of 10 for CSP1 and 4 of 5 for CSP2
  for (const [ref, name] of [['pmjjby', 'PMJJBY'], ['pmsby', 'PMSBY']]) {
    const sync = sheetSyncsRepo.create(db, syncValue(ref, name), businessId, 'a');
    await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
      { 'CSP Code': 'CSP1', 'CSP Name': 'Abhishek', Target: '10', Achieved: '2' },
      { 'CSP Code': 'CSP2', 'CSP Name': 'Anita', Target: '5', Achieved: '4' },
    ]);
  }
  const goalOf = (code, ref) => {
    const me = meRepo.findByExternalRef(db, businessId, code);
    const row = db.prepare('SELECT g.id FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id WHERE g.micro_entrepreneur_id = ? AND pa.external_ref = ?').get(me.id, ref);
    return goalsRepo.findById(db, row.id);
  };
  return { db, businessId, goalOf };
}

test('a goal is brought to the dashboard database\'s achieved count and target, and the agent\'s stretch target is cleared with the new target', async () => {
  const { db, businessId, goalOf } = await world();
  const g = goalOf('CSP1', 'pmjjby');
  goalsRepo.update(db, g.id, { agent_target_value: 14, agent_target_effective_period: '2026-01' }, 'agent');
  db.prepare('INSERT INTO src_month_actual (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, ?, 8, 5, 2, 4)').run(businessId, 'CSP1', label());
  db.prepare('INSERT INTO src_month_target (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, ?, 3, 5, 5, 5)').run(businessId, 'CSP1', label());

  const r = reconcileSchemeGoals(db, businessId);
  assert.deepEqual([r.checked, r.targets, r.progress, r.skipped], [4, 2, 2, 0], 'CSP1 PMJJBY: target 10 -> 3, progress 2 -> 8; PMSBY: target 10 -> 5, progress 2 -> 5');
  const after = goalOf('CSP1', 'pmjjby');
  assert.equal(after.target_value, 3);
  assert.equal(after.progress_value, 8);
  assert.equal(after.agent_target_value, null, 'a new target from the report wins outright over the agent\'s stretch target');
  assert.equal(goalOf('CSP1', 'pmsby').progress_value, 5);
  assert.equal(goalOf('CSP1', 'pmsby').target_value, 5);
});

test('what was achieved is what the report says, up or down; a CSP the report does not have is left alone; running again changes nothing', async () => {
  const { db, businessId, goalOf } = await world();
  db.prepare('INSERT INTO src_month_actual (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, ?, 8, 1, 0, 0)').run(businessId, 'CSP1', label());
  db.prepare('INSERT INTO src_month_target (business_id, code, month, pmjjby, pmsby) VALUES (?, ?, ?, 10, 5)').run(businessId, 'CSP1', label());
  // CSP2 has no row in the report at all
  reconcileSchemeGoals(db, businessId);
  assert.equal(goalOf('CSP1', 'pmjjby').progress_value, 8, 'up');
  assert.equal(goalOf('CSP1', 'pmsby').progress_value, 1, 'down: the sheet said 2, the report says 1');
  assert.equal(goalOf('CSP2', 'pmjjby').progress_value, 4, 'no row in the report: untouched');
  assert.equal(goalOf('CSP2', 'pmjjby').target_value, 5);
  const again = reconcileSchemeGoals(db, businessId);
  assert.deepEqual([again.targets, again.progress], [0, 0]);
});

test('a missing or zero target in the report never overwrites a goal\'s target, and a report that has not been copied yet is a no-op', async () => {
  const { db, businessId, goalOf } = await world();
  assert.deepEqual(reconcileSchemeGoals(db, businessId), { checked: 4, targets: 0, progress: 0, skipped: 0 }, 'no report rows at all');
  db.prepare('INSERT INTO src_month_actual (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, ?, 4, 4, 0, 0)').run(businessId, 'CSP2', label());
  db.prepare('INSERT INTO src_month_target (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, ?, 0, 0, 0, 0)').run(businessId, 'CSP2', label());
  reconcileSchemeGoals(db, businessId);
  assert.equal(goalOf('CSP2', 'pmjjby').target_value, 5, 'a target of 0 in the report is not a target');
  const bare = openDb(':memory:');
  assert.deepEqual(reconcileSchemeGoals(bare, seedBusiness(bare)), { checked: 0, targets: 0, progress: 0, skipped: 0 });
});
