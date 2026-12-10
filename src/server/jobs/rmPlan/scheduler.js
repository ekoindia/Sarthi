'use strict';

// One unref'd setInterval, same shape as jobs/growthScoring/scheduler.js. Once
// a day (UTC, default 06:10 = 11:40 IST — right after the 11:35 growth
// scoring it depends on) it generates today's RM plan for every business with
// an enabled Sheet Sync. On a Sunday or holiday it still records the day (no
// calls, next working day's target) so the portal says so instead of looking broken.

const { runRmPlan } = require('./runner');

const TIME_OF_DAY_UTC = process.env.RM_PLAN_TIME_UTC || '06:10';
const TICK_MS = Number(process.env.RM_PLAN_TICK_MS) || 60_000;
const STALE_RUN_MS = Number(process.env.RM_PLAN_STALE_RUN_MS) || 30 * 60_000;
const RETRY_AFTER_MS = Number(process.env.RM_PLAN_RETRY_MS) || 30 * 60_000;
const ENABLED = process.env.RM_PLAN_ENABLED !== 'false';

function scheduledInstant(now, timeOfDay) {
  const [h, m] = timeOfDay.split(':').map(Number);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
}

function createScheduler({ db, now = () => new Date(), timeOfDay = TIME_OF_DAY_UTC, runFn = runRmPlan, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;

  function tick() {
    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      db.prepare("UPDATE rm_plan_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?").run(nowMs, nowMs - STALE_RUN_MS);

      const dueAt = scheduledInstant(nowDate, timeOfDay);
      if (nowMs < dueAt) return;

      const businesses = db.prepare('SELECT DISTINCT business_id FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL').all();
      for (const { business_id: businessId } of businesses) {
        // Needs today's growth scores: wait for them rather than plan from yesterday's.
        const growthToday = db.prepare("SELECT 1 FROM growth_run WHERE business_id = ? AND status = 'completed' AND started_at >= ? LIMIT 1").get(businessId, dueAt - 60 * 60_000);
        if (!growthToday) continue;
        const already = db
          .prepare("SELECT 1 FROM rm_plan_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'running') OR started_at >= ?) LIMIT 1")
          .get(businessId, dueAt, nowMs - RETRY_AFTER_MS);
        if (already) continue;
        runFn(db, { businessId, trigger: 'scheduled', nowMs });
      }
    } catch (err) {
      if (onError) onError(err);
      else console.error('rmPlan: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !ENABLED) return;
      timer = setInterval(tick, TICK_MS);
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

module.exports = { createScheduler, scheduledInstant };
