'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const validation = require('../validation');

test('validateCreate: valid minimal body defaults every optional field', () => {
  const { value, fieldErrors } = validation.validateCreate({ external_ref: 'AEPS', name: 'Eko Trading' });
  assert.equal(fieldErrors, undefined);
  assert.deepEqual(value, {
    external_ref: 'AEPS',
    name: 'Eko Trading',
    status: 'active',
    default_currency: 'INR',
    default_timezone: 'Asia/Kolkata',
    default_locale: 'en-IN',
    contact_email: null,
    notes: null,
    nudge_frequency_cap: null,
    default_channels_allowed: ['sms', 'whatsapp', 'email', 'call'],
  });
});

test('validateCreate: missing required fields reported together', () => {
  const { fieldErrors } = validation.validateCreate({});
  const fields = fieldErrors.map((e) => e.field);
  assert.ok(fields.includes('external_ref'));
  assert.ok(fields.includes('name'));
});

test('validateCreate: rejects bad timezone, currency, email, channel list', () => {
  const { fieldErrors } = validation.validateCreate({
    external_ref: 'AEPS',
    name: 'Eko Trading',
    default_timezone: 'Not/AZone',
    default_currency: 'XXX',
    contact_email: 'not-an-email',
    default_channels_allowed: ['sms', 'carrier-pigeon'],
  });
  const fields = fieldErrors.map((e) => e.field);
  assert.ok(fields.includes('default_timezone'));
  assert.ok(fields.includes('default_currency'));
  assert.ok(fields.includes('contact_email'));
  assert.ok(fields.includes('default_channels_allowed'));
});

test('validateCreate: default_channels_allowed must be non-empty (functional-spec §1.4)', () => {
  const { fieldErrors } = validation.validateCreate({
    external_ref: 'AEPS',
    name: 'Eko Trading',
    default_channels_allowed: [],
  });
  assert.equal(fieldErrors.length, 1);
  assert.equal(fieldErrors[0].field, 'default_channels_allowed');
});

test('validatePatch: omitted fields are unchanged, explicit null clears nullable fields', () => {
  const existing = { id: 'b-1', external_ref: 'AEPS', notes: 'old notes' };
  const { value } = validation.validatePatch({ notes: null }, existing, null);
  assert.deepEqual(value, { notes: null });
});

test('validatePatch: null on a non-nullable field is a validation error', () => {
  const existing = { id: 'b-1', name: 'Eko Trading' };
  const { fieldErrors } = validation.validatePatch({ name: null }, existing, null);
  assert.equal(fieldErrors[0].field, 'name');
});

test('validatePatch: admin allow-list rejects identity fields (api-contract §1)', () => {
  const existing = { id: 'b-1', name: 'Eko Trading' };
  const { forbiddenFields } = validation.validatePatch(
    { name: 'New Name', notes: 'ok' },
    existing,
    validation.ADMIN_PATCHABLE_FIELDS
  );
  assert.deepEqual(forbiddenFields, ['name']);
});

test('validatePatch: admin allow-list accepts contact_email/notes', () => {
  const existing = { id: 'b-1' };
  const { value, forbiddenFields } = validation.validatePatch(
    { contact_email: 'ops@example.com', notes: 'hi' },
    existing,
    validation.ADMIN_PATCHABLE_FIELDS
  );
  assert.equal(forbiddenFields, undefined);
  assert.deepEqual(value, { contact_email: 'ops@example.com', notes: 'hi' });
});

test('isValidIanaTimezone accepts real zones, rejects junk', () => {
  assert.equal(validation.isValidIanaTimezone('Asia/Kolkata'), true);
  assert.equal(validation.isValidIanaTimezone('Definitely/Not/A/Zone'), false);
});

test('isValidCurrencyCode accepts ISO-4217, rejects junk', () => {
  assert.equal(validation.isValidCurrencyCode('INR'), true);
  assert.equal(validation.isValidCurrencyCode('XYZ'), false);
});
