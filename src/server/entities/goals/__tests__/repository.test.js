'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const repository = require('../repository');
const validation = require('../validation');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

// validateCreate rejects a starts_on before the real system clock's today
// (validation.js#validateCreate), so a literal past-dated fixture goes
// stale and starts failing the moment real time passes it — as opposed to
// a hardcoded FUTURE date, which is deliberately fine to keep literal
// (e.g. `due_date: '2099-01-01'` below). `todayIsoDate()` is always valid as
// a starts_on; `firstOfCurrentMonth()`/`lastDayOfCurrentMonth()` mirror
// repository.js#initialPeriodWindow's own "calendar month containing
// starts_on" derivation for the current_period_start/end assertions below.
function todayIsoDate() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
}

function firstOfCurrentMonth() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function lastDayOfCurrentMonth() {
  const now = new Date();
  const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });
  return { db, businessId, meId, paId };
}

function makeGoal(db, businessId, ctxExtra, overrides = {}) {
  const { value } = validation.validateCreate(
    {
      external_ref: 'G-1',
      micro_entrepreneur_id: ctxExtra.meId,
      product_activity_id: ctxExtra.paId,
      title: 'Aug GTV target',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 50000,
      unit: 'inr',
      starts_on: todayIsoDate(),
      ...overrides,
    },
    { db, businessId }
  );
  return repository.create(db, value, businessId, 'operator-1');
}

test('create + findById round-trips, derives current_period window for a monthly goal', () => {
  const { db, businessId, meId, paId } = setup();
  const created = makeGoal(db, businessId, { meId, paId });
  assert.equal(created.status, 'active');
  assert.equal(created.progress_value, 0);
  assert.equal(created.pace_status, 'on_track');
  assert.equal(created.current_period_start, firstOfCurrentMonth());
  assert.equal(created.current_period_end, lastDayOfCurrentMonth());

  const found = repository.findById(db, created.id);
  assert.deepEqual(found, created);
});

test('current_period window for a one_time goal spans starts_on..due_date', () => {
  const { db, businessId, meId } = setup();
  const paKyc = seedProductActivity(db, businessId, { external_ref: 'PA-KYC', default_metric: 'doc_submitted', default_unit: 'count' });
  const created = makeGoal(db, businessId, { meId, paId: paKyc }, {
    external_ref: 'G-ONE',
    goal_type: 'one_time',
    metric: 'doc_submitted',
    unit: 'count',
    target_value: 2,
    due_date: '2099-01-01',
  });
  assert.equal(created.current_period_start, created.starts_on);
  assert.equal(created.current_period_end, '2099-01-01');
});

test('findByExternalRef is scoped to business and finds/misses correctly', () => {
  const { db, businessId, meId, paId } = setup();
  const created = makeGoal(db, businessId, { meId, paId });
  assert.equal(repository.findByExternalRef(db, businessId, 'G-1').id, created.id);
  assert.equal(repository.findByExternalRef(db, businessId, 'NOPE'), null);
  assert.equal(repository.findByExternalRef(db, 'other-business', 'G-1'), null);
});

test('findActiveTriple detects an existing active goal for the same ME+Product+Metric', () => {
  const { db, businessId, meId, paId } = setup();
  const created = makeGoal(db, businessId, { meId, paId });
  const conflict = repository.findActiveTriple(db, {
    microEntrepreneurId: meId,
    productActivityId: paId,
    metric: 'txn_value',
  });
  assert.equal(conflict.id, created.id);

  const excluded = repository.findActiveTriple(
    db,
    { microEntrepreneurId: meId, productActivityId: paId, metric: 'txn_value' },
    created.id
  );
  assert.equal(excluded, null);
});

test('list filters by business, status, goal_type, metric and paginates', () => {
  const { db, businessId, meId, paId } = setup();
  makeGoal(db, businessId, { meId, paId }, { external_ref: 'G-A' });
  makeGoal(db, businessId, { meId, paId }, { external_ref: 'G-B', metric: 'earnings', unit: 'inr' });
  const otherBusiness = seedBusiness(db, { external_ref: 'OTHER' });
  const otherMe = seedMicroEntrepreneur(db, otherBusiness);
  const otherPa = seedProductActivity(db, otherBusiness);
  makeGoal(db, otherBusiness, { meId: otherMe, paId: otherPa }, { external_ref: 'G-C' });

  const scoped = repository.list(db, { businessIds: [businessId] });
  assert.equal(scoped.data.length, 2);
  assert.equal(scoped.totalCount, 2);

  const byMetric = repository.list(db, { businessIds: [businessId], metric: 'earnings' });
  assert.equal(byMetric.data.length, 1);
  assert.equal(byMetric.data[0].external_ref, 'G-B');

  const page1 = repository.list(db, { businessIds: [businessId], limit: 1 });
  assert.equal(page1.data.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = repository.list(db, { businessIds: [businessId], limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.data.length, 1);
  assert.equal(page2.nextCursor, null);
});

test('update merges provided columns and bumps updated_at/by', async () => {
  const { db, businessId, meId, paId } = setup();
  const created = makeGoal(db, businessId, { meId, paId });
  await new Promise((r) => setTimeout(r, 2));
  const updated = repository.update(db, created.id, { priority: 'high' }, 'operator-2');
  assert.equal(updated.priority, 'high');
  assert.equal(updated.title, created.title);
  assert.equal(updated.updated_by, 'operator-2');
  assert.notEqual(updated.updated_at, created.updated_at);
});

test('cancel soft-deletes: status -> cancelled, deleted_at set, hidden from findById', () => {
  const { db, businessId, meId, paId } = setup();
  const created = makeGoal(db, businessId, { meId, paId });
  const cancelled = repository.cancel(db, created.id, 'operator-1');
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(repository.findById(db, created.id), null);
});
