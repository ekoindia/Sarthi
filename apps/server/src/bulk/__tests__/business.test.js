'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const business = require('../domain/entities/business');

function resolver(existingByRef = {}) {
  return { findByExternalRef: (ref) => existingByRef[ref] || null };
}

test('valid create row defaults status/currency/timezone/locale', () => {
  const result = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading' },
    rowNumber: 1,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.is_update, false);
  assert.deepEqual(result.normalized, {
    status: 'active',
    default_currency: 'INR',
    default_timezone: 'Asia/Kolkata',
    default_locale: 'en-IN',
    external_ref: 'AEPS',
    name: 'Eko Trading',
  });
});

test('missing required fields are all reported together', () => {
  const result = business.validateRow({ raw: { external_ref: '', name: '' }, rowNumber: 2, resolver: resolver() });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /external_ref is required/);
  assert.match(result.error_reason, /name is required/);
});

test('AC3: invalid timezone is a per-row error, not a file-level rejection', () => {
  const result = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading', default_timezone: 'IST' },
    rowNumber: 14,
    resolver: resolver(),
  });
  assert.equal(result.row_status, 'invalid');
  assert.match(result.error_reason, /default_timezone/);
});

test('AC4: re-uploading an existing external_ref is an update with a diff preview of changed fields only', () => {
  const existing = {
    external_ref: 'AEPS',
    name: 'Eko Trading',
    status: 'active',
    default_currency: 'INR',
    default_timezone: 'Asia/Kolkata',
    default_locale: 'en-IN',
  };
  const result = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading (Renamed)' },
    rowNumber: 1,
    resolver: resolver({ AEPS: existing }),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.is_update, true);
  assert.deepEqual(result.diff_preview, { name: { old: 'Eko Trading', new: 'Eko Trading (Renamed)' } });
});

test('blank optional field on update leaves existing value unchanged (not included in normalized)', () => {
  const existing = { external_ref: 'AEPS', name: 'Eko Trading', notes: 'old note' };
  const result = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading', notes: '' },
    rowNumber: 1,
    resolver: resolver({ AEPS: existing }),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal('notes' in result.normalized, false);
});

test('__CLEAR__ explicitly nulls an optional field', () => {
  const existing = { external_ref: 'AEPS', name: 'Eko Trading', notes: 'old note' };
  const result = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading', notes: '__CLEAR__' },
    rowNumber: 1,
    resolver: resolver({ AEPS: existing }),
  });
  assert.equal(result.row_status, 'valid');
  assert.equal(result.normalized.notes, null);
  assert.deepEqual(result.diff_preview.notes, { old: 'old note', new: null });
});

test('default_channels_allowed pipe-delimited list validates channel enum', () => {
  const ok = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading', default_channels_allowed: 'sms|whatsapp|email' },
    rowNumber: 1,
    resolver: resolver(),
  });
  assert.equal(ok.row_status, 'valid');
  assert.deepEqual(ok.normalized.default_channels_allowed, ['sms', 'whatsapp', 'email']);

  const bad = business.validateRow({
    raw: { external_ref: 'AEPS', name: 'Eko Trading', default_channels_allowed: 'sms|fax' },
    rowNumber: 1,
    resolver: resolver(),
  });
  assert.equal(bad.row_status, 'invalid');
});
