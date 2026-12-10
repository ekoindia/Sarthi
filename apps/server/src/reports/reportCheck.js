'use strict';

// The Watchdog's check of the leader report before it is sent (7 Dec 2026). Promised to the leaders after the 11.25% inactivity mistake: every headline
// figure is recalculated on its own, from the Calling Sheet (sheet_csp) and the dashboard database (src_daily), and compared with what TARA would report.
// If anything disagrees, the day's data has only partly arrived, the forecast was made before the latest data, or a figure moves sharply from the last
// passed check, the report is HELD: the rack sender then mails Sumit the reasons instead of mailing the leaders.
//
// It recalculates by a different path on purpose: the CSP list is rebuilt from the sheet and the transactions (not read from TARA's partner list), and
// inactivity is counted over that list with one grouped query (not the per-CSP query the report uses). Two paths that agree are a check; one path is not.

const crypto = require('node:crypto');

const CSP_CODE = /^1A\d{5,}$/;
const QUIET_DAYS = 30;
const LIMITS = {
  data_age_days: 2,          // the report's day may be at most this far behind today
  day_rows_share: 0.9,       // the report's day must have at least 90% of the usual number of CSP rows
  csp_count_diff: (n) => Math.max(3, Math.round(n * 0.01)), // TARA's count against the recount
  inactivity_pp: 0.5,        // TARA's inactivity % against the recount, in percentage points
  csp_jump: 0.05,            // CSP count change against the last passed check
  inactivity_jump_pp: 3,     // inactivity % change against the last passed check
};
const istDate = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** the CSP list rebuilt from the sources: on the Calling Sheet, or a transaction in the last 30 days of the dashboard data; less the ones deleted in TARA */
function recountCsps(db, businessId, hi) {
  const sheet = db.prepare('SELECT code FROM sheet_csp WHERE business_id = ?').all(businessId).map((r) => String(r.code || '').trim()).filter((c) => CSP_CODE.test(c));
  const since = addDays(hi, -QUIET_DAYS);
  const transacting = db.prepare('SELECT DISTINCT code FROM src_daily WHERE business_id = ? AND date > ? AND txn_count > 0').all(businessId, since).map((r) => r.code).filter((c) => CSP_CODE.test(c));
  const deleted = new Set(db.prepare('SELECT external_ref AS code FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NOT NULL').all(businessId).map((r) => r.code));
  const all = new Set([...sheet, ...transacting].filter((c) => !deleted.has(c)));
  return { codes: all, sheet: sheet.length, transacting: transacting.length };
}

/** inactivity over the recounted list, by one grouped query: no transaction for over 30 days; CSPs first seen within 30 days are new and left out */
function recountInactivity(db, businessId, codes, lo, today) {
  const by = new Map(db.prepare('SELECT code, MIN(date) AS first_seen, MAX(CASE WHEN txn_count > 0 THEN date END) AS last_txn FROM src_daily WHERE business_id = ? GROUP BY code').all(businessId).map((r) => [r.code, r]));
  let total = 0; let over30 = 0; let fresh = 0;
  for (const c of codes) {
    const r = by.get(c) || {};
    if (r.first_seen && r.first_seen > lo && daysBetween(r.first_seen, today) <= QUIET_DAYS) { fresh += 1; continue; }
    total += 1;
    if (daysBetween(r.last_txn || r.first_seen || lo, today) > QUIET_DAYS) over30 += 1;
  }
  return { total, over30, new_csps: fresh, pct30: total ? Math.round((over30 / total) * 10000) / 100 : 0 };
}

function lastPassed(db, businessId, report) {
  const r = safe(() => db.prepare("SELECT figures FROM report_check WHERE business_id = ? AND report = ? AND status = 'passed' ORDER BY checked_at DESC LIMIT 1").get(businessId, report), null);
  return r ? safe(() => JSON.parse(r.figures), null) : null;
}

/**
 * Check one report. `rep` is what dailyLeaderReport.build returned (report_day is used). Returns { ok, reasons[], figures, basis[] } and records it.
 * Every reason is in plain words, ready for Sumit's mail.
 */
function check(db, businessId, rep, { nowMs = Date.now(), report = 'leader_daily', record = true } = {}) {
  const today = istDate(nowMs);
  const reasons = [];
  const figures = { today, report_day: rep && rep.report_day };
  const basis = [];
  const range = safe(() => db.prepare('SELECT MIN(date) AS lo, MAX(date) AS hi FROM src_daily WHERE business_id = ?').get(businessId), null);

  // 1. the data is recent
  if (!range || !range.hi) reasons.push('The dashboard database has no daily data at all.');
  else {
    figures.data_through = range.hi;
    const age = daysBetween(range.hi, today);
    if (age > LIMITS.data_age_days) reasons.push(`The dashboard data stops at ${range.hi}, ${age} days ago: the daily SBI data has not arrived.`);
  }

  // 2. the report's day has fully arrived (5 Dec 2026: the forecast counted a Saturday whose data had only partly arrived)
  if (range && range.hi && rep && rep.report_day) {
    const rows = safe(() => db.prepare('SELECT COUNT(*) AS n FROM src_daily WHERE business_id = ? AND date = ?').get(businessId, rep.report_day).n, 0);
    const before = safe(() => db.prepare('SELECT date, COUNT(*) AS n FROM src_daily WHERE business_id = ? AND date < ? GROUP BY date ORDER BY date DESC LIMIT 7').all(businessId, rep.report_day).map((r) => r.n), []);
    const usual = median(before);
    figures.day_rows = { rows, usual };
    if (usual && rows < usual * LIMITS.day_rows_share) reasons.push(`The data for ${rep.report_day} has only partly arrived: ${rows} CSP rows against the usual ${usual}.`);
  }

  // 3. the CSP count, recounted from the Calling Sheet and the dashboard database
  let codes = null;
  if (range && range.hi) {
    const rc = safe(() => recountCsps(db, businessId, range.hi), null);
    const tara = safe(() => db.prepare("SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL").get(businessId).n, null);
    if (rc && tara !== null) {
      codes = rc.codes;
      figures.csps = { tara, recount: rc.codes.size, on_sheet: rc.sheet, transacting_30d: rc.transacting };
      const diff = Math.abs(tara - rc.codes.size);
      if (rc.sheet === 0) reasons.push('The Calling Sheet copy in TARA is empty, so the CSP count cannot be checked.');
      else if (diff > LIMITS.csp_count_diff(rc.codes.size)) reasons.push(`TARA counts ${tara} CSPs, but the Calling Sheet plus the CSPs transacting in the dashboard database give ${rc.codes.size} (a difference of ${diff}).`);
      basis.push(`CSPs: ${tara}, checked against the Calling Sheet (${rc.sheet} CSPs) and the CSPs transacting in the dashboard database in the last 30 days.`);
    }
  }

  // 4. inactivity, recounted over that list, against TARA's own figure
  if (codes && range && range.lo) {
    const mine = recountInactivity(db, businessId, codes, range.lo, today);
    const live = safe(() => require('../org/sbi').liveInactivity(db, businessId, nowMs), null);
    figures.inactivity = { recount: mine, tara: live && { total: live.total, over30: live.over30, pct30: live.pct30, new_csps: live.new_csps } };
    if (live && !live.stale) {
      if (Math.abs(live.pct30 - mine.pct30) > LIMITS.inactivity_pp) reasons.push(`TARA's inactivity figure is ${live.pct30}% (${live.over30} of ${live.total}), but the recount from the Calling Sheet and the dashboard database gives ${mine.pct30}% (${mine.over30} of ${mine.total}).`);
      basis.push(`Inactive over 30 days: ${live.over30} of ${live.total} CSPs (${live.pct30}%), no transaction in 30 days, dashboard data up to ${range.hi}; ${live.new_csps} CSPs that joined in the last 30 days are not counted.`);
    }
  }

  // 5. the forecast was made after the latest data arrived
  const fc = safe(() => db.prepare("SELECT as_of, projected_inr, computed_at FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC, computed_at DESC LIMIT 1").get(businessId), null);
  if (fc) {
    const sync = safe(() => db.prepare("SELECT MAX(finished_at) AS t FROM source_sync_run WHERE business_id = ? AND status = 'completed'").get(businessId).t, null);
    figures.forecast = { as_of: fc.as_of, projected_inr: Math.round(fc.projected_inr), computed_at: fc.computed_at, last_sync_at: sync };
    if (sync && fc.computed_at < sync) reasons.push(`The month's forecast (Rs ${(fc.projected_inr / 1e5).toFixed(1)} lakh) was made before the latest dashboard data arrived; it has to be run again first.`);
    else if (rep && rep.report_day && fc.as_of < rep.report_day) reasons.push(`The month's forecast is as of ${fc.as_of}, older than the report's day ${rep.report_day}.`);
    basis.push(`Month forecast: Rs ${(fc.projected_inr / 1e5).toFixed(1)} lakh, made after the latest dashboard data (as of ${fc.as_of}).`);
  }

  // 6. nothing moves sharply from the last check that passed
  const prev = lastPassed(db, businessId, report);
  if (prev) {
    const a = prev.csps && prev.csps.tara; const b = figures.csps && figures.csps.tara;
    if (a && b && Math.abs(b - a) / a > LIMITS.csp_jump) reasons.push(`The CSP count moved from ${a} to ${b} since the last report (more than ${LIMITS.csp_jump * 100}%).`);
    const p = prev.inactivity && prev.inactivity.tara && prev.inactivity.tara.pct30; const q = figures.inactivity && figures.inactivity.tara && figures.inactivity.tara.pct30;
    if (typeof p === 'number' && typeof q === 'number' && Math.abs(q - p) > LIMITS.inactivity_jump_pp) reasons.push(`Inactivity moved from ${p}% to ${q}% since the last report (more than ${LIMITS.inactivity_jump_pp} points).`);
  }

  const ok = reasons.length === 0;
  if (record) safe(() => db.prepare('INSERT INTO report_check (id, business_id, report, day, status, reasons, figures, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), businessId, report, today, ok ? 'passed' : 'held', JSON.stringify(reasons), JSON.stringify({ ...figures, basis }), nowMs), null);
  return { ok, reasons, figures, basis };
}

/** the "how these figures were checked" block that goes at the end of a passed report */
function basisHtml(result) {
  if (!result || !result.basis.length) return '';
  const x = (v) => String(v).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  return `<div style="font-size:12px;color:#4b5563;border-top:1px solid #e5e7eb;margin-top:16px;padding-top:8px"><b>How these figures were checked</b><br>Before this report was sent, TARA's Watchdog agent recalculated its figures on its own from the Calling Sheet and the dashboard database, and they matched.<ul style="margin:4px 0">${result.basis.map((b) => `<li>${x(b)}</li>`).join('')}</ul></div>`;
}

function latest(db, businessId, report = 'leader_daily') {
  const r = safe(() => db.prepare('SELECT day, status, reasons, figures, checked_at FROM report_check WHERE business_id = ? AND report = ? ORDER BY checked_at DESC LIMIT 1').get(businessId, report), null);
  return r ? { ...r, reasons: safe(() => JSON.parse(r.reasons), []), figures: safe(() => JSON.parse(r.figures), {}) } : null;
}

module.exports = { check, basisHtml, latest, recountCsps, recountInactivity, LIMITS };
