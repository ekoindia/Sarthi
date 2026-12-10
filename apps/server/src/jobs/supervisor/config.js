'use strict';

// The "supervisor" tier — agent/focusPlanner.js's CSP-level agent (the one
// the user described as the "main agent" that looks across a CSP's products
// and merges the per-product sub-agents' input) — checks for real work every
// 5 minutes instead of waiting for tomorrow's 07:00 daily sweep. This is
// deliberately NOT every agent: the per-Goal Planner and Insights sub-agents
// stay on their existing daily/~1-day cadences (jobs/agentSweep,
// jobs/insights) since re-running those more often would either produce
// identical output (deterministic planning off unchanged data) or burn real
// LLM calls for no reason. Only the supervisor's reconciliation check is
// cheap enough, and useful enough, to run this often — and every tick does
// real work, not just when something changed: runner.js#MIN_BATCH tops up
// with a rotating re-verification pass over whichever CSPs haven't been
// checked the longest, so there's always something genuine happening, not
// idle gaps between real changes.

const config = {
  supervisor: {
    enabled: true,
    // Shorter than the dashboard's 2-minute "agents working now" window
    // (dashboard/index.js#ACTIVE_WINDOW_MS) on purpose — a tick this often
    // means that indicator reflects a tick that just happened far more
    // often than not, instead of reading 0 for most of a longer gap.
    tickMs: 90 * 1000,
  },
};

module.exports = { config };
