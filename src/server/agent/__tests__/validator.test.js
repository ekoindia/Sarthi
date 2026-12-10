'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateNudge, checkFactuality, checkTone } = require('../reasoning/validator');

const facts = {
  progress_value: 48000,
  target_value: 50000,
  gap_to_target: 2000,
  progress_pct: 96,
  days_remaining: 4,
  event_count: 1,
  current_period_start: '2026-08-01',
  current_period_end: '2026-08-31',
  last_event_on: '2026-08-11',
  period_key: '2026-08',
  trend: { days_since_last_event: 3, last_delta: 4000 },
};

test('a why citing only fact numbers/dates passes factuality', () => {
  const why = '2026-08 value is ₹48,000 (96% of target); flat for 3 day(s) since 2026-08-11.';
  assert.equal(checkFactuality(why, facts).ok, true);
});

test('trend figures (days-since, last-delta) are recognized as real facts', () => {
  assert.equal(checkFactuality('flat for 3 day(s); +4000 last recorded', facts).ok, true);
});

test('a fabricated number in the why is rejected', () => {
  const r = checkFactuality('you earned ₹99,999 this month', facts);
  assert.equal(r.ok, false);
  assert.match(r.violation, /99999|number/);
});

test('a date not in the fact block is rejected', () => {
  const r = checkFactuality('submit before 2027-01-01', facts);
  assert.equal(r.ok, false);
  assert.match(r.violation, /date/);
});

test('guaranteed-return and coercive framing are banned', () => {
  assert.equal(checkTone('guaranteed returns if you act now').ok, false);
  assert.equal(checkTone('do it or else there is a penalty').ok, false);
  assert.equal(checkTone('You are ₹2,000 short with 4 days left.').ok, true);
});

test('validateNudge composes factuality + tone + language into one verdict', () => {
  const good = validateNudge({
    why: '2026-08 value ₹48,000 (96%)', what: '₹2,000 short, 4 days left', cta: 'do a few more', language: 'hi-IN',
  }, facts);
  assert.equal(good.ok, true);

  const bad = validateNudge({
    why: 'guaranteed ₹48,000', what: 'x', cta: 'y', language: 'hi-IN',
  }, facts);
  assert.equal(bad.ok, false);
  assert.equal(bad.verdict, 'tone_failed');
});
