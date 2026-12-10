'use strict';

// Same "one unref'd setInterval" shape as jobs/nudgeSender/scheduler.js — no
// per-item due-date check needed, every tick just asks runAutoAck for
// whatever current plans are safe-and-unacknowledged right now; an empty
// result is a normal, cheap no-op tick.

const { runAutoAck } = require('./runner');
const { config: defaultConfig } = require('./config');

function createScheduler(opts = {}) {
  const { db, config = defaultConfig, onTick = null, onRun = null, onError = null } = opts;

  if (!db) throw new Error('createScheduler requires a db');

  let timer = null;

  async function tick() {
    try {
      const run = await runAutoAck(db);
      if (onTick) onTick(run);
      if (run.acknowledged > 0 && onRun) onRun(run);
    } catch (err) {
      if (onError) onError(err);
      else console.error('autoAck: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.autoAck.enabled) return;
      timer = setInterval(tick, config.autoAck.tickMs);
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
