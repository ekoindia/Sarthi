'use strict';

// Daily tick, same shape as jobs/agentSweep/config.js. The runner itself
// only actually re-considers a given CSP once every RECHECK_DAYS (runner.js,
// currently 1 day) — so this firing daily now lines up 1:1 with that window:
// every CSP gets a fresh review daily, same as the deterministic sweep
// above it. `timeOfDay` is this app's real Docker runtime's UTC clock (see
// agentSweep/config.js's comment on why — no tzdata in the base image), set
// to run after Sheet Sync (10:00 IST) and Agent Sweep (10:30 IST): 11:00 IST
// = 05:30 UTC.
const config = {
  insights: {
    enabled: true,
    tickMs: 60 * 1000,
    timeOfDay: '05:30',
  },
};

module.exports = { config };
