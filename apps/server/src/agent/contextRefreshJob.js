'use strict';

// The Scheduled Context Refresh Job (Feature 1, ARCH-CHANGE §3, system-architecture S2 "Job
// Runner"). This module is the SEAM between the app's in-process scheduler (wired in
// apps/server/src/index.js — outside this track) and the single refresh code path
// (`AgentEngine#refreshContext`). It holds:
//
//   • pure cadence math (`isDue`, `nextRunAt`) — unit-testable with an injected clock, no
//     timers, so the scheduler wiring stays a thin loop; and
//   • a `createContextRefreshJob` factory that takes an `engineFor(businessId)` provider and
//     a `settings` reader and exposes `runOnce()` — so the HTTP "Run now" route and the
//     scheduled tick converge on identical behaviour (API-CONTRACT-CHANGE §2.1).
//
// Everything here is dependency-injected: no timers, no process.env, no direct DB — the
// assembly layer supplies the engine + business enumeration, keeping this track's scope to
// the agent engine.

const CADENCES = ['off', 'daily', 'weekly'];

// Parse "HH:MM" → minutes since midnight (safe default 03:00 on malformed input).
function parseTimeOfDay(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return 3 * 60;
  const h = Math.min(23, Number(m[1]));
  const min = Math.min(59, Number(m[2]));
  return h * 60 + min;
}

// Is a run due now, given the cadence config and the last run's timestamp? Pure — `now` and
// `lastRunAt` are epoch ms so the scheduler can be tested deterministically. Cadence 'off'
// never runs on a tick (manual "Run now" bypasses this).
function isDue(cadenceCfg, lastRunAt, now) {
  const cadence = cadenceCfg && cadenceCfg.cadence;
  if (!CADENCES.includes(cadence) || cadence === 'off') return false;
  const next = nextRunAt(cadenceCfg, lastRunAt, now);
  return next != null && now >= next;
}

// The next scheduled run time (epoch ms) at/after `from`, or null when cadence is off. If a
// run has never happened we anchor on `from`'s day; otherwise on the day after the last run.
function nextRunAt(cadenceCfg, lastRunAt, from) {
  const cadence = cadenceCfg && cadenceCfg.cadence;
  if (!CADENCES.includes(cadence) || cadence === 'off') return null;
  const minutes = parseTimeOfDay(cadenceCfg.timeOfDay);
  const base = new Date(lastRunAt != null ? lastRunAt : from);
  // Candidate = the configured time-of-day on the base day.
  const candidate = new Date(base);
  candidate.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);

  if (cadence === 'daily') {
    // If we already ran at/after today's slot, the next slot is tomorrow.
    if (lastRunAt != null && lastRunAt >= candidate.getTime()) candidate.setDate(candidate.getDate() + 1);
    else if (lastRunAt == null && from > candidate.getTime()) {
      // never run and today's slot already passed → today's slot is still "due now".
      return candidate.getTime();
    }
    return candidate.getTime();
  }

  // weekly — advance to the configured day-of-week (0=Sun..6=Sat; config uses 1=Mon default).
  const dow = Number.isFinite(cadenceCfg.dayOfWeek) ? ((cadenceCfg.dayOfWeek % 7) + 7) % 7 : 1;
  let guard = 0;
  while (candidate.getDay() !== dow && guard < 8) {
    candidate.setDate(candidate.getDate() + 1);
    guard += 1;
  }
  if (lastRunAt != null && lastRunAt >= candidate.getTime()) candidate.setDate(candidate.getDate() + 7);
  return candidate.getTime();
}

// Factory: wire the refresh into the app. `deps`:
//   engineFor(businessId) -> AgentEngine bound to a per-Business store (assembly-provided)
//   listBusinessIds()     -> string[]  (platform scope enumerates all; business scope is one)
//   settings              -> { get(key) } reader for the persisted cadence (optional)
//   config                -> agent config (for the cadence default when settings is absent)
function createContextRefreshJob(deps = {}) {
  const engineFor = deps.engineFor;
  if (typeof engineFor !== 'function') throw new Error('createContextRefreshJob requires engineFor(businessId)');
  const listBusinessIds = typeof deps.listBusinessIds === 'function' ? deps.listBusinessIds : () => [];
  const settings = deps.settings && typeof deps.settings.get === 'function' ? deps.settings : null;
  const config = deps.config || null;

  function cadenceConfig() {
    // Operator control (Settings) wins; fall back to the agent config default (which is 'off').
    const fromSettings = settings ? settings.get('context_refresh.cadence') : null;
    const base = (config && config.contextRefresh) || { cadence: 'off', timeOfDay: '03:00', dayOfWeek: 1 };
    return {
      cadence: fromSettings || base.cadence,
      timeOfDay: (settings && settings.get('context_refresh.time_of_day')) || base.timeOfDay,
      dayOfWeek:
        settings && settings.get('context_refresh.day_of_week') != null
          ? Number(settings.get('context_refresh.day_of_week'))
          : base.dayOfWeek,
    };
  }

  // Run a refresh once. `opts.scope` = 'platform' | 'business' | 'micro_entrepreneur'.
  // Platform enumerates every Business (each with its own scoped engine/store); the other
  // scopes run the single supplied Business. Returns the run row(s).
  async function runOnce(asOf, opts = {}) {
    const scope = opts.scope || (opts.businessId ? 'business' : 'platform');
    if (scope === 'platform') {
      const runs = [];
      for (const bid of listBusinessIds()) {
        const engine = engineFor(bid);
        runs.push(await engine.refreshContext(asOf, { ...opts, scope: 'platform', businessId: bid }));
      }
      return runs;
    }
    const engine = engineFor(opts.businessId);
    return engine.refreshContext(asOf, { ...opts, scope });
  }

  // One scheduler tick: run iff the configured cadence is due since the last platform run.
  // The assembly layer calls this on an interval and supplies `lastRunAt`/`now`.
  async function tick({ asOf, lastRunAt, now }) {
    const cfg = cadenceConfig();
    if (!isDue(cfg, lastRunAt, now)) return { ran: false, cadence: cfg.cadence };
    const runs = await runOnce(asOf, { scope: 'platform', trigger: 'scheduled' });
    return { ran: true, cadence: cfg.cadence, runs };
  }

  return { runOnce, tick, cadenceConfig };
}

module.exports = { createContextRefreshJob, isDue, nextRunAt, parseTimeOfDay, CADENCES };
