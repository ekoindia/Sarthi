'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const validation = require('../validation');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1', default_metric: 'txn_value', default_unit: 'inr' });
  return { db, businessId, meId, paId };
}

test('validateCreate accepts a well-formed monthly_recurring goal', () => {
  const { db, businessId, meId, paId } = setup();
  const { fieldErrors, value } = validation.validateCreate(
    {
      external_ref: 'G-1',
      micro_entrepreneur_id: meId,
      product_activity_id: paId,
      title: 'Aug GTV target',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 50000,
      unit: 'inr',
      starts_on: '2030-08-01', // must stay in the future — validateCreate rejects a past starts_on
    },
    { db, businessId }
  );
  assert.equal(fieldErrors, undefined);
  assert.equal(value.goal_type, 'monthly_recurring');
  assert.equal(value.period, 'monthly');
  assert.equal(value.due_date, null);
  assert.equal(value.period_anchor_day, 1);
  assert.equal(value.priority, 'normal');
  assert.equal(value.status, 'active');
});

test('validateCreate accepts a well-formed one_time goal', () => {
  const { db, businessId, meId, paId } = setup();
  const paKyc = seedProductActivity(db, businessId, {
    external_ref: 'PA-KYC',
    kind: 'activity',
    default_metric: 'doc_submitted',
    default_unit: 'count',
  });
  const { fieldErrors, value } = validation.validateCreate(
    {
      external_ref: 'G-2',
      micro_entrepreneur_id: meId,
      product_activity_id: paKyc,
      title: 'Submit KYC',
      goal_type: 'one_time',
      metric: 'doc_submitted',
      target_value: 2,
      unit: 'count',
      due_date: '2099-01-01',
    },
    { db, businessId }
  );
  assert.equal(fieldErrors, undefined);
  assert.equal(value.due_date, '2099-01-01');
  assert.equal(value.period, null);
  void paId;
});

test('validateCreate rejects monthly_recurring with a due_date set', () => {
  const { db, businessId, meId, paId } = setup();
  const { fieldErrors } = validation.validateCreate(
    {
      external_ref: 'G-3',
      micro_entrepreneur_id: meId,
      product_activity_id: paId,
      title: 'Bad goal',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
      due_date: '2099-01-01',
    },
    { db, businessId }
  );
  assert.ok(fieldErrors.some((e) => e.field === 'due_date'));
});

test('validateCreate rejects one_time without a due_date', () => {
  const { db, businessId, meId, paId } = setup();
  const { fieldErrors } = validation.validateCreate(
    {
      external_ref: 'G-4',
      micro_entrepreneur_id: meId,
      product_activity_id: paId,
      title: 'Bad goal',
      goal_type: 'one_time',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
    },
    { db, businessId }
  );
  assert.ok(fieldErrors.some((e) => e.field === 'due_date'));
});

test('validateCreate rejects an incompatible metric/unit pair', () => {
  const { db, businessId, meId, paId } = setup();
  const { fieldErrors } = validation.validateCreate(
    {
      external_ref: 'G-5',
      micro_entrepreneur_id: meId,
      product_activity_id: paId,
      title: 'Bad unit',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'count',
    },
    { db, businessId }
  );
  assert.ok(fieldErrors.some((e) => e.field === 'unit'));
});

test('validateCreate requires exactly one of micro_entrepreneur_id/_ref', () => {
  const { db, businessId, meId, paId } = setup();
  const both = validation.validateCreate(
    {
      external_ref: 'G-6',
      micro_entrepreneur_id: meId,
      micro_entrepreneur_ref: 'ME-1',
      product_activity_id: paId,
      title: 'x',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
    },
    { db, businessId }
  );
  assert.ok(both.fieldErrors.some((e) => e.field === 'micro_entrepreneur_id'));

  const neither = validation.validateCreate(
    {
      external_ref: 'G-7',
      product_activity_id: paId,
      title: 'x',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
    },
    { db, businessId }
  );
  assert.ok(neither.fieldErrors.some((e) => e.field === 'micro_entrepreneur_id'));
});

test('validateCreate resolves by external_ref and rejects an inactive Product/Activity', () => {
  const { db, businessId, meId } = setup();
  const inactivePa = seedProductActivity(db, businessId, { external_ref: 'PA-OFF', is_active: 0 });
  const byRef = validation.validateCreate(
    {
      external_ref: 'G-8',
      micro_entrepreneur_ref: 'ME-1',
      product_activity_id: inactivePa,
      title: 'x',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
    },
    { db, businessId }
  );
  assert.ok(byRef.fieldErrors.some((e) => e.field === 'product_activity_id'));

  const activePa = seedProductActivity(db, businessId, { external_ref: 'PA-2' });
  const resolved = validation.validateCreate(
    {
      external_ref: 'G-9',
      micro_entrepreneur_ref: 'ME-1',
      product_activity_ref: 'PA-2',
      title: 'x',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 1000,
      unit: 'inr',
    },
    { db, businessId }
  );
  assert.equal(resolved.fieldErrors, undefined);
  assert.equal(resolved.value.micro_entrepreneur_id, meId);
  assert.equal(resolved.value.product_activity_id, activePa);
});

test('validatePatch blocks edits to a terminal-status goal', () => {
  const existing = {
    id: 'g-1',
    business_id: 'b-1',
    external_ref: 'G-1',
    goal_type: 'one_time',
    metric: 'txn_value',
    unit: 'inr',
    status: 'achieved',
  };
  const result = validation.validatePatch({ title: 'new title' }, existing, {});
  assert.equal(result.terminal, true);
});

test('validatePatch rejects goal_type and reference-field changes as immutable', () => {
  const existing = {
    id: 'g-1',
    business_id: 'b-1',
    external_ref: 'G-1',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'pa-1',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    unit: 'inr',
    status: 'active',
  };
  const result = validation.validatePatch({ goal_type: 'one_time' }, existing, {});
  assert.ok(result.immutableFields.includes('goal_type'));

  const refResult = validation.validatePatch({ micro_entrepreneur_ref: 'ME-2' }, existing, {});
  assert.ok(refResult.immutableFields.includes('micro_entrepreneur_ref'));
});

test('validatePatch allows a partial update and preserves JSON Merge Patch clear semantics', () => {
  const existing = {
    id: 'g-1',
    business_id: 'b-1',
    external_ref: 'G-1',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'pa-1',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    unit: 'inr',
    status: 'active',
    priority: 'high',
  };
  const result = validation.validatePatch({ priority: null, target_value: 60000 }, existing, {});
  assert.equal(result.fieldErrors, undefined);
  assert.equal(result.value.priority, null);
  assert.equal(result.value.target_value, 60000);
});
