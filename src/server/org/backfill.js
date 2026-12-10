'use strict';

// Messages made before the gateway existed have no record against their CSP agent. This writes it from what they already carry
// (the plan behind them, the facts they were built on), so a CSP agent shows its past messages with logic and why, not only new ones.
// Safe to run any number of times: a nudge that already has a record is skipped. Reads and writes only this business.
// Each run is capped (1000 messages, 1.5 s) so it never holds up the server; it works through the rest over the next runs.

const { recordNudge } = require('./focusGateway');

const OUTPUT_STATUS = { sent: 'sent', included_in_export: 'sent', planned: 'planned', withheld: 'dropped', send_failed: 'failed', skipped: 'dropped' };
const DAY_MS = 24 * 3600 * 1000;

function backfillNudges(db, businessId, { nowMs = Date.now(), days = 45, limit = 1000, budgetMs = 1500 } = {}) {
  const rows = db.prepare(`SELECT n.id, n.status, COALESCE(n.sent_at, n.created_at) AS at FROM nudge n
                            WHERE n.business_id = ? AND n.created_at >= ?
                              AND NOT EXISTS (SELECT 1 FROM csp_focus_output o WHERE o.nudge_id = n.id)
                            ORDER BY n.created_at DESC LIMIT ?`).all(businessId, nowMs - days * DAY_MS, limit);
  let written = 0;
  const stopAt = Date.now() + budgetMs; // a run is synchronous, so it must stay short; what is left is picked up on the next run
  for (const r of rows) {
    if (Date.now() > stopAt) break;
    if (recordNudge(db, r.id, { status: OUTPUT_STATUS[r.status] || 'planned', now: r.at })) written += 1;
  }
  return { checked: rows.length, written };
}

module.exports = { backfillNudges };
