'use strict';

// Daily figures for the Dashboard's charts, straight from the daily SBI numbers: one row per day for the last two months and this one, so every tile on the
// Dashboard can open into a chart of this month against last month. Read-only; the numbers are the same ones the verdicts and the plans use.

const DAYS = 75;
const IST_MS = 5.5 * 3600e3;
const addDays = (d, n) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

function daily(db, businessId, { nowMs = Date.now(), circle = null } = {}) {
  const real = circle && db.prepare('SELECT 1 FROM csp_branch WHERE lho = ? LIMIT 1').get(circle) ? circle : null;
  if (circle && !real) return { available: false, reason: `There is no circle called "${circle}".` };
  const lit = real ? real.replace(/'/g, "''") : null; // a real circle name, checked above, placed in the SQL as text
  const CF = real ? ` AND code IN (SELECT external_ref FROM csp_branch WHERE lho = '${lit}')` : '';
  const last = db.prepare(`SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?${CF}`).get(businessId).d;
  if (!last) return { available: false, reason: 'No daily numbers have arrived yet.' };
  const from = addDays(last, -(DAYS - 1));
  const rows = db.prepare(`SELECT date, SUM(txn_count) AS txns, SUM(txn_gtv) AS gtv, SUM(pmjdy) AS pmjdy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby, SUM(apy) AS apy, SUM(passbook) AS passbook, SUM(matm) AS matm,
                                  COUNT(DISTINCT CASE WHEN txn_count > 0 THEN code END) AS active_csps
                             FROM src_daily WHERE business_id = ?${CF} AND date BETWEEN ? AND ? GROUP BY date ORDER BY date`).all(businessId, from, last);
  const today = new Date(nowMs + IST_MS).toISOString().slice(0, 10);

  // what went out and the RM calls over the last 14 days, for the same CSPs
  const d14 = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
  const nj = real ? `JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id JOIN csp_branch b ON b.external_ref = m.external_ref AND b.lho = '${lit}'` : '';
  const sendRows = db.prepare(`SELECT n.scheduled_for AS date, n.channel AS channel, n.status AS status, COUNT(*) AS n FROM nudge n ${nj} WHERE n.business_id = ? AND n.scheduled_for BETWEEN ? AND ? AND n.status IN ('included_in_export', 'send_failed') GROUP BY n.scheduled_for, n.channel, n.status`).all(businessId, d14[0], today);
  const rmCircle = real ? ` AND external_ref IN (SELECT external_ref FROM csp_branch WHERE lho = '${lit}')` : '';
  const rmRows = db.prepare(`SELECT plan_date AS date, COUNT(*) AS planned, SUM(CASE WHEN status <> 'open' THEN 1 ELSE 0 END) AS worked FROM rm_daily_plan WHERE business_id = ?${rmCircle} AND plan_date BETWEEN ? AND ? GROUP BY plan_date`).all(businessId, d14[0], today);
  const cnt = (d, ch, st) => (sendRows.find((r) => r.date === d && r.channel === ch && r.status === st) || { n: 0 }).n;
  return {
    available: true, as_of: last, today, from, circle: real,
    days: rows.map((r) => ({ date: r.date, txns: r.txns || 0, gtv: Math.round(r.gtv || 0), pmjdy: r.pmjdy || 0, pmjjby: r.pmjjby || 0, pmsby: r.pmsby || 0, apy: r.apy || 0, passbook: r.passbook || 0, matm: r.matm || 0, active_csps: r.active_csps || 0 })),
    sends: d14.map((d) => ({ date: d, whatsapp_sent: cnt(d, 'whatsapp', 'included_in_export'), whatsapp_failed: cnt(d, 'whatsapp', 'send_failed'), email_sent: cnt(d, 'email', 'included_in_export'), email_failed: cnt(d, 'email', 'send_failed') })),
    rm: d14.map((d) => { const r = rmRows.find((x) => x.date === d); return { date: d, planned: r ? r.planned : 0, worked: r ? r.worked || 0 : 0 }; }),
  };
}

module.exports = { daily };
