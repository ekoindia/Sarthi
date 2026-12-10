'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const progressEvent = require('../domain/entities/progressEvent');

const context = { businessId: 'biz-1', businessExternalRef: 'AEPS', today: new Date('2026-08-14T00:00:00Z') };

const GOAL = { id: 'goal-1', status: 'active', goal_type: 'monthly_recurring', unit: 'inr', starts_on: '2026-08-01', current_period_start: '2026-08-01', micro_entrepreneur_id: 'me-1' };

function baseResolver(overrides = {}) {
  return {
    findGoal: () => GOAL,
    findExistingEvent: () => null,
    isPeriodClosed: () => false,
    findLaterValue: () => null,
    findByExternalRef: () => null,
    ...overrides,
  };
}

function validRow(overrides = {}) {
  return {
    goal_ref: 'G-AEPS-88',
    occurred_on: '2026-08-11',
    value: '48000',
    ...overrides,
  };
}

test('valid create row defaults value_kind=delta and inherits Goal unit', () => {
  const result = progressEvent.validateRow({ raw: validRow(), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.value_kind, 'delta');
  assert.equal(result.normalized.unit, 'inr');
  assert.equal(result.normalized.goal_id, 'goal-1');
  assert.equal(result.normalized.micro_entrepreneur_id, 'me-1');
  assert.equal(result.normalized.source, 'bulk_upload');
});

test('goal_ref must resolve to an existing Goal in this Business', () => {
  const resolver = baseResolver({ findGoal: () => null });
  const result = progressEvent.validateRow({ raw: validRow(), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /goal_ref 'G-AEPS-88' not found/);
});

test('AC4: bulk-uploading an Achievement for a terminal Goal is rejected, not silently ignored', () => {
  const resolver = baseResolver({ findGoal: () => ({ ...GOAL, status: 'achieved' }) });
  const result = progressEvent.validateRow({ raw: validRow(), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /Active or Paused Goal/);
});

test('occurred_on cannot be in the future', () => {
  const result = progressEvent.validateRow({ raw: validRow({ occurred_on: '2026-08-20' }), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /cannot be in the future/);
});

test('occurred_on cannot pre-date the Goal current period start', () => {
  const result = progressEvent.validateRow({ raw: validRow({ occurred_on: '2026-07-15' }), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /current period start/);
});

test('value must be present and >= 0', () => {
  const result = progressEvent.validateRow({ raw: validRow({ value: '-5' }), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /value must be/);
});

test('a row naming a closed-period date is rejected with the Historical Correction pointer, not silently reopened', () => {
  const resolver = baseResolver({ isPeriodClosed: () => true });
  const result = progressEvent.validateRow({ raw: validRow(), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /Historical Correction/);
  assert.match(result.error_reason, /\/corrections/);
});

test('AC2: re-uploading the same (goal_ref, occurred_on) is an update that overwrites, with a diff of the changed value', () => {
  const existing = { id: 'pe-1', value: 45000, note: null, value_kind: 'delta', unit: 'inr' };
  const resolver = baseResolver({ findExistingEvent: () => existing });
  const result = progressEvent.validateRow({ raw: validRow(), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.is_update, true);
  assert.deepEqual(result.diff_preview.value, { old: 45000, new: 48000 });
});

test('AC3: a cumulative value higher than an already-recorded later-dated value implies progress went backward — warning, requires confirmation, not a hard error', () => {
  // occurred_on=2026-08-11 (this row) is *before* the already-recorded 2026-08-13 entry;
  // uploading 50000 for the earlier date while 49000 is already recorded for the later
  // date would mean the cumulative total dropped between the two dates.
  const resolver = baseResolver({ findLaterValue: () => ({ occurred_on: '2026-08-13', value: 49000 }) });
  const result = progressEvent.validateRow({ raw: validRow({ value: '50000' }), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.requires_confirmation, true);
  assert.match(result.warning, /gone backward/);
});

test('a lower value for an earlier date than an already-recorded later value is normal forward progress — no warning', () => {
  const resolver = baseResolver({ findLaterValue: () => ({ occurred_on: '2026-08-13', value: 49000 }) });
  const result = progressEvent.validateRow({ raw: validRow({ value: '48000' }), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.requires_confirmation, false);
  assert.equal(result.warning, null);
});

test('unit must be compatible with the Goal unit when explicitly supplied', () => {
  const result = progressEvent.validateRow({ raw: validRow({ unit: 'count' }), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /not compatible with Goal's unit/);
});

test('external_ref, when supplied, must be unique within the Business unless it names this same (goal, date)', () => {
  const resolver = baseResolver({ findByExternalRef: () => ({ goal_id: 'goal-OTHER', occurred_on: '2026-08-11' }) });
  const result = progressEvent.validateRow({ raw: validRow({ external_ref: 'PE-1' }), rowNumber: 1, context, resolver });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /already used by another Achievement/);
});

test('note must be <= 500 characters', () => {
  const result = progressEvent.validateRow({ raw: validRow({ note: 'x'.repeat(501) }), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /note must be/);
});

test('business_ref column, if present, must match the upload scope', () => {
  const result = progressEvent.validateRow({ raw: validRow({ business_ref: 'DMT' }), rowNumber: 1, context, resolver: baseResolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /business_ref 'DMT' does not match/);
});
