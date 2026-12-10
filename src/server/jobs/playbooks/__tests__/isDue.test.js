'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isDue } = require('../isDue');

test('manual cadence is never due', () => {
  assert.equal(isDue({ now: new Date(), cadence: 'manual', lastRunStartedAt: null }), false);
});

test('hourly cadence is due immediately if never run, then only after 1h has elapsed', () => {
  const now = new Date('2026-08-13T10:00:00');
  assert.equal(isDue({ now, cadence: 'hourly', lastRunStartedAt: null }), true);
  assert.equal(isDue({ now, cadence: 'hourly', lastRunStartedAt: now.getTime() - 30 * 60 * 1000 }), false);
  assert.equal(isDue({ now, cadence: 'hourly', lastRunStartedAt: now.getTime() - 61 * 60 * 1000 }), true);
});

test('daily cadence is due once per day at time_of_day (UTC), restart-safe via lastRunStartedAt', () => {
  // 'Z' suffix required — without it, the string is parsed in the process's
  // local timezone (see isDue.js's header for the real bug this guards
  // against: time_of_day is always UTC, regardless of what TZ the process
  // itself happens to run under).
  const before = new Date('2026-08-13T08:59:00Z');
  const at = new Date('2026-08-13T09:00:00Z');
  const after = new Date('2026-08-13T09:05:00Z');

  assert.equal(isDue({ now: before, cadence: 'daily', timeOfDay: '09:00', lastRunStartedAt: null }), false);
  assert.equal(isDue({ now: at, cadence: 'daily', timeOfDay: '09:00', lastRunStartedAt: null }), true);
  assert.equal(isDue({ now: after, cadence: 'daily', timeOfDay: '09:00', lastRunStartedAt: null }), true);

  // Already ran during today's window -> not due again today.
  const ranAt = new Date('2026-08-13T09:00:30Z').getTime();
  assert.equal(isDue({ now: after, cadence: 'daily', timeOfDay: '09:00', lastRunStartedAt: ranAt }), false);

  // A run from yesterday's window doesn't block today's.
  const yesterday = new Date('2026-08-12T09:00:30Z').getTime();
  assert.equal(isDue({ now: after, cadence: 'daily', timeOfDay: '09:00', lastRunStartedAt: yesterday }), true);
});

test('unknown cadence throws', () => {
  assert.throws(() => isDue({ now: new Date(), cadence: 'weekly' }));
});
