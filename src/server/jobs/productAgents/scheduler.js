'use strict';

// Runs the product agents once a day, after the morning data sync has finished (so they think on today's numbers): the first tick at or after 10:30 IST that has not run yet today.
// It checks every 10 minutes and remembers the day it last ran, so a restart does not run it twice.

const { runProductAgents } = require('./runner');

const TICK_MS = Number(process.env.PRODUCT_AGENTS_TICK_MS) || 10 * 60_000;
const ENABLED = process.env.PRODUCT_AGENTS_ENABLED !== 'false';
const RUN_AFTER_MIN = 10 * 60 + 30; // 10:30 IST

const ist = (ms) => new Date(ms + 5.5 * 3600e3);

function createScheduler({ db, now = () => Date.now(), runFn = runProductAgents, onError = null } = {}) {
  if (!db) throw new Error('createScheduler requires a db');
  let timer = null;

  function tick() {
    const nowMs = now();
    const t = ist(nowMs);
    const today = t.toISOString().slice(0, 10);
    if (t.getUTCHours() * 60 + t.getUTCMinutes() < RUN_AFTER_MIN) return;
    try {
      const biz = db.prepare("SELECT id FROM business WHERE deleted_at IS NULL AND status <> 'archived'").all();
      for (const b of biz) {
        const done = db.prepare('SELECT 1 FROM agent_decision WHERE business_id = ? AND day = ? LIMIT 1').get(b.id, today);
        if (!done) runFn(db, { businessId: b.id, nowMs });
      }
    } catch (err) {
      if (onError) onError(err);
      else console.error('productAgents: tick error', err); // eslint-disable-line no-console
    }
  }

  return {
    start() { if (!timer && ENABLED) { timer = setInterval(tick, TICK_MS); if (timer.unref) timer.unref(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
    tick,
  };
}

module.exports = { createScheduler };
