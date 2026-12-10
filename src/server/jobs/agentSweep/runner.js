'use strict';

// Runs the Agent Engine's existing dailySweep(asOf) — "(re)plan every active
// Goal" (agent/engine.js) — for every Business that has at least one active
// Goal, on a schedule. Nothing here is new planning logic: this module only
// supplies the automation the manual POST /agent/sweep route already exposes
// (agent/router.js), so a Goal whose progress the daily Sheet Sync just
// updated gets a freshly-reasoned AgentPlan (channel/priority/timing) without
// an operator having to click "Run now" every day. Each plan still requires a
// human "Acknowledge" before anything sends — this module only decides, never
// sends (agent-planning-spec.md's own human-in-the-loop design, unchanged).
//
// E.Y.E.S (jobs/inactivityControl) also runs here now, right after each
// business's sweep, instead of its own separate daily schedule — per
// explicit user request 2026-08-27: "fold everything in agent sweep only,
// just add logics" (SARA and Eric were already folded this way: their
// content lives inside planner.js/nudgeSender, not a standalone scheduler —
// E.Y.E.S is the one piece that WAS still a genuinely separate process,
// since inactivity-checking isn't tied to any one Goal's replan). Its own
// real audit trail (csp_inactivity_action, csp_inactivity_escalation) and
// dashboard-worthy data are unchanged — only the trigger moved. A failure
// here is reported alongside, not swallowed into, the sweep's own result.

const { AgentEngine, SqliteAgentDataStore } = require('../../agent');
const { runInactivityControl } = require('../inactivityControl/runner');

function todayIso(d) {
  return new Date(d).toISOString().slice(0, 10);
}

function listActiveGoalBusinessIds(db) {
  return db
    .prepare("SELECT DISTINCT business_id FROM goal WHERE status = 'active' AND deleted_at IS NULL")
    .all()
    .map((r) => r.business_id);
}

async function runAgentSweep(db, { settings, secrets } = {}, { asOf, actorId = 'system:agent-sweep' } = {}) {
  const now = asOf || todayIso(Date.now());
  const businessIds = listActiveGoalBusinessIds(db);
  const results = [];
  for (const businessId of businessIds) {
    const store = new SqliteAgentDataStore(db, businessId, actorId);
    const engine = new AgentEngine({ store, settings, secrets });
    try {
      const swept = await engine.dailySweep(now);

      let inactivity;
      try {
        inactivity = await runInactivityControl(db, businessId, { now: Date.now() });
      } catch (err) {
        inactivity = { error: err.message };
      }

      results.push({
        business_id: businessId,
        goals_swept: swept.length,
        plans_produced: swept.filter((r) => r.plan).length,
        inactivity,
      });
    } catch (err) {
      results.push({ business_id: businessId, error: err.message });
    }
  }
  return { asOf: now, business_count: businessIds.length, results };
}

module.exports = { runAgentSweep };
