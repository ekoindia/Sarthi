'use strict';

// Same shape as jobs/playbooks/config.js — the ONE place this track reads
// process.env. Inert (does nothing) until at least one sheet_sync has
// cadence != 'manual'.
//
//   SHEET_SYNC_SCHEDULER_ENABLED    kill-switch for the timer (default: true)
//   SHEET_SYNC_SCHEDULER_TICK_MS    scheduler poll interval (default: 60000)
//   SHEET_SYNC_STALE_RUN_MS         a `running` sheet_sync_run older than this is
//                                   presumed dead (process crashed/redeployed mid-run
//                                   without ever calling finishRun) and reaped as
//                                   'failed' so listSchedulable's "no run in progress"
//                                   guard can't stay permanently latched. Real incident
//                                   2026-09-29: a run orphaned on 2026-08-19 silently
//                                   blocked PMJJBY/APY's daily auto-sync for 25+ days,
//                                   which fed a WhatsApp nudge (target_gap_short) with
//                                   month-old scheme numbers to real CSPs. Real runs
//                                   complete in a couple of seconds (see run history),
//                                   so 30 min is generous, not tight. (default: 1800000)

function num(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v !== 'false' && v !== '0';
}

const config = {
  sheetSync: {
    enabled: bool('SHEET_SYNC_SCHEDULER_ENABLED', true),
    tickMs: num('SHEET_SYNC_SCHEDULER_TICK_MS', 60_000),
    staleRunMs: num('SHEET_SYNC_STALE_RUN_MS', 30 * 60_000),
  },
};

module.exports = { config };
