'use strict';

// Real incident 2026-09-29: a scheduled sheet_sync_run that started on
// 2026-08-19 never called finishRun (process died mid-run) and stayed
// 'running' forever, which permanently excluded that sync from
// listSchedulable's "no run already in progress" guard — 25+ days of silent
// staleness feeding a real WhatsApp nudge with month-old scheme numbers.
// These tests cover the reaper that makes that self-heal.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness } = require('../../../entities/jobs/__tests__/helpers');
const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
const { createScheduler } = require('../scheduler');

function makeSyncValue(overrides = {}) {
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
    cadence: 'daily',
    time_of_day: '04:30',
    ...overrides,
  };
}

test('reapStaleRuns marks a running run older than the staleness timeout as failed', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const orphanedAt = Date.parse('2026-08-19T04:52:50.659Z');
  const runId = sheetSyncsRepo.createRun(db, { syncId: sync.id, businessId, trigger: 'scheduled', startedAt: orphanedAt });

  const now = Date.parse('2026-09-29T12:00:00.000Z');
  const reaped = sheetSyncsRepo.reapStaleRuns(db, { now, staleAfterMs: 30 * 60_000 });

  assert.deepEqual(reaped, [runId]);
  const run = sheetSyncsRepo.findRunById(db, runId);
  assert.equal(run.status, 'failed');
  assert.match(run.error, /reaped/);
  assert.equal(run.finished_at, new Date(now).toISOString());
});

test('reapStaleRuns leaves a genuinely recent running run alone', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const now = Date.now();
  const runId = sheetSyncsRepo.createRun(db, { syncId: sync.id, businessId, trigger: 'scheduled', startedAt: now - 5_000 });

  const reaped = sheetSyncsRepo.reapStaleRuns(db, { now, staleAfterMs: 30 * 60_000 });

  assert.deepEqual(reaped, []);
  assert.equal(sheetSyncsRepo.findRunById(db, runId).status, 'running');
});

test('reapStaleRuns never touches an already-finished run', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const longAgo = Date.parse('2026-08-19T04:52:50.659Z');
  const runId = sheetSyncsRepo.createRun(db, { syncId: sync.id, businessId, trigger: 'scheduled', startedAt: longAgo });
  sheetSyncsRepo.finishRun(db, runId, { status: 'completed', matchedCount: 1, finishedAt: longAgo + 2000 });

  const reaped = sheetSyncsRepo.reapStaleRuns(db, { now: Date.parse('2026-09-29T12:00:00.000Z'), staleAfterMs: 30 * 60_000 });

  assert.deepEqual(reaped, []);
  assert.equal(sheetSyncsRepo.findRunById(db, runId).status, 'completed');
});

test('scheduler tick reaps a stale run first, then schedules the now-unblocked sync in the same tick', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  // Orphaned run from well before "now" — same shape as the real incident.
  sheetSyncsRepo.createRun(db, {
    syncId: sync.id,
    businessId,
    trigger: 'scheduled',
    startedAt: Date.parse('2026-08-19T04:52:50.659Z'),
  });

  const nowDate = new Date('2026-09-29T05:00:00.000Z'); // past today's 04:30 scheduled instant
  let reapedIds = null;
  const runs = [];
  const scheduler = createScheduler({
    db,
    now: () => nowDate,
    config: { sheetSync: { enabled: true, tickMs: 60_000, staleRunMs: 30 * 60_000 } },
    onReap: (ids) => {
      reapedIds = ids;
    },
    onRun: (run) => runs.push(run),
  });

  await scheduler.tick();

  assert.equal(reapedIds.length, 1, 'the orphaned run should have been reaped this tick');
  // No real Google Sheets credential in this test, so the attempted run
  // itself fails to fetch — what matters here is that it was attempted at
  // all (unblocked), not that it succeeded.
  assert.equal(runs.length, 1, 'the sync should no longer be blocked, and should run in the same tick');
  assert.notEqual(runs[0].status, 'running', 'the new run must resolve synchronously within the tick, not hang');

  // The scheduler's own real run for "now" must not itself be immediately
  // reapable next tick — reaping only targets runs older than the timeout.
  const liveRuns = sheetSyncsRepo.listRuns(db, sync.id, 5);
  const stillRunning = liveRuns.filter((r) => r.status === 'running');
  assert.equal(stillRunning.length, 0, 'runSheetSync should have finished synchronously within the tick');
});

test('a recent running run (not yet stale) keeps blocking scheduling, same as before this fix', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSyncValue(), businessId, 'actor-1');

  const nowDate = new Date('2026-09-29T05:00:00.000Z');
  sheetSyncsRepo.createRun(db, {
    syncId: sync.id,
    businessId,
    trigger: 'scheduled',
    startedAt: nowDate.getTime() - 60_000, // 1 minute ago — well under the 30 min timeout
  });

  const runs = [];
  const scheduler = createScheduler({
    db,
    now: () => nowDate,
    config: { sheetSync: { enabled: true, tickMs: 60_000, staleRunMs: 30 * 60_000 } },
    onRun: (run) => runs.push(run),
  });

  await scheduler.tick();

  assert.equal(runs.length, 0, 'a genuinely in-progress run must still block scheduling');
});
