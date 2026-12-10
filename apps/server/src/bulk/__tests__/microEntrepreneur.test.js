'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const me = require('../domain/entities/microEntrepreneur');

const context = { businessId: 'biz-1', businessExternalRef: 'AEPS' };

function resolver(existing = null) {
  return { findExisting: () => existing };
}

test('AC2: sms_opt_in=true without a valid phone is rejected', () => {
  const result = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', sms_opt_in: 'true' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /phone opt-in channel/);
});

test('valid row with sms_opt_in and a valid phone', () => {
  const result = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', sms_opt_in: 'true', phone_e164: '+919876543210' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.phone_e164, '+919876543210');
  assert.equal(result.normalized.sms_opt_in, true);
});

test('email_opt_in=true without a valid email is rejected', () => {
  const result = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', email_opt_in: 'true', email: 'not-an-email' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /email/);
});

test('AC3: blank tier on update leaves existing tier unchanged; __CLEAR__ clears it', () => {
  const existing = { external_ref: 'ME-1', full_name: 'Rekha Sharma', tier: 'Gold' };
  const blankResult = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', tier: '' },
    rowNumber: 1,
    context,
    resolver: resolver(existing),
  });
  assert.equal('tier' in blankResult.normalized, false);

  const clearResult = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', tier: '__CLEAR__' },
    rowNumber: 1,
    context,
    resolver: resolver(existing),
  });
  assert.equal(clearResult.normalized.tier, null);
});

test('a phone opt-in channel remaining true from an existing record still requires an effective phone', () => {
  const existing = { external_ref: 'ME-1', full_name: 'Rekha Sharma', sms_opt_in: true, phone_e164: '+919876543210' };
  const result = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', phone_e164: '__CLEAR__' },
    rowNumber: 1,
    context,
    resolver: resolver(existing),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /phone opt-in channel/);
});

test('business_ref column, if present, must match the upload scope', () => {
  const result = me.validateRow({
    raw: { business_ref: 'DMT', external_ref: 'ME-1', full_name: 'Rekha Sharma' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /business_ref/);
});

test('tags column is semicolon-delimited', () => {
  const result = me.validateRow({
    raw: { external_ref: 'ME-1', full_name: 'Rekha Sharma', tags: 'kyc-pending;top-performer' },
    rowNumber: 1,
    context,
    resolver: resolver(),
  });
  assert.deepEqual(result.normalized.tags, ['kyc-pending', 'top-performer']);
});
