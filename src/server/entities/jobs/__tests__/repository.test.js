'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const repository = require('../repository');
const { seedBusiness } = require('./helpers');

function makeJobValue(overrides = {}) {
  return {
    name: 'Inactivity nudge',
    enabled: true,
    data_source: { type: 'internal', entity: 'goal' },
    conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
    recipients: [
      { label: 'ME', channels: [{ type: 'email', field: 'me_email', template: 'Hi {{me_full_name}}' }] },
    ],
    cadence: 'manual',
    time_of_day: null,
    ...overrides,
  };
}

test('create + findById round-trip, JSON columns parsed back into objects/arrays', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);

  const job = repository.create(db, makeJobValue(), businessId, 'user-1');
  assert.equal(job.name, 'Inactivity nudge');
  assert.equal(job.business_id, businessId);
  assert.deepEqual(job.data_source, { type: 'internal', entity: 'goal' });
  assert.deepEqual(job.conditions, [{ field: 'days_inactive', op: 'gt', value: 7 }]);
  assert.equal(job.recipients[0].label, 'ME');

  const found = repository.findById(db, job.id);
  assert.deepEqual(found, job);
});

test('list scopes by business_id and excludes soft-deleted jobs', () => {
  const db = openDb(':memory:');
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);

  const jobA = repository.create(db, makeJobValue({ name: 'A' }), businessA, 'user-1');
  repository.create(db, makeJobValue({ name: 'B' }), businessB, 'user-1');

  const listA = repository.list(db, { businessIds: [businessA] });
  assert.equal(listA.length, 1);
  assert.equal(listA[0].id, jobA.id);

  repository.remove(db, jobA.id, 'user-1');
  assert.equal(repository.list(db, { businessIds: [businessA] }).length, 0);
  assert.equal(repository.findById(db, jobA.id), null);
});

test('update patches only supplied columns and re-serializes JSON fields', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const job = repository.create(db, makeJobValue(), businessId, 'user-1');

  const updated = repository.update(db, job.id, { enabled: false, cadence: 'daily', time_of_day: '09:00' }, 'user-2');
  assert.equal(updated.enabled, false);
  assert.equal(updated.cadence, 'daily');
  assert.equal(updated.time_of_day, '09:00');
  assert.equal(updated.updated_by, 'user-2');
  // Untouched JSON columns survive the patch unchanged.
  assert.deepEqual(updated.conditions, job.conditions);
});

test('listSchedulable excludes manual-cadence jobs and jobs with a run already in progress', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);

  const manualJob = repository.create(db, makeJobValue({ cadence: 'manual' }), businessId, 'user-1');
  const hourlyJob = repository.create(
    db,
    makeJobValue({ cadence: 'hourly' }),
    businessId,
    'user-1'
  );

  let schedulable = repository.listSchedulable(db);
  assert.deepEqual(schedulable.map((j) => j.id).sort(), [hourlyJob.id]);

  repository.createRun(db, { jobId: hourlyJob.id, businessId, trigger: 'scheduled', startedAt: Date.now() });
  schedulable = repository.listSchedulable(db);
  assert.equal(schedulable.length, 0);

  void manualJob;
});

test('createRun/finishRun/addAlert build the audit trail read back via listRuns/listAlerts', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const job = repository.create(db, makeJobValue(), businessId, 'user-1');

  const runId = repository.createRun(db, { jobId: job.id, businessId, trigger: 'manual', startedAt: Date.now() });
  repository.addAlert(db, {
    jobRunId: runId,
    recipientLabel: 'ME',
    channel: 'email',
    recipient: 'rekha@example.com',
    status: 'sent',
    outboxId: 'outbox-1',
  });
  repository.finishRun(db, runId, { status: 'completed', matchedCount: 1, finishedAt: Date.now() });

  const runs = repository.listRuns(db, job.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].matched_count, 1);

  const alerts = repository.listAlerts(db, runId);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].status, 'sent');
  assert.equal(alerts[0].recipient, 'rekha@example.com');
});

test('a job with no guardrails round-trips guardrails as null (zero regression for pre-existing Jobs)', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const job = repository.create(db, makeJobValue(), businessId, 'user-1');
  assert.equal(job.guardrails, null);
});

test('guardrails round-trip through create/update as a parsed object', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const guardrails = { identityField: 'cspCode', cooldownDays: 1, maxNudges: 4 };
  const job = repository.create(db, makeJobValue({ guardrails }), businessId, 'user-1');
  assert.deepEqual(job.guardrails, guardrails);

  const cleared = repository.update(db, job.id, { guardrails: null }, 'user-2');
  assert.equal(cleared.guardrails, null);
});

test('job_recipient_state: recordSend increments nudge_count and sets last_notified_at, upserting on repeat', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const job = repository.create(db, makeJobValue(), businessId, 'user-1');

  assert.equal(repository.getRecipientState(db, job.id, 'CSP-1', 'whatsapp'), null);

  repository.recordSend(db, job.id, 'CSP-1', 'whatsapp', 1000);
  let state = repository.getRecipientState(db, job.id, 'CSP-1', 'whatsapp');
  assert.equal(state.nudgeCount, 1);
  assert.equal(state.lastNotifiedAt, 1000);
  assert.equal(state.suppressedReason, null);

  repository.recordSend(db, job.id, 'CSP-1', 'whatsapp', 2000);
  state = repository.getRecipientState(db, job.id, 'CSP-1', 'whatsapp');
  assert.equal(state.nudgeCount, 2);
  assert.equal(state.lastNotifiedAt, 2000);
});

test('job_recipient_state: setSuppressed sets/clears suppressed_reason without disturbing nudge_count', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const job = repository.create(db, makeJobValue(), businessId, 'user-1');

  repository.recordSend(db, job.id, 'CSP-2', 'whatsapp', 1000);
  repository.setSuppressed(db, job.id, 'CSP-2', 'whatsapp', 'replied_stop');
  let state = repository.getRecipientState(db, job.id, 'CSP-2', 'whatsapp');
  assert.equal(state.suppressedReason, 'replied_stop');
  assert.equal(state.nudgeCount, 1);

  repository.setSuppressed(db, job.id, 'CSP-2', 'whatsapp', null);
  state = repository.getRecipientState(db, job.id, 'CSP-2', 'whatsapp');
  assert.equal(state.suppressedReason, null);
});

test('addAlert/listAlerts round-trip a skipped alert with its skip_reason', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const job = repository.create(db, makeJobValue(), businessId, 'user-1');
  const runId = repository.createRun(db, { jobId: job.id, businessId, trigger: 'manual', startedAt: Date.now() });

  repository.addAlert(db, {
    jobRunId: runId,
    recipientLabel: 'ME',
    channel: 'whatsapp',
    recipient: '919876543210',
    status: 'skipped',
    skipReason: 'cooldown',
  });

  const [alert] = repository.listAlerts(db, runId);
  assert.equal(alert.status, 'skipped');
  assert.equal(alert.skip_reason, 'cooldown');
});
