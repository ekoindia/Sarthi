'use strict';

// Compact, per-CSP history summary fed to the Insights agent (jobs/insights).
// Deliberately an AGGREGATE, not raw rows — the model never sees a single
// message's text or a single partner's raw contact details, only counts and
// current standing, same "facts, not evidence-of-identity" boundary the
// per-Goal planner already draws (agent/domain/evidence.js).

const CHANNELS = ['sms', 'whatsapp', 'email', 'call'];

const scenarios = require('./scenarios');

const isoDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

function buildCspHistorySummary(db, businessId, meId, { nowMs = Date.now(), cache = new Map() } = {}) {
  const products = db
    .prepare(
      `SELECT g.id AS goal_id, g.product_activity_id, pa.name AS product_name, pa.kind AS product_kind,
              g.pace_status, g.progress_pct, g.priority, g.target_value, g.progress_value, g.current_period_start, g.current_period_end,
              (SELECT COUNT(*) FROM nudge n WHERE n.micro_entrepreneur_id = g.micro_entrepreneur_id AND n.status = 'sent' AND n.goal_id = g.id) AS sent_total
       FROM goal g
       JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE g.business_id = ? AND g.micro_entrepreneur_id = ? AND g.status = 'active' AND g.deleted_at IS NULL`
    )
    .all(businessId, meId);

  const channelCounts = db
    .prepare(
      `SELECT g.id AS goal_id, n.channel, COUNT(*) AS c
       FROM nudge n JOIN goal g ON g.id = n.goal_id
       WHERE n.micro_entrepreneur_id = ? AND n.status = 'sent'
       GROUP BY g.id, n.channel`
    )
    .all(meId);
  const byGoal = new Map();
  for (const row of channelCounts) {
    if (!byGoal.has(row.goal_id)) byGoal.set(row.goal_id, {});
    byGoal.get(row.goal_id)[row.channel] = row.c;
  }

  // Insights writes Goal-scoped feedback (focusPlanner.js#applyInsightAdjustments)
  // — so what a product's own sub-agent should see as "already active" is
  // feedback scoped to THAT Goal (or business-wide), not a CSP-wide mix.
  const feedbackRows = db
    .prepare(
      `SELECT goal_id, directive_type, instruction, scope, created_by
       FROM agent_feedback
       WHERE business_id = ? AND status = 'active' AND (scope = 'goal' OR scope = 'global')`
    )
    .all(businessId);
  const feedbackByGoal = new Map();
  for (const fb of feedbackRows) {
    if (fb.scope === 'global') continue; // attached to every product below
    if (!feedbackByGoal.has(fb.goal_id)) feedbackByGoal.set(fb.goal_id, []);
    feedbackByGoal.get(fb.goal_id).push(fb);
  }
  const globalFeedback = feedbackRows.filter((fb) => fb.scope === 'global');

  // the facts about the CSP itself, read once; null when there are no daily numbers for it, in which case the products are judged the plain way
  let facts = null;
  try { facts = scenarios.buildFacts(db, businessId, meId, { nowMs, cache }); } catch { facts = null; }
  // the CSP-wide situations are said once, on its anchor product: a scheme if it has one (in the order the schemes are listed), else its first goal
  if (facts && facts.has_data) {
    const order = ['apy', 'pmjjby', 'pmsby', 'pmjdy'];
    const pick = [...products].sort((a, b) => (order.indexOf(scenarios.schemeOf(a.product_name)) + 1 || 99) - (order.indexOf(scenarios.schemeOf(b.product_name)) + 1 || 99))[0];
    facts.anchor_goal_id = pick ? pick.goal_id : null;
  }
  const today = isoDate(nowMs);
  const dayCount = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);

  return {
    business_id: businessId,
    micro_entrepreneur_id: meId,
    facts: facts && facts.has_data ? facts : null,
    products: products.map((p) => ({
      name: p.product_name,
      scheme: scenarios.schemeOf(p.product_name),
      target: p.target_value, progress: p.progress_value,
      days_left: p.current_period_end ? Math.max(0, dayCount(today, p.current_period_end) + 1) : null,
      period_days: p.current_period_start && p.current_period_end ? dayCount(p.current_period_start, p.current_period_end) + 1 : null,
      goal_id: p.goal_id,
      product_activity_id: p.product_activity_id,
      product_name: p.product_name,
      product_kind: p.product_kind,
      pace_status: p.pace_status,
      progress_pct: p.progress_pct,
      priority: p.priority,
      sent_total: p.sent_total,
      sent_by_channel: CHANNELS.reduce((acc, ch) => {
        acc[ch] = (byGoal.get(p.goal_id) || {})[ch] || 0;
        return acc;
      }, {}),
      existing_feedback: [...globalFeedback, ...(feedbackByGoal.get(p.goal_id) || [])],
    })),
  };
}

// The knowledge base a product's sub-agent reads before evaluating this
// cycle — its own past assessments/recommendations, newest first, so each
// review builds on what was already learned instead of starting cold.
function getProductKnowledgeHistory(db, meId, productActivityId, limit = 5) {
  return db
    .prepare(
      `SELECT assessment, severity, recommendation_instruction, recommendation_directive_type, created_at
       FROM agent_insight_knowledge
       WHERE micro_entrepreneur_id = ? AND product_activity_id = ?
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(meId, productActivityId, limit);
}

module.exports = { buildCspHistorySummary, getProductKnowledgeHistory, CHANNELS };
