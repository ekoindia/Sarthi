'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const completeness = require('../completeness');
const { DEFAULT_REQUIRED_FIELDS, DEFAULT_HARD_REQUIRED_FIELDS } = require('../config');

function fullMe(over = {}) {
  return {
    whatsapp_opt_in: 1,
    sms_opt_in: 0,
    email_opt_in: 0,
    call_opt_in: 0,
    geo_state: 'Maharashtra',
    geo_city: null,
    tier: 'gold',
    tenure_start: '2025-01-01',
    preferred_channel: 'whatsapp',
    quiet_hours: null,
    ...over,
  };
}

function fullSnapshot(over = {}) {
  return {
    current_progress_reading: 1000,
    prior_progress_reading: 900,
    awards: [],
    ...over,
  };
}

test('all 8 fields present -> complete, score 8/8, empty missing', () => {
  const r = completeness.check(fullSnapshot(), fullMe());
  assert.deepEqual(r, { complete: true, score: 8, total: 8, missing: [] });
});

test('missing[] preserves the enum stable order', () => {
  const r = completeness.check(
    fullSnapshot({ prior_progress_reading: null, awards: null }),
    fullMe({ tier: null, tenure_start: null })
  );
  assert.deepEqual(r.missing, ['tier', 'tenure_start', 'prior_progress_reading', 'achievement_state']);
  assert.equal(r.score, 4);
  assert.equal(r.total, 8);
});

test('score >= threshold but a hard-required field missing -> still incomplete', () => {
  // 7/8 present, only current_progress_reading (hard-required) missing
  const r = completeness.check(fullSnapshot({ current_progress_reading: null }), fullMe());
  assert.equal(r.score, 7);
  assert.equal(r.complete, false);
  assert.deepEqual(r.missing, ['current_progress_reading']);
});

test('score below threshold -> incomplete even if both hard-required fields present', () => {
  const r = completeness.check(
    fullSnapshot({ prior_progress_reading: null, awards: null }),
    fullMe({ tier: null, tenure_start: null, preferred_channel: null, quiet_hours: null })
  );
  // present: contactable_channel, location, current_progress_reading = 3 < threshold 6
  assert.equal(r.score, 3);
  assert.equal(r.complete, false);
});

test('achievement_state: NULL awards is missing, explicit [] counts as present', () => {
  assert.equal(completeness.fieldPresent('achievement_state', { awards: null }, fullMe()), false);
  assert.equal(completeness.fieldPresent('achievement_state', { awards: [] }, fullMe()), true);
  assert.equal(completeness.fieldPresent('achievement_state', { awards: [{ label: 'x' }] }, fullMe()), true);
});

test('contactable_channel: any single opt-in flag counts, none is missing', () => {
  assert.equal(completeness.fieldPresent('contactable_channel', {}, fullMe({ whatsapp_opt_in: 0 })), false);
  assert.equal(completeness.fieldPresent('contactable_channel', {}, fullMe({ whatsapp_opt_in: 0, call_opt_in: 1 })), true);
});

test('null snapshot/me is treated as everything missing, not a throw', () => {
  const r = completeness.check(null, null);
  assert.equal(r.complete, false);
  assert.equal(r.score, 0);
  assert.deepEqual(r.missing, DEFAULT_REQUIRED_FIELDS);
});

test('respects a custom requiredFields/threshold override', () => {
  const r = completeness.check(fullSnapshot(), fullMe({ tier: null }), {
    requiredFields: ['tier', 'location'],
    hardRequiredFields: [],
    threshold: 1,
  });
  assert.deepEqual(r, { complete: true, score: 1, total: 2, missing: ['tier'] });
});

test('default hard-required set matches the API contract', () => {
  assert.deepEqual(DEFAULT_HARD_REQUIRED_FIELDS, ['contactable_channel', 'current_progress_reading']);
});
