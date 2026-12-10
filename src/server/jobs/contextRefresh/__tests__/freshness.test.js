'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { freshnessOf } = require('../freshness');

test('never refreshed -> unknown', () => {
  assert.equal(freshnessOf(null, 'daily', new Date()), 'unknown');
  assert.equal(freshnessOf({ context_refreshed_at: null }, 'daily', new Date()), 'unknown');
});

test('within the cadence window (with grace) -> fresh', () => {
  const now = new Date(2026, 7, 14, 12, 0);
  const snapshot = { context_refreshed_at: now.getTime() - 20 * 60 * 60 * 1000 }; // 20h ago
  assert.equal(freshnessOf(snapshot, 'daily', now, 1.5), 'fresh');
});

test('past the graced window -> stale', () => {
  const now = new Date(2026, 7, 14, 12, 0);
  const snapshot = { context_refreshed_at: now.getTime() - 40 * 60 * 60 * 1000 }; // 40h ago, > 24h*1.5
  assert.equal(freshnessOf(snapshot, 'daily', now, 1.5), 'stale');
});

test('cadence off -> always fresh once refreshed at least once', () => {
  const now = new Date(2026, 7, 14, 12, 0);
  const snapshot = { context_refreshed_at: now.getTime() - 365 * 24 * 60 * 60 * 1000 };
  assert.equal(freshnessOf(snapshot, 'off', now), 'fresh');
});

test('weekly cadence uses a 7-day window', () => {
  const now = new Date(2026, 7, 14, 12, 0);
  const justUnder = { context_refreshed_at: now.getTime() - 10 * 24 * 60 * 60 * 1000 }; // 10d, < 7*1.5=10.5d
  const wayOver = { context_refreshed_at: now.getTime() - 12 * 24 * 60 * 60 * 1000 };
  assert.equal(freshnessOf(justUnder, 'weekly', now, 1.5), 'fresh');
  assert.equal(freshnessOf(wayOver, 'weekly', now, 1.5), 'stale');
});
