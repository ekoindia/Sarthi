'use strict';

// Long jobs (the daily sweep re-plans every goal, E.Y.E.S walks every CSP) run inside the same process that serves the web app.
// Most of their steps are synchronous database work, so an `await` between steps only lets promise callbacks run, never the web
// server, its health check or its timers. Without a real pause the whole app stops answering for as long as the job runs (about
// 12 minutes for the sweep on 26 Oct 2026). `makeYielder()` returns a function to call between steps: once a slice of work has gone
// by it sleeps briefly, which hands the event loop to everything else that is waiting. A request now waits at most one step.

const DEFAULT_SLICE_MS = 100; // work this long, then let others in
const DEFAULT_PAUSE_MS = 25;  // how long they get

function makeYielder({ sliceMs = DEFAULT_SLICE_MS, pauseMs = DEFAULT_PAUSE_MS, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let sliceStart = now();
  return async function yieldIfDue() {
    if (now() - sliceStart < sliceMs) return false;
    await sleep(pauseMs);
    sliceStart = now();
    return true;
  };
}

module.exports = { makeYielder, DEFAULT_SLICE_MS, DEFAULT_PAUSE_MS };
