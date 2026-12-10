'use strict';

// Data access for the RM (Relationship Manager) portal — a read-mostly view over
// existing tables (micro_entrepreneur.rm_name, nudge, goal, product_activity), plus
// one write path (provisioning `user` rows with role='rm'). No new business tables:
// "who to call and why" reuses the nudge pipeline's own already-composed `what`/`why`
// text (built daily by the same planner every other channel reads from), and "revenue"
// reads the REAL commission earned per CSP/RM from growth_score (jobs/growthScoring,
// built from the rack server's bc_products). It replaces an earlier placeholder of
// Rs 2,000 per "eligible" CSP, which was a guess, not revenue.

// distinctRmNames(db, businessId) -> string[] — every non-null, non-empty rm_name
// currently on an active, non-deleted micro_entrepreneur in this business. This is
// the sheet's own free-text RM column (db/migrations/0044_rm_dc_assignment.sql), so it
// reflects whatever names the Calling Sheet actually uses today.
function distinctRmNames(db, businessId) {
  const rows = db
    .prepare(
      `SELECT DISTINCT rm_name FROM micro_entrepreneur
        WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'
          AND rm_name IS NOT NULL AND trim(rm_name) != ''`
    )
    .all(businessId);
  return rows.map((r) => r.rm_name);
}

// activeCspCountFor(db, businessId, rmName) -> integer. rmName === null counts every
// active CSP in the business (used for the business-wide denominator).
function activeCspCountFor(db, businessId, rmName) {
  const row = rmName
    ? db
        .prepare(
          `SELECT COUNT(*) AS n FROM micro_entrepreneur
            WHERE business_id = ? AND deleted_at IS NULL AND status = 'active' AND rm_name = ?`
        )
        .get(businessId, rmName)
    : db
        .prepare(
          `SELECT COUNT(*) AS n FROM micro_entrepreneur
            WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'`
        )
        .get(businessId);
  return row.n;
}

// callListForRm(db, { businessId, rmName, dateStr }) -> row[] — every real, planned-or-
// sent-today Nudge for a CSP assigned to this RM, with the same `what`/`why` text every
// other channel (WhatsApp/email) of that Nudge already carries. Read-only: unlike
// whatsappExport.js's listExportableWhatsAppNudges, this NEVER claims/mutates a Nudge's
// status — the same Nudge can still be exported/sent for WhatsApp independently; this is
// just a second, human-facing read of the same planned work.
function callListForRm(db, { businessId, rmName, dateStr }) {
  return db
    .prepare(
      `SELECT
         me.id AS me_id, me.external_ref, me.full_name, me.phone_e164, me.tier,
         n.id AS nudge_id, n.what, n.why, n.priority, n.channel, n.status,
         pa.name AS product_name, g.target_value, g.progress_value
       FROM micro_entrepreneur me
       JOIN nudge n ON n.micro_entrepreneur_id = me.id
       JOIN agent_plan p ON p.id = n.agent_plan_id
       LEFT JOIN goal g ON g.id = n.goal_id
       LEFT JOIN product_activity pa ON pa.id = g.product_activity_id
       WHERE me.business_id = ?
         AND me.rm_name = ?
         AND me.deleted_at IS NULL
         AND n.scheduled_for = ?
         AND n.status IN ('planned', 'included_in_export', 'sent')
         AND p.superseded_by IS NULL
         AND p.acknowledged_at IS NOT NULL
       ORDER BY
         CASE n.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
         me.full_name ASC`
    )
    .all(businessId, rmName, dateStr);
}

// commissionEligibilityForRm(db, { businessId, rmName }) -> row[] — same real
// login-days/total-transactions check as jobs/ruralCommission/runner.js's
// listCspsWithCommissionGoals + its eligibility formula, scoped to one RM's book
// instead of the whole business. Duplicated rather than imported: that module's
// query is intentionally business-wide (it drives the actual commission email job),
// and this one needs the extra rm_name join — kept as its own small query rather
// than bolting an optional filter onto a job-critical path.
function commissionEligibilityForRm(db, { businessId, rmName }) {
  const rows = db
    .prepare(
      `SELECT
         me.id AS me_id, me.full_name,
         login_goal.progress_value AS login_days, login_goal.target_value AS login_target,
         txn_goal.progress_value AS txn_count, txn_goal.target_value AS txn_target
       FROM micro_entrepreneur me
       JOIN goal login_goal
         ON login_goal.micro_entrepreneur_id = me.id
        AND login_goal.product_activity_id IN (
              SELECT id FROM product_activity WHERE business_id = ? AND external_ref = 'login-days')
       JOIN goal txn_goal
         ON txn_goal.micro_entrepreneur_id = me.id
        AND txn_goal.product_activity_id IN (
              SELECT id FROM product_activity WHERE business_id = ? AND external_ref = 'total-transactions')
       WHERE me.business_id = ? AND me.rm_name = ? AND me.deleted_at IS NULL AND me.status = 'active'`
    )
    .all(businessId, businessId, businessId, rmName);
  return rows.map((r) => ({
    ...r,
    eligible: r.login_days >= r.login_target && r.txn_count >= r.txn_target,
  }));
}

const MONTH_ORDER = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monthKey(label) {
  const m = /^([A-Za-z]{3})-(\d{2})$/.exec(label || '');
  return m ? Number(m[2]) * 12 + MONTH_ORDER.indexOf(m[1]) : -1;
}

// growthForRm(db, { businessId, rmName, metric }) -> null | { month, provisional, rm, business, csps[] }.
// Reads the newest scored month for the metric (commission posts in arrears, so
// that is NOT the current month; activity is live and includes the open month).
// null means "never scored" — callers must say so rather than invent a number.
function growthForRm(db, { businessId, rmName, metric }) {
  const months = db.prepare('SELECT DISTINCT month, provisional FROM growth_score WHERE business_id = ? AND metric = ?').all(businessId, metric);
  if (months.length === 0) return null;
  months.sort((a, b) => monthKey(b.month) - monthKey(a.month));
  const { month, provisional } = months[0];
  const rm = db.prepare("SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND month = ? AND level = 'rm' AND node_key = ?").get(businessId, metric, month, rmName.trim()) || null;
  const business = db.prepare("SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND month = ? AND level = 'business'").get(businessId, metric, month) || null;
  const csps = db
    .prepare(
      `SELECT node_key AS external_ref, node_name AS name, revenue, comparator, baseline, growth_pct, status, rank_in_parent, sibling_count
         FROM growth_score WHERE business_id = ? AND metric = ? AND month = ? AND level = 'csp' AND rm_name = ?
        ORDER BY CASE status WHEN 'degrow' THEN 0 WHEN 'stable' THEN 1 ELSE 2 END, COALESCE(growth_pct, 0) ASC`
    )
    .all(businessId, metric, month, rmName.trim());
  const rmCount = db.prepare("SELECT COUNT(*) AS n FROM growth_score WHERE business_id = ? AND metric = ? AND month = ? AND level = 'rm'").get(businessId, metric, month).n;
  return { month, provisional: Boolean(provisional), rm, rm_count: rmCount, business, csps };
}

// External refs of this RM's CSPs that are on an open two-month-decline tripwire.
function tripwireCsps(db, { businessId, rmName, metric }) {
  return db
    .prepare("SELECT node_key FROM growth_escalation WHERE business_id = ? AND metric = ? AND level = 'csp' AND rm_name = ? AND resolved_at IS NULL")
    .all(businessId, metric, rmName.trim())
    .map((r) => r.node_key);
}

module.exports = {
  growthForRm,
  tripwireCsps,
  distinctRmNames,
  activeCspCountFor,
  callListForRm,
  commissionEligibilityForRm,
};
