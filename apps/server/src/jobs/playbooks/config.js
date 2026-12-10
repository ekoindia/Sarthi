'use strict';

// The ONE place this track (Job scheduler) reads process.env, mirroring
// apps/server/src/jobs/contextRefresh/config.js. Both vars are optional — the scheduler
// is inert (does nothing) until at least one Job has cadence != 'manual'.
//
//   PLAYBOOKS_SCHEDULER_ENABLED    kill-switch for the timer (default: true)
//   PLAYBOOKS_SCHEDULER_TICK_MS    scheduler poll interval (default: 60000)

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
  playbooks: {
    enabled: bool('PLAYBOOKS_SCHEDULER_ENABLED', true),
    tickMs: num('PLAYBOOKS_SCHEDULER_TICK_MS', 60_000),
  },
};

module.exports = { config };
