'use strict';

// The Operational Head Agent — per explicit user request 2026-09-16 ("build
// CEO agent and operational head agent... take the decision as you have all
// the context of the business now"). Reads TARA's own real, live data every
// day and produces a ranked list of what actually needs attention — the
// same triage a human Operational Head would do by hand across multiple
// dashboards, done automatically from real numbers.
//
// Deliberately follows the SAME architectural split the rest of this app
// already uses (see memory: "deterministic planning + periodic AI
// insights") — this is a DETERMINISTIC ranking engine, not an opaque LLM
// call. It decides WHAT needs attention and produces a clear, reviewable
// reason for each item; it does not write or deploy any code itself (see
// the explicit scope decision this session: agents decide and specify,
// a human engineer implements, reviewed and tested, same as every other
// change this session).

function requireScopeLocal(actor, query, resolveListBusinessScope) {
  const scope = resolveListBusinessScope(actor, query);
  if (scope.error) {
    const err = new Error('A businessId within your scope is required');
    err.code = 'business_scope_required';
    err.statusCode = 403;
    throw err;
  }
  return scope;
}

function bizWhere(alias, scope) {
  if (scope.all) return { sql: '1 = 1', params: [] };
  return { sql: `${alias}.business_id IN (${scope.businessIds.map(() => '?').join(',')})`, params: [...scope.businessIds] };
}

// Scheme/product-level gap ranking — for every active monthly_recurring
// Goal, rolled up by product, real target vs real progress right now.
// Ranked by shortfall % (worst first) — the same lens the real September
// gap analysis used (APY at 33% attainment, PMSBY at 72%), just computed
// live off TARA's own data instead of a one-off manual pull.
function schemeGaps(db, scope, { minGoalCount = 3 } = {}) {
  const biz = bizWhere('g', scope);
  const rows = db
    .prepare(
      `SELECT pa.id AS product_activity_id, pa.name AS product_name, pa.kind AS product_kind,
              COUNT(*) AS goal_count,
              SUM(g.target_value) AS total_target,
              SUM(g.progress_value) AS total_progress,
              SUM(CASE WHEN g.pace_status = 'missed' THEN 1 ELSE 0 END) AS missed_count,
              SUM(CASE WHEN g.pace_status = 'at_risk' THEN 1 ELSE 0 END) AS at_risk_count
       FROM goal g
       JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE g.status = 'active' AND g.goal_type = 'monthly_recurring' AND g.deleted_at IS NULL AND ${biz.sql}
       GROUP BY pa.id
       HAVING COUNT(*) >= ?`
    )
    .all(...biz.params, minGoalCount);

  return rows
    .map((r) => {
      const target = r.total_target || 0;
      const progress = r.total_progress || 0;
      const shortfallPct = target > 0 ? Math.round(((target - progress) / target) * 1000) / 10 : 0;
      return {
        product_activity_id: r.product_activity_id,
        product_name: r.product_name,
        product_kind: r.product_kind,
        goal_count: r.goal_count,
        total_target: target,
        total_progress: progress,
        shortfall_pct: shortfallPct,
        missed_count: r.missed_count,
        at_risk_count: r.at_risk_count,
      };
    })
    .sort((a, b) => b.shortfall_pct - a.shortfall_pct);
}

// Partners genuinely stuck — parked for a reason no message can fix
// (missing_contact is permanent; a large fatigue_cap pile means the
// fatigue window itself may be too tight, not that partners are fine).
function structuralBlockers(db, scope) {
  const biz = bizWhere('ap', scope);
  const rows = db
    .prepare(
      `SELECT ap.withheld_reason, COUNT(*) AS n
       FROM agent_plan ap
       WHERE ap.superseded_by IS NULL AND ap.status IN ('parked','failed') AND ap.withheld_reason IS NOT NULL AND ${biz.sql}
       GROUP BY ap.withheld_reason`
    )
    .all(...biz.params);
  const byReason = {};
  for (const r of rows) byReason[r.withheld_reason] = r.n;
  return byReason;
}

// The real structural breakdown TARA has data for — partner tier
// (Basic/Bronze/Silver/Gold/Diamond, synced from the same "CSP Category"
// column the RM team's own portfolio plan is built around) and, since
// db/migrations/0044, real RM/DC assignment — synced straight from the
// business's own Calling Sheet ("Relationship Manager" / "District
// Coordinator" columns), not a fabricated org chart.
const TIER_ORDER = ['Diamond CSP', 'Gold CSP', 'Silver CSP', 'Bronze CSP', 'Basic CSP'];

function tierBreakdown(db, scope) {
  const meBiz = bizWhere('me', scope);
  const rows = db
    .prepare(
      `SELECT me.tier AS tier,
              COUNT(DISTINCT me.id) AS partner_count,
              COUNT(g.id) AS goal_count,
              SUM(CASE WHEN g.pace_status IN ('on_track','achieved') THEN 1 ELSE 0 END) AS healthy_goal_count
       FROM micro_entrepreneur me
       LEFT JOIN goal g ON g.micro_entrepreneur_id = me.id AND g.status = 'active' AND g.deleted_at IS NULL
       WHERE me.status = 'active' AND me.deleted_at IS NULL AND me.tier IS NOT NULL AND me.tier != '' AND ${meBiz.sql}
       GROUP BY me.tier`
    )
    .all(...meBiz.params);

  const byTier = new Map(rows.map((r) => [r.tier, r]));
  const known = TIER_ORDER.filter((t) => byTier.has(t)).map((t) => byTier.get(t));
  const unknown = rows.filter((r) => !TIER_ORDER.includes(r.tier));
  return [...known, ...unknown].map((r) => ({
    tier: r.tier,
    partner_count: r.partner_count,
    goal_count: r.goal_count,
    health_pct: r.goal_count > 0 ? Math.round((r.healthy_goal_count / r.goal_count) * 100) : null,
  }));
}

// The real RM portfolio breakdown — same shape/purpose as the business's
// own "Team KPI" sheet's "RM Portfolio Summary" section (Vandana/Shiwani/
// Amuda, real partner counts per RM), computed live from TARA's own synced
// data instead of read separately from a spreadsheet. Sorted by partner
// count, largest portfolio first — mirrors how that sheet itself reads.
function rmBreakdown(db, scope) {
  const meBiz = bizWhere('me', scope);
  const rows = db
    .prepare(
      `SELECT me.rm_name AS rm_name,
              COUNT(DISTINCT me.id) AS partner_count,
              COUNT(g.id) AS goal_count,
              SUM(CASE WHEN g.pace_status IN ('on_track','achieved') THEN 1 ELSE 0 END) AS healthy_goal_count
       FROM micro_entrepreneur me
       LEFT JOIN goal g ON g.micro_entrepreneur_id = me.id AND g.status = 'active' AND g.deleted_at IS NULL
       WHERE me.status = 'active' AND me.deleted_at IS NULL AND me.rm_name IS NOT NULL AND me.rm_name != '' AND ${meBiz.sql}
       GROUP BY me.rm_name
       ORDER BY partner_count DESC`
    )
    .all(...meBiz.params);

  return rows.map((r) => ({
    rm_name: r.rm_name,
    partner_count: r.partner_count,
    goal_count: r.goal_count,
    health_pct: r.goal_count > 0 ? Math.round((r.healthy_goal_count / r.goal_count) * 100) : null,
  }));
}

function buildPriorities({ gaps, blockers, effectivenessAgents }) {
  const priorities = [];

  for (const gap of gaps) {
    if (gap.shortfall_pct >= 40) {
      priorities.push({
        severity: gap.shortfall_pct >= 60 ? 'critical' : 'high',
        area: 'scheme_gap',
        headline: `${gap.product_name} is ${gap.shortfall_pct}% short of target`,
        detail: `${gap.total_progress.toLocaleString()} of ${gap.total_target.toLocaleString()} across ${gap.goal_count} active goals. ${gap.missed_count} already missed, ${gap.at_risk_count} at risk.`,
        recommended_action: `Split the partners behind on ${gap.product_name} by whether they're active on other schemes (needs a targeted push) or dormant everywhere (needs re-activation) before messaging them the same way.`,
        product_activity_id: gap.product_activity_id,
        product_name: gap.product_name,
      });
    }
  }

  if (blockers.missing_contact) {
    priorities.push({
      severity: 'medium',
      area: 'structural',
      headline: `${blockers.missing_contact} partners have no reachable contact on file at all`,
      detail: 'Permanently un-actionable by any messaging agent — already excluded from the Review Queue, but the underlying contact-data gap is still real.',
      recommended_action: 'This needs a data-collection fix (Entities), not a messaging fix — flag to whoever owns partner onboarding.',
    });
  }

  for (const agent of effectivenessAgents) {
    if (agent.messages_sent === 0 && agent.messages_failed > 0) {
      priorities.push({
        severity: 'critical',
        area: 'agent_health',
        headline: `${agent.label} sent zero messages — 100% delivery failure`,
        detail: `${agent.messages_failed} attempts, all failed.`,
        recommended_action: 'Check the channel credential/provider health for this agent before anything else — no amount of planning helps if nothing sends.',
      });
    } else if (agent.outcome_rate !== null && agent.outcome_rate < 50 && agent.messages_sent >= 20) {
      priorities.push({
        severity: 'medium',
        area: 'agent_health',
        headline: `${agent.label}'s outcome rate is ${agent.outcome_rate}% — below half`,
        detail: `${agent.outcome_acted} of ${agent.messages_sent} sent messages led to real follow-up action within the outcome window.`,
        recommended_action: 'Compare this agent\'s message content/timing against the best-performing agent and look for what to copy.',
      });
    }
  }

  const severityRank = { critical: 0, high: 1, medium: 2, low: 3 };
  priorities.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  return priorities;
}

// getOperationalHeadBrief(db, actor, query, deps) -> the daily ranked brief.
// `deps.resolveListBusinessScope` and `deps.getAgentEffectiveness` are
// injected (not required directly) so this module has no circular
// dependency on plansRouter.js / dashboard/index.js, which both already
// depend on lower-level shared helpers this file would otherwise have to
// duplicate.
function getOperationalHeadBrief(db, actor, query, deps) {
  const scope = requireScopeLocal(actor, query, deps.resolveListBusinessScope);

  const gaps = schemeGaps(db, scope);
  const blockers = structuralBlockers(db, scope);
  const effectiveness = deps.getAgentEffectiveness(db, actor, query);
  const tiers = tierBreakdown(db, scope);
  const rms = rmBreakdown(db, scope);

  const priorities = buildPriorities({ gaps, blockers, effectivenessAgents: effectiveness.agents });

  return {
    generated_at: new Date().toISOString(),
    scheme_gaps: gaps,
    structural_blockers: blockers,
    agent_effectiveness: effectiveness.agents,
    tier_breakdown: tiers,
    rm_breakdown: rms,
    priorities,
  };
}

module.exports = { getOperationalHeadBrief, schemeGaps, structuralBlockers, tierBreakdown, rmBreakdown, buildPriorities };
