'use strict';

// Real incident, 26 Oct 2026: the Calling Sheet row of one CSP had no target for the scheme columns, so the daily PMJJBY / PMSBY / APY / PMJDY syncs
// skipped it and never recorded his progress. SBI's own monthly target for him existed (src_month_target). It is used when the sheet has none.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness } = require('../../../entities/jobs/__tests__/helpers');
const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
const meRepo = require('../../../entities/microEntrepreneurs/repository');
const goalsRepo = require('../../../entities/goals/repository');
const { runSheetSync } = require('../runner');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const thisMonthLabel = () => { const d = new Date(); return `${MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`; };

const syncValue = (overrides = {}) => ({
  name: 'Daily PMJJBY sync', enabled: true,
  data_source: { type: 'google_sheet', spreadsheetId: 'sheet-1', range: 'A1:Z', secretKey: 'k' }, conditions: null,
  identity_field: 'CSP Code', full_name_field: 'CSP Name', phone_field: null, email_field: null,
  product_external_ref: 'pmjjby', product_name: 'PMJJBY', metric: 'txn_count', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly',
  target_value: null, target_field: 'Target', value_field: 'Achieved', cadence: 'manual', time_of_day: null,
  ...overrides,
});

const goalOf = (db, businessId, code) => {
  const me = meRepo.findByExternalRef(db, businessId, code);
  const row = me && db.prepare('SELECT id FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);
  return row ? goalsRepo.findById(db, row.id) : null;
};

test('a sheet row with no target uses SBI\'s own target for that CSP and month, so his progress is recorded', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare('INSERT INTO src_month_target (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, ?, 3, 5, 5, 5)').run(businessId, '1A850466', thisMonthLabel());
  const sync = sheetSyncsRepo.create(db, syncValue(), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [{ 'CSP Code': '1A850466', 'CSP Name': 'Abhishek Anand', Target: '', Achieved: '8' }]);

  assert.equal(result.status, 'completed');
  assert.equal(result.details[0].status, 'ok');
  const goal = goalOf(db, businessId, '1A850466');
  assert.equal(goal.target_value, 3, 'SBI\'s target');
  assert.equal(goal.progress_value, 8, 'his real enrolments are recorded');
});

test('a blank sheet target with a zero SBI target, or no SBI row at all, is still skipped as before', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare('INSERT INTO src_month_target (business_id, code, month, pmjjby) VALUES (?, ?, ?, 0)').run(businessId, 'ZERO', thisMonthLabel());
  const sync = sheetSyncsRepo.create(db, syncValue(), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'ZERO', 'CSP Name': 'Zero Target', Target: '', Achieved: '4' },
    { 'CSP Code': 'NOROW', 'CSP Name': 'No Row', Target: '0', Achieved: '4' },
  ]);

  assert.deepEqual(result.details.map((d) => d.status), ['skipped', 'skipped']);
  assert.match(result.details[0].error, /not a positive number/);
  assert.equal(goalOf(db, businessId, 'ZERO'), null);
  assert.equal(goalOf(db, businessId, 'NOROW'), null);
});

test('a target the sheet does have always wins over SBI\'s', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare('INSERT INTO src_month_target (business_id, code, month, pmjjby) VALUES (?, ?, ?, 3)').run(businessId, 'C1', thisMonthLabel());
  const sync = sheetSyncsRepo.create(db, syncValue(), businessId, 'actor-1');
  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [{ 'CSP Code': 'C1', 'CSP Name': 'C One', Target: '10', Achieved: '2' }]);
  assert.equal(goalOf(db, businessId, 'C1').target_value, 10);
});
