'use strict';

// Once a day, at ONE fixed time, every business gets its source sync. 03:45 UTC = 09:15 IST: after the rack's daily SBI downloads (08:38),
// the daily database rebuild (08:27 + the mirror every 10 minutes) and the official-report export (08:50), and before the Google Sheet syncs
// (09:30) and the planning chain. A run that is running or completed today is not repeated; a failed one is retried every 30 minutes.

const { runSourceSync, SOURCE_DB } = require('.');
const { DatabaseSync } = require('node:sqlite');

const TIME_OF_DAY_UTC = process.env.SOURCE_SYNC_TIME_UTC || '04:20';
const TICK_MS = Number(process.env.SOURCE_SYNC_TICK_MS) || 60_000;
const STALE_RUN_MS = 30 * 60_000;
const RETRY_AFTER_MS = 30 * 60_000;
const ENABLED = process.env.SOURCE_SYNC_ENABLED !== 'false';
const CATCH_UP_EVERY_MS = 30 * 60_000;
const CATCH_UP_UNTIL_UTC_HOUR = 15; // 20:30 IST: after that the day's data is not waited for

// The rack's reports are sometimes late (28 Oct 2026: they landed at 09:38 and the database was rebuilt at 10:02, after the 09:50 sync), so the day's one run
// copied yesterday's data and nothing ever tried again. True when the rack's database now holds a later day than TARA's copy; false when it cannot tell.
function sourceIsNewer(db, businessId, sourcePath = SOURCE_DB) {
  let src = null;
  try {
    src = new DatabaseSync(sourcePath, { readOnly: true });
    const theirs = src.prepare("SELECT MAX(date) AS d FROM daily_ftd WHERE date >= '2026-01-01'").get().d;
    const ours = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d;
    if (theirs && (!ours || String(theirs) > String(ours))) return true;
    // a day filled in or corrected afterwards (7 Dec 2026: 5 Dec was back-filled after the morning sync and never copied): the last 31 days differ in rows or transactions
    const since = new Date(Date.now() - 31 * 86400e3).toISOString().slice(0, 10);
    const a = src.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(txn_count), 0) AS t FROM daily_ftd WHERE date >= ?').get(since);
    const b = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(txn_count), 0) AS t FROM src_daily WHERE business_id = ? AND date >= ?').get(businessId, since);
    return a.n !== b.n || a.t !== b.t;
  } catch { return false; } finally { if (src) try { src.close(); } catch { /* closed */ } }
}

const scheduledInstant = (now, timeOfDay) => {
  const [h, m] = timeOfDay.split(':').map(Number);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
};

function createScheduler({ db, now = () => new Date(), timeOfDay = TIME_OF_DAY_UTC, runFn = runSourceSync, newerFn = sourceIsNewer, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;
  function tick() {
    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      db.prepare("UPDATE source_sync_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?").run(nowMs, nowMs - STALE_RUN_MS);
      const dueAt = scheduledInstant(nowDate, timeOfDay);
      if (nowMs < dueAt) return;
      for (const { id: businessId } of db.prepare("SELECT id FROM business WHERE deleted_at IS NULL AND status <> 'archived'").all()) {
        const already = db.prepare("SELECT 1 FROM source_sync_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'running', 'skipped') OR started_at >= ?) LIMIT 1").get(businessId, dueAt, nowMs - RETRY_AFTER_MS);
        if (!already) { runFn(db, { businessId, trigger: 'scheduled', nowMs }); continue; }
        // already ran today: run again (at most every 30 minutes) only if the rack has since produced a later day
        if (nowDate.getUTCHours() >= CATCH_UP_UNTIL_UTC_HOUR) continue;
        const recent = db.prepare('SELECT 1 FROM source_sync_run WHERE business_id = ? AND started_at >= ? LIMIT 1').get(businessId, nowMs - CATCH_UP_EVERY_MS);
        if (!recent && newerFn(db, businessId)) runFn(db, { businessId, trigger: 'scheduled', nowMs });
      }
    } catch (err) {
      if (onError) onError(err); else console.error('sourceSync: tick error', err);
    }
  }
  return {
    start() { if (timer || !ENABLED) return; timer = setInterval(tick, TICK_MS); if (timer.unref) timer.unref(); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    tick,
  };
}

module.exports = { createScheduler, scheduledInstant, sourceIsNewer };
