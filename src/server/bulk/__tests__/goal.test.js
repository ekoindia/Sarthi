'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const goal = require('../domain/entities/goal');

const context = { businessId: 'biz-1', businessExternalRef: 'AEPS', today: new Date('2026-08-14T00:00:00Z') };

const ME = { id: 'me-1', status: 'active' };
const PRODUCT = { id: 'prod-1', status: 'active', is_active: true };

function baseResolver(overrides = {}) {
  return {
    findExisting: () => null,
    findMicroEntrepreneur: () => ME,
    findProductActivity: () => PRODUCT,
    findActiveGoalTriple: () => null,
    ...overrides,
  };
}

function validRow(overrides = {}) {
  return {
    external_ref: 'G-AEPS-88',
    micro_entrepreneur_ref: 'ME-1',
    product_activity_ref: 'AEPS-CASHOUT',
    title: 'Aug GTV target',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: '50000',
    unit: 'inr',
    period: 'monthly',
    ...overrides,
  };
}

test('valid monthly_recurring create row', () => {
  const result = goal.validateRow({ raw: validRow(), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.status, 'active');
  assert.equal(result.normalized.starts_on, '2026-08-14');
});

test('valid one_time create row', () => {
  const raw = validRow({ goal_type: 'one_time', period: undefined, due_date: '2026-09-01', metric: 'doc_submitted', unit: 'count' });
  delete raw.period;
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.due_date, '2026-09-01');
});

test('monthly_recurring requires period and forbids due_date', () => {
  const missingPeriod = validRow({ period: '' });
  const r1 = goal.validateRow({ raw: missingPeriod, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(r1.row_status, 'invalid');
  assert.match(r1.error_reason, /period is required/);

  const withDueDate = validRow({ due_date: '2026-09-01' });
  const r2 = goal.validateRow({ raw: withDueDate, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(r2.row_status, 'invalid');
  assert.match(r2.error_reason, /due_date must be empty/);
});

test('one_time requires due_date and forbids period', () => {
  const raw = validRow({ goal_type: 'one_time' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /period must be empty/);
  assert.match(result.error_reason, /due_date is required/);
});

test('unit must be compatible with metric', () => {
  const raw = validRow({ metric: 'doc_submitted', unit: 'inr' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /not compatible with metric/);
});

test('target_value must be > 0', () => {
  const raw = validRow({ target_value: '0' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /target_value must be > 0/);
});

test('AC4: duplicate active (me, product, metric) triple against existing data is rejected', () => {
  const resolver = baseResolver({ findActiveGoalTriple: () => ({ external_ref: 'G-OTHER' }) });
  const result = goal.validateRow({ raw: validRow(), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /second active Goal/);
  assert.match(result.error_reason, /G-OTHER/);
});

test('goal_type is immutable on update', () => {
  const existing = { goal_type: 'monthly_recurring', micro_entrepreneur_id: 'me-1', product_activity_id: 'prod-1', starts_on: '2026-08-01', status: 'active' };
  const resolver = baseResolver({ findExisting: () => existing });
  const raw = validRow({ goal_type: 'one_time', due_date: '2026-09-01' });
  delete raw.period;
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /goal_type is immutable/);
});

test('micro_entrepreneur_ref and product_activity_ref are immutable on update', () => {
  const existing = { goal_type: 'monthly_recurring', micro_entrepreneur_id: 'me-OTHER', product_activity_id: 'prod-1', starts_on: '2026-08-01', status: 'active' };
  const resolver = baseResolver({ findExisting: () => existing });
  const result = goal.validateRow({ raw: validRow(), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /micro_entrepreneur_ref is immutable/);
});

test('starts_on is immutable on update', () => {
  const existing = { goal_type: 'monthly_recurring', micro_entrepreneur_id: 'me-1', product_activity_id: 'prod-1', starts_on: '2026-07-01', status: 'active' };
  const resolver = baseResolver({ findExisting: () => existing });
  const raw = validRow({ starts_on: '2026-08-01' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /starts_on is immutable/);
});

test('a terminal goal is read-only via bulk upload', () => {
  const existing = {
    goal_type: 'one_time',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'prod-1',
    starts_on: '2026-07-01',
    status: 'achieved',
    due_date: '2026-09-01',
    target_value: 50000,
  };
  const resolver = baseResolver({ findExisting: () => existing });
  const raw = validRow({ goal_type: 'one_time', due_date: '2026-09-01', target_value: '60000' });
  delete raw.period;
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /terminal/);
});

test('re-submitting a terminal goal with identical values is a harmless no-op', () => {
  const existing = {
    goal_type: 'one_time',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'prod-1',
    starts_on: '2026-07-01',
    status: 'achieved',
    due_date: '2026-09-01',
    target_value: 50000,
    external_ref: 'G-AEPS-88',
    title: 'Aug GTV target',
    metric: 'txn_value',
    unit: 'inr',
  };
  const resolver = baseResolver({ findExisting: () => existing });
  const raw = validRow({ goal_type: 'one_time', due_date: '2026-09-01', target_value: '50000' });
  delete raw.period;
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'valid');
});

test('status must be valid for the goal_type (monthly_recurring cannot be achieved)', () => {
  const raw = validRow({ status: 'achieved' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /not valid for goal_type/);
});

test('one_time due_date must be a future date on create', () => {
  const raw = validRow({ goal_type: 'one_time', due_date: '2026-08-14' });
  delete raw.period;
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /due_date must be a future date/);
});

test('AC3: target_value change on an existing active monthly goal is flagged as a next-period-effective warning', () => {
  const existing = {
    goal_type: 'monthly_recurring',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'prod-1',
    starts_on: '2026-08-01',
    status: 'active',
    period: 'monthly',
    external_ref: 'G-AEPS-88',
    title: 'Aug GTV target',
    metric: 'txn_value',
    unit: 'inr',
    target_value: 40000,
  };
  const resolver = baseResolver({ findExisting: () => existing });
  const raw = validRow({ target_value: '50000' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'valid');
  assert.match(result.warning, /next period/);
  assert.deepEqual(result.diff_preview.target_value, { old: 40000, new: 50000 });
});

test('diff_preview reports every changed field on an update, and omits fields left unchanged', () => {
  const existing = {
    goal_type: 'monthly_recurring',
    micro_entrepreneur_id: 'me-1',
    product_activity_id: 'prod-1',
    starts_on: '2026-08-01',
    status: 'active',
    period: 'monthly',
    external_ref: 'G-AEPS-88',
    title: 'Aug GTV target',
    metric: 'txn_value',
    unit: 'inr',
    target_value: 40000,
    priority: 'medium',
  };
  const resolver = baseResolver({ findExisting: () => existing });
  const raw = validRow({ title: 'Aug GTV target (revised)' });
  delete raw.priority; // not present in this row => "unchanged", not a diff
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'valid');
  assert.deepEqual(result.diff_preview.title, { old: 'Aug GTV target', new: 'Aug GTV target (revised)' });
  assert.equal('priority' in result.diff_preview, false);
});

test('a create row (no existing record) never carries a diff_preview', () => {
  const result = goal.validateRow({ raw: validRow(), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.diff_preview, null);
});

test('business_ref column, if present, must match the upload scope', () => {
  const raw = validRow({ business_ref: 'DMT' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /business_ref 'DMT' does not match this upload's Business \('AEPS'\)/);
});

test('a business_ref matching the upload scope does not block an otherwise-valid row', () => {
  const raw = validRow({ business_ref: 'AEPS' });
  const result = goal.validateRow({ raw, rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'valid');
});
