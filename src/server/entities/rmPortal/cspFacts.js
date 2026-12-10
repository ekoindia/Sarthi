'use strict';

// Per-CSP facts read from the rack server's csp_data.db (read-only), following the same
// definitions the daily dashboard (dashboard_agent/dashboard_qa.py) uses, so an RM sees the
// same numbers there and here:
//
//   MTD   the 1st of the month to the newest day of data
//   LMTD  the SAME day range last month (1st to the same day number), so "so far" is compared
//         with "so far", not with a whole month
//   "achievable?"  whether closing a gap needs more per remaining day than the CSP has actually
//         been doing — so advice never degenerates into "do 60 PMSBY tomorrow"
//
// Commission comes from the posted BC report about a month late; a month missing there means
// "not published yet", NEVER zero. Transaction counts always come from daily_ftd.

const SCHEMES = ['pmjdy', 'pmjjby', 'pmsby', 'apy'];
const PRODUCTS = [...SCHEMES, 'passbook', 'matm'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const label = (y, m) => `${MON[m - 1]}-${String(y).slice(2)}`;

// -> null when there is no daily data at all
function windows(src) {
  const latest = src.prepare("SELECT MAX(date) AS d FROM daily_ftd WHERE date >= '2020-01-01'").get().d;
  if (!latest) return null;
  const [y, m, d] = latest.split('-').map(Number);
  const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
  const total = daysIn(y, m);
  return {
    latest,
    cur_month: label(y, m),
    prev_month: label(py, pm),
    mtd: [iso(y, m, 1), latest],
    lmtd: [iso(py, pm, 1), iso(py, pm, Math.min(d, daysIn(py, pm)))],
    day_of_month: d,
    days_in_month: total,
    days_remaining: Math.max(total - d, 0),
    prev_days_in_month: daysIn(py, pm),
  };
}

function sumWindow(src, start, end, code) {
  return (
    src
      .prepare(
        `SELECT COALESCE(SUM(pmjdy), 0) pmjdy, COALESCE(SUM(pmjjby), 0) pmjjby, COALESCE(SUM(pmsby), 0) pmsby, COALESCE(SUM(apy), 0) apy,
                COALESCE(SUM(passbook), 0) passbook, COALESCE(SUM(matm), 0) matm, COALESCE(SUM(txn_count), 0) txn_count
           FROM daily_ftd WHERE code = ? AND date BETWEEN ? AND ?`
      )
      .get(code, start, end) || {}
  );
}

function productRow(cur, prev, target, daysLeft, daysElapsed) {
  const gap = Math.max((target || 0) - cur, 0);
  const need = gap && daysLeft ? Number((gap / daysLeft).toFixed(1)) : gap ? null : 0;
  const rate = daysElapsed && cur ? Number((cur / daysElapsed).toFixed(1)) : null;
  let feasibility;
  if (!target) feasibility = 'no target set';
  else if (!gap) feasibility = 'target already met';
  else if (!daysLeft) feasibility = 'month is over — carry the gap into next month';
  else if (rate && need && need > rate * 3) feasibility = `not realistic at this pace — it needs ${need} a day against ${rate} so far`;
  else if (rate && need && need > rate * 1.3) feasibility = `a stretch — it needs ${need} a day against ${rate} so far`;
  else if (!rate) feasibility = `needs ${need} a day and none done yet`;
  else feasibility = 'reachable at about the current pace';
  return { mtd: cur, lmtd: prev, target: target || 0, gap, needed_per_day: need, done_per_day: rate, feasibility };
}

function schemeFacts(src, code) {
  const w = windows(src);
  if (!w) return null;
  const mtd = sumWindow(src, ...w.mtd, code);
  const lmtd = sumWindow(src, ...w.lmtd, code);
  const t = src.prepare('SELECT * FROM monthly_targets WHERE code = ? AND month = ?').get(code, w.cur_month) || {};
  const products = {};
  for (const p of PRODUCTS) products[p] = productRow(mtd[p] || 0, lmtd[p] || 0, t[p] || 0, w.days_remaining, w.day_of_month);
  return { windows: w, products, txn_mtd: mtd.txn_count || 0, txn_lmtd: lmtd.txn_count || 0 };
}

// Days with no transaction at all, this month so far and over the same days last month.
function activityPattern(src, code, w) {
  const zero = (a, b) =>
    src.prepare('SELECT date FROM daily_ftd WHERE code = ? AND date BETWEEN ? AND ? AND COALESCE(txn_count, 0) = 0 ORDER BY date').all(code, a, b).map((r) => r.date);
  const counted = (a, b) => src.prepare('SELECT COUNT(*) AS n FROM daily_ftd WHERE code = ? AND date BETWEEN ? AND ?').get(code, a, b).n;
  return {
    zero_days_this_month: zero(...w.mtd),
    zero_days_last_month_same_window: zero(...w.lmtd).length,
    days_with_data_this_month: counted(...w.mtd),
  };
}

// Business lines (transaction types) that stopped, fell sharply or started since last month —
// the usual explanation behind "earning less".
function businessLines(src, code, w) {
  const types = (month) =>
    Object.fromEntries(src.prepare('SELECT txn_type, txn_count FROM transaction_details WHERE code = ? AND month = ?').all(code, month).map((r) => [r.txn_type, r.txn_count || 0]));
  const cur = types(w.cur_month);
  const prev = types(w.prev_month);
  const stopped = [];
  const fell = [];
  const started = [];
  // last month scaled to the same number of days, so a part-month is not judged against a whole one
  const scale = w.day_of_month / w.prev_days_in_month;
  for (const t of new Set([...Object.keys(cur), ...Object.keys(prev)])) {
    const c = cur[t] || 0;
    const p = prev[t] || 0;
    const expected = p * scale;
    if (expected >= 2 && c === 0) stopped.push({ type: t, last_month: p });
    else if (expected >= 2 && c < expected * 0.6) fell.push({ type: t, this_month: c, last_month: p });
    else if (p === 0 && c > 0) started.push({ type: t, this_month: c });
  }
  stopped.sort((a, b) => b.last_month - a.last_month);
  fell.sort((a, b) => (a.this_month - a.last_month) - (b.this_month - b.last_month));
  return { stopped: stopped.slice(0, 4), fell: fell.slice(0, 4), started: started.slice(0, 3), compared: `${w.cur_month} so far vs ${w.prev_month} scaled to the same days` };
}

module.exports = { windows, sumWindow, productRow, schemeFacts, activityPattern, businessLines, SCHEMES, PRODUCTS };
