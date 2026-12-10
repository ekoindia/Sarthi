'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCreate, validatePatch } = require('../domain/validation');

test('validateCreate: valid payload normalizes and defaults is_active/description', () => {
  const { fieldErrors, normalized } = validateCreate({
    external_ref: 'AEPS-CASHOUT',
    name: 'AePS Cash-out',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
  });
  assert.deepEqual(fieldErrors, []);
  assert.deepEqual(normalized, {
    external_ref: 'AEPS-CASHOUT',
    name: 'AePS Cash-out',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
    description: null,
    is_active: true,
  });
});

test('validateCreate: reports every missing required field together', () => {
  const { fieldErrors } = validateCreate({});
  const fields = fieldErrors.map((e) => e.field).sort();
  assert.deepEqual(fields, ['default_metric', 'default_unit', 'external_ref', 'kind', 'name']);
});

test('validateCreate: rejects invalid enum values', () => {
  const { fieldErrors } = validateCreate({
    external_ref: 'X',
    name: 'Valid Name',
    kind: 'not-a-kind',
    default_metric: 'nonsense',
    default_unit: 'kg',
  });
  const fields = fieldErrors.map((e) => e.field).sort();
  assert.deepEqual(fields, ['default_metric', 'default_unit', 'kind']);
});

test('validateCreate: name length bounds', () => {
  assert.equal(
    validateCreate({ external_ref: 'X', name: 'A', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' })
      .fieldErrors.length,
    1
  );
  const longName = 'A'.repeat(121);
  assert.equal(
    validateCreate({
      external_ref: 'X',
      name: longName,
      kind: 'product',
      default_metric: 'txn_value',
      default_unit: 'inr',
    }).fieldErrors.length,
    1
  );
});

test('validatePatch: omitted fields are left out of the patch entirely', () => {
  const existing = {
    id: 'p1',
    external_ref: 'X',
    name: 'Old Name',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
    description: 'desc',
    is_active: true,
  };
  const { fieldErrors, patch } = validatePatch({ name: 'New Name' }, existing);
  assert.deepEqual(fieldErrors, []);
  assert.deepEqual(patch, { name: 'New Name' });
});

test('validatePatch: kind is immutable — different value is 422-worthy field error', () => {
  const existing = { id: 'p1', kind: 'product', external_ref: 'X' };
  const { fieldErrors, patch } = validatePatch({ kind: 'activity' }, existing);
  assert.equal(fieldErrors.length, 1);
  assert.equal(fieldErrors[0].field, 'kind');
  assert.deepEqual(patch, {});
});

test('validatePatch: same kind value is a harmless no-op, not an error', () => {
  const existing = { id: 'p1', kind: 'product', external_ref: 'X' };
  const { fieldErrors, patch } = validatePatch({ kind: 'product' }, existing);
  assert.deepEqual(fieldErrors, []);
  assert.deepEqual(patch, {});
});

test('validatePatch: description:null clears the nullable field', () => {
  const existing = { id: 'p1', kind: 'product', external_ref: 'X', description: 'old' };
  const { fieldErrors, patch } = validatePatch({ description: null }, existing);
  assert.deepEqual(fieldErrors, []);
  assert.deepEqual(patch, { description: null });
});

test('validatePatch: external_ref cannot be cleared (required field)', () => {
  const existing = { id: 'p1', kind: 'product', external_ref: 'X' };
  const { fieldErrors } = validatePatch({ external_ref: '' }, existing);
  assert.equal(fieldErrors.length, 1);
  assert.equal(fieldErrors[0].field, 'external_ref');
});
