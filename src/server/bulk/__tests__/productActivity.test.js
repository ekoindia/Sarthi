'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const productActivity = require('../domain/entities/productActivity');

const context = { businessId: 'biz-1', businessExternalRef: 'AEPS' };

function resolver(existing = null) {
  return { findExisting: () => existing };
}

test('valid create row', () => {
  const result = productActivity.validateRow({
    raw: { external_ref: 'AEPS-CASHOUT', name: 'AePS Cash-out', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.is_active, true);
});

test('AC2: attempting to change kind on update is a row-level error, record untouched', () => {
  const existing = {
    external_ref: 'AEPS-CASHOUT',
    name: 'AePS Cash-out',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
  };
  const result = productActivity.validateRow({
    raw: { external_ref: 'AEPS-CASHOUT', name: 'AePS Cash-out', kind: 'activity', default_metric: 'txn_value', default_unit: 'inr' },
    rowNumber: 5,
    context,
    resolver: resolver(existing),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /kind is immutable/);
  assert.equal(result.normalized, null);
});

test('AC1: unit_of_sale equivalent — default_metric/default_unit required regardless of kind', () => {
  const result = productActivity.validateRow({
    raw: { external_ref: 'KYC', name: 'KYC Docs', kind: 'activity' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /default_metric is required/);
  assert.match(result.error_reason, /default_unit is required/);
});

test('business_ref column, if present, must match the upload scope', () => {
  const result = productActivity.validateRow({
    raw: {
      business_ref: 'DMT',
      external_ref: 'AEPS-CASHOUT',
      name: 'AePS Cash-out',
      kind: 'product',
      default_metric: 'txn_value',
      default_unit: 'inr',
    },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /business_ref 'DMT' does not match this upload's Business \('AEPS'\)/);
});

test('an update row reports a diff_preview of only the fields that changed', () => {
  const existing = {
    external_ref: 'AEPS-CASHOUT',
    name: 'AePS Cash-out',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
    description: 'old description',
  };
  const result = productActivity.validateRow({
    raw: {
      external_ref: 'AEPS-CASHOUT',
      name: 'AePS Cash-out v2',
      kind: 'product',
      default_metric: 'txn_value',
      default_unit: 'inr',
    },
    rowNumber: 1,
    context,
    resolver: resolver(existing),
  });
  assert.equal(result.row_status, 'valid');
  assert.deepEqual(result.diff_preview.name, { old: 'AePS Cash-out', new: 'AePS Cash-out v2' });
  assert.equal('description' in result.diff_preview, false);
});

test('a create row (no existing record) never carries a diff_preview', () => {
  const result = productActivity.validateRow({
    raw: { external_ref: 'AEPS-CASHOUT', name: 'AePS Cash-out', kind: 'product', default_metric: 'txn_value', default_unit: 'inr' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.diff_preview, null);
});

test('deactivating an existing Product/Activity via bulk upload (is_active=false) is a valid update, surfaced in the diff', () => {
  const existing = {
    external_ref: 'AEPS-CASHOUT',
    name: 'AePS Cash-out',
    kind: 'product',
    default_metric: 'txn_value',
    default_unit: 'inr',
    is_active: true,
  };
  const result = productActivity.validateRow({
    raw: {
      external_ref: 'AEPS-CASHOUT',
      name: 'AePS Cash-out',
      kind: 'product',
      default_metric: 'txn_value',
      default_unit: 'inr',
      is_active: 'false',
    },
    rowNumber: 1,
    context,
    resolver: resolver(existing),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.is_active, false);
  assert.deepEqual(result.diff_preview.is_active, { old: true, new: false });
});

test('is_active must be the literal string true/false, not an arbitrary truthy value', () => {
  const result = productActivity.validateRow({
    raw: {
      external_ref: 'AEPS-CASHOUT',
      name: 'AePS Cash-out',
      kind: 'product',
      default_metric: 'txn_value',
      default_unit: 'inr',
      is_active: 'yes',
    },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /is_active must be literal 'true' or 'false'/);
});
