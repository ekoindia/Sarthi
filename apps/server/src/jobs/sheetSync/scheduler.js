'use strict';

// Same shape as jobs/playbooks/scheduler.js — one unref'd setInterval, each
// tick first reaps any sheet_sync_run stuck at 'running' past the staleness
// timeout (repository.reapStaleRuns — see config.js's header for why this
// exists), then lists schedulable sheet_syncs (enabled, cadence != 'manual',
// no run still genuinely in progress — repository.listSchedulable), checks
// each one's isDue(), and runs the due ones. Wired from apps/server/src/index.js.

const { isDue } = require('./isDue');
const { runSheetSync } = require('./runner');
const repository = require('../../entities/sheetSyncs/repository');
const { config: defaultConfig } = require('./config');

function createScheduler(opts = {}) {
  const { db, config = defaultConfig, now = () => new Date(), onTick = null, onRun = null, onReap = null, onError = null } = opts;

  if (!db) throw new Error('createScheduler requires a db');

  let timer = null;

  async function tick() {
    try {
      const nowDate = now();
      const reaped = repository.reapStaleRuns(db, { now: nowDate.getTime(), staleAfterMs: config.sheetSync.staleRunMs });
      if (reaped.length && onReap) onReap(reaped);
      const syncs = repository.listSchedulable(db);
      let dueCount = 0;

      for (const sync of syncs) {
        const due = isDue({ now: nowDate, cadence: sync.cadence, timeOfDay: sync.time_of_day, lastRunStartedAt: sync.last_run_started_at });
        if (!due) continue;
        dueCount += 1;
        const run = await runSheetSync(db, sync, { trigger: 'scheduled' });
        if (onRun) onRun(run);
      }

      if (onTick) onTick({ checked: syncs.length, due: dueCount });
    } catch (err) {
      if (onError) onError(err);
      else console.error('sheetSync: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.sheetSync.enabled) return;
      timer = setInterval(tick, config.sheetSync.tickMs);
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
