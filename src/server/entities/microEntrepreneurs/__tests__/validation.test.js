'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCreate, validatePatch } = require('../domain/validation');

test('validateCreate: valid minimal row defaults status=active, opt-ins false', () => {
  const { errors, normalized } = validateCreate({ external_ref: 'ME-1', full_name: 'Rekha Sharma' });
  assert.deepEqual(errors, []);
  assert.equal(normalized.status, 'active');
  assert.equal(normalized.sms_opt_in, false);
  assert.deepEqual(normalized.tags, []);
});

test('validateCreate: missing external_ref/full_name are field errors', () => {
  const { errors } = validateCreate({});
  const fields = errors.map((e) => e.field);
  assert.ok(fields.includes('external_ref'));
  assert.ok(fields.includes('full_name'));
});

test('validateCreate: full_name length bounds (2-120 chars)', () => {
  assert.equal(validateCreate({ external_ref: 'x', full_name: 'A' }).errors.length > 0, true);
  assert.equal(validateCreate({ external_ref: 'x', full_name: 'A'.repeat(121) }).errors.length > 0, true);
  assert.equal(validateCreate({ external_ref: 'x', full_name: 'Ab' }).errors.length, 0);
});

// functional-spec §2.5 AC2 / api-contract §2 cross-field rule.
test('AC2: sms_opt_in=true with no phone_e164 is rejected', () => {
  const { errors } = validateCreate({ external_ref: 'x', full_name: 'Rekha', sms_opt_in: true });
  assert.ok(errors.some((e) => e.field === 'phone_e164'));
});

test('sms_opt_in=true with a valid phone_e164 passes', () => {
  const { errors } = validateCreate({ external_ref: 'x', full_name: 'Rekha', sms_opt_in: true, phone_e164: '+919876543210' });
  assert.deepEqual(errors, []);
});

test('email_opt_in=true with no email is rejected', () => {
  const { errors } = validateCreate({ external_ref: 'x', full_name: 'Rekha', email_opt_in: true });
  assert.ok(errors.some((e) => e.field === 'email'));
});

test('invalid phone_e164 format is rejected', () => {
  const { errors } = validateCreate({ external_ref: 'x', full_name: 'Rekha', phone_e164: '98765' });
  assert.ok(errors.some((e) => e.field === 'phone_e164'));
});

test('invalid preferred_channel enum is rejected', () => {
  const { errors } = validateCreate({ external_ref: 'x', full_name: 'Rekha', preferred_channel: 'carrier_pigeon' });
  assert.ok(errors.some((e) => e.field === 'preferred_channel'));
});

test('tags de-duplicates and trims', () => {
  const { normalized } = validateCreate({ external_ref: 'x', full_name: 'Rekha', tags: [' vip ', 'vip', 'gold'] });
  assert.deepEqual(normalized.tags, ['vip', 'gold']);
});

// --- PATCH / JSON Merge Patch semantics (api-contract §0.7) ---

const existing = {
  id: 'me-1',
  external_ref: 'ME-1',
  full_name: 'Rekha Sharma',
  phone_e164: '+919876543210',
  email: null,
  whatsapp_opt_in: 0,
  sms_opt_in: 1,
  email_opt_in: 0,
  call_opt_in: 0,
  preferred_channel: null,
  preferred_language: null,
  status: 'active',
  tenure_start: null,
  geo_state: null,
  geo_city: null,
  tier: 'Silver',
};

test('validatePatch: omitted field is left unchanged (not present in patch)', () => {
  const { errors, patch } = validatePatch(existing, { tier: 'Gold' });
  assert.deepEqual(errors, []);
  assert.equal(patch.tier, 'Gold');
  assert.equal('full_name' in patch, false);
  assert.equal('phone_e164' in patch, false);
});

test('validatePatch: explicit null clears a nullable field', () => {
  const { errors, patch } = validatePatch(existing, { tier: null });
  assert.deepEqual(errors, []);
  assert.equal(patch.tier, null);
});

// api-contract §2 worked example: `call_opt_in: null` clears the opt-in.
test('validatePatch: null on a bool opt-in resets it to false', () => {
  const withCall = { ...existing, call_opt_in: 1 };
  const { errors, patch } = validatePatch(withCall, { call_opt_in: null });
  assert.deepEqual(errors, []);
  assert.equal(patch.call_opt_in, false);
});

test('validatePatch: full_name cannot be cleared to null', () => {
  const { errors } = validatePatch(existing, { full_name: null });
  assert.ok(errors.some((e) => e.field === 'full_name'));
});

test('validatePatch: external_ref is immutable', () => {
  const { errors } = validatePatch(existing, { external_ref: 'ME-2' });
  assert.ok(errors.some((e) => e.field === 'external_ref'));
});

test('validatePatch: same external_ref value is a no-op, not an error', () => {
  const { errors } = validatePatch(existing, { external_ref: 'ME-1' });
  assert.deepEqual(errors, []);
});

// api-contract §2: "422 if phone_e164 is cleared while an opt-in channel that needs it stays true"
test('validatePatch: clearing phone_e164 while sms_opt_in stays true is 422-worthy', () => {
  const { errors } = validatePatch(existing, { phone_e164: null });
  assert.ok(errors.some((e) => e.field === 'phone_e164'));
});

test('validatePatch: clearing phone_e164 while also turning off sms_opt_in is fine', () => {
  const { errors } = validatePatch(existing, { phone_e164: null, sms_opt_in: false });
  assert.deepEqual(errors, []);
});

test('validatePatch: status cannot be cleared to null (non-nullable)', () => {
  const { errors } = validatePatch(existing, { status: null });
  assert.ok(errors.some((e) => e.field === 'status'));
});
