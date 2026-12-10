'use strict';

// Exercises the real upsert pipeline (Micro-entrepreneur -> Product/Activity
// -> Goal -> Achievement -> rollup) against an in-memory DB, with a FAKE
// fetchRowsFn — no network, no real Google Sheets call. This is the part of
// Sheet Sync worth testing directly (see the approved plan's verification
// step 1).

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness } = require('../../../entities/jobs/__tests__/helpers');
const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
const meRepo = require('../../../entities/microEntrepreneurs/repository');
const goalsRepo = require('../../../entities/goals/repository');
const { runSheetSync } = require('../runner');

function makeSyncValue(overrides = {}) {
  return {
    name: 'Test sync',
    enabled: true,
    data_source: { type: 'google_sheet', spreadsheetId: 'sheet-1', range: 'A1:Z', secretKey: 'k' },
    conditions: null,
    identity_field: 'CSP Code',
    full_name_field: 'CSP Name',
    phone_field: 'CSP Mobile',
    email_field: null,
    product_external_ref: 'monthly-txn',
    product_name: 'Monthly Transactions',
    metric: 'txn_count',
    unit: 'count',
    goal_type: 'monthly_recurring',
    period: 'monthly',
    target_value: 20,
    value_field: 'Total Txn',
    cadence: 'manual',
    time_of_day: null,
    ...overrides,
  };
}

test('first run creates a Micro-entrepreneur, one Product/Activity, one Goal, and records an Achievement', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const fakeRows = [{ 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'CSP Mobile': '+919999999999', 'Total Txn': '5' }];
  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => fakeRows);

  assert.equal(result.status, 'completed');
  assert.equal(result.matched_count, 1);
  assert.equal(result.created_me_count, 1);
  assert.equal(result.created_goal_count, 1);
  assert.equal(result.recorded_count, 1);
  assert.equal(result.details[0].status, 'ok');

  const me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  assert.equal(me.full_name, 'Alice');
  assert.equal(me.phone_e164, '+919999999999');

  const goalRow = db.prepare('SELECT * FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);
  const goal = goalsRepo.findById(db, goalRow.id);
  assert.equal(goal.progress_value, 5);
  assert.equal(goal.target_value, 20);
  assert.equal(goal.progress_pct, 25);
});

test('rm_name_field/dc_name_field sync the real RM/DC assignment onto the Micro-entrepreneur, on both create and update', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(
    db,
    makeSyncValue({ tier_field: 'CSP Category', rm_name_field: 'Relationship Manager', dc_name_field: 'District Coordinator' }),
    businessId,
    'actor-1'
  );

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    {
      'CSP Code': 'CSP1',
      'CSP Name': 'Alice',
      'CSP Mobile': '+919999999999',
      'Total Txn': '5',
      'CSP Category': 'Gold CSP',
      'Relationship Manager': 'Vandana',
      'District Coordinator': 'Balram',
    },
  ]);

  let me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  assert.equal(me.rm_name, 'Vandana');
  assert.equal(me.dc_name, 'Balram');

  // A real reassignment (RM/DC change) should update on the next sync, same
  // as tier already does.
  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    {
      'CSP Code': 'CSP1',
      'CSP Name': 'Alice',
      'CSP Mobile': '+919999999999',
      'Total Txn': '5',
      'CSP Category': 'Gold CSP',
      'Relationship Manager': 'Shiwani',
      'District Coordinator': 'Balram',
    },
  ]);
  me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  assert.equal(me.rm_name, 'Shiwani');
});

test('second run with an updated value updates progress instead of duplicating the Goal/ME/Product', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'CSP Mobile': '+919999999999', 'Total Txn': '5' },
  ]);
  const secondResult = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'CSP Mobile': '+919999999999', 'Total Txn': '12' },
  ]);

  assert.equal(secondResult.created_me_count, 0);
  assert.equal(secondResult.created_goal_count, 0);
  assert.equal(secondResult.recorded_count, 1);

  const meRows = db.prepare('SELECT * FROM micro_entrepreneur WHERE business_id = ?').all(businessId);
  assert.equal(meRows.length, 1); // not duplicated
  const productRows = db.prepare('SELECT * FROM product_activity WHERE business_id = ?').all(businessId);
  assert.equal(productRows.length, 1); // not duplicated
  const goalRows = db.prepare('SELECT * FROM goal WHERE business_id = ?').all(businessId);
  assert.equal(goalRows.length, 1); // not duplicated

  const goal = goalsRepo.findById(db, goalRows[0].id);
  assert.equal(goal.progress_value, 12); // updated, not summed (value_kind: 'absolute')
});

test('a bare 10-digit phone number is normalized to E.164 (+91) so ME creation does not fail validation', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP9', 'CSP Name': 'Raj', 'CSP Mobile': '9973531951', 'Total Txn': '5' },
  ]);

  assert.equal(result.created_me_count, 1);
  assert.equal(result.details[0].status, 'ok');
  const me = meRepo.findByExternalRef(db, businessId, 'CSP9');
  assert.equal(me.phone_e164, '+919973531951');
});

test('a "number1/ number2" phone value uses only the first number, normalized to E.164', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP10', 'CSP Name': 'Priya', 'CSP Mobile': '9905985993/ 7563993807', 'Total Txn': '5' },
  ]);

  assert.equal(result.details[0].status, 'ok');
  const me = meRepo.findByExternalRef(db, businessId, 'CSP10');
  assert.equal(me.phone_e164, '+919905985993');
});

test('a newly-created Micro-entrepreneur gets whatsapp_opt_in/email_opt_in true for whichever contact fields the sheet provided', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'CSP Mobile': '+919999999999', 'Total Txn': '5' },
  ]);

  const me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  assert.equal(me.whatsapp_opt_in, 1);
  assert.equal(me.email_opt_in, 0); // no email field mapped in this sync
});

test('an existing Micro-entrepreneur without opt-in gets whatsapp_opt_in backfilled once a phone appears', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ phone_field: null }), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [{ 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'Total Txn': '5' }]);
  let me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  assert.equal(me.whatsapp_opt_in, 0);

  const syncWithPhone = sheetSyncsRepo.update(db, sync.id, { phone_field: 'CSP Mobile' }, 'actor-1');
  await runSheetSync(db, syncWithPhone, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'CSP Mobile': '+919999999999', 'Total Txn': '6' },
  ]);
  me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  assert.equal(me.whatsapp_opt_in, 1);
});

test('a row with a blank identity field is skipped, not created as a Micro-entrepreneur', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [{ 'CSP Code': '', 'CSP Name': 'Nobody', 'Total Txn': '1' }]);

  assert.equal(result.created_me_count, 0);
  assert.equal(result.details[0].status, 'skipped');
  const meRows = db.prepare('SELECT * FROM micro_entrepreneur WHERE business_id = ?').all(businessId);
  assert.equal(meRows.length, 0);
});

test('a non-numeric value_field is skipped rather than crashing the whole run', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP2', 'CSP Name': 'Bob', 'Total Txn': 'not a number' },
  ]);

  assert.equal(result.status, 'completed');
  assert.equal(result.created_me_count, 1); // ME still created
  assert.equal(result.recorded_count, 0); // but no achievement recorded
  assert.equal(result.details[result.details.length - 1].status, 'skipped');
});

test('product_kind controls whether the upserted Product/Activity is a Product or an Activity', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ product_kind: 'product' }), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'Total Txn': '5' },
  ]);

  const productRow = db.prepare('SELECT kind FROM product_activity WHERE business_id = ? AND external_ref = ?').get(businessId, sync.product_external_ref);
  assert.equal(productRow.kind, 'product');
});

test('target_field reads a per-row target from the sheet instead of the fixed target_value', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ target_value: null, target_field: "Aug'26 Target" }), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', "Aug'26 Target": '50', 'Total Txn': '5' },
  ]);

  assert.equal(result.status, 'completed');
  assert.equal(result.created_goal_count, 1);
  const me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  const goalRow = db.prepare('SELECT * FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);
  const goal = goalsRepo.findById(db, goalRow.id);
  assert.equal(goal.target_value, 50);
});

test('target_field drift on a later run updates the Goal target_value instead of leaving it stale', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ target_value: null, target_field: "Aug'26 Target" }), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', "Aug'26 Target": '50', 'Total Txn': '5' },
  ]);
  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', "Aug'26 Target": '80', 'Total Txn': '10' },
  ]);

  const me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  const goalRow = db.prepare('SELECT * FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);
  const goal = goalsRepo.findById(db, goalRow.id);
  assert.equal(goal.target_value, 80);
});

// Real bug found live 2026-09-04: the reconciliation branch above used to
// be gated on `sync.target_field` alone, so a sync using a FIXED
// target_value (e.g. Eric's real "21 login days" / "100 transactions" bank
// condition, straight off the customer's own growth-inputs report) never
// updated an EXISTING Goal when that fixed number was edited in Settings —
// only a brand-new Goal ever picked up the new value. Confirmed on the real
// SBI Kiosk deployment: switching a sync from a wrong target_field to the
// correct fixed target_value=100 left 490 already-existing Goals stuck at
// their old (wrong) target until this fix.
test('a fixed target_value edited in Settings also updates an EXISTING Goal, not just brand-new ones', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ target_value: 20 }), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'Total Txn': '5' },
  ]);
  const me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  const beforeGoalRow = db.prepare('SELECT * FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);
  assert.equal(goalsRepo.findById(db, beforeGoalRow.id).target_value, 20);

  // The business edits the sync's own fixed target_value in Settings —
  // real real-world equivalent of the Eric fix (21 -> a different number).
  const updatedSync = { ...sync, target_value: 100 };
  await runSheetSync(db, updatedSync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', 'Total Txn': '10' },
  ]);

  const afterGoalRow = db.prepare('SELECT * FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);
  const goal = goalsRepo.findById(db, afterGoalRow.id);
  assert.equal(goal.id, beforeGoalRow.id, 'same Goal, not a duplicate');
  assert.equal(goal.target_value, 100, 'reconciled to the new fixed target, not left stale at 20');
  assert.equal(goal.progress_value, 10);
});

// Real gap this closes (db/migrations/0040): once planner.js can autonomously
// revise a Goal's target (agent_target_value/agent_target_effective_period),
// a REAL new target from the sheet must win outright — this is the exact
// "sheet's own value changed" signal the agent-revision feature defers to.
test('a real target_field diff clears a previously agent-revised target override', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ target_value: null, target_field: "Aug'26 Target" }), businessId, 'actor-1');

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', "Aug'26 Target": '50', 'Total Txn': '5' },
  ]);
  const me = meRepo.findByExternalRef(db, businessId, 'CSP1');
  const goalRow = db.prepare('SELECT * FROM goal WHERE micro_entrepreneur_id = ?').get(me.id);

  // Simulate the agent having already revised this Goal's target upward.
  db.prepare('UPDATE goal SET agent_target_value = 63, agent_target_effective_period = ? WHERE id = ?').run('2026-09', goalRow.id);

  await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', "Aug'26 Target": '80', 'Total Txn': '10' },
  ]);

  const goal = goalsRepo.findById(db, goalRow.id);
  assert.equal(goal.target_value, 80, 'the real sheet value still wins');
  assert.equal(goal.agent_target_value, null, "the sheet's fresh intent clears the agent's override outright");
  assert.equal(goal.agent_target_effective_period, null);
});

test('a non-numeric target_field value is skipped rather than crashing the run', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue({ target_value: null, target_field: "Aug'26 Target" }), businessId, 'actor-1');

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP1', 'CSP Name': 'Alice', "Aug'26 Target": 'n/a', 'Total Txn': '5' },
  ]);

  assert.equal(result.status, 'completed');
  assert.equal(result.created_goal_count, 0);
  assert.equal(result.recorded_count, 0);
  assert.equal(result.details[result.details.length - 1].status, 'skipped');
});

test('conditions pre-filter rows before any upsert happens', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(
    db,
    makeSyncValue({ conditions: [{ field: 'Terminal Status', op: 'eq', value: 'Active' }] }),
    businessId,
    'actor-1'
  );

  const result = await runSheetSync(db, sync, { trigger: 'manual' }, async () => [
    { 'CSP Code': 'CSP3', 'CSP Name': 'Closed', 'Terminal Status': 'Closed', 'Total Txn': '9' },
    { 'CSP Code': 'CSP4', 'CSP Name': 'Open', 'Terminal Status': 'Active', 'Total Txn': '9' },
  ]);

  assert.equal(result.matched_count, 1);
  assert.equal(result.created_me_count, 1);
  assert.equal(meRepo.findByExternalRef(db, businessId, 'CSP3'), null);
  assert.ok(meRepo.findByExternalRef(db, businessId, 'CSP4'));
});
