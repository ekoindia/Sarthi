'use strict';

// The in-process timer — docs/product/changes/JOB-PIPELINE-CHANGE.md §1.1/§1.2/§1.9 (S2, the codebase's
// first always-on scheduler). One `setInterval`; each tick reads the operator's cadence
// config, decides due/not-due via the pure `isDue` check, and — when due and no
// overlapping run is already active — calls `runContextRefresh` for the whole platform.
//
// Cadence and "is a run already active" both live outside this track (app_setting /
// context_refresh_run are owned by the settings and store tracks respectively), so both
// are read through injected functions rather than a direct dependency — wiring this
// scheduler into the app later never requires editing this file.

const { isDue } = require('./isDue');
const { runContextRefresh, RefreshInProgressError } = require('./runContextRefresh');
const { config: defaultConfig } = require('./config');

function isoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * createScheduler(opts) -> { start(), stop(), tick() }
 *
 * opts:
 *   store, engine         — forwarded to runContextRefresh (see its header for the
 *                            required store/engine shapes)
 *   getCadenceConfig()     -> { cadence, timeOfDay, dayOfWeek, lastRunStartedAt } | Promise
 *                            of same. Owned by the settings track (app_setting-backed);
 *                            injected so this file never reads that store directly.
 *   config                 defaults to ./config.js's config
 *   now()                  defaults to `() => new Date()`; override in tests
 *   onTick(info)            optional observability hook, called every tick with
 *                            { due, cadence, reason? }
 *   onRun(run)              optional hook, called with the finished run row after a
 *                            triggered refresh completes
 *   onError(err)             optional hook; defaults to console.error
 *
 * `start()` no-ops (does not set the timer) when `config.contextRefresh.enabled` is
 * false — the ops kill-switch (docs/product/changes/JOB-PIPELINE-CHANGE.md §6). Calling `start()` twice
 * is a no-op; `stop()` is always safe to call.
 */
function createScheduler(opts = {}) {
  const {
    store,
    engine = null,
    getCadenceConfig,
    config = defaultConfig,
    now = () => new Date(),
    onTick = null,
    onRun = null,
    onError = null,
  } = opts;

  if (!store) throw new Error('createScheduler requires a store');
  if (typeof getCadenceConfig !== 'function') throw new Error('createScheduler requires getCadenceConfig()');

  let timer = null;

  async function tick() {
    try {
      const cadenceCfg = await getCadenceConfig();
      const nowDate = now();

      const activeRun = store.getActiveContextRefreshRun({ scope: 'platform' });
      if (activeRun) {
        if (onTick) onTick({ due: false, reason: 'run_in_progress', cadence: cadenceCfg.cadence });
        return;
      }

      const due = isDue({
        now: nowDate,
        cadence: cadenceCfg.cadence,
        timeOfDay: cadenceCfg.timeOfDay,
        dayOfWeek: cadenceCfg.dayOfWeek,
        lastRunStartedAt: cadenceCfg.lastRunStartedAt,
      });
      if (onTick) onTick({ due, cadence: cadenceCfg.cadence });
      if (!due) return;

      const run = await runContextRefresh({
        store,
        engine,
        config,
        asOf: isoDate(nowDate),
        scope: 'platform',
        trigger: 'scheduled',
      });
      if (onRun) onRun(run);
    } catch (err) {
      if (err instanceof RefreshInProgressError) {
        if (onTick) onTick({ due: true, reason: 'run_in_progress' });
        return;
      }
      if (onError) onError(err);
      else console.error('context_refresh: tick error', err);
    }
  }

  return {
    start() {
      if (timer || !config.contextRefresh.enabled) return;
      timer = setInterval(tick, config.contextRefresh.tickMs);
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
