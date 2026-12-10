'use strict';

// First-boot bootstrap for the sample business (docs/runbooks/first-run-seed.md): entities
// (business/MEs/products/goals/achievements) are seeded by tools/setup.js before the
// server starts, but nothing had ever exercised the planning loop against them — GET
// /api/v1/agent-plans and the Dashboard were always empty on a fresh install even though
// the whole point of the platform is turning Goals into AgentPlans/Nudges. This module
// runs the real planning engine once, on boot, so a fresh `npm run dev`/`npm start`
// produces genuine plans without any manual "click sweep" step.
//
// Reuses the exact AgentEngine + SqliteAgentDataStore that POST /agent/plan and
// POST /agent/sweep already use (./index.js) — no second planning path, no hand-inserted
// AgentPlan/Nudge rows.

const { findByExternalRef } = require('../entities/businesses/repository');
const { AgentEngine, SqliteAgentDataStore } = require('./index');

const SAMPLE_BUSINESS_EXTERNAL_REF = 'sample-business';
const SEED_ACTOR = 'system:seed';

function today() {
  return new Date().toISOString().slice(0, 10);
}

// Idempotent: only sweeps once (the first boot after the sample business exists and has
// never been planned). Every later boot finds agent_plan rows already present and no-ops,
// so restarts never re-sweep or version-bump plans nobody touched.
//
// Explicitly scoped to the seeded business's own id — this never goes through the HTTP
// layer's request-supplied business scope (agent/router.js#resolveScopeBusinessId), so it
// can never read or plan any other tenant's data, and it never needs "business_ids=all"
// semantics to do its job (docs/architecture/security-scope-isolation.md §2: deny-by-default, absent
// scope never means "all" — this bootstrap simply never asks for a scope at all, it is
// handed one explicitly).
async function ensureInitialAgentPlans(db) {
  const business = findByExternalRef(db, SAMPLE_BUSINESS_EXTERNAL_REF);
  if (!business) return { ran: false, reason: 'no_sample_business' };

  const existing = db.prepare('SELECT COUNT(*) AS n FROM agent_plan WHERE business_id = ?').get(business.id);
  if (existing.n > 0) return { ran: false, reason: 'already_planned' };

  const store = new SqliteAgentDataStore(db, business.id, SEED_ACTOR);
  // No settings/secrets injected on purpose: the planner's reasoning client treats an
  // absent settings surface as "no provider-config wired at all" (a pure library/harness
  // call) and uses the deterministic offline composer (planner.js `resolveProvider`) —
  // this is not a failure downgrade, and it means a fresh install gets real, substantive
  // `running`/`verified` plans with no LLM key required, rather than every seeded goal
  // coming back `failed: provider_not_configured`.
  const engine = new AgentEngine({ store });
  const results = await engine.dailySweep(today());
  const plans = results.filter((r) => r.plan).map((r) => r.plan);
  return { ran: true, businessId: business.id, planned: plans.length };
}

module.exports = { ensureInitialAgentPlans, SAMPLE_BUSINESS_EXTERNAL_REF };
