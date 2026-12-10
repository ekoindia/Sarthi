'use strict';

// Test plan for docs/runbooks/first-run-seed.md §7 — idempotency, fresh-install detection,
// crash-recovery self-heal, and non-trivial progress. Runs against an isolated
// :memory: db per test (migrations applied by apps/server/src/db.js#openDb).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const { openDb } = require(path.join(ROOT, 'apps', 'server', 'src', 'db.js'));
const businesses = require(path.join(ROOT, 'apps', 'server', 'src', 'entities', 'businesses', 'repository.js'));
const { seedSampleData } = require('../lib/seedData');

const FIXED_NOW = new Date('2026-07-28T12:00:00Z');

function counts(db) {
  return {
    business: db.prepare('SELECT COUNT(*) AS n FROM business').get().n,
    user: db.prepare('SELECT COUNT(*) AS n FROM user').get().n,
    micro_entrepreneur: db.prepare('SELECT COUNT(*) AS n FROM micro_entrepreneur').get().n,
    product_activity: db.prepare('SELECT COUNT(*) AS n FROM product_activity').get().n,
    goal: db.prepare('SELECT COUNT(*) AS n FROM goal').get().n,
    progress_event: db.prepare('SELECT COUNT(*) AS n FROM progress_event').get().n,
  };
}

test('fresh install writes the full seed tree with the documented row counts', () => {
  const db = openDb(':memory:');
  const result = seedSampleData(db, { now: FIXED_NOW });

  assert.equal(result.mode, 'fresh_install');
  assert.equal(result.printCredentials, true);
  assert.deepEqual(counts(db), {
    business: 1,
    user: 2,
    micro_entrepreneur: 4,
    product_activity: 3,
    goal: 4,
    progress_event: 9,
  });
});

test('idempotency: calling seedSampleData twice does not duplicate any row', () => {
  const db = openDb(':memory:');
  seedSampleData(db, { now: FIXED_NOW });
  const first = counts(db);

  const second = seedSampleData(db, { now: FIXED_NOW });
  assert.equal(second.mode, 'top_up');
  assert.equal(second.printCredentials, false, 'credentials must not be reprinted on top-up');
  assert.deepEqual(counts(db), first, 'row counts must be identical after a second run');
  assert.deepEqual(second.counts, {
    products: 0,
    microEntrepreneurs: 0,
    goals: 0,
    achievements: 0,
  });
});

test('fresh-install detection: a database with an unrelated business is left untouched', () => {
  const db = openDb(':memory:');
  businesses.create(
    db,
    {
      external_ref: 'real-business',
      name: 'Real Co',
      status: 'active',
      default_currency: 'INR',
      default_timezone: 'Asia/Kolkata',
      default_locale: 'en-IN',
      contact_email: null,
      notes: null,
      nudge_frequency_cap: null,
      default_channels_allowed: ['sms'],
    },
    'test'
  );

  const result = seedSampleData(db, { now: FIXED_NOW });

  assert.equal(result.mode, 'skip');
  assert.deepEqual(counts(db), {
    business: 1,
    user: 0,
    micro_entrepreneur: 0,
    product_activity: 0,
    goal: 0,
    progress_event: 0,
  });
});

test('crash-recovery: a mid-seed run (business/users/MEs only) self-heals to full on the next call', () => {
  const db = openDb(':memory:');

  // Simulate a crash after the business+users+MEs step but before Goals/Achievements
  // exist, by seeding a database that has no sample-business at all, then manually
  // truncating goal/progress_event after a full run (equivalent to "never got there").
  seedSampleData(db, { now: FIXED_NOW });
  db.prepare('DELETE FROM progress_event').run();
  db.prepare('DELETE FROM goal').run();
  const midCrashCounts = counts(db);
  assert.equal(midCrashCounts.goal, 0);
  assert.equal(midCrashCounts.progress_event, 0);
  assert.equal(midCrashCounts.micro_entrepreneur, 4, 'MEs from the "pre-crash" run remain');

  const result = seedSampleData(db, { now: FIXED_NOW });

  assert.equal(result.mode, 'top_up');
  assert.deepEqual(counts(db), {
    business: 1,
    user: 2,
    micro_entrepreneur: 4,
    product_activity: 3,
    goal: 4,
    progress_event: 9,
  });
  assert.equal(result.counts.goals, 4, 'goals were (re-)created on the self-heal run');
  assert.equal(result.counts.achievements, 9, 'achievements were (re-)created on the self-heal run');
  assert.equal(result.counts.microEntrepreneurs, 0, 'existing MEs were reused, not duplicated');
});

test('non-trivial progress: at least one goal has real (non-zero) progress and at least one is at_risk', () => {
  const db = openDb(':memory:');
  seedSampleData(db, { now: FIXED_NOW });

  const goalRows = db.prepare('SELECT external_ref, progress_pct, pace_status FROM goal').all();
  const rekhaGoal = goalRows.find((g) => g.external_ref === 'G-AEPS-88');

  assert.ok(rekhaGoal, 'seeded Rekha AePS goal exists');
  assert.notEqual(rekhaGoal.progress_pct, 0);
  assert.notEqual(rekhaGoal.progress_pct, null);
  assert.ok(
    goalRows.some((g) => g.pace_status === 'at_risk'),
    'at least one seeded goal is at_risk'
  );
});

test('seeded operator has no business scope by default (deny-by-default floor)', () => {
  const db = openDb(':memory:');
  seedSampleData(db, { now: FIXED_NOW });

  const operator = db.prepare("SELECT business_id, role FROM user WHERE role = 'operator'").get();
  assert.equal(operator.business_id, null);

  const admin = db.prepare("SELECT business_id, role FROM user WHERE role = 'business_admin'").get();
  assert.notEqual(admin.business_id, null);
});

test('every seeded row is scoped to the sample business only', () => {
  const db = openDb(':memory:');
  const result = seedSampleData(db, { now: FIXED_NOW });
  const businessId = result.business.id;

  for (const table of ['micro_entrepreneur', 'product_activity', 'goal']) {
    const stray = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE business_id != ?`).get(businessId);
    assert.equal(stray.n, 0, `${table} has a row outside the sample business`);
  }
});
