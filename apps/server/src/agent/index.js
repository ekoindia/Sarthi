'use strict';

// Public surface of the agent-planning track: the planning harness, the orchestrator
// engine, the daily .md export, and the data-access port. Everything under domain/ and
// reasoning/ is an implementation detail reached through here — the reasoning seam now
// lives inside the planner (createProviderReasoningClient → reasoning/providers), which
// selects the operator-configured LLM provider per call and fails loud when none is set.
//
// Wiring in the real app (when the db-schema track's SQLite adapter lands): construct an
// AgentEngine with a store that implements the ports/dataStore surface against
// db/migrations/0002's tables. Nothing else changes — the engine reads/writes only through
// that port (agent-engine-architecture.md §11 extraction seam).

const { AgentEngine } = require('./engine');
const { planGoal } = require('./planner');
const { generateDailyExport } = require('./export/dailyPlanExport');
const { assembleDailyPlan } = require('./export/assembleDailyPlan');
const { InMemoryDataStore } = require('./ports/dataStore');
const { SqliteAgentDataStore } = require('./ports/sqliteDataStore');
const { computeGoalProgress } = require('./domain/progress');
const { config } = require('./config');
const enums = require('./domain/enums');
// The Scheduled Context Refresh Job seam (Feature 1). The assembly layer (apps/server/src/index.js)
// constructs the in-process scheduler from this factory, injecting a per-Business engine
// provider; the pure cadence helpers (isDue/nextRunAt) are exported for its tick loop. Exposed
// here so the whole job is reachable from the app entry through the agent module's one surface.
const { createContextRefreshJob, isDue, nextRunAt } = require('./contextRefreshJob');
// The READ face of the same context the planner consumes (contextView.js) — what the /context
// surface renders and what makes "which facts did the agent plan on?" answerable.
const { buildMeContext, listBusinessContext } = require('./contextView');

module.exports = {
  AgentEngine,
  planGoal,
  generateDailyExport,
  assembleDailyPlan,
  InMemoryDataStore,
  SqliteAgentDataStore,
  computeGoalProgress,
  config,
  enums,
  createContextRefreshJob,
  buildMeContext,
  listBusinessContext,
  contextRefreshIsDue: isDue,
  contextRefreshNextRunAt: nextRunAt,
};
