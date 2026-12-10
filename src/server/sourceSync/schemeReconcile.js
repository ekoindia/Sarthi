'use strict';

// The dashboard database (SBI's own daily report, copied into src_month_actual and src_month_target) is the truth for the four schemes. This brings TARA's
// scheme goals for the current month in line with it, through the same repository calls the sheet syncs use, so pace and every rollup follow:
//   target    SBI's target wins whenever it differs (and clears the agent's stretch target, as a new target from the sheet always has);
//   progress  set to SBI's count whenever it differs, up or down: what a CSP has achieved is what the dashboard database says, not what a sheet cell says
//             (the Calling Sheet is being restructured and its cells differ from the database in places).
// Real case, 26 Oct 2026: a CSP with 8 PMJJBY, 5 PMSBY, 4 APY and 2 PMJDY enrolments in SBI's report had every goal at 0, because his sheet row had no
// target and was skipped, so he was messaged as having done nothing. Runs after every SBI copy and every hourly sheet snapshot (after the 10:10
// sheet syncs, before the 10:40 planner), so a message is built from the corrected goal.

const goalsRepo = require('../entities/goals/repository');
const achievementsRepo = require('../entities/achievements/repository');
const rollup = require('../entities/achievements/rollup');

const IST_OFFSET_MS = 5.5 * 3600e3;
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SCHEMES = ['pmjjby', 'pmsby', 'apy', 'pmjdy'];

function reconcileSchemeGoals(db, businessId, { nowMs = Date.now(), actor = 'system:sbi-report' } = {}) {
  const today = new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
  const month = `${MONTH_ABBR[Number(today.slice(5, 7)) - 1]}-${today.slice(2, 4)}`;
  const out = { checked: 0, targets: 0, progress: 0, skipped: 0 };
  let rows;
  try {
    rows = db.prepare(`SELECT g.id, g.target_value, g.progress_value, m.external_ref AS code, pa.external_ref AS ref,
                              CASE pa.external_ref WHEN 'pmjjby' THEN a.pmjjby WHEN 'pmsby' THEN a.pmsby WHEN 'apy' THEN a.apy ELSE a.pmjdy END AS actual,
                              CASE pa.external_ref WHEN 'pmjjby' THEN t.pmjjby WHEN 'pmsby' THEN t.pmsby WHEN 'apy' THEN t.apy ELSE t.pmjdy END AS target
                         FROM goal g
                         JOIN product_activity pa ON pa.id = g.product_activity_id
                         JOIN micro_entrepreneur m ON m.id = g.micro_entrepreneur_id
                         LEFT JOIN src_month_actual a ON a.business_id = g.business_id AND a.code = m.external_ref AND a.month = ?
                         LEFT JOIN src_month_target t ON t.business_id = g.business_id AND t.code = m.external_ref AND t.month = ?
                        WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND m.deleted_at IS NULL
                          AND pa.external_ref IN (${SCHEMES.map(() => '?').join(',')}) AND g.current_period_start >= ?`)
      .all(month, month, businessId, ...SCHEMES, `${today.slice(0, 8)}01`);
  } catch {
    return out; // the daily report has not been copied yet
  }
  for (const r of rows) {
    out.checked += 1;
    const targetOff = r.target !== null && r.target !== undefined && Number(r.target) > 0 && Number(r.target_value) !== Number(r.target);
    const lags = r.actual !== null && r.actual !== undefined && Number(r.actual) !== Number(r.progress_value || 0);
    if (!targetOff && !lags) continue;
    try {
      let goal = goalsRepo.findById(db, r.id);
      if (targetOff) {
        goal = goalsRepo.update(db, goal.id, { target_value: Number(r.target), agent_target_value: null, agent_target_effective_period: null }, actor);
        out.targets += 1;
      }
      if (lags && !rollup.isPeriodClosed(goal, today, today)) {
        achievementsRepo.upsert(
          db,
          goal,
          { value: Number(r.actual), value_kind: 'absolute', unit: goal.unit, period_key: rollup.periodKeyFor(goal, today), occurred_on: today, source: 'system_feed', note: 'SBI daily report', external_ref: null },
          actor,
          nowMs
        );
        out.progress += 1;
      }
    } catch {
      out.skipped += 1;
    }
  }
  return out;
}

module.exports = { reconcileSchemeGoals };
