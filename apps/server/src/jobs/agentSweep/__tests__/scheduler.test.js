'use strict';

// No scheduler test existed before entities/systemJobs (db/migrations/0025) gave
// this scheduler a DB-backed enabled/cadence/time_of_day to gate on — these
// cover exactly that new gating, not the sweep logic itself (agent/engine.js
// already has its own tests for that).

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { createScheduler, outcomeFromRun } = require('../scheduler');
const systemJobsRepo = require('../../../entities/systemJobs/repository');

function setState(db, patch) {
  const sets = Object.keys(patch)
    .map((k) => `${k} = ?`)
    .join(', ');
  db.prepare(`UPDATE job_schedule_state SET ${sets} WHERE job_name = 'agentSweep'`).run(...Object.values(patch));
}

test('tick does nothing when the job is disabled, even if the scheduled time has passed', async () => {
  const db = openDb(':memory:');
  setState(db, { enabled: 0 });

  let sawTick = null;
  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T12:00:00Z'), onTick: (e) => (sawTick = e) });
  await scheduler.tick();

  assert.deepEqual(sawTick, { due: false });
  const row = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.equal(row.last_run_started_at, 0, 'a disabled job must never write a run timestamp');
});

test('tick does nothing when cadence is manual, even if the scheduled time has passed', async () => {
  const db = openDb(':memory:');
  setState(db, { cadence: 'manual' });

  let sawTick = null;
  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T12:00:00Z'), onTick: (e) => (sawTick = e) });
  await scheduler.tick();

  assert.deepEqual(sawTick, { due: false });
  const row = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.equal(row.last_run_started_at, 0);
});

test('tick runs and records last_run_started_at once past today\'s scheduled time_of_day', async () => {
  const db = openDb(':memory:');
  setState(db, { time_of_day: '05:00' });

  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T06:00:00Z') });
  await scheduler.tick();

  const row = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.ok(row.last_run_started_at > 0);
});

test('a second tick the same day does not re-run', async () => {
  const db = openDb(':memory:');
  setState(db, { time_of_day: '05:00' });

  let runCount = 0;
  const scheduler = createScheduler({
    db,
    now: () => new Date('2026-08-26T06:00:00Z'),
    onRun: () => runCount++,
  });
  await scheduler.tick();
  await scheduler.tick();

  assert.equal(runCount, 1);
});

// Real gap found 2026-08-31: last_run_ok/last_run_error (db/migrations/0032)
// existed but nothing ever called recordRunOutcome — a run could resolve
// with real per-business errors inside `results` and still show no signal
// anywhere. These prove the wiring now closes that gap.
test('outcomeFromRun reports ok:true when every business result is error-free', () => {
  const run = { results: [{ business_id: 'b1', goals_swept: 3 }, { business_id: 'b2', goals_swept: 0 }] };
  assert.deepEqual(outcomeFromRun(run), { ok: true });
});

test('outcomeFromRun reports ok:false with the real error when a business result carries one', () => {
  const run = { results: [{ business_id: 'b1', error: 'boom' }, { business_id: 'b2', goals_swept: 5 }] };
  const outcome = outcomeFromRun(run);
  assert.equal(outcome.ok, false);
  assert.match(outcome.error, /1 of 2 businesses failed: boom/);
});

test('tick records last_run_ok = true on a real successful run (no businesses to sweep)', async () => {
  const db = openDb(':memory:');
  setState(db, { time_of_day: '05:00' });

  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T06:00:00Z') });
  await scheduler.tick();

  const row = db.prepare("SELECT last_run_ok, last_run_error FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.equal(row.last_run_ok, 1);
  assert.equal(row.last_run_error, null);
});

test('setLastRunStartedAt (shared with the manual /run route) is what tick reads back', async () => {
  const db = openDb(':memory:');
  systemJobsRepo.setLastRunStartedAt(db, 'agentSweep', new Date('2026-08-26T05:00:00Z').getTime());

  let sawTick = null;
  const scheduler = createScheduler({ db, now: () => new Date('2026-08-26T06:00:00Z'), onTick: (e) => (sawTick = e) });
  await scheduler.tick();

  assert.deepEqual(sawTick, { due: false }, 'a manual run earlier today must count as already-run for the daily schedule too');
});
