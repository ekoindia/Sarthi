'use strict';

// Same "one unref'd setInterval" shape as jobs/agentSweep/scheduler.js —
// except this one has no isDue/timeOfDay gate at all: every tick (5 minutes)
// IS the check, and runSupervisorReconcile itself is what decides whether
// there's anything to actually redo (agent/focusPlanner.js's planMeFocus is
// deterministic and cheap, so ticking this often costs nothing when nothing
// changed).

const { runSupervisorReconcile } = require('./runner');
const { config: defaultConfig } = require('./config');
const heartbeat = require('./heartbeat');

function createScheduler(opts = {}) {
  const { db, settings = null, secrets = null, config = defaultConfig, now = () => new Date(), onRun = null, onError = null } = opts;
  if (!db) throw new Error('createScheduler requires a db');

  let timer = null;

  async function tick() {
    try {
      const nowDate = now();
      const run = await runSupervisorReconcile(db, { asOf: nowDate.toISOString().slice(0, 10), nowMs: nowDate.getTime(), settings, secrets });
      heartbeat.recordTick({
        checked: run.checked,
        staleCount: run.stale_count,
        rotationCount: run.rotation_count,
        reconciled: run.reconciled,
        nudgesOrphaned: run.nudges_orphaned,
        nudgesRetried: run.nudges_retried,
        plansRetried: run.plans_retried,
        insightsRetried: run.insights_retried,
      });
      if (onRun) onRun(run);
    } catch (err) {
      if (onError) onError(err);
      else console.error('supervisor: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.supervisor.enabled) return;
      timer = setInterval(tick, config.supervisor.tickMs);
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
