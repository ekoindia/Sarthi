'use strict';

// /api/v1/product-projection?businessId=&basis=reference|last7|lastmonth[&product=apy]
// Where every product and the commission are heading this month, worked out the way the daily dashboard on the rack does it
// (/home/shumit/sbikisok/dashboard_agent/dashboard_qa.py — the source of truth the owner pointed to), from the same csp_data.db
// (mirrored read-only). Same definitions, so a person sees the same numbers here and there:
//   MTD            the 1st of the month to the newest day of daily data
//   same window    the SAME day range last month (1st to the same day number), so "so far" is compared with "so far"
//   projection     this month so far / day of month x days in the month (calendar days, as the daily dashboard does)
//   commission     (projected transactions) x (last PUBLISHED month's real commission / that month's real transactions);
//                  the rupees come from bc_products without penalties, the transaction counts always from daily_ftd
// Nothing is hidden: for every product the target, done so far, the same days last month, the pace this and last month, where the
// month would end, what it would take to reach the target and how many partners are selling are all returned.
// The pace basis is a choice: "reference" (this month's own pace, the daily dashboard's way), "last7" (what is happening now), "lastmonth".

const { DatabaseSync } = require('node:sqlite');
const { mappedSource } = require('../sourceSync/mapped');
const businessSettings = require('../businessSettings');

const BASE_PATH = '/api/v1/product-projection';
const SOURCE_DB = process.env.OPS_SOURCE_DB || '/app/data/ops_feed/csp_data.db';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// daily_ftd has these; rd and fd exist only as month totals
const DAILY = [
  { key: 'pmjjby', label: 'PMJJBY' },
  { key: 'pmsby', label: 'PMSBY' },
  { key: 'pmjdy', label: 'PMJDY' },
  { key: 'apy', label: 'APY' },
  { key: 'passbook', label: 'Passbook printing' },
  { key: 'matm', label: 'mATM' },
  { key: 'txn_count', label: 'Transactions', kind: 'count' },
  { key: 'txn_gtv', label: 'Transaction value (₹)', kind: 'money' },
];
const MONTH_ONLY = [{ key: 'rd', label: 'RD' }, { key: 'fd', label: 'FD' }];
const TARGET_COL = new Set(['pmjjby', 'pmsby', 'pmjdy', 'apy', 'passbook', 'matm', 'rd', 'fd']);
const BASES = ['reference', 'last7', 'lastmonth'];

const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const label = (y, m) => `${MON[m - 1]}-${String(y).slice(2)}`;
const round1 = (x) => Math.round(x * 10) / 10;
const addDays = (dateStr, n) => { const [y, m, d] = dateStr.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); };
const monthKey = (lbl) => { const [mon, yy] = String(lbl).split('-'); return (2000 + Number(yy)) * 100 + (MON.indexOf(mon) + 1); };

function openSource(path) {
  try { return new DatabaseSync(path, { readOnly: true }); } catch { return null; }
}

// The mirror is one network's database (SBI Kiosk's). A business may read it only if its own partners are in it.
function ownsMirror(appDb, businessId, src) {
  const mine = appDb.prepare('SELECT external_ref FROM micro_entrepreneur WHERE business_id = ?').all(businessId).map((r) => r.external_ref);
  if (mine.length === 0) return false;
  const known = new Set(src.prepare('SELECT code FROM csp_master').all().map((r) => r.code));
  return mine.filter((c) => known.has(c)).length / mine.length >= 0.5;
}

// The commission projection, exactly as dashboard_qa.project_commission + gap_to_target do it.
function commissionBlock(src, { latest, y, m, d, daysInMonth, goal }) {
  const months = src.prepare('SELECT DISTINCT month FROM bc_products').all().map((r) => r.month).filter((x) => /^[A-Za-z]{3}-\d{2}$/.test(x)).sort((a, b) => monthKey(a) - monthKey(b));
  if (months.length === 0) return { available: false, reason: 'No commission report has been published yet.' };
  const lastBc = months[months.length - 1];
  const lastCommission = Number(src.prepare("SELECT SUM(commission) AS c FROM bc_products WHERE month = ? AND product NOT LIKE 'PENALTY%'").get(lastBc).c) || 0;
  const [mon, yy] = lastBc.split('-');
  const by = 2000 + Number(yy);
  const bm = MON.indexOf(mon) + 1;
  const txns = (a, b) => Number(src.prepare('SELECT SUM(txn_count) AS t FROM daily_ftd WHERE date BETWEEN ? AND ?').get(a, b).t) || 0;
  const lastTxns = txns(iso(by, bm, 1), iso(by, bm, daysIn(by, bm)));
  const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
  const mtdTxns = txns(iso(y, m, 1), latest);
  const sameTxns = txns(iso(py, pm, 1), iso(py, pm, Math.min(d, daysIn(py, pm))));
  if (!lastTxns) return { available: false, reason: `No transactions recorded for ${lastBc} yet.`, last_bc_month: lastBc };
  const perTxn = lastCommission / lastTxns;
  const projTxns = (mtdTxns / d) * daysInMonth;
  const projected = projTxns * perTxn;
  const daysLeft = Math.max(daysInMonth - d, 0);
  const soFar = mtdTxns * perTxn;
  const remaining = goal - soFar;
  const needPerDay = daysLeft > 0 ? remaining / daysLeft : null;
  const currentPace = mtdTxns / d;
  const requiredPace = daysLeft > 0 && perTxn ? remaining / perTxn / daysLeft : null;
  let feasibility;
  if (daysLeft <= 0) feasibility = 'The month is over, so it is too late to change this month.';
  else if (remaining <= 0) feasibility = 'The target is already reached at the current pace.';
  else if (requiredPace <= currentPace * 1.1) feasibility = 'Achievable at roughly the current daily pace.';
  else if (requiredPace <= currentPace * 1.75) feasibility = 'A stretch: it needs a deliberate, sustained lift in daily transactions.';
  else feasibility = 'Not realistically achievable this month at any reasonable improvement in pace.';
  return {
    available: true,
    method: 'Projected transactions = (this month\'s transactions so far ÷ day of the month) × days in the month. Projected commission = projected transactions × (the last published month\'s real commission ÷ that month\'s real transactions).',
    last_bc_month: lastBc,
    last_month_commission_actual: Math.round(lastCommission),
    last_month_txns_actual: lastTxns,
    commission_per_txn_last_month: Math.round(perTxn * 100) / 100,
    this_month_txns_so_far: mtdTxns,
    day_of_month: d, days_in_month: daysInMonth, days_remaining: daysLeft,
    projected_full_month_txns: Math.round(projTxns),
    projected_commission_this_month: Math.round(projected),
    pct_change_vs_last_month_actual: lastCommission ? round1(((projected - lastCommission) / lastCommission) * 100) : null,
    same_day_window_last_month_txns: sameTxns,
    pace_pct_change_vs_same_window_last_month: sameTxns ? round1(((mtdTxns - sameTxns) / sameTxns) * 100) : null,
    goal,
    estimated_commission_earned_so_far: Math.round(soFar),
    actual_pace_per_day_so_far: d ? Math.round(soFar / d) : 0,
    commission_still_needed_to_hit_target: Math.round(remaining),
    commission_needed_per_remaining_day: needPerDay === null ? null : Math.round(needPerDay),
    current_daily_transaction_pace: round1(currentPace),
    required_daily_transaction_pace_to_hit_target: requiredPace === null ? null : round1(requiredPace),
    extra_transactions_needed_per_day: requiredPace === null ? null : round1(requiredPace - currentPace),
    feasibility,
    caveat: 'This is an estimate from the transaction run rate, not a bank-confirmed figure: the current month\'s own commission report is not published yet (it comes about a month late).',
  };
}

// The dashboard's own method multiplies ALL of last month's commission by the transaction pace, which also scales the part that does not move with transactions (balance, rural, focus incentive).
// TARA's forecast keeps that part fixed and weights weekdays, so it is the number shown everywhere else; the simple figure stays beside it.
function withTaraEstimate(appDb, businessId, c, month) {
  if (!c || !c.available) return c;
  let row = null;
  try { row = appDb.prepare("SELECT estimate_inr FROM forecast_month WHERE business_id = ? AND month = ? AND level = 'business'").get(businessId, month); } catch { row = null; }
  if (!row || !row.estimate_inr) return c;
  const est = Math.round(row.estimate_inr);
  return { ...c, simple_projection_inr: c.projected_commission_this_month, tara_estimate_inr: est, projected_commission_this_month: est, pct_change_vs_last_month_actual: c.last_month_commission_actual ? round1(((est - c.last_month_commission_actual) / c.last_month_commission_actual) * 100) : null };
}

function build(appDb, { businessId, basis = 'reference', product = null, sourcePath = null }) {
  // TARA's own copy (from the daily sync) when there is one; the mirrored file otherwise, or when a path is given
  const src = sourcePath ? openSource(sourcePath) : (mappedSource(appDb, businessId).sourceDb || openSource(SOURCE_DB));
  if (!src) return { available: false, reason: 'The daily numbers are not available right now.' };
  try {
    if (!ownsMirror(appDb, businessId, src)) return { available: false, reason: 'There are no daily product numbers for this business.' };
    const latest = src.prepare("SELECT MAX(date) AS d FROM daily_ftd WHERE date >= '2020-01-01'").get().d;
    if (!latest) return { available: false, reason: 'There are no daily numbers yet.' };
    const [y, m, d] = latest.split('-').map(Number);
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    const daysInMonth = daysIn(y, m);
    const prevDays = daysIn(py, pm);
    const monthStart = iso(y, m, 1);
    const prevStart = iso(py, pm, 1);
    const sameDay = iso(py, pm, Math.min(d, prevDays));
    const daysLeft = Math.max(daysInMonth - d, 0);

    const cols = DAILY.map((p) => p.key).join(', ');
    const rows = src.prepare(`SELECT code, date, ${cols} FROM daily_ftd WHERE date >= ? AND date <= ?`).all(prevStart, latest);
    const cur = new Map(); const prev = new Map(); const byCodeCur = new Map(); const byCodeSame = new Map(); const last7 = new Map();
    const last7From = addDays(latest, -6);
    for (const p of DAILY) { cur.set(p.key, new Map()); prev.set(p.key, new Map()); byCodeCur.set(p.key, new Map()); byCodeSame.set(p.key, new Map()); last7.set(p.key, 0); }
    const dayHas = new Map();
    let gapCur = 0; let gapPrev = 0;
    for (const r of rows) {
      const inCur = r.date >= monthStart;
      const day = Number(r.date.slice(8));
      const t = dayHas.get(r.date) || { txn: 0, products: 0 };
      t.txn += r.txn_count || 0;
      t.products += (r.pmjjby || 0) + (r.pmsby || 0) + (r.pmjdy || 0) + (r.apy || 0);
      dayHas.set(r.date, t);
      for (const p of DAILY) {
        const v = Number(r[p.key]) || 0;
        const series = (inCur ? cur : prev).get(p.key);
        series.set(day, (series.get(day) || 0) + v);
        if (inCur) {
          const bc = byCodeCur.get(p.key); bc.set(r.code, (bc.get(r.code) || 0) + v);
          if (r.date >= last7From) last7.set(p.key, last7.get(p.key) + v);
        } else if (r.date <= sameDay) {
          const bp = byCodeSame.get(p.key); bp.set(r.code, (bp.get(r.code) || 0) + v);
        }
      }
    }
    // a day with transactions but no scheme at all is a hole in the daily data, not a quiet day
    for (const [date, t] of dayHas) if (t.txn > 0 && t.products === 0 ) (date >= monthStart ? (gapCur += 1) : (gapPrev += 1));

    const month = label(y, m);
    const prevLabel = label(py, pm);
    const targetRows = src.prepare('SELECT * FROM monthly_targets WHERE month = ?').all(month);
    const achRows = src.prepare('SELECT * FROM monthly_achievements WHERE month = ?').all(month);
    const achPrev = src.prepare('SELECT * FROM monthly_achievements WHERE month = ?').all(prevLabel);
    const sum = (list, k) => list.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    const sumMap = (mp) => [...mp.values()].reduce((s, v) => s + v, 0);
    const cumulative = (series, upTo) => { let s = 0; const out = []; for (let i = 1; i <= upTo; i += 1) { s += series.get(i) || 0; out.push(s); } return out; };
    const names = new Map(src.prepare('SELECT code, name, rm_name FROM csp_master').all().map((r) => [r.code, r]));

    const items = [];
    for (const p of DAILY) {
      const mtd = sumMap(cur.get(p.key));
      const lmtd = sumMap(byCodeSame.get(p.key));
      const prevTotal = sumMap(prev.get(p.key));
      const target = TARGET_COL.has(p.key) ? sum(targetRows, p.key) : null;
      const paceMonth = mtd / d;
      const paceLast7 = last7.get(p.key) / 7;
      const paceLast = prevTotal / prevDays;
      const projected = basis === 'last7' ? mtd + paceLast7 * daysLeft : basis === 'lastmonth' ? mtd + paceLast * daysLeft : (mtd / d) * daysInMonth;
      const pct = target ? (projected / target) * 100 : null;
      const needed = target && daysLeft > 0 ? Math.max(0, (target - mtd) / daysLeft) : null;
      items.push({
        key: p.key, label: p.label, kind: p.kind || 'count', has_daily: true,
        target: target || null, mtd: Math.round(mtd), same_days_last_month: Math.round(lmtd), prev_month_total: Math.round(prevTotal),
        vs_same_days_pct: lmtd > 0 ? round1(((mtd - lmtd) / lmtd) * 100) : null,
        pace: { month: round1(paceMonth), last7: round1(paceLast7), last_month: round1(paceLast) },
        pace_change_pct: paceLast > 0 ? round1(((paceMonth - paceLast) / paceLast) * 100) : null,
        projected: Math.round(projected), pct_of_target: pct === null ? null : round1(pct),
        needed_per_day: needed === null ? null : round1(needed),
        active_partners: [...byCodeCur.get(p.key).values()].filter((v) => v > 0).length,
        active_partners_same_days_last_month: [...byCodeSame.get(p.key).values()].filter((v) => v > 0).length,
        status: pct === null ? 'no_target' : pct >= 100 ? 'on_track' : pct >= 90 ? 'close' : 'behind',
        trend: lmtd > 0 ? (mtd >= lmtd * 1.03 ? 'up' : mtd <= lmtd * 0.97 ? 'down' : 'flat') : 'flat',
      });
    }
    for (const p of MONTH_ONLY) {
      items.push({ key: p.key, label: p.label, kind: 'count', has_daily: false, target: sum(targetRows, p.key) || null, mtd: sum(achRows, p.key), same_days_last_month: null, prev_month_total: sum(achPrev, p.key), vs_same_days_pct: null, pace: null, pace_change_pct: null, projected: null, pct_of_target: null, needed_per_day: null, active_partners: achRows.filter((r) => Number(r[p.key]) > 0).length, active_partners_same_days_last_month: null, status: 'no_daily', trend: 'flat' });
    }

    const goal = businessSettings.monthlyGoal(appDb, businessId);
    const base = {
      available: true, month, prev_month: prevLabel, as_of: latest, basis,
      days: { elapsed: d, left: daysLeft, in_month: daysInMonth, last_month: prevDays },
      data_gaps: { this_month: gapCur, last_month: gapPrev },
      bases: [{ key: 'reference', label: 'This month so far (as the daily dashboard)' }, { key: 'last7', label: 'Last 7 days' }, { key: 'lastmonth', label: 'Same as last month' }],
      commission: withTaraEstimate(appDb, businessId, commissionBlock(src, { latest, y, m, d, daysInMonth, goal }), month),
      items,
    };
    if (!product) return base;

    const p = DAILY.find((x) => x.key === product);
    if (!p) return { ...base, detail: null };
    const people = [...new Set([...byCodeCur.get(p.key).keys(), ...byCodeSame.get(p.key).keys()])].map((code) => ({ code, name: (names.get(code) || {}).name || code, rm: (names.get(code) || {}).rm_name || null, now: byCodeCur.get(p.key).get(code) || 0, before: byCodeSame.get(p.key).get(code) || 0 }));
    const prevSeries = cumulative(prev.get(p.key), prevDays);
    return {
      ...base,
      detail: {
        key: p.key, label: p.label,
        days: Array.from({ length: Math.max(d, 1) }, (_, i) => i + 1),
        this_month: cumulative(cur.get(p.key), d),
        last_month: prevSeries.slice(0, d),
        last_month_full: prevSeries,
        top_now: people.filter((x) => x.now > 0).sort((a, b) => b.now - a.now).slice(0, 10),
        slowed: people.filter((x) => x.before > 0 && x.now < x.before).map((x) => ({ ...x, drop: x.before - x.now })).sort((a, b) => b.drop - a.drop || b.before - a.before).slice(0, 12),
        went_quiet: people.filter((x) => x.before > 0 && x.now === 0).sort((a, b) => b.before - a.before).slice(0, 12),
        went_quiet_count: people.filter((x) => x.before > 0 && x.now === 0).length,
      },
    };
  } finally {
    try { src.close(); } catch { /* already closed */ }
  }
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'This is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
  const basis = BASES.includes(query.basis) ? query.basis : 'reference';
  return { status: 200, body: build(ctx.db, { businessId, basis, product: query.product || null, sourcePath: ctx.sourcePath || null }) };
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, build, route, createHandler, DAILY, MONTH_ONLY };
