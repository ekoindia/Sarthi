'use strict';

// One unref'd setInterval, same shape as jobs/growthScoring/scheduler.js. Once a day (UTC,
// default 06:20 = 11:50 IST) it refreshes the commission forecast for every business with an
// enabled Sheet Sync — after growth scoring (11:35) and the RM plan (11:40), because it reads
// the same morning-rebuilt csp_data.db. A failed run retries after a gap, not every tick.

const { runCommissionForecast } = require('./runner');
const overlay = require('./overlay');

const TIME_OF_DAY_UTC = process.env.COMMISSION_FORECAST_TIME_UTC || '06:20';
const TICK_MS = Number(process.env.COMMISSION_FORECAST_TICK_MS) || 60_000;
const STALE_RUN_MS = Number(process.env.COMMISSION_FORECAST_STALE_RUN_MS) || 30 * 60_000;
const RETRY_AFTER_MS = Number(process.env.COMMISSION_FORECAST_RETRY_MS) || 30 * 60_000;
const RERUN_GAP_MS = Number(process.env.COMMISSION_FORECAST_RERUN_GAP_MS) || 10 * 60_000; // at most one re-run after a sync every 10 minutes
const safeGet = (fn) => { try { return fn(); } catch { return null; } };
const ENABLED = process.env.COMMISSION_FORECAST_ENABLED !== 'false';

function scheduledInstant(now, timeOfDay) {
  const [h, m] = timeOfDay.split(':').map(Number);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
}

/** the Claude CLI with web search, set up as the Area watch sets it up; null when it cannot be (the overlay is then skipped) */
function defaultRunnerFor(db) {
  try { return require('../../areaWatch/scheduler').runnerFor(db); } catch { return null; }
}

function createScheduler({ db, now = () => new Date(), timeOfDay = TIME_OF_DAY_UTC, runFn = runCommissionForecast, overlayFn = overlay.refresh, runnerFor = defaultRunnerFor, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;

  function tick() {
    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      db.prepare("UPDATE forecast_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?").run(nowMs, nowMs - STALE_RUN_MS);

      const dueAt = scheduledInstant(nowDate, timeOfDay);
      if (nowMs < dueAt) return;

      const businesses = db.prepare('SELECT DISTINCT business_id FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL').all();
      for (const { business_id: businessId } of businesses) {
        const already = db
          .prepare("SELECT 1 FROM forecast_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'running') OR started_at >= ?) LIMIT 1")
          .get(businessId, dueAt, nowMs - RETRY_AFTER_MS);
        if (already) {
          // Data that arrives after the day's run (the rack back-fills a day late in the morning; a manual sync) must reach the forecast the same day: on 7 Dec 2026 the
          // 11:50 run counted 5 Dec only partly and showed Rs 78.5 lakh for a month heading to about Rs 86 lakh. So a completed source sync newer than the last forecast run
          // runs the numbers again (the slow events overlay is not asked again).
          const lastRun = db.prepare("SELECT MAX(started_at) AS t FROM forecast_run WHERE business_id = ? AND status IN ('completed', 'running')").get(businessId).t || 0;
          const newer = safeGet(() => db.prepare("SELECT 1 FROM source_sync_run WHERE business_id = ? AND status = 'completed' AND finished_at > ? LIMIT 1").get(businessId, lastRun));
          if (newer && nowMs - lastRun >= RERUN_GAP_MS) runFn(db, { businessId, trigger: 'after_sync', nowMs });
          continue;
        }
        runFn(db, { businessId, trigger: 'scheduled', nowMs });
        // the language model's view of events, asked after the numbers are fresh; slow, so it runs on its own and never holds the tick
        Promise.resolve().then(() => overlayFn(db, { businessId, nowMs, runClaude: runnerFor(db) })).catch((e) => { if (onError) onError(e); else console.error('commissionForecast: overlay error', e.message); });
      }
    } catch (err) {
      if (onError) onError(err);
      else console.error('commissionForecast: tick error', err);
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
