'use strict';

// Every day, early: where the CSPs are, the weather there, and SBI disruption news (see ./index.js). Default 03:00 UTC = 08:30 IST, before the day's messages go out at 11:10.
// One unref'd setInterval, same shape as jobs/growthScoring/scheduler.js. A day with a completed or partial run is not repeated; a failed one is retried after an hour.
// A 'running' row older than STALE_RUN_MS is presumed dead and failed first.

const areaWatch = require('./index');
const news = require('./news');

const TIME_OF_DAY_UTC = process.env.AREA_WATCH_TIME_UTC || '03:00';
const TICK_MS = Number(process.env.AREA_WATCH_TICK_MS) || 60_000;
const STALE_RUN_MS = 10 * 60_000;
const RETRY_AFTER_MS = 60 * 60_000;
const ENABLED = process.env.AREA_WATCH_ENABLED !== 'false';

function dueAt(nowMs, timeOfDay = TIME_OF_DAY_UTC) {
  const [h, m] = timeOfDay.split(':').map(Number);
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, 0, 0);
}

/** the Claude CLI with web search, set up the way TARA's other agents set it up (same program path and model settings) */
function defaultRunner(db) {
  try {
    const settings = require('../settings');
    return news.createRunner({ settings: { get: (k) => settings.appSettings.get(db, k) } });
  } catch { return null; }
}

function createScheduler({ db, now = () => new Date(), runFn = areaWatch.run, runnerFor = defaultRunner, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const nowMs = now().getTime();
      db.prepare("UPDATE area_watch_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?").run(nowMs, nowMs - STALE_RUN_MS);
      const due = dueAt(nowMs);
      if (nowMs < due) return;
      for (const { id: businessId } of db.prepare("SELECT id FROM business WHERE deleted_at IS NULL AND status <> 'archived'").all()) {
        const already = db.prepare("SELECT 1 FROM area_watch_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'partial', 'running') OR started_at >= ?) LIMIT 1").get(businessId, due, nowMs - RETRY_AFTER_MS);
        if (already) continue;
        await runFn(db, { businessId, nowMs, trigger: 'scheduled', runClaude: runnerFor(db) });
      }
    } catch (err) {
      if (onError) onError(err); else console.error('areaWatch: tick error', err);
    } finally { busy = false; }
  }
  return {
    start() { if (timer || !ENABLED) return; timer = setInterval(tick, TICK_MS); if (timer.unref) timer.unref(); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    tick,
  };
}

module.exports = { createScheduler, dueAt, TIME_OF_DAY_UTC, runnerFor: defaultRunner };
