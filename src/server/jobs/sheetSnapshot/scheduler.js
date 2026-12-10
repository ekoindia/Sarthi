'use strict';

// One unref'd setInterval, same shape as jobs/sheetSync/scheduler.js. Every
// hour from 09:00 to 20:00 IST (UTC 03:30-14:30; the calling log in the sheet
// fills up all day, and the RM dashboard marks who was called from it) it snapshots the whole Calling Sheet for every business that has
// an enabled Google-sheet Sheet Sync.
//
// A 'running' row older than STALE_RUN_MS is presumed dead (process died
// mid-run) and marked failed first — the same orphaned-lock lesson as
// sheet_sync_run (see jobs/sheetSync/config.js), so one crash can never
// block every later day.

const { runSheetSnapshot } = require('./runner');

const TIME_OF_DAY_UTC = process.env.SHEET_SNAPSHOT_TIME_UTC || '03:30'; // 09:00 IST: the first copy of the day
const LAST_OF_DAY_UTC = process.env.SHEET_SNAPSHOT_LAST_UTC || '14:30'; // 20:00 IST: the last one
const EVERY_MS = (Number(process.env.SHEET_SNAPSHOT_EVERY_MIN) || 60) * 60_000; // then once an hour: the RMs write their calls into the sheet all day
const TICK_MS = Number(process.env.SHEET_SNAPSHOT_TICK_MS) || 60_000;
const STALE_RUN_MS = Number(process.env.SHEET_SNAPSHOT_STALE_RUN_MS) || 30 * 60_000;
const ENABLED = process.env.SHEET_SNAPSHOT_ENABLED !== 'false';

function scheduledInstant(now, timeOfDay) {
  const [h, m] = timeOfDay.split(':').map(Number);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
}

function createScheduler({ db, now = () => new Date(), timeOfDay = TIME_OF_DAY_UTC, lastOfDay = LAST_OF_DAY_UTC, everyMs = EVERY_MS, runFn = runSheetSnapshot, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;

  async function tick() {
    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      db.prepare(
        `UPDATE csp_sheet_snapshot_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout'
         WHERE status = 'running' AND started_at < ?`
      ).run(nowMs, nowMs - STALE_RUN_MS);

      const dueAt = scheduledInstant(nowDate, timeOfDay);
      if (nowMs < dueAt || nowMs > scheduledInstant(nowDate, lastOfDay)) return;

      const businesses = db
        .prepare(`SELECT DISTINCT business_id FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL`)
        .all();
      for (const { business_id: businessId } of businesses) {
        const already = db
          .prepare(`SELECT 1 FROM csp_sheet_snapshot_run WHERE business_id = ? AND started_at > ? LIMIT 1`)
          .get(businessId, nowMs - everyMs);
        if (already) continue;
        await runFn(db, { businessId, trigger: 'scheduled' });
      }
    } catch (err) {
      if (onError) onError(err);
      else console.error('sheetSnapshot: tick error', err);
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
