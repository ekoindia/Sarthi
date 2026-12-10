'use strict';

// One unref'd setInterval, same shape as jobs/sheetSnapshot/scheduler.js. Once
// a day (UTC, default 06:05 = 11:35 IST — after the 11:00 syncs, 11:30
// planning sweep, and after the rack server's own 08:27 IST csp_data.db
// rebuild) it re-scores every business that has an enabled Sheet Sync.
// A 'running' row older than STALE_RUN_MS is presumed dead and failed first,
// the same orphaned-lock lesson as sheet_sync_run.

const { runGrowthScoring } = require('./runner');

const TIME_OF_DAY_UTC = process.env.GROWTH_SCORING_TIME_UTC || '06:05';
const TICK_MS = Number(process.env.GROWTH_SCORING_TICK_MS) || 60_000;
const STALE_RUN_MS = Number(process.env.GROWTH_SCORING_STALE_RUN_MS) || 30 * 60_000;
const RETRY_AFTER_MS = Number(process.env.GROWTH_SCORING_RETRY_MS) || 30 * 60_000;
const ENABLED = process.env.GROWTH_SCORING_ENABLED !== 'false';

function scheduledInstant(now, timeOfDay) {
  const [h, m] = timeOfDay.split(':').map(Number);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
}

function createScheduler({ db, now = () => new Date(), timeOfDay = TIME_OF_DAY_UTC, runFn = runGrowthScoring, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;

  function tick() {
    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      db.prepare(
        "UPDATE growth_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?"
      ).run(nowMs, nowMs - STALE_RUN_MS);

      const dueAt = scheduledInstant(nowDate, timeOfDay);
      if (nowMs < dueAt) return;

      const businesses = db.prepare('SELECT DISTINCT business_id FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL').all();
      for (const { business_id: businessId } of businesses) {
        // A completed or running run today is not repeated; a failed one is
        // retried, but only every RETRY_AFTER_MS, not every tick.
        const already = db
          .prepare(
            "SELECT 1 FROM growth_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'running') OR started_at >= ?) LIMIT 1"
          )
          .get(businessId, dueAt, nowMs - RETRY_AFTER_MS);
        if (already) continue;
        runFn(db, { businessId, trigger: 'scheduled', nowMs });
      }
    } catch (err) {
      if (onError) onError(err);
      else console.error('growthScoring: tick error', err);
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
