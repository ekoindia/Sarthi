'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('../scheduler');
const { config } = require('../config');
const { openDb } = require('../../../entities/jobs/db');
const repository = require('../../../entities/jobs/repository');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');

function seedDueHourlyJob(db, businessId) {
  return repository.create(
    db,
    {
      name: 'hourly job',
      enabled: true,
      data_source: { type: 'internal', entity: 'goal' },
      conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
      recipients: [{ label: 'ME', channels: [{ type: 'email', field: 'me_email', template: 'hi' }] }],
      cadence: 'hourly',
      time_of_day: null,
    },
    businessId,
    'seed'
  );
}

test('a tick runs every due schedulable job and reports it via onRun', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  seedGoal(db, businessId, meId, paId, { daysInactive: 10 });
  seedDueHourlyJob(db, businessId);

  const runs = [];
  const scheduler = createScheduler({ db, config, now: () => new Date(), onRun: (r) => runs.push(r) });
  await scheduler.tick();

  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].matched_count, 1);
});

test('manual-cadence jobs are never picked up by the scheduler', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  repository.create(
    db,
    {
      name: 'manual job',
      enabled: true,
      data_source: { type: 'internal', entity: 'micro_entrepreneur' },
      conditions: [{ field: 'tier', op: 'eq', value: 'gold' }],
      recipients: [{ label: 'ME', channels: [{ type: 'sms', field: 'me_phone', template: 'hi' }] }],
      cadence: 'manual',
      time_of_day: null,
    },
    businessId,
    'seed'
  );

  const runs = [];
  const scheduler = createScheduler({ db, config, now: () => new Date(), onRun: (r) => runs.push(r) });
  await scheduler.tick();
  assert.equal(runs.length, 0);
});

test('start() no-ops when playbooks.enabled is false; stop() is always safe', () => {
  const db = openDb(':memory:');
  const disabledConfig = { playbooks: { ...config.playbooks, enabled: false } };
  const scheduler = createScheduler({ db, config: disabledConfig });
  scheduler.start();
  scheduler.stop();
  scheduler.stop();
  assert.ok(true);
});

test('a tick error is routed to onError, not thrown', async () => {
  const db = openDb(':memory:');
  const errors = [];
  const scheduler = createScheduler({
    db,
    config,
    now: () => {
      throw new Error('clock unavailable');
    },
    onError: (err) => errors.push(err),
  });
  await scheduler.tick();
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /clock unavailable/);
});
