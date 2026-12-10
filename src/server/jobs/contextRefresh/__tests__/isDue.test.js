'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isDue, cadenceWindowMs } = require('../isDue');

// All `now` values built with Date.UTC — isDue's time_of_day is UTC (see
// isDue.js's header for the real bug this guards against: building `now`
// with the local Date constructor instead let the process's own timezone
// silently reinterpret time_of_day, which broke live on the real deployment
// where the container runs with TZ=Asia/Kolkata).

test('cadence "off" is never due', () => {
  assert.equal(isDue({ now: new Date(Date.UTC(2026, 7, 14, 9, 0)), cadence: 'off', timeOfDay: '03:00' }), false);
});

test('daily: not due before scheduled time today', () => {
  const now = new Date(Date.UTC(2026, 7, 14, 2, 59));
  assert.equal(isDue({ now, cadence: 'daily', timeOfDay: '03:00', lastRunStartedAt: null }), false);
});

test('daily: due at/after scheduled time with no prior run', () => {
  const now = new Date(Date.UTC(2026, 7, 14, 3, 0));
  assert.equal(isDue({ now, cadence: 'daily', timeOfDay: '03:00', lastRunStartedAt: null }), true);
  const later = new Date(Date.UTC(2026, 7, 14, 9, 30));
  assert.equal(isDue({ now: later, cadence: 'daily', timeOfDay: '03:00', lastRunStartedAt: null }), true);
});

test('daily: not due again once this window already ran', () => {
  const scheduledToday = new Date(Date.UTC(2026, 7, 14, 3, 0)).getTime();
  const later = new Date(Date.UTC(2026, 7, 14, 10, 0));
  assert.equal(
    isDue({ now: later, cadence: 'daily', timeOfDay: '03:00', lastRunStartedAt: scheduledToday }),
    false
  );
});

test('daily: restart after a missed fire still catches up (crash-safe)', () => {
  // last run was yesterday's window; today's window hasn't run yet even though it's 03:05
  const yesterdayRun = new Date(Date.UTC(2026, 7, 13, 3, 0)).getTime();
  const now = new Date(Date.UTC(2026, 7, 14, 3, 5));
  assert.equal(isDue({ now, cadence: 'daily', timeOfDay: '03:00', lastRunStartedAt: yesterdayRun }), true);
});

test('weekly: only due on the configured day', () => {
  // 2026-08-10 is a Monday
  const monday = new Date(Date.UTC(2026, 7, 10, 3, 0));
  const tuesday = new Date(Date.UTC(2026, 7, 11, 3, 0));
  assert.equal(isDue({ now: monday, cadence: 'weekly', timeOfDay: '03:00', dayOfWeek: 'monday' }), true);
  assert.equal(isDue({ now: tuesday, cadence: 'weekly', timeOfDay: '03:00', dayOfWeek: 'monday' }), false);
});

test('weekly requires dayOfWeek', () => {
  assert.throws(() => isDue({ now: new Date(), cadence: 'weekly', timeOfDay: '03:00' }));
});

test('rejects an unknown cadence', () => {
  assert.throws(() => isDue({ now: new Date(), cadence: 'hourly', timeOfDay: '03:00' }));
});

test('rejects a malformed time_of_day', () => {
  assert.throws(() => isDue({ now: new Date(), cadence: 'daily', timeOfDay: '25:99' }));
});

test('cadenceWindowMs', () => {
  assert.equal(cadenceWindowMs('daily'), 24 * 60 * 60 * 1000);
  assert.equal(cadenceWindowMs('weekly'), 7 * 24 * 60 * 60 * 1000);
  assert.equal(cadenceWindowMs('off'), Infinity);
});
