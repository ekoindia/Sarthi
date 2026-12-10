'use strict';

// Boot entry: migrate the DB, then serve the assembled app (UI + API) on config.port.

const http = require('node:http');
const { config } = require('./config');
const { getDb } = require('./db');
const { createApp } = require('./app');
const { ensureInitialAgentPlans } = require('./agent/ensureSeedPlans');
const { createContextRefreshScheduler } = require('./contextRefreshScheduler');
const { createScheduler: createPlaybooksScheduler } = require('./jobs/playbooks/scheduler');
const { createScheduler: createSheetSyncScheduler } = require('./jobs/sheetSync/scheduler');
const { createScheduler: createSheetSnapshotScheduler } = require('./jobs/sheetSnapshot/scheduler');
const { createScheduler: createOpsWatchdogScheduler } = require('./jobs/opsWatchdog/scheduler');
const { createScheduler: createProductAgentsScheduler } = require('./jobs/productAgents/scheduler');
const { createScheduler: createGrowthScoringScheduler } = require('./jobs/growthScoring/scheduler');
const { createScheduler: createRetentionScheduler } = require('./retention/scheduler');
const { createScheduler: createAreaWatchScheduler } = require('./areaWatch/scheduler');
const { createScheduler: createSourceSyncScheduler } = require('./sourceSync/scheduler');
const { createScheduler: createRmPlanScheduler } = require('./jobs/rmPlan/scheduler');
const { createScheduler: createCommissionForecastScheduler } = require('./jobs/commissionForecast/scheduler');
const { createScheduler: createAgentEvalScheduler } = require('./jobs/agentEval/scheduler');
const { createScheduler: createOpportunitiesScheduler } = require('./jobs/opportunities/scheduler');
const { createScheduler: createAgentSweepScheduler } = require('./jobs/agentSweep/scheduler');
const { createScheduler: createAutoAckScheduler } = require('./jobs/autoAck/scheduler');
const { createScheduler: createInsightsScheduler } = require('./jobs/insights/scheduler');
const { createScheduler: createNudgeSenderScheduler } = require('./jobs/nudgeSender/scheduler');
const { createScheduler: createSupervisorScheduler } = require('./jobs/supervisor/scheduler');
const settings = require('./settings');

async function main() {
  const db = getDb(); // opens + runs migrations before we serve a single request
  // First-boot only, and only for the sample business seeded by scripts/setup.js: turns
  // the seeded Goals into real AgentPlans/Nudges so the Plans/Dashboard screens aren't
  // empty on a fresh install (docs/first-run-seed.md §8, agent-planning-spec.md §1.2).
  // No-ops immediately (one cheap SELECT) once plans already exist or no sample business
  // was seeded — see ./agent/ensureSeedPlans.js.
  const seedPlans = await ensureInitialAgentPlans(db);
  if (seedPlans.ran) {
    // eslint-disable-next-line no-console
    console.log(`setup: generated ${seedPlans.planned} initial agent plan(s) for the sample business`);
  }
  const server = http.createServer(createApp(db));
  server.listen(config.port, () => {
    // eslint-disable-next-line no-console
    console.log(`Goal-Based Agent Builder listening on http://localhost:${config.port}`);
  });

  // Always-on Scheduled Context Refresh Job (src/server/jobs/contextRefresh). One
  // in-process timer that sweeps the whole platform on the operator-configured cadence
  // (app_setting-backed; defaults to 'off', so it's inert until configured). The timer
  // unref()s itself, so it never keeps the process alive on its own.
  const contextRefreshScheduler = createContextRefreshScheduler(db);
  contextRefreshScheduler.start();
  server.on('close', () => contextRefreshScheduler.stop());

  // Pluggable automation Jobs (src/server/jobs/playbooks) — the same "one in-process
  // timer, unref'd, inert until configured" pattern as the context-refresh job above,
  // but per-Job cadence instead of one platform-wide cadence.
  const playbooksScheduler = createPlaybooksScheduler({ db });
  playbooksScheduler.start();
  server.on('close', () => playbooksScheduler.stop());

  // Sheet Sync (src/server/jobs/sheetSync) — same shape again: reads a Google
  // Sheet on its own cadence and upserts Micro-entrepreneur/Product-Activity/
  // Goal/Achievement rows, feeding the existing Jobs engine above with fresh
  // Goal data to notify on.
  const sheetSyncScheduler = createSheetSyncScheduler({ db });
  sheetSyncScheduler.start();
  server.on('close', () => sheetSyncScheduler.stop());

  // Full Calling Sheet snapshot (src/server/jobs/sheetSnapshot) — once a day,
  // every column of every CSP row (not just the per-product slices Sheet Sync
  // maps into Goals). Reference data only; see migrations/0048.
  const sheetSnapshotScheduler = createSheetSnapshotScheduler({ db });
  sheetSnapshotScheduler.start();
  server.on('close', () => sheetSnapshotScheduler.stop());

  // Ops Watchdog agent (src/server/jobs/opsWatchdog) — checks the whole
  // pipeline every 5 minutes (source freshness, syncs, planning order,
  // TARA-vs-source accuracy, whether the external send ran and finished) and
  // records findings. Like the Supervisor it has no time-of-day gate.
  const opsWatchdogScheduler = createOpsWatchdogScheduler({ db });
  opsWatchdogScheduler.start();
  // Product agents (src/server/jobs/productAgents): think and decide once a day after the morning sync; they only propose, the owner approves.
  const productAgentsScheduler = createProductAgentsScheduler({ db });
  productAgentsScheduler.start();
  server.on('close', () => productAgentsScheduler.stop());
  server.on('close', () => opsWatchdogScheduler.stop());

  // Growth scoring (src/server/jobs/growthScoring) — once a day after the
  // 11:30 IST planning sweep; deterministic month-on-month status per level.
  const sourceSyncScheduler = createSourceSyncScheduler({ db });
  sourceSyncScheduler.start();
  server.on('close', () => sourceSyncScheduler.stop());
  // TARA works on instructions written to its agents once its AI writer is on (instructions/worker.js); without it, they wait
  const instructionWorker = require('./instructions/worker').createScheduler({ db });
  instructionWorker.start();
  server.on('close', () => instructionWorker.stop());

  const growthScoringScheduler = createGrowthScoringScheduler({ db });
  growthScoringScheduler.start();
  server.on('close', () => growthScoringScheduler.stop());

  // History tidy-up (src/server/retention) — once a week, Sunday 03:30 IST: removes superseded plan versions nothing uses and expired daily snapshots; never an instruction,
  // never a plan a message was made from. Stops and records itself as 'skipped' if it would delete more than the safety limit.
  // Area watch (src/server/areaWatch) - every day at 08:30 IST: the weather where the CSPs are, and SBI strike or outage news found by the Claude CLI searching the web.
  const areaWatchScheduler = createAreaWatchScheduler({ db });
  areaWatchScheduler.start();
  server.on('close', () => areaWatchScheduler.stop());

  const retentionScheduler = createRetentionScheduler({ db });
  retentionScheduler.start();
  server.on('close', () => retentionScheduler.stop());

  // RM daily plan (src/server/jobs/rmPlan) — right after growth scoring: per-RM
  // daily target (working days only) and who to call with what to say.
  const rmPlanScheduler = createRmPlanScheduler({ db });
  rmPlanScheduler.start();
  server.on('close', () => rmPlanScheduler.stop());

  // Commission Forecast (src/server/jobs/commissionForecast) — estimates the commission SBI
  // has not posted yet, day by day, and records how far off it was once the real figures arrive.
  const commissionForecastScheduler = createCommissionForecastScheduler({ db });
  commissionForecastScheduler.start();
  server.on('close', () => commissionForecastScheduler.stop());

  // Agent effectiveness evals (src/server/jobs/agentEval) — judges every message by whether the CSP acted
  // within 7 days, against a no-message baseline, rolled up LHO > RBO > Branch > RM > CSP, one snapshot a day.
  const agentEvalScheduler = createAgentEvalScheduler({ db });
  agentEvalScheduler.start();
  server.on('close', () => agentEvalScheduler.stop());

  // Opportunity Engine (src/server/jobs/opportunities) — finds every lever in the data that can move
  // the business toward Rs 1 crore, values it, and hands per-CSP levers to the RM planner.
  const opportunitiesScheduler = createOpportunitiesScheduler({ db });
  opportunitiesScheduler.start();
  server.on('close', () => opportunitiesScheduler.stop());

  // Agent Sweep (src/server/jobs/agentSweep) — daily, (re)plans every active
  // Goal via the existing AgentEngine#dailySweep (same code path as manual
  // "Run now" on /agent/sweep), so a Goal whose progress Sheet Sync just
  // refreshed gets a freshly-reasoned nudge decision without anyone clicking
  // anything. Never sends anything itself — the produced AgentPlans still
  // need a human Acknowledge, same as every other plan in this app.
  //
  // Per explicit user request 2026-08-27 ("fold everything in agent sweep
  // only, just add logics"): this single daily run is now ALSO where
  // E.Y.E.S (jobs/inactivityControl — real inactivity checkpoints +
  // DC/RM escalation), Eric (jobs/ruralCommission — real ₹2,000 commission
  // content), and SARA (jobs/focusDigest — real DFS-scheme digest content)
  // all actually happen. None of the three run on their own separate
  // schedule anymore — E.Y.E.S's real check is called directly inside
  // jobs/agentSweep/runner.js right after each business's sweep; Eric/SARA's
  // content is embedded inside agent/planner.js's plan preview and
  // nudgeSender's send step, which this same sweep triggers by producing
  // the Plan in the first place. Each still keeps its OWN real audit trail
  // and dashboard (csp_inactivity_action/csp_inactivity_escalation,
  // csp_rural_commission_action, csp_focus_digest_action + the /sara-digest
  // page) — only the trigger is unified, not the record-keeping.
  const agentSweepScheduler = createAgentSweepScheduler({
    db,
    settings: { get: (key) => settings.appSettings.get(db, key) },
    secrets: settings.secrets.createSecretStore(),
  });
  agentSweepScheduler.start();
  server.on('close', () => agentSweepScheduler.stop());

  // Auto-Acknowledge agent (src/server/jobs/autoAck) — stands in for a
  // human's "Acknowledge" click, but ONLY on plans that clear a "safe" bar
  // (grounded in real data, not a generic fallback, not a `call`, not
  // compliance-flavored — see runner.js's header for the exact rule).
  // Everything else is left exactly as before: unacknowledged, waiting on
  // the Plans screen for a human. This is what actually unlocks Nudge
  // Sender below for the plans it touches.
  const autoAckScheduler = createAutoAckScheduler({ db });
  autoAckScheduler.start();
  server.on('close', () => autoAckScheduler.stop());

  // Insights agent (src/server/jobs/insights) — the one place real AI
  // reasoning still runs now that routine planning is deterministic
  // (Settings → LLM Provider = 'offline'). Periodically reviews one CSP's
  // own send/outcome history and may write ordinary AgentFeedback rows
  // (auto-expiring, same mechanism a human's "nudge the agent" uses) — see
  // jobs/insights/runner.js's header for the full safety rationale.
  const insightsScheduler = createInsightsScheduler({
    db,
    settings: { get: (key) => settings.appSettings.get(db, key) },
    secrets: settings.secrets.createSecretStore(),
  });
  insightsScheduler.start();
  server.on('close', () => insightsScheduler.stop());

  // Nudge Sender (src/server/jobs/nudgeSender) — the bridge from an
  // acknowledged AgentPlan to an actual send through this app's real
  // messaging adapters (Email today; WhatsApp once a real template exists —
  // see runner.js's header). Ticks often since it reacts to a human's
  // "Acknowledge" click, not a date.
  const nudgeSenderScheduler = createNudgeSenderScheduler({ db });
  nudgeSenderScheduler.start();
  server.on('close', () => nudgeSenderScheduler.stop());

  // Supervisor agent (src/server/jobs/supervisor) — the CSP-level "main
  // agent" (agent/focusPlanner.js) re-checks every 5 minutes whether any
  // CSP's focus decision has gone stale (their progress moved since it was
  // made) and, only for those, redoes it — real incremental work between
  // the once-daily Agent Sweep runs, not a fixed daily cadence. It also
  // self-heals every tick: requeues a Nudge whose send failed before ever
  // reaching the real provider, replans a Goal whose AgentPlan errored out,
  // and retries a CSP's failed Insights review on a slower cooldown (real
  // LLM cost) — each capped at MAX_RETRIES so a persistently broken item
  // surfaces for a human instead of retrying forever (see runner.js).
  const supervisorScheduler = createSupervisorScheduler({
    db,
    settings: { get: (key) => settings.appSettings.get(db, key) },
    secrets: settings.secrets.createSecretStore(),
  });
  supervisorScheduler.start();
  server.on('close', () => supervisorScheduler.stop());

  // E.Y.E.S, Eric, and SARA no longer have their own scheduler entries here
  // — see the Agent Sweep block above for where all three actually run now.

  // A WhatsApp Bulk Send scheduler (calling the user's own WABS platform
  // directly, for auto-upload/auto-send) briefly lived here 2026-09-24/25 —
  // removed along with the rest of that integration per explicit user
  // request: WhatsApp sending happens only through that platform directly,
  // never automated from inside this console. jobs/agentSweep above still
  // produces today's Plan; agent/whatsappExport.js's .xlsx download remains
  // the one WhatsApp-related thing this console does.

  return server;
}

if (require.main === module) {
  main().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Fatal error during boot:', err);
    process.exit(1);
  });
}

module.exports = { main };
