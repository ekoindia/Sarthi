'use strict';

// Once a week the history the agents pile up is tidied (see ./index.js for exactly what goes and what is never touched). Default: Saturday 22:00 UTC = Sunday 03:30 IST, when
// nothing is sending and nobody is working. One unref'd setInterval, same shape as jobs/growthScoring/scheduler.js. A week with a completed, skipped or running record is not
// repeated; a failed one is retried after an hour. A 'running' row older than STALE_RUN_MS is presumed dead and failed first.

const { runRecorded } = require('./index');

const DAY_UTC = process.env.RETENTION_DAY_UTC !== undefined ? Number(process.env.RETENTION_DAY_UTC) : 6; // 0 = Sunday ... 6 = Saturday
const TIME_OF_DAY_UTC = process.env.RETENTION_TIME_UTC || '22:00';
const TICK_MS = Number(process.env.RETENTION_TICK_MS) || 60_000;
const STALE_RUN_MS = 30 * 60_000;
const RETRY_AFTER_MS = 60 * 60_000;
const ENABLED = process.env.RETENTION_ENABLED !== 'false';
const WEEK = 7 * 86400e3;

/** the most recent moment (at or before `nowMs`) that is the scheduled day and time, UTC */
function lastDueAt(nowMs, day = DAY_UTC, timeOfDay = TIME_OF_DAY_UTC) {
  const [h, m] = timeOfDay.split(':').map(Number);
  const now = new Date(nowMs);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
  let due = today - ((now.getUTCDay() - day + 7) % 7) * 86400e3;
  if (due > nowMs) due -= WEEK;
  return due;
}

function createScheduler({ db, now = () => new Date(), runFn = runRecorded, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;
  function tick() {
    try {
      const nowMs = now().getTime();
      db.prepare("UPDATE retention_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?").run(nowMs, nowMs - STALE_RUN_MS);
      const dueAt = lastDueAt(nowMs);
      for (const { id: businessId } of db.prepare("SELECT id FROM business WHERE deleted_at IS NULL AND status <> 'archived'").all()) {
        const already = db.prepare("SELECT 1 FROM retention_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'skipped', 'running') OR started_at >= ?) LIMIT 1").get(businessId, dueAt, nowMs - RETRY_AFTER_MS);
        if (already) continue;
        runFn(db, { businessId, nowMs, trigger: 'scheduled' });
      }
    } catch (err) {
      if (onError) onError(err); else console.error('retention: tick error', err);
    }
  }
  return {
    start() { if (timer || !ENABLED) return; timer = setInterval(tick, TICK_MS); if (timer.unref) timer.unref(); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    tick,
  };
}

module.exports = { createScheduler, lastDueAt, DAY_UTC, TIME_OF_DAY_UTC };
