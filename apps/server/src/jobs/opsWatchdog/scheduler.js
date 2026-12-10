'use strict';

// Same shape as jobs/supervisor/scheduler.js: no time-of-day gate — every
// tick (default 5 minutes) IS the check. It also runs once shortly after
// boot, so a restart never leaves a blind gap.

const { runOpsWatchdog } = require('./runner');

const TICK_MS = Number(process.env.OPS_WATCHDOG_TICK_MS) || 5 * 60_000;
const ENABLED = process.env.OPS_WATCHDOG_ENABLED !== 'false';

function createScheduler({ db, now = () => Date.now(), runFn = runOpsWatchdog, onRun = null, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;
  let bootTimer = null;

  async function tick() {
    try {
      const run = runFn(db, { nowMs: now() });
      if (onRun) onRun(run);
    } catch (err) {
      if (onError) onError(err);
      else console.error('opsWatchdog: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !ENABLED) return;
      timer = setInterval(tick, TICK_MS);
      if (timer.unref) timer.unref();
      bootTimer = setTimeout(tick, 20_000);
      if (bootTimer.unref) bootTimer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      if (bootTimer) clearTimeout(bootTimer);
      timer = null;
      bootTimer = null;
    },
    tick,
  };
}

module.exports = { createScheduler };
