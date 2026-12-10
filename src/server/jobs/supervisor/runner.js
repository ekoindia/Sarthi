'use strict';

// Every tick (config.supervisor.tickMs, default 5 minutes), re-check CSPs'
// current focus decision against their goals' latest progress. Two tiers:
//
//   1. STALE first — a goal whose progress changed after
//      `csp_focus_plan.last_planned_at`, or a CSP with ≥2 active goals and
//      no focus plan at all yet. These always get redone.
//   2. If fewer than MIN_BATCH CSPs were stale, top up the batch with a
//      ROTATING re-verification pass over CSPs that haven't been checked
//      the longest (oldest `last_planned_at` first) — so every tick does
//      real, verifiable work (agent/focusPlanner.js's planMeFocus is cheap
//      and deterministic, no LLM call, no guessed content) instead of
//      sitting idle between real changes. This is periodic re-verification,
//      not manufactured busy-work: each pass genuinely re-derives that
//      CSP's focus pick from its current real data and re-persists it
//      (same effect as a no-op when nothing changed, a real correction when
//      something did).
//
// Everything else in the pipeline (per-Goal planning, Insights) stays on
// its existing daily/~1-day cadence — only this reconciliation layer runs
// continuously, since it's the one cheap enough to.

const { SqliteAgentDataStore } = require('../../agent/ports/sqliteDataStore');
const { planMeFocus } = require('../../agent/focusPlanner');
const { AgentEngine } = require('../../agent');
const { runInsightsAgent, listFailedMes } = require('../insights/runner');

const MIN_BATCH = 5;
// One tick never plans more than this many CSPs, and lets the server answer requests between small groups. After a sync
// nearly every CSP is "stale"; doing all of them in one go kept the single-threaded server at ~100% CPU for minutes.
// The rest are picked up on the following ticks (stalest first is not needed: each is still stale next tick).
const MAX_BATCH = Number(process.env.SUPERVISOR_MAX_BATCH) > 0 ? Number(process.env.SUPERVISOR_MAX_BATCH) : 300;
const YIELD_EVERY = 20;
const yieldToServer = () => new Promise((resolve) => setImmediate(resolve));
const MAX_RETRIES = 5;
// Insights calls a real LLM per product — unlike the plan/nudge retries
// below (cheap, deterministic, safe every 90s tick), retrying a failed CSP
// on every tick would burn real LLM cost for no reason. 30 minutes gives a
// transient outage (e.g. an expired provider login) room to clear while
// still catching up same-day, well inside the 5-retry cap.
const INSIGHTS_RETRY_COOLDOWN_MS = 30 * 60 * 1000;

function todayIso(d) {
  return new Date(d).toISOString().slice(0, 10);
}

// Nudges: only a failure tagged PRE_DISPATCH by adapters.js — meaning the
// real provider (SMTP/WhatsApp) was never actually called — is safe to
// requeue. Anything else may have already reached the provider; retrying
// that risks a duplicate message to a real customer, so it's left
// send_failed for a human to look at instead of auto-retried.
//
// LEGACY_SAFE_ERROR: every nudge that failed BEFORE adapters.js started
// tagging PRE_DISPATCH still carries the old, untagged message — confirmed
// (2026-08-26, this Business's real data) to be exactly this one string,
// the AES-GCM auth-tag error from the credential corruption already fixed
// by the recovery script, thrown before any provider was ever called. New
// failures always get the PRE_DISPATCH prefix; this exact-string match only
// exists to unblock the pre-existing backlog and should not be extended to
// other legacy messages without the same verification.
const LEGACY_SAFE_ERROR = 'Unsupported state or unable to authenticate data';

// What reconcileOrphanedNudges writes. It is a bookkeeping state, not a provider failure: the plan was momentarily superseded or un-acknowledged
// (a re-plan after a deploy or a changed instruction) and, once the SAME plan is current and acknowledged again, nothing had ever tried to send it.
// Seen live 2026-10-27: 28 Delhi CSPs lost their day's WhatsApp this way. Such a nudge is requeued while its day is today or yesterday (never a stale one).
const ORPHAN_ERROR = 'plan superseded or unacknowledged before it could be sent';

// Capped per tick (not just per-nudge): a large backlog (e.g. everything
// stuck behind one outage that's since been fixed) would otherwise all flip
// to 'planned' in the same tick and go out to real customers in a single
// Nudge Sender pass — a sudden burst risking provider rate-limits and
// stale-by-now messages. This heals the backlog gradually instead.
const NUDGE_RETRY_BATCH_LIMIT = 150;

function retryFailedNudges(db, now) {
  // Requeuing to 'planned' only matters if Nudge Sender's own
  // listSendableNudges() query (nudgeSender/runner.js) will actually pick
  // the row up — it requires the Nudge's agent_plan to still be the
  // CURRENT, acknowledged version. A Nudge that failed a while ago almost
  // always has a STALE plan by now (daily sweeps supersede it constantly),
  // so requeuing without this join silently created thousands of orphaned
  // 'planned' rows Nudge Sender would never touch — real bug, found live
  // 2026-08-26 (2,210 of 2,211 "planned" nudges were exactly this).
  const rows = db
    .prepare(
      `SELECT n.id FROM nudge n
       JOIN agent_plan p ON p.id = n.agent_plan_id
       WHERE n.status = 'send_failed' AND n.retry_count < ?
         AND (n.send_error LIKE 'PRE_DISPATCH:%' OR n.send_error = ? OR (n.send_error = ? AND n.sent_at IS NULL AND n.scheduled_for >= date(? / 1000, 'unixepoch', '+5 hours', '+30 minutes', '-1 day')))
         AND p.superseded_by IS NULL AND p.acknowledged_at IS NOT NULL
       ORDER BY n.updated_at ASC LIMIT ?`
    )
    .all(MAX_RETRIES, LEGACY_SAFE_ERROR, ORPHAN_ERROR, now, NUDGE_RETRY_BATCH_LIMIT);
  for (const row of rows) {
    db.prepare(
      `UPDATE nudge SET status = 'planned', retry_count = retry_count + 1, send_error = NULL, updated_at = ?, updated_by = 'system:supervisor-agent' WHERE id = ?`
    ).run(now, row.id);
  }
  return rows.length;
}

const ORPHAN_BATCH_LIMIT = 500;

// A Nudge legitimately queued as 'planned' (or requeued by retryFailedNudges
// above) can still go stale before Nudge Sender ever reaches it — its
// AgentPlan gets superseded by the next sweep, or an operator un-acks it.
// listSendableNudges() in nudgeSender/runner.js will then silently skip it
// forever: it stays 'planned' but is permanently unreachable, which looks
// like real in-flight work on the dashboard (agents_changing_now, the hive
// map) when nothing is actually happening. Reclassify it as send_failed —
// truthful, visible, and (if a fresh plan later produces a fresh Nudge for
// the same Goal) simply superseded by that new row rather than retried.
function reconcileOrphanedNudges(db, now) {
  const rows = db
    .prepare(
      `SELECT n.id FROM nudge n
       JOIN agent_plan p ON p.id = n.agent_plan_id
       WHERE n.status = 'planned' AND (p.superseded_by IS NOT NULL OR p.acknowledged_at IS NULL)
       LIMIT ?`
    )
    .all(ORPHAN_BATCH_LIMIT);
  for (const row of rows) {
    db.prepare(
      `UPDATE nudge SET status = 'send_failed', send_error = ?, updated_at = ?, updated_by = 'system:supervisor-agent' WHERE id = ?`
    ).run(ORPHAN_ERROR, now, row.id);
  }
  return rows.length;
}

// Plans: a Goal whose CURRENT AgentPlan version is 'failed', with fewer
// than MAX_RETRIES consecutive failed versions behind it, gets replanned
// through the same markDirty+drain path the Insights runner already uses
// to apply an adjustment immediately — deterministic, no LLM, cheap enough
// to retry every tick like the stale/rotation reconcile above.
function listRetryableFailedPlans(db) {
  return db
    .prepare(
      `SELECT p.goal_id, p.business_id FROM agent_plan p
       WHERE p.superseded_by IS NULL AND p.status = 'failed'
         AND (
           SELECT COUNT(*) FROM agent_plan p2
           WHERE p2.goal_id = p.goal_id AND p2.status = 'failed'
             AND p2.version > COALESCE(
               (SELECT MAX(p3.version) FROM agent_plan p3 WHERE p3.goal_id = p.goal_id AND p3.status != 'failed'),
               0
             )
         ) < ?`
    )
    .all(MAX_RETRIES);
}

async function retryFailedPlans(db, asOf, { settings, secrets, actorId = 'system:supervisor-agent' } = {}) {
  const failed = listRetryableFailedPlans(db);
  const byBusiness = new Map();
  for (const row of failed) {
    if (!byBusiness.has(row.business_id)) byBusiness.set(row.business_id, []);
    byBusiness.get(row.business_id).push(row.goal_id);
  }
  let retried = 0;
  for (const [businessId, goalIds] of byBusiness) {
    const store = new SqliteAgentDataStore(db, businessId, actorId);
    const engine = new AgentEngine({ store, settings, secrets });
    for (const goalId of goalIds) engine.markDirty(goalId);
    await engine.drain(asOf);
    retried += goalIds.length;
  }
  return retried;
}

async function retryFailedInsights(db, now, { settings, secrets, llmClient } = {}) {
  const targetMes = listFailedMes(db, now, { maxRetries: MAX_RETRIES, cooldownMs: INSIGHTS_RETRY_COOLDOWN_MS });
  if (targetMes.length === 0) return 0;
  await runInsightsAgent(db, { now, settings, secrets, targetMes, ...(llmClient ? { llmClient } : {}) });
  return targetMes.length;
}

// A CSP is "stale" when either: it has no current focus plan yet (and has
// ≥2 active goals, so focusPlanner won't just skip it), or some goal of
// theirs changed after the focus plan's own last_planned_at.
function listStaleCsps(db) {
  return db
    .prepare(
      `SELECT g.micro_entrepreneur_id AS me_id, g.business_id AS business_id, COUNT(*) AS active_goal_count,
              MAX(g.updated_at) AS latest_goal_update, MAX(cfp.last_planned_at) AS focus_last_planned_at
       FROM goal g
       LEFT JOIN csp_focus_plan cfp
         ON cfp.micro_entrepreneur_id = g.micro_entrepreneur_id AND cfp.superseded_by IS NULL
       WHERE g.status = 'active' AND g.deleted_at IS NULL
       GROUP BY g.micro_entrepreneur_id, g.business_id
       HAVING active_goal_count >= 2
          AND (focus_last_planned_at IS NULL OR latest_goal_update > focus_last_planned_at)`
    )
    .all();
}

// The longest-since-checked CSPs with ≥2 active goals, excluding ones
// already in this tick's stale batch — the rotation that guarantees every
// CSP gets periodically re-verified even when nothing about them changed.
function listRotationCandidates(db, excludeMeIds, limit) {
  if (limit <= 0) return [];
  const exclude = excludeMeIds.length ? excludeMeIds : ['__none__'];
  return db
    .prepare(
      `SELECT g.micro_entrepreneur_id AS me_id, g.business_id AS business_id, COUNT(*) AS active_goal_count,
              MAX(cfp.last_planned_at) AS focus_last_planned_at
       FROM goal g
       LEFT JOIN csp_focus_plan cfp
         ON cfp.micro_entrepreneur_id = g.micro_entrepreneur_id AND cfp.superseded_by IS NULL
       WHERE g.status = 'active' AND g.deleted_at IS NULL
         AND g.micro_entrepreneur_id NOT IN (${exclude.map(() => '?').join(',')})
       GROUP BY g.micro_entrepreneur_id, g.business_id
       HAVING active_goal_count >= 2
       ORDER BY focus_last_planned_at ASC
       LIMIT ?`
    )
    .all(...exclude, limit);
}

async function runSupervisorReconcile(db, { asOf, actorId = 'system:supervisor-agent', minBatch = MIN_BATCH, settings = null, secrets = null, nowMs = Date.now() } = {}) {
  const now = asOf || todayIso(Date.now());
  const stale = listStaleCsps(db);
  const rotation = listRotationCandidates(db, stale.map((r) => r.me_id), minBatch - stale.length);
  const batch = [...stale.map((r) => ({ ...r, reason: 'stale' })), ...rotation.map((r) => ({ ...r, reason: 'rotation' }))].slice(0, MAX_BATCH);

  const results = [];
  let done = 0;
  for (const row of batch) {
    if (done > 0 && done % YIELD_EVERY === 0) await yieldToServer();
    done += 1;
    try {
      const store = new SqliteAgentDataStore(db, row.business_id, actorId);
      const outcome = await planMeFocus(store, row.me_id, { asOf: now });
      results.push({ me_id: row.me_id, business_id: row.business_id, reason: row.reason, ...outcome });
    } catch (err) {
      results.push({ me_id: row.me_id, business_id: row.business_id, reason: row.reason, decision: 'error', error: err.message });
    }
  }

  // Self-healing pass: on top of the routine reconcile above, catch up
  // anything that's genuinely broken — a nudge that never reached the real
  // provider, a Goal whose plan errored out, a CSP whose insights review
  // failed — instead of leaving it stuck until a human notices or tomorrow's
  // scheduled run reaches it. Each is capped at MAX_RETRIES and only
  // retries what's provably safe to retry (see each function's own note).
  let nudgesOrphaned = 0;
  let nudgesRetried = 0;
  let plansRetried = 0;
  let insightsRetried = 0;
  try {
    nudgesOrphaned = reconcileOrphanedNudges(db, nowMs);
  } catch (err) {
    results.push({ reason: 'reconcile-orphaned-nudges', decision: 'error', error: err.message });
  }
  try {
    nudgesRetried = retryFailedNudges(db, nowMs);
  } catch (err) {
    results.push({ reason: 'retry-nudges', decision: 'error', error: err.message });
  }
  try {
    plansRetried = await retryFailedPlans(db, now, { settings, secrets, actorId });
  } catch (err) {
    results.push({ reason: 'retry-plans', decision: 'error', error: err.message });
  }
  try {
    insightsRetried = await retryFailedInsights(db, nowMs, { settings, secrets });
  } catch (err) {
    results.push({ reason: 'retry-insights', decision: 'error', error: err.message });
  }

  return {
    asOf: now,
    checked: batch.length,
    stale_count: stale.length,
    rotation_count: rotation.length,
    reconciled: results.filter((r) => r.decision === 'proceed').length,
    nudges_orphaned: nudgesOrphaned,
    nudges_retried: nudgesRetried,
    plans_retried: plansRetried,
    insights_retried: insightsRetried,
    results,
  };
}

module.exports = {
  runSupervisorReconcile,
  listStaleCsps,
  listRotationCandidates,
  retryFailedNudges,
  reconcileOrphanedNudges,
  listRetryableFailedPlans,
  retryFailedPlans,
  retryFailedInsights,
  MIN_BATCH,
  MAX_BATCH,
  MAX_RETRIES,
};
