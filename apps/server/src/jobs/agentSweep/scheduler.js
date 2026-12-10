'use strict';

// Same "one unref'd setInterval" shape as jobs/sheetSync/scheduler.js and
// jobs/playbooks/scheduler.js. `lastRunStartedAt` is persisted in the
// `job_schedule_state` table (db/migrations/0023), not just an in-memory
// closure variable — a restart (deploy, crash, container recreate) must NOT
// forget the sweep already ran today, since on a real dataset re-replaying
// every active goal is a genuine multi-minute CPU cost that would otherwise
// hit again on every single restart.
//
// enabled/cadence/timeOfDay are read from that same table every tick
// (db/migrations/0025, entities/systemJobs) rather than the static `config`
// below — that's now only the migration's seed default, not what the
// running scheduler actually consults. This is what lets the System Jobs UI
// pause this scheduler or move its time without a restart: the next tick
// (≤tickMs later) just sees the new row.

const { isDue } = require('./isDue');
const { runAgentSweep } = require('./runner');
const { config: defaultConfig } = require('./config');
const systemJobs = require('../../entities/systemJobs/repository');

// A resolved (non-throwing) sweep can still carry a per-business `error` on
// one or more of its `results` entries (runner.js catches per-business so
// one Business's failure never takes down the rest) — that's a real failure
// an operator should see, not just a silent entry in a results array nobody
// looks at.
function outcomeFromRun(run) {
  const failed = (run.results || []).filter((r) => r.error);
  if (failed.length > 0) {
    return { ok: false, error: `${failed.length} of ${run.results.length} businesses failed: ${failed[0].error}` };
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
      const state = systemJobs.readSchedulerState(db, 'agentSweep');
      if (!state.enabled || state.cadence === 'manual') {
        if (onTick) onTick({ due: false });
        return;
      }
      const due = isDue({ now: nowDate, timeOfDay: state.timeOfDay || config.agentSweep.timeOfDay, lastRunStartedAt: state.lastRunStartedAt });
      if (onTick) onTick({ due });
      if (!due) return;

      systemJobs.setLastRunStartedAt(db, 'agentSweep', nowDate.getTime());
      const run = await runAgentSweep(db, { settings, secrets }, { asOf: null });
      systemJobs.recordRunOutcome(db, 'agentSweep', outcomeFromRun(run));
      if (onRun) onRun(run);
    } catch (err) {
      systemJobs.recordRunOutcome(db, 'agentSweep', { ok: false, error: err.message });
      if (onError) onError(err);
      else console.error('agentSweep: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.agentSweep.enabled) return;
      timer = setInterval(tick, config.agentSweep.tickMs);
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

module.exports = { createScheduler, outcomeFromRun };
