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
const { createScheduler: createAgentSweepScheduler } = require('./jobs/agentSweep/scheduler');
const { createScheduler: createAutoAckScheduler } = require('./jobs/autoAck/scheduler');
const { createScheduler: createInsightsScheduler } = require('./jobs/insights/scheduler');
const { createScheduler: createNudgeSenderScheduler } = require('./jobs/nudgeSender/scheduler');
const { createScheduler: createSupervisorScheduler } = require('./jobs/supervisor/scheduler');
const { createScheduler: createInactivityControlScheduler } = require('./jobs/inactivityControl/scheduler');
const { createScheduler: createRuralCommissionScheduler } = require('./jobs/ruralCommission/scheduler');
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

  // Agent Sweep (src/server/jobs/agentSweep) — daily, (re)plans every active
  // Goal via the existing AgentEngine#dailySweep (same code path as manual
  // "Run now" on /agent/sweep), so a Goal whose progress Sheet Sync just
  // refreshed gets a freshly-reasoned nudge decision without anyone clicking
  // anything. Never sends anything itself — the produced AgentPlans still
  // need a human Acknowledge, same as every other plan in this app.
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

  // E.Y.E.S — Inactivity Control (src/server/jobs/inactivityControl). Real
  // build of the customer's own growth-inputs report's description:
  // checkpoints each CSP's real inactivity (days since their last
  // goal.progress_updated_at) at 3/7/15/30/60/90 days, messages them by
  // email, and flags 30+ day cases for escalation — see runner.js's header
  // for what's real here vs. what still needs an RM/branch contact field
  // this schema doesn't have yet.
  const inactivityControlScheduler = createInactivityControlScheduler({ db });
  inactivityControlScheduler.start();
  server.on('close', () => inactivityControlScheduler.stop());

  // Eric — Rural Commission Assurance (src/server/jobs/ruralCommission).
  // Real build of the customer's own growth-inputs report's description:
  // reads each CSP's real login-days and total-transactions Goals, checks
  // both against their real targets, and messages the CSP by email at
  // month-start and month-end with their exact real gap — see runner.js's
  // header for the real data path and the two-window dedup.
  const ruralCommissionScheduler = createRuralCommissionScheduler({ db });
  ruralCommissionScheduler.start();
  server.on('close', () => ruralCommissionScheduler.stop());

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
