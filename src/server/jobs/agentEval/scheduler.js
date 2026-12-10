'use strict';

// Once a day (UTC, default 06:30 = 12:00 IST, after the morning WhatsApp send) it re-judges agent
// effectiveness for every business with an enabled Sheet Sync and stores the day's snapshot per mapping
// node, so the trend builds up. A failed run retries after a gap, not every tick.

const { runAgentEval } = require('./eval');

const TIME_OF_DAY_UTC = process.env.AGENT_EVAL_TIME_UTC || '06:30';
const TICK_MS = Number(process.env.AGENT_EVAL_TICK_MS) || 60_000;
const STALE_RUN_MS = Number(process.env.AGENT_EVAL_STALE_RUN_MS) || 30 * 60_000;
const RETRY_AFTER_MS = Number(process.env.AGENT_EVAL_RETRY_MS) || 30 * 60_000;
const ENABLED = process.env.AGENT_EVAL_ENABLED !== 'false';

function scheduledInstant(now, timeOfDay) {
  const [h, m] = timeOfDay.split(':').map(Number);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0, 0);
}

function createScheduler({ db, now = () => new Date(), timeOfDay = TIME_OF_DAY_UTC, runFn = runAgentEval, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;

  function tick() {
    try {
      const nowDate = now();
      const nowMs = nowDate.getTime();
      db.prepare("UPDATE agent_eval_run SET status = 'failed', finished_at = ?, error = 'reaped: run exceeded staleness timeout' WHERE status = 'running' AND started_at < ?").run(nowMs, nowMs - STALE_RUN_MS);
      const dueAt = scheduledInstant(nowDate, timeOfDay);
      if (nowMs < dueAt) return;
      const businesses = db.prepare('SELECT DISTINCT business_id FROM sheet_sync WHERE enabled = 1 AND deleted_at IS NULL').all();
      for (const { business_id: businessId } of businesses) {
        const already = db
          .prepare("SELECT 1 FROM agent_eval_run WHERE business_id = ? AND started_at >= ? AND (status IN ('completed', 'running') OR started_at >= ?) LIMIT 1")
          .get(businessId, dueAt, nowMs - RETRY_AFTER_MS);
        if (already) continue;
        runFn(db, { businessId, trigger: 'scheduled', nowMs });
      }
    } catch (err) {
      if (onError) onError(err);
      else console.error('agentEval: tick error', err);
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

module.exports = { createScheduler, TIME_OF_DAY_UTC };
