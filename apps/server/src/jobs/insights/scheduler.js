'use strict';

// Same "one unref'd setInterval" shape as jobs/agentSweep/scheduler.js —
// including the same durable-state fix (db/migrations/0023): `lastRunStartedAt`
// is persisted in `job_schedule_state`, not just an in-memory variable a
// restart forgets.
//
// enabled/cadence/timeOfDay are read from that same table every tick
// (db/migrations/0025, entities/systemJobs) rather than the static `config`
// below — see agentSweep/scheduler.js's header for the full rationale.

const { isDue } = require('./isDue');
const { runInsightsAgent } = require('./runner');
const { config: defaultConfig } = require('./config');
const systemJobs = require('../../entities/systemJobs/repository');

// A resolved (non-throwing) run is not automatically "healthy" — runner.js
// isolates each per-ME LLM failure so one tick where MOST evaluations fail
// (found live 2026-08-31: 1,131 of 2,867, dominated by a single repeated
// "every product evaluation failed or was unparseable" error) still resolves
// normally with no exception anywhere to catch. FAILURE_RATIO_ALERT is
// deliberately well below 0.5 — a systemic problem shows up as the SAME
// error repeating across many CSPs, not as one or two random LLM hiccups,
// so a low bar catches it without being trigger-happy on a normal day.
const FAILURE_RATIO_ALERT = 0.3;

function outcomeFromRun(run) {
  const attempted = run.applied + run.no_recommendation + run.failed;
  if (attempted > 0 && run.failed / attempted >= FAILURE_RATIO_ALERT) {
    return { ok: false, error: `${run.failed} of ${attempted} insight reviews failed` };
  }
  return { ok: true };
}

function createScheduler(opts = {}) {
  const { db, settings = null, secrets = null, config = defaultConfig, now = () => new Date(), onTick = null, onRun = null, onError = null } = opts;

  if (!db) throw new Error('createScheduler requires a db');

  let timer = null;

  async function tick() {
    try {
      const nowDate = now();
      const state = systemJobs.readSchedulerState(db, 'insights');
      if (!state.enabled || state.cadence === 'manual') {
        if (onTick) onTick({ due: false });
        return;
      }
      const due = isDue({ now: nowDate, timeOfDay: state.timeOfDay || config.insights.timeOfDay, lastRunStartedAt: state.lastRunStartedAt });
      if (onTick) onTick({ due });
      if (!due) return;

      systemJobs.setLastRunStartedAt(db, 'insights', nowDate.getTime());
      const run = await runInsightsAgent(db, { now: nowDate.getTime(), settings, secrets });
      systemJobs.recordRunOutcome(db, 'insights', outcomeFromRun(run));
      if (onRun) onRun(run);
    } catch (err) {
      systemJobs.recordRunOutcome(db, 'insights', { ok: false, error: err.message });
      if (onError) onError(err);
      else console.error('insights: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.insights.enabled) return;
      timer = setInterval(tick, config.insights.tickMs);
      if (timer.unref) timer.unref();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    tick,
  };
}

module.exports = { createScheduler, outcomeFromRun, FAILURE_RATIO_ALERT };
