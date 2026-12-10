'use strict';

// The Insights agent, in two layers, now that routine per-Goal planning is
// deterministic (Settings → LLM Provider = 'offline') and this is the only
// place actual AI reasoning still runs:
//
//   1. A sub-agent PER PRODUCT reviews that one product's own history plus
//      its own knowledge base from past runs (agent_insight_knowledge) and
//      writes one evaluation (agent/insights/llmClient.js#evaluateProduct).
//   2. The SAME "main CSP agent" that already picks a CSP's routine focus
//      product every sweep (agent/focusPlanner.js#planMeFocus) also owns
//      this decision, entered from its second door
//      (focusPlanner.js#applyInsightAdjustments): it ranks all of that
//      CSP's product evaluations by severity and decides what actually
//      gets applied, capped at 3 — deterministic, no AI, same rule-based
//      style as the routine focus pick.
//
// What gets applied is never a message, never a send — only an ordinary
// Goal-scoped AgentFeedback row (the exact mechanism an operator's "nudge
// the agent" already uses). Scoping to the specific Goal a recommendation
// is about (not the whole CSP) means accepting it changes only that one
// product's own plan — and this runner immediately re-plans exactly that
// Goal afterward (through the same deterministic engine every sweep uses)
// so the change takes effect now, not whenever tomorrow's sweep happens to
// reach it.
//
// Every product evaluation is recorded as knowledge regardless of whether
// it was selected for application — that's what lets each review build on
// the last instead of starting cold. A run where every product evaluation
// failed leaves prior guidance untouched rather than clearing it over a
// transient error. agent_insight_run keeps a full audit trail since this
// is the one place in the app that writes without a human reviewing first.

const crypto = require('node:crypto');
const { buildCspHistorySummary, getProductKnowledgeHistory } = require('../../agent/insights/analyzer');
const { evaluateProduct } = require('../../agent/insights/llmClient');
const aiClient = require('../../agent/insights/aiClient');
const { parseProductEvaluation } = require('../../agent/insights/recommend');
const { applyInsightAdjustments } = require('../../agent/focusPlanner');
const { AgentEngine, SqliteAgentDataStore } = require('../../agent');
const { makeYielder } = require('../../agent/yield');

const RECHECK_DAYS = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

function listEligibleMes(db, now) {
  const cutoff = now - RECHECK_DAYS * DAY_MS;
  // Only a run that actually completed (applied/no_recommendation) starts the
  // 1-day recheck cooldown. A `failed` run is presumed transient (LLM/CLI-auth
  // error, not a real "nothing to change" conclusion) — it must NOT lock a CSP
  // out of review for the full window, since that would mean a single outage
  // (e.g. an expired CLI login affecting every CSP at once) silently blocks
  // recovery until the window expires even after the underlying problem is
  // fixed. A failed CSP is simply retried on the very next daily tick.
  return db
    .prepare(
      `SELECT me.id AS micro_entrepreneur_id, me.business_id
       FROM micro_entrepreneur me
       WHERE me.status = 'active' AND me.deleted_at IS NULL
         AND me.id NOT IN (
           SELECT micro_entrepreneur_id FROM agent_insight_run WHERE run_at > ? AND status != 'failed'
         )`
    )
    .all(cutoff);
}

function isoDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

// MEs whose MOST RECENT insight run failed, with fewer than maxRetries
// consecutive failed runs behind it, and whose failure is older than
// cooldownMs — the Supervisor's own retry pass (jobs/supervisor/runner.js)
// uses this to target just the failed ones on a slower cadence than its
// 90s tick, since (unlike plan/nudge retries) each attempt is a real LLM
// call and re-running everyone every tick would burn cost for no reason.
function listFailedMes(db, now, { maxRetries = 5, cooldownMs = 0 } = {}) {
  return db
    .prepare(
      `SELECT r.micro_entrepreneur_id, r.business_id, r.run_at
       FROM agent_insight_run r
       WHERE r.status = 'failed'
         AND r.run_at = (SELECT MAX(r2.run_at) FROM agent_insight_run r2 WHERE r2.micro_entrepreneur_id = r.micro_entrepreneur_id)
         AND r.run_at <= ?
         AND (
           SELECT COUNT(*) FROM agent_insight_run r3
           WHERE r3.micro_entrepreneur_id = r.micro_entrepreneur_id
             AND r3.status = 'failed'
             AND r3.run_at > COALESCE(
               (SELECT MAX(r4.run_at) FROM agent_insight_run r4
                WHERE r4.micro_entrepreneur_id = r.micro_entrepreneur_id AND r4.status != 'failed'),
               0
             )
         ) < ?`
    )
    .all(now - cooldownMs, maxRetries);
}

function insertRun(db, run, now = Date.now()) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_insight_run (
      id, business_id, micro_entrepreneur_id, run_at, status, summary_json, raw_output,
      recommendations_json, feedback_ids_json, error, created_at, created_by
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    run.businessId,
    run.meId,
    now,
    run.status,
    JSON.stringify(run.summary),
    run.raw || null,
    run.recommendations ? JSON.stringify(run.recommendations) : null,
    run.feedbackIds ? JSON.stringify(run.feedbackIds) : null,
    run.error || null,
    now,
    'system:insights-agent'
  );
  return id;
}

function insertKnowledge(db, { businessId, meId, productActivityId, insightRunId, evaluation }, now = Date.now()) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_insight_knowledge (
      id, business_id, micro_entrepreneur_id, product_activity_id, insight_run_id,
      assessment, severity, recommendation_instruction, recommendation_directive_type,
      created_at, created_by, scenario, evidence, also_json
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    businessId,
    meId,
    productActivityId,
    insightRunId,
    evaluation.assessment,
    evaluation.severity,
    evaluation.recommendation ? evaluation.recommendation.instruction : null,
    evaluation.recommendation ? evaluation.recommendation.directive_type : null,
    now,
    'system:insights-agent',
    evaluation.scenario || null,
    evaluation.evidence && evaluation.evidence.length ? JSON.stringify(evaluation.evidence) : null,
    evaluation.also && evaluation.also.length ? JSON.stringify(evaluation.also) : null
  );
}

async function evaluateOneProduct(db, product, { meId, existingFeedback, llmClient, facts = null }) {
  const knowledgeHistory = getProductKnowledgeHistory(db, meId, product.product_activity_id);
  const { raw, text } = await llmClient.evaluateProduct({ product, knowledgeHistory, existingFeedback, facts });
  const evaluation = parseProductEvaluation(text);
  return { raw, evaluation };
}

async function runInsightsAgent(db, opts = {}) {
  let { llmClient = { evaluateProduct } } = opts;
  const { now = Date.now(), settings = null, secrets = null, targetMes = null } = opts;
  // targetMes (Supervisor retry pass): re-check only these specific MEs
  // instead of the full daily-eligible set — same processing loop either way.
  const eligible = targetMes || listEligibleMes(db, now);
  let applied = 0;
  let noRecommendation = 0;
  let failed = 0;
  const cache = new Map(); // what is the same for many CSPs (a branch's peers) is read once per run
  const pause = makeYielder(); // reviewing every CSP is long, synchronous work in the server's own process: give the web server its turn between CSPs
  // Insights written by the AI (Settings: insights.llm = claude_cli): every CSP is reviewed in batches, and each goal gets the model's own reading. Without it, the old rule-based reading.
  let aiMode = false;
  if (!opts.llmClient) {
    const llm = aiClient.llmFor(db);
    if (llm) {
      const r = await aiClient.reviewMany(db, eligible, { llm, nowMs: now, cache, pause });
      llmClient = aiClient.clientFrom(r.results);
      aiMode = true;
    }
  }

  for (const { micro_entrepreneur_id: meId, business_id: businessId } of eligible) {
    await pause();
    const summary = buildCspHistorySummary(db, businessId, meId, { nowMs: now, cache });
    // with the CSP's daily numbers every product is diagnosed, messaged or not (a CSP that has stopped is worth knowing about before anything is sent); without them, only products with outreach to learn from
    const productsWithHistory = summary.facts ? summary.products : summary.products.filter((p) => p.sent_total > 0);
    if (productsWithHistory.length === 0) continue; // nothing to learn from yet — no LLM call spent

    const evaluations = []; // [{ ...product, severity, pace_status, recommendation }]
    const pendingKnowledge = [];
    let lastRaw = null;
    let anySucceeded = false;

    for (const product of productsWithHistory) {
      try {
        const { raw, evaluation } = await evaluateOneProduct(db, product, {
          meId,
          existingFeedback: product.existing_feedback,
          llmClient,
          facts: summary.facts,
        });
        lastRaw = raw;
        if (!evaluation) continue; // malformed reply for this product — skip, not a hard failure
        anySucceeded = true;
        evaluations.push({ ...product, ...evaluation });
        pendingKnowledge.push({ productActivityId: product.product_activity_id, evaluation });
      } catch {
        // isolate: one product's LLM error never takes the rest of this CSP's review down
      }
    }

    if (!anySucceeded) {
      insertRun(db, { businessId, meId, summary, status: 'failed', error: 'every product evaluation failed or was unparseable' }, now);
      failed += 1;
      continue;
    }

    const asOf = isoDate(now);
    const store = new SqliteAgentDataStore(db, businessId, 'system:insights-agent');
    const { applied: appliedAdjustments } = applyInsightAdjustments(store, meId, evaluations, { asOf, now });

    const runId = insertRun(
      db,
      {
        businessId,
        meId,
        summary,
        raw: lastRaw,
        recommendations: appliedAdjustments,
        feedbackIds: appliedAdjustments.map((a) => a.feedback_id),
        status: appliedAdjustments.length > 0 ? 'applied' : 'no_recommendation',
      },
      now
    );
    for (const k of pendingKnowledge) {
      insertKnowledge(db, { businessId, meId, productActivityId: k.productActivityId, insightRunId: runId, evaluation: k.evaluation }, now);
    }

    // Make the accepted adjustment(s) take effect now, not whenever
    // tomorrow's regular sweep happens to reach that Goal.
    if (appliedAdjustments.length > 0) {
      const engine = new AgentEngine({ store, settings, secrets });
      for (const { goal_id: goalId } of appliedAdjustments) engine.markDirty(goalId);
      await engine.drain(asOf);
    }

    if (appliedAdjustments.length > 0) applied += 1;
    else noRecommendation += 1;
  }

  return { considered: eligible.length, applied, no_recommendation: noRecommendation, failed, ai: aiMode };
}

module.exports = { runInsightsAgent, listEligibleMes, listFailedMes };
