'use strict';

// The in-process timer for scheduled Jobs — same shape as
// apps/server/src/jobs/contextRefresh/scheduler.js: one unref'd setInterval, each tick
// lists schedulable jobs (enabled, cadence != 'manual', no run already in progress —
// repository.listSchedulable), checks each one's isDue(), and runs the due ones.
// Wired from apps/server/src/index.js.

const { isDue } = require('./isDue');
const { runJob } = require('./runner');
const repository = require('../../entities/jobs/repository');
const { config: defaultConfig } = require('./config');

function createScheduler(opts = {}) {
  const { db, config = defaultConfig, now = () => new Date(), onTick = null, onRun = null, onError = null } = opts;

  if (!db) throw new Error('createScheduler requires a db');

  let timer = null;

  async function tick() {
    try {
      const nowDate = now();
      const jobs = repository.listSchedulable(db);
      let dueCount = 0;

      for (const job of jobs) {
        const due = isDue({
          now: nowDate,
          cadence: job.cadence,
          timeOfDay: job.time_of_day,
          lastRunStartedAt: job.last_run_started_at,
        });
        if (!due) continue;
        dueCount += 1;
        const run = await runJob(db, job, { trigger: 'scheduled' });
        if (onRun) onRun(run);
      }

      if (onTick) onTick({ checked: jobs.length, due: dueCount });
    } catch (err) {
      if (onError) onError(err);
      else console.error('playbooks: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.playbooks.enabled) return;
      timer = setInterval(tick, config.playbooks.tickMs);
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

module.exports = { createScheduler };
