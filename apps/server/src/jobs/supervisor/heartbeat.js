'use strict';

// An in-memory (not persisted) record of the Supervisor's last tick — real
// checks it performed, even on a tick where nothing needed to change and so
// nothing got written. The dashboard's "agents working now" metric used to
// only count DB writes in the last few minutes; once the Supervisor stopped
// writing a duplicate row every tick (the runaway-churn fix), that made a
// perfectly healthy "checked 5 CSPs, nothing to change" tick look identical
// to the Supervisor being dead. This lets the dashboard tell those apart —
// no new rows, just a live counter of the last tick's own work.
//
// Deliberately module-level state, not a table: it only needs to answer
// "is the Supervisor alive and what did it just do", which dies with the
// process anyway (a restart legitimately means "no tick yet").

let lastTick = null;

function recordTick({ checked, staleCount, rotationCount, reconciled, nudgesOrphaned = 0, nudgesRetried = 0, plansRetried = 0, insightsRetried = 0 }) {
  lastTick = { at: Date.now(), checked, staleCount, rotationCount, reconciled, nudgesOrphaned, nudgesRetried, plansRetried, insightsRetried };
}

function getLastTick() {
  return lastTick;
}

module.exports = { recordTick, getLastTick };
