'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../jobs/db');
const repository = require('../repository');
const { seedBusiness } = require('../../jobs/__tests__/helpers');

function makeValue(overrides = {}) {
  return {
    name: 'Test sync',
    enabled: true,
    data_source: { type: 'google_sheet', spreadsheetId: 'sheet-1', range: 'A1:Z', secretKey: 'k' },
    conditions: null,
    identity_field: 'CSP Code',
    full_name_field: 'CSP Name',
    phone_field: 'CSP Mobile',
    email_field: null,
    product_external_ref: 'monthly-txn',
    product_name: 'Monthly Transactions',
    metric: 'txn_count',
    unit: 'count',
    goal_type: 'monthly_recurring',
    period: 'monthly',
    target_value: 20,
    value_field: 'Total Txn',
    cadence: 'manual',
    time_of_day: null,
    ...overrides,
  };
}

test('create + findById round-trip, JSON columns parsed back into objects/arrays', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = repository.create(db, makeValue(), businessId, 'user-1');
  assert.equal(sync.name, 'Test sync');
  assert.equal(sync.enabled, true);
  assert.deepEqual(sync.data_source, makeValue().data_source);
  assert.equal(sync.conditions, null);
  assert.equal(sync.target_value, 20);

  assert.deepEqual(repository.findById(db, sync.id), sync);
});

test('list scopes by business_id and excludes soft-deleted syncs', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const syncA = repository.create(db, makeValue({ name: 'A' }), businessA, 'user-1');
  repository.create(db, makeValue({ name: 'B' }), businessB, 'user-1');

  assert.deepEqual(repository.list(db, { businessIds: [businessA] }).map((s) => s.id), [syncA.id]);

  repository.remove(db, syncA.id, 'user-1');
  assert.equal(repository.list(db, { businessIds: [businessA] }).length, 0);
  assert.equal(repository.findById(db, syncA.id), null);
});

test('update patches only supplied columns and re-serializes JSON fields', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = repository.create(db, makeValue(), businessId, 'user-1');

  const updated = repository.update(db, sync.id, { enabled: false, cadence: 'daily', time_of_day: '09:00' }, 'user-2');
  assert.equal(updated.enabled, false);
  assert.equal(updated.cadence, 'daily');
  assert.equal(updated.time_of_day, '09:00');
  assert.equal(updated.updated_by, 'user-2');
  assert.deepEqual(updated.data_source, sync.data_source);
});

test('listSchedulable excludes manual-cadence syncs and syncs with a run already in progress', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  repository.create(db, makeValue({ cadence: 'manual' }), businessId, 'user-1');
  const hourly = repository.create(db, makeValue({ cadence: 'hourly' }), businessId, 'user-1');

  assert.deepEqual(repository.listSchedulable(db).map((s) => s.id), [hourly.id]);

  repository.createRun(db, { syncId: hourly.id, businessId, trigger: 'scheduled', startedAt: Date.now() });
  assert.equal(repository.listSchedulable(db).length, 0);
});

test('createRun/finishRun/addDetail build the audit trail read back via listRuns/listDetails', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = repository.create(db, makeValue(), businessId, 'user-1');

  const runId = repository.createRun(db, { syncId: sync.id, businessId, trigger: 'manual', startedAt: Date.now() });
  repository.addDetail(db, { runId, recipientLabel: 'Alice', status: 'ok' });
  repository.finishRun(db, runId, { status: 'completed', matchedCount: 1, createdMeCount: 1, updatedMeCount: 0, createdGoalCount: 1, recordedCount: 1, finishedAt: Date.now() });

  const runs = repository.listRuns(db, sync.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].created_me_count, 1);

  const details = repository.listDetails(db, runId);
  assert.equal(details.length, 1);
  assert.equal(details[0].status, 'ok');
  assert.equal(details[0].recipient_label, 'Alice');
});
