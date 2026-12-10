'use strict';

// Same "one unref'd setInterval" shape as the other job tracks. No per-Nudge
// due-date check is needed here (unlike Sheet Sync/Agent Sweep) — every tick
// just asks runNudgeSender for whatever is currently 'planned' AND
// acknowledged; an empty result is a normal, cheap no-op tick.

const { runNudgeSender } = require('./runner');
const { config: defaultConfig } = require('./config');

function listActiveGoalBusinessIds(db) {
  return db
    .prepare("SELECT DISTINCT business_id FROM goal WHERE status = 'active' AND deleted_at IS NULL")
    .all()
    .map((r) => r.business_id);
}

function createScheduler(opts = {}) {
  const { db, config = defaultConfig, onTick = null, onRun = null, onError = null } = opts;

  if (!db) throw new Error('createScheduler requires a db');

  let timer = null;

  async function tick() {
    try {
      const businessIds = listActiveGoalBusinessIds(db);
      let totalAttempted = 0;
      let totalSent = 0;
      for (const businessId of businessIds) {
        const run = await runNudgeSender(db, businessId);
        totalAttempted += run.attempted;
        totalSent += run.sent;
        if (run.attempted > 0 && onRun) onRun({ business_id: businessId, ...run });
      }
      if (onTick) onTick({ business_count: businessIds.length, attempted: totalAttempted, sent: totalSent });
    } catch (err) {
      if (onError) onError(err);
      else console.error('nudgeSender: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.nudgeSender.enabled) return;
      timer = setInterval(tick, config.nudgeSender.tickMs);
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
