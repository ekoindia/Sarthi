'use strict';

// Mirrors agentSweep/__tests__/scheduler.test.js — same DB-backed
// enabled/cadence/time_of_day gating (db/migrations/0025, entities/systemJobs),
// just keyed on job_name = 'insights'.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { createScheduler, outcomeFromRun } = require('../scheduler');

function setState(db, patch) {
  const sets = Object.keys(patch)
    .map((k) => `${k} = ?`)
    .join(', ');
  db.prepare(`UPDATE job_schedule_state SET ${sets} WHERE job_name = 'insights'`).run(...Object.values(patch));
}

test('tick does nothing when the job is disabled, even if the scheduled time has passed', async () => {
  const db = openDb(':memory:');
  setState(db, { enabled: 0 });

  let sawTick = null;
  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T12:00:00Z'), onTick: (e) => (sawTick = e) });
  await scheduler.tick();

  assert.deepEqual(sawTick, { due: false });
});

test('tick does nothing when cadence is manual, even if the scheduled time has passed', async () => {
  const db = openDb(':memory:');
  setState(db, { cadence: 'manual' });

  let sawTick = null;
  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T12:00:00Z'), onTick: (e) => (sawTick = e) });
  await scheduler.tick();

  assert.deepEqual(sawTick, { due: false });
  const row = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'insights'").get();
  assert.equal(row.last_run_started_at, 0);
});

test('tick runs and records last_run_started_at once past today\'s scheduled time_of_day', async () => {
  const db = openDb(':memory:');
  setState(db, { time_of_day: '05:30' });

  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T06:00:00Z') });
  await scheduler.tick();

  const row = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'insights'").get();
  assert.ok(row.last_run_started_at > 0);
});

// Real gap found 2026-08-31: runInsightsAgent isolates each per-ME LLM
// failure, so a tick where MOST evaluations fail (live: 1,131 of 2,867,
// mostly the same "every product evaluation failed or was unparseable"
// error) still resolves normally — nothing threw, so nothing was ever
// recorded as unhealthy. outcomeFromRun is the real fix: a high failure
// RATIO among attempted reviews is treated as ok:false, not just a thrown
// exception.
test('outcomeFromRun reports ok:true when nothing was attempted (nothing eligible today)', () => {
  assert.deepEqual(outcomeFromRun({ considered: 0, applied: 0, no_recommendation: 0, failed: 0 }), { ok: true });
});

test('outcomeFromRun reports ok:true when failures are a small minority of what was attempted', () => {
  const run = { considered: 100, applied: 40, no_recommendation: 58, failed: 2 };
  assert.deepEqual(outcomeFromRun(run), { ok: true });
});

test('outcomeFromRun reports ok:false with the real counts once the failure ratio crosses the alert threshold', () => {
  const run = { considered: 2867, applied: 686, no_recommendation: 1050, failed: 1131 };
  const outcome = outcomeFromRun(run);
  assert.equal(outcome.ok, false);
  assert.match(outcome.error, /1131 of 2867 insight reviews failed/);
});

test('tick records last_run_ok = true on a real successful run (nothing eligible today)', async () => {
  const db = openDb(':memory:');
  setState(db, { time_of_day: '05:30' });

  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T06:00:00Z') });
  await scheduler.tick();

  const row = db.prepare("SELECT last_run_ok, last_run_error FROM job_schedule_state WHERE job_name = 'insights'").get();
  assert.equal(row.last_run_ok, 1);
  assert.equal(row.last_run_error, null);
});
