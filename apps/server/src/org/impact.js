'use strict';

const calendar = require('../jobs/rmPlan/calendar');
const planner = require('../jobs/rmPlan/planner');
const significance = require('./significance');
const areaWatch = require('../areaWatch');

// Who is moving the numbers: TARA alone (messages and AI calls), TARA with an RM call on top, an RM alone, or nothing.
//
//   Lanes     each active CSP is placed by what it was exposed to in the judged period. AI = a message sent to it or a Login Day call handed over.
//             RM = the CSP was on an RM's call list; a planned call is counted as a call that went (the assumption this page states), and how
//             few RMs have recorded an outcome is shown beside it so the assumption can be judged.
//   Outcome   each lane's transactions and enrolments in the judged period against the baseline (the month TARA began, or the 14 days before when it is too soon), and against the whole network's change.
//   Credit    two different questions need two different methods, and neither is a clean experiment:
//             - What an RM call adds on top of TARA: CSPs that were also on an RM list against CSPs that were not, compared inside each size group
//               (RM lists favour the biggest and the slipping CSPs, so a plain comparison would mislead). Every CSP got TARA, so this one is a fair comparison.
//             - What TARA itself does: almost every CSP is messaged every day, so no group is untouched. The only honest reading is the business before
//               and since TARA began messaging, per working day, and it is labelled as a before-and-after, not a proof.
//   Honesty   every verdict carries a confidence, the reasons it rests on, and what could make it misleading. Nothing is credited that the data cannot support.

const WINDOW = 14;             // the fallback window, and the shortest a judged span may be before it is used
const MIN_SPAN_WORKING = 10;   // judging from the month TARA began needs this many working days since that month ended
const pad2 = (n) => String(n).padStart(2, '0');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWords = (d) => `${Number(d.slice(8, 10))} ${SHORT[Number(d.slice(5, 7)) - 1]}`;
const spanDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400e3) + 1;
// what the texts of the current computation say about its windows (set at the start of compute, which is synchronous)
let CUR = { pre_days: WINDOW, post_days: WINDOW, pre_label: `the ${WINDOW} days before`, post_label: `the last ${WINDOW} days` };
const MIN_GROUP = 8;           // a size group needs this many CSPs in both lanes to be compared
const MIN_CONTROL = 30;        // an untouched group smaller than this cannot stand in for "no TARA"
const EFFECT_PTS = 1.5;        // a difference smaller than this many points is called not proven
const BEFORE_AFTER_PCT = 3;    // per-working-day change since TARA began that counts as an effect
const LANES = ['tara_only', 'tara_rm', 'rm_only', 'neither'];
const LANE_NAME = { tara_only: 'TARA alone', tara_rm: 'TARA + RM', rm_only: 'RM alone', neither: 'Neither', network: 'Whole network' };

const addDays = calendar.addDays;
const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);
const pts = (a, b) => (a === null || b === null ? null : Math.round((a - b) * 10) / 10);
const sgn = (v) => (v === null ? 'n/a' : `${v > 0 ? '+' : ''}${v}`);
const n0 = (v) => Math.round(v).toLocaleString('en-IN');

function holidaysOf(db, businessId) { try { return planner.loadHolidays(db, businessId); } catch { return new Map(); } }

/** the working days (not Sunday, not a holiday) between two dates, inclusive */
function workingDaysIn(from, to, holidays) {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (calendar.dayStatus(d, holidays).working) n += 1;
  return n;
}

/**
 * Which days are judged against which. From the month TARA began (the baseline, a whole calendar month) to the latest day (the judged span), so one busy or quiet fortnight cannot decide
 * the answer; the month before the baseline is used only to tell whether a CSP was already slipping. When fewer than MIN_SPAN_WORKING working days have passed since the baseline
 * month ended, the last 14 days against the 14 before are used instead.
 */
function judgeSpans(db, businessId, asOf, holidays) {
  const fallback = { mode: 'last_fortnight', post: [addDays(asOf, -(WINDOW - 1)), asOf], pre: [addDays(asOf, -(2 * WINDOW - 1)), addDays(asOf, -WINDOW)], pre2: [addDays(asOf, -(3 * WINDOW - 1)), addDays(asOf, -2 * WINDOW)] };
  const first = db.prepare("SELECT MIN(scheduled_for) AS d FROM nudge WHERE business_id = ? AND status = 'included_in_export'").get(businessId).d;
  if (!first) return fallback;
  const y = Number(first.slice(0, 4)); const m = Number(first.slice(5, 7));
  const start = `${y}-${pad2(m)}-01`;
  const end = addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${pad2(m + 1)}-01`, -1);
  const from = addDays(end, 1);
  if (from > asOf || workingDaysIn(from, asOf, holidays) < MIN_SPAN_WORKING) return fallback;
  const pm = m === 1 ? [y - 1, 12] : [y, m - 1];
  return { mode: 'from_start_month', pre: [start, end], post: [from, asOf], pre2: [`${pm[0]}-${pad2(pm[1])}-01`, addDays(start, -1)], baseline_month: `${MONTHS[m - 1]} ${y}` };
}

function gather(db, businessId, asOf, holidays = new Map(), spans = null) {
  const { post, pre, pre2 } = spans || judgeSpans(db, businessId, asOf, holidays);
  const act = db.prepare(`SELECT code, SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_count ELSE 0 END) AS tpost, SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_count ELSE 0 END) AS tpre, SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_count ELSE 0 END) AS tpre2,
                                 SUM(CASE WHEN date BETWEEN ? AND ? THEN pmjdy + pmjjby + pmsby + apy ELSE 0 END) AS epost, SUM(CASE WHEN date BETWEEN ? AND ? THEN pmjdy + pmjjby + pmsby + apy ELSE 0 END) AS epre,
                                 SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_gtv ELSE 0 END) AS gpost, SUM(CASE WHEN date BETWEEN ? AND ? THEN txn_gtv ELSE 0 END) AS gpre
                            FROM src_daily WHERE business_id = ? AND date BETWEEN ? AND ? GROUP BY code`)
    .all(post[0], post[1], pre[0], pre[1], pre2[0], pre2[1], post[0], post[1], pre[0], pre[1], post[0], post[1], pre[0], pre[1], businessId, pre2[0], post[1]);
  const active = new Set(db.prepare("SELECT external_ref AS c FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'").all(businessId).map((r) => r.c));
  const msgs = new Map(db.prepare(`SELECT m.external_ref AS code, COUNT(*) AS n FROM nudge n JOIN micro_entrepreneur m ON m.id = n.micro_entrepreneur_id
                                    WHERE n.business_id = ? AND n.scheduled_for BETWEEN ? AND ? AND n.status = 'included_in_export' GROUP BY m.external_ref`).all(businessId, post[0], post[1]).map((r) => [r.code, r.n]));
  let calls = new Map();
  try {
    calls = new Map(db.prepare(`SELECT c.csp_code AS code, COUNT(*) AS n FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id
                                 WHERE c.business_id = ? AND c.status = 'queued' AND d.date BETWEEN ? AND ? GROUP BY c.csp_code`).all(businessId, post[0], post[1]).map((r) => [r.code, r.n]));
  } catch { /* no Login Day yet */ }
  const rm = new Map(db.prepare("SELECT external_ref AS code, COUNT(*) AS planned, SUM(CASE WHEN status <> 'open' THEN 1 ELSE 0 END) AS recorded FROM rm_daily_plan WHERE business_id = ? AND plan_date BETWEEN ? AND ? GROUP BY external_ref").all(businessId, post[0], post[1]).map((r) => [r.code, r]));
  const names = new Map(db.prepare('SELECT code, name FROM src_csp WHERE business_id = ?').all(businessId).map((r) => [r.code, r.name]));
  // Windows with different numbers of working days cannot be compared as raw totals (a window with Dussehra in it looks like a fall). Each CSP's judged window is scaled to the
  // working days of the earlier window, and the window before that to the earlier one, so every change on this page is per working day. The raw totals are kept beside them.
  const wd = { pre: workingDaysIn(pre[0], pre[1], holidays), post: workingDaysIn(post[0], post[1], holidays), pre2: workingDaysIn(pre2[0], pre2[1], holidays) };
  const kPost = wd.post > 0 && wd.pre > 0 ? wd.pre / wd.post : 1;
  const kPre2 = wd.pre > 0 && wd.pre2 > 0 ? wd.pre / wd.pre2 : 1;
  wd.scale = Math.round(kPost * 1000) / 1000;
  const csps = act.filter((a) => active.has(a.code)).map((a) => {
    const r = rm.get(a.code) || { planned: 0, recorded: 0 };
    const ai = (msgs.get(a.code) || 0) + (calls.get(a.code) || 0);
    return { code: a.code, name: names.get(a.code) || a.code, tpre: a.tpre, tpre2: a.tpre2 * kPre2, slipping: a.tpre2 > 0 && a.tpre < a.tpre2 * kPre2 * 0.8, tpost: a.tpost * kPost, tpost_raw: a.tpost, epre: a.epre, epost: a.epost * kPost, gpre: a.gpre, gpost: a.gpost * kPost, was_active: a.tpre > 0, is_active: a.tpost > 0, msgs: msgs.get(a.code) || 0, calls: calls.get(a.code) || 0, rm_planned: r.planned || 0, rm_recorded: r.recorded || 0, lane: ai > 0 ? (r.planned > 0 ? 'tara_rm' : 'tara_only') : (r.planned > 0 ? 'rm_only' : 'neither') };
  });
  return { post, pre, pre2, csps, wd };
}

const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
const agg = (rows) => ({ csps: rows.length, txns_pre: sum(rows, 'tpre'), txns_post: sum(rows, 'tpost'), enrol_pre: sum(rows, 'epre'), enrol_post: sum(rows, 'epost') });

/**
 * What an RM call adds on top of TARA: CSPs of the same size AND the same recent history (already slipping or not), with and without the RM call, weighted by the
 * size of the RM-called side. Matching on recent history matters: RM lists pick CSPs that have just dropped, and a CSP that dropped tends to bounce back whatever
 * anyone does, which would otherwise be credited to the call.
 */
function stratified(csps) {
  const sorted = [...csps].sort((a, b) => b.tpre - a.tpre);
  const per = Math.ceil(sorted.length / 5);
  const used = [];
  const cells = [];
  for (let i = 0; i < 5; i++) {
    const band = sorted.slice(i * per, (i + 1) * per);
    for (const slipping of [true, false]) cells.push({ band: i + 1, slipping, rows: band.filter((c) => c.slipping === slipping) });
  }
  const all = [];
  const raw = [];
  const bands = [];
  for (let i = 0; i < 5; i++) {
    const rows = sorted.slice(i * per, (i + 1) * per);
    bands.push({ band: i + 1, csps: rows.length, from: rows.length ? rows[0].tpre : null, to: rows.length ? rows[rows.length - 1].tpre : null });
  }
  for (const cell of cells) {
    const i = cell.band - 1;
    const withRm = cell.rows.filter((c) => c.lane === 'tara_rm'); const without = cell.rows.filter((c) => c.lane === 'tara_only');
    const entry = { band: i + 1, slipping: cell.slipping, with_rm: withRm.length, without: without.length, included: false, reason: null };
    all.push(entry);
    if (withRm.length < MIN_GROUP || without.length < MIN_GROUP) { entry.reason = `needs at least ${MIN_GROUP} CSPs on each side; has ${withRm.length} with an RM call and ${without.length} with TARA only`; continue; }
    const a = agg(withRm); const b = agg(without);
    const dt = pts(pct(a.txns_post, a.txns_pre), pct(b.txns_post, b.txns_pre));
    const de = pts(pct(a.enrol_post, a.enrol_pre), pct(b.enrol_post, b.enrol_pre));
    if (dt === null) { entry.reason = 'one side had no transactions in the baseline period, so a change cannot be worked out'; continue; }
    const row = { band: i + 1, slipping: cell.slipping, with_rm: withRm.length, without: without.length, weight: a.txns_pre, txn_diff: dt, enrol_diff: de, rm_chg: pct(a.txns_post, a.txns_pre), ai_chg: pct(b.txns_post, b.txns_pre) };
    used.push(row);
    raw.push({ with: withRm, without });
    Object.assign(entry, { included: true, weight: row.weight, txn_diff: dt, rm_chg: row.rm_chg, ai_chg: row.ai_chg });
  }
  const w = used.reduce((a, u) => a + u.weight, 0);
  const wavg = (k) => { const rows = used.filter((u) => u[k] !== null); const ww = rows.reduce((a, u) => a + u.weight, 0); return ww ? Math.round((rows.reduce((a, u) => a + u[k] * u.weight, 0) / ww) * 10) / 10 : null; };
  const txn = w ? wavg('txn_diff') : null;
  const consistent = txn === null ? 0 : used.filter((u) => Math.sign(u.txn_diff) === Math.sign(txn) && u.txn_diff !== 0).length;
  const out = { bands: used, cells: all, size_bands: bands, txn_pts: txn, enrol_pts: w ? wavg('enrol_diff') : null, consistent, used: used.length };
  Object.defineProperty(out, '__raw', { value: raw, enumerable: false }); // the CSPs behind each group: used for the chance test, never saved
  return out;
}

/** The business before and since TARA began messaging, per working day. A before-and-after, not an experiment. */
function beforeAfter(db, businessId, asOf, holidays, seed = 1) {
  const first = db.prepare("SELECT MIN(scheduled_for) AS d FROM nudge WHERE business_id = ? AND status = 'included_in_export'").get(businessId).d;
  if (!first || first >= asOf) return null;
  const start = db.prepare('SELECT MIN(date) AS d FROM src_daily WHERE business_id = ? AND date >= ?').get(businessId, addDays(first, -56)).d;
  if (!start || start >= first) return null;
  const rows = db.prepare('SELECT date, SUM(txn_count) AS t, SUM(pmjdy + pmjjby + pmsby + apy) AS e FROM src_daily WHERE business_id = ? AND date BETWEEN ? AND ? GROUP BY date').all(businessId, start, asOf);
  const work = (r) => calendar.dayStatus(r.date, holidays).working;
  const before = rows.filter((r) => r.date < first && work(r)); const since = rows.filter((r) => r.date >= first && work(r));
  if (before.length < 14 || since.length < 14) return null;
  const per = (rs, k) => sum(rs, k) / rs.length;
  // ---- context: the weeks, the rest days, what messaging looked like at the start ----
  const weekOf = (d) => calendar.addDays(d, -((calendar.dayOfWeek(d) + 6) % 7)); // the Monday of that week
  const msgWeeks = new Map(db.prepare("SELECT date(scheduled_for, '-' || ((CAST(strftime('%w', scheduled_for) AS INTEGER) + 6) % 7) || ' days') AS w, COUNT(DISTINCT micro_entrepreneur_id) AS n FROM nudge WHERE business_id = ? AND status = 'included_in_export' AND scheduled_for BETWEEN ? AND ? GROUP BY w").all(businessId, start, asOf).map((r) => [r.w, r.n]));
  const byWeek = new Map();
  for (const r of rows) {
    const w = weekOf(r.date);
    const cur = byWeek.get(w) || { week: w, days: 0, working_days: 0, txns: 0, txns_working: 0 };
    cur.days += 1; cur.txns += r.t || 0;
    if (work(r)) { cur.working_days += 1; cur.txns_working += r.t || 0; }
    byWeek.set(w, cur);
  }
  // the weather where the CSPs are: the share of CSPs in a district with 30 mm or more of rain, per working day (only once the daily Area watch has history)
  const shares = areaWatch.dailyShares(db, businessId, start, asOf);
  const weekRain = new Map();
  const avgOf = (days) => { const v = days.map((r) => shares.get(r.date)).filter(Boolean).map((x) => x.rain_share); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
  if (shares.size) {
    for (const r of rows) { if (!work(r)) continue; const sh = shares.get(r.date); if (!sh) continue; const w = weekOf(r.date); const c = weekRain.get(w) || { sum: 0, n: 0 }; c.sum += sh.rain_share; c.n += 1; weekRain.set(w, c); }
  }
  const weekly = [...byWeek.values()].sort((a, b) => (a.week < b.week ? -1 : 1)).map((w) => ({ week: w.week, working_days: w.working_days, txns: w.txns, per_working_day: w.working_days ? Math.round(w.txns_working / w.working_days) : null, csps_messaged: msgWeeks.get(w.week) || 0, rain_share: weekRain.has(w.week) ? Math.round((weekRain.get(w.week).sum / weekRain.get(w.week).n) * 10) / 10 : null, began: first >= w.week && first < calendar.addDays(w.week, 7) }));
  const restDays = rows.filter((r) => !work(r)).map((r) => ({ date: r.date, reason: calendar.dayStatus(r.date, holidays).reason })).filter((r) => r.reason !== 'Sunday');
  let entered = [];
  try { entered = db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ? AND date BETWEEN ? AND ? ORDER BY date').all(businessId, start, asOf).map((r) => ({ date: r.date, name: r.name })); } catch { /* none */ }
  const pilot = db.prepare("SELECT COUNT(*) AS n, MIN(scheduled_for) AS a, MAX(scheduled_for) AS z FROM nudge WHERE business_id = ? AND status = 'sent' AND scheduled_for < ?").get(businessId, first);
  const firstDay = db.prepare("SELECT COUNT(DISTINCT micro_entrepreneur_id) AS n FROM nudge WHERE business_id = ? AND status = 'included_in_export' AND scheduled_for = ?").get(businessId, first).n;
  const activeNow = db.prepare("SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'").get(businessId).n;
  const weatherCtx = shares.size ? { before: avgOf(before), since: avgOf(since), threshold_mm: 30 } : null;
  const context = { weather: weatherCtx, weekly, rest_days: restDays, entered_holidays: entered, pilot: pilot && pilot.n ? { messages: pilot.n, from: pilot.a, to: pilot.z } : null, first_day_csps: firstDay, active_csps: activeNow };
  // ---- is it more than chance? the business's own swings? and without the weeks that look like a festival slump? ----
  const sig = significance.bootstrapChange(before.map((r) => r.t || 0), since.map((r) => r.t || 0), { seed });
  const natural = significance.naturalSwing(rows.filter((r) => r.date < first).map((r) => ({ date: r.date, t: r.t || 0, working: work(r) })), { addDays });
  const slumpList = significance.slumpWeeks(weekly);
  const slumpSet = new Set(slumpList.map((w) => w.week));
  const keep = (r) => !slumpSet.has(weekOf(r.date));
  const b2 = before.filter(keep); const s2 = since.filter(keep);
  const slumps = { weeks: slumpList, days_before: b2.length, days_since: s2.length,
    change_pct_without: slumpList.length && b2.length >= 14 && s2.length >= 14 ? pct(sum(s2, 't') / s2.length, sum(b2, 't') / b2.length) : null };
  return { sig, natural, slumps, context, first_message: first, data_from: start, working_days_before: before.length, working_days_since: since.length, txns_per_day_before: Math.round(per(before, 't')), txns_per_day_since: Math.round(per(since, 't')),
    enrol_per_day_before: Math.round(per(before, 'e') * 10) / 10, enrol_per_day_since: Math.round(per(since, 'e') * 10) / 10, txn_change_pct: pct(per(since, 't'), per(before, 't')), enrol_change_pct: pct(per(since, 'e'), per(before, 'e')) };
}

const ERA_MIN_DAYS = 7;        // a period needs this many working days to be read at all

/**
 * The three ways TARA and the RMs have been at work, read as three periods of the same business: before TARA, TARA alone (its messages, no RM call lists yet) and TARA + RM
 * (both). Each is the average working day of that period against the one before it, with the chance range. RM alone has no period and no group of its own: RM call lists
 * began after TARA's messages, and almost every CSP is messaged, so it is reported with the reason instead of a number.
 */
function eras(db, businessId, asOf, holidays, seed, rmOnly) {
  const first = db.prepare("SELECT MIN(scheduled_for) AS d FROM nudge WHERE business_id = ? AND status = 'included_in_export'").get(businessId).d;
  let firstRm = null; let planned = 0; let recorded = 0;
  try { const r = db.prepare("SELECT MIN(plan_date) AS d, COUNT(*) AS n, SUM(CASE WHEN status <> 'open' THEN 1 ELSE 0 END) AS rec FROM rm_daily_plan WHERE business_id = ?").get(businessId); firstRm = r.d; planned = r.n || 0; recorded = r.rec || 0; } catch { /* no RM plans */ }
  if (!first) return null;
  const rows = db.prepare('SELECT date, SUM(txn_count) AS t, SUM(pmjdy + pmjjby + pmsby + apy) AS e, SUM(txn_gtv) AS g, SUM(CASE WHEN txn_count > 0 THEN 1 ELSE 0 END) AS a FROM src_daily WHERE business_id = ? AND date >= ? AND date <= ? GROUP BY date').all(businessId, '2020-01-01', asOf);
  const work = rows.filter((r) => calendar.dayStatus(r.date, holidays).working);
  const rmStart = firstRm && firstRm > first ? firstRm : null;
  const slice = (from, to) => work.filter((r) => (from === null || r.date >= from) && (to === null || r.date <= to));
  const periods = [
    { key: 'before', name: 'Before TARA', from: null, to: addDays(first, -1), days: slice(null, addDays(first, -1)) },
    { key: 'tara_only', name: 'TARA alone', from: first, to: rmStart ? addDays(rmStart, -1) : asOf, days: slice(first, rmStart ? addDays(rmStart, -1) : null) },
    ...(rmStart ? [{ key: 'tara_rm', name: 'TARA + RM', from: rmStart, to: asOf, days: slice(rmStart, null) }] : []),
  ];
  const mean = (rs, k) => (rs.length ? sum(rs, k) / rs.length : null);
  const out = periods.map((p) => ({ key: p.key, name: p.name, from: p.days.length ? p.days[0].date : p.from, to: p.to, working_days: p.days.length, txns_per_day: p.days.length ? Math.round(mean(p.days, 't')) : null, enrol_per_day: p.days.length ? Math.round(mean(p.days, 'e') * 10) / 10 : null }));
  const at = (k) => periods.find((p) => p.key === k);
  const judge = (cur, prev, label, k = 't') => {
    if (!cur || cur.days.length < ERA_MIN_DAYS || !prev || prev.days.length < ERA_MIN_DAYS) return { ok: false, reason: `needs at least ${ERA_MIN_DAYS} working days in both periods` };
    const sig = significance.bootstrapChange(prev.days.map((r) => r[k] || 0), cur.days.map((r) => r[k] || 0), { seed });
    return { ok: true, change_pct: pct(mean(cur.days, k), mean(prev.days, k)), enrol_change_pct: pct(mean(cur.days, 'e'), mean(prev.days, 'e')), ci_low: sig ? sig.ci_low : null, ci_high: sig ? sig.ci_high : null, significant: Boolean(sig && sig.significant), against: label };
  };
  // every parameter is judged on its own, the same way: the average working day of the period against the one it is read against, with the chance range
  const PARAMS = [{ key: 't', label: 'Transactions', digits: 0 }, { key: 'g', label: 'Value of transactions', digits: 0, scale: 1e7, unit: ' cr' }, { key: 'e', label: 'Enrolments', digits: 1 }, { key: 'a', label: 'CSPs active in a day', digits: 0 }];
  for (const e of out) {
    const cur = at(e.key);
    if (e.key === 'before') { e.params = PARAMS.map((m) => ({ key: m.key, label: m.label, per_day: cur.days.length ? Math.round((mean(cur.days, m.key) / (m.scale || 1)) * (m.scale ? 100 : 10 ** m.digits)) / (m.scale ? 100 : 10 ** m.digits) : null, unit: m.unit || '' })); continue; }
    e.vs_before = judge(cur, at('before'), 'before TARA');
    e.vs_previous = e.key === 'tara_rm' ? judge(cur, at('tara_only'), 'TARA alone') : e.vs_before;
    const base = e.key === 'tara_rm' ? at('tara_only') : at('before'); const baseLabel = e.key === 'tara_rm' ? 'TARA alone' : 'before TARA';
    e.params = PARAMS.map((m) => ({ key: m.key, label: m.label, unit: m.unit || '', per_day: cur.days.length ? Math.round((mean(cur.days, m.key) / (m.scale || 1)) * (m.scale ? 100 : 10 ** m.digits)) / (m.scale ? 100 : 10 ** m.digits) : null, ...judge(cur, base, baseLabel, m.key) }));
  }
  // the business month by month, per working day, and the commission SBI posted: the plain growth path
  const monthsOf = [...new Set(work.map((r) => r.date.slice(0, 7)))].sort().slice(-6);
  const posted = new Map(); try { for (const r of db.prepare('SELECT month, SUM(commission) AS c FROM src_bc_product WHERE business_id = ? GROUP BY month').all(businessId)) posted.set(r.month, r.c); } catch { /* none posted */ }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const months = monthsOf.map((m) => { const ds = work.filter((r) => r.date.startsWith(m)); const lbl = `${MON[Number(m.slice(5, 7)) - 1]}-${m.slice(2, 4)}`; return { month: m, working_days: ds.length, txns_per_day: Math.round(mean(ds, 't')), gtv_cr_per_day: Math.round((mean(ds, 'g') / 1e7) * 100) / 100, enrol_per_day: Math.round(mean(ds, 'e') * 10) / 10, active_per_day: Math.round(mean(ds, 'a')), commission_inr: posted.has(lbl) ? Math.round(posted.get(lbl)) : null, partial: ds.length < 15 }; });
  // each period in one plain sentence: what an average working day looked like, how that compares, and whether the difference is bigger than the business's own ups and downs
  const moreFewer = (v) => `${Math.abs(v)}% ${v >= 0 ? 'more' : 'fewer'}`;
  for (const e of out) {
    if (e.key === 'before') { e.plain = `Before TARA the business did about ${n0(e.txns_per_day)} transactions on an average working day. Everything below is read against this.`; continue; }
    const j = e.key === 'tara_rm' ? e.vs_previous : e.vs_before;
    const against = e.key === 'tara_rm' ? 'in the TARA-alone weeks' : 'before TARA';
    if (!j || !j.ok) { e.plain = `Only ${e.working_days} working days so far: too few to say anything.`; continue; }
    const others = (e.params || []).filter((m) => m.key !== 't' && m.ok);
    const better = others.filter((m) => m.change_pct >= 3).map((m) => m.label.toLowerCase());
    const worse = others.filter((m) => m.change_pct <= -3).map((m) => m.label.toLowerCase());
    e.plain = `On an average working day: ${n0(e.txns_per_day)} transactions, ${moreFewer(j.change_pct)} than ${against}. ${better.length ? `Up too: ${better.join(', ')}. ` : ''}${worse.length ? `Down: ${worse.join(', ')}. ` : ''}${j.significant ? 'The gap is bigger than the usual day-to-day ups and downs.' : 'The gap is within the usual day-to-day ups and downs, so it proves nothing either way.'}`;
    e.tone = j.change_pct >= 3 && j.significant ? 'good' : j.change_pct <= -3 && j.significant ? 'bad' : 'mute';
    e.tone_word = e.tone === 'good' ? 'Higher' : e.tone === 'bad' ? 'Lower' : 'No clear change';
  }
  // how much of the network each period really covers: the period is a date range, not a group of CSPs, so say how many CSPs were on an RM list in it
  const rmEra0 = out.find((e) => e.key === 'tara_rm');
  if (rmEra0 && rmStart) {
    let onList = 0; let active = 0;
    try { onList = db.prepare('SELECT COUNT(DISTINCT external_ref) AS n FROM rm_daily_plan WHERE business_id = ? AND plan_date >= ?').get(businessId, rmStart).n; } catch { /* no plans */ }
    try { active = db.prepare("SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'").get(businessId).n; } catch { /* none */ }
    rmEra0.coverage = { on_rm_list: onList, active, share_pct: active ? Math.round((onList / active) * 1000) / 10 : null };
    if (active) rmEra0.plain += ` This period is a date range for every CSP: only ${n0(onList)} of ${n0(active)} CSPs (${rmEra0.coverage.share_pct}%) were on an RM call list in it, the rest got TARA only. The comparison of CSPs with and without an RM call is in the groups below.`;
  }
  const rmEra = out.find((e) => e.key === 'tara_rm');
  return {
    first_tara: first, first_rm: rmStart, periods: out, months,
    rm_alone: {
      available: false, csps: rmOnly.csps, txns_pre: rmOnly.txns_pre, txns_post: rmOnly.txns_post,
      reason: `RM call lists began on ${rmStart || 'no date yet'}, after TARA's messages began on ${first}, so there was never a period with RMs and no TARA; and ${n0(rmOnly.csps)} CSPs are on an RM list without a TARA message in the last ${WINDOW} days, too few to compare. What an RM adds on top of TARA is measured instead, two ways: the later period against TARA alone, and CSPs with and without an RM call inside the same size group.`,
    },
    rm_recorded_share: planned ? Math.round((recorded / planned) * 1000) / 10 : null,
    caution: `${rmEra ? `The TARA + RM period (${rmEra.working_days} working days) also holds Navratri, Dussehra and Diwali` : 'These periods'}: festivals and the season move activity whatever anyone does, so a change between periods is a reading, not a proof.`,
  };
}

/**
 * The three groups compared inside the SAME window, by what each CSP got (no dates): TARA alone, TARA + RM, RM alone. Every parameter is the group's change per working day, against the
 * whole network. For TARA + RM the change is taken apart: what every CSP got (market, season, festivals), what matched TARA-only CSPs got beyond that, and what an RM call added on top.
 */
function groupsFor(csps, lanes, strat, netTxn) {
  const PAR = [
    { key: 't', label: 'Transactions', pre: 'tpre', post: 'tpost' },
    { key: 'g', label: 'Value of transactions', pre: 'gpre', post: 'gpost' },
    { key: 'e', label: 'Enrolments', pre: 'epre', post: 'epost' },
  ];
  const net = {};
  for (const m of PAR) net[m.key] = pct(sum(csps, m.post), sum(csps, m.pre));
  const netActive = pct(csps.filter((c) => c.is_active).length, csps.filter((c) => c.was_active).length);
  const make = (lane) => {
    const rows = csps.filter((c) => c.lane === lane);
    const params = PAR.map((m) => { const chg = pct(sum(rows, m.post), sum(rows, m.pre)); return { key: m.key, label: m.label, change_pct: chg, network_pct: net[m.key], vs_network_pts: pts(chg, net[m.key]) }; });
    const aw = rows.filter((c) => c.was_active).length;
    const an = rows.filter((c) => c.is_active).length;
    const act = pct(an, aw);
    params.push({ key: 'a', label: 'CSPs active', change_pct: act, network_pct: netActive, vs_network_pts: pts(act, netActive) });
    return { lane, name: LANE_NAME[lane], csps: rows.length, share_of_csps: Math.round((rows.length / csps.length) * 1000) / 10, params };
  };
  const out = ['tara_only', 'tara_rm', 'rm_only'].map(make);
  const wavg = (k) => { const u = strat.bands || []; const w = u.reduce((a, x) => a + x.weight, 0); return w ? u.reduce((a, x) => a + (x[k] || 0) * x.weight, 0) / w : null; };
  const matchedWith = wavg('rm_chg');
  const matchedWithout = wavg('ai_chg');
  const bd = out.find((g) => g.lane === 'tara_rm');
  const sig = strat.sig;
  const r1 = (v) => Math.round(v * 10) / 10;
  if (strat.used >= 3 && strat.txn_pts !== null && matchedWith !== null && matchedWithout !== null) {
    bd.breakdown = {
      sample: `${strat.used} size-and-trend groups with at least ${MIN_GROUP} CSPs on each side`,
      total_pct: r1(matchedWith),
      parts: [
        { key: 'market', label: 'Market, season and festivals', pts: netTxn, text: 'what every CSP in the network got, whatever TARA or an RM did' },
        { key: 'tara', label: 'TARA', pts: r1(matchedWithout - netTxn), text: 'what matched CSPs that had TARA only did beyond the network (every CSP gets TARA, so this is TARA plus anything else specific to those CSPs, and cannot be split further)' },
        { key: 'rm', label: 'RM call on top', pts: strat.txn_pts, ci_low: sig ? sig.ci_low : null, ci_high: sig ? sig.ci_high : null, significant: Boolean(sig && sig.significant), text: 'how much more CSPs that also had an RM call changed than matched CSPs with TARA only' },
      ],
    };
  }
  const toneOf = (v) => (v === null ? 'mute' : v >= EFFECT_PTS ? 'good' : v <= -EFFECT_PTS ? 'bad' : 'mute');
  for (const g of out) {
    const t = g.params[0];
    const L = lanes[g.lane];
    const small = g.csps < MIN_CONTROL;
    g.tone = small ? 'mute' : toneOf(t.vs_network_pts);
    g.tone_word = small ? 'Too few to judge' : g.tone === 'good' ? 'Ahead of the network' : g.tone === 'bad' ? 'Behind the network' : 'About the same as the network';
    const others = g.params.filter((m) => m.key !== 't' && m.vs_network_pts !== null);
    const better = others.filter((m) => m.vs_network_pts >= EFFECT_PTS).map((m) => m.label.toLowerCase());
    const worse = others.filter((m) => m.vs_network_pts <= -EFFECT_PTS).map((m) => m.label.toLowerCase());
    const gap = t.vs_network_pts === null ? 'no comparison can be made' : Math.abs(t.vs_network_pts) < EFFECT_PTS ? 'about the same as everyone' : `${Math.abs(t.vs_network_pts)} points ${t.vs_network_pts > 0 ? 'better' : 'worse'} than everyone`;
    g.plain = small
      ? `Only ${n0(g.csps)} CSP${g.csps === 1 ? '' : 's'} (${MIN_CONTROL}+ are needed), so these figures are a handful of transactions. Not judged.`
      : `${n0(g.csps)} CSPs (${g.share_of_csps}% of all). Their transactions went ${n0(L.txns_pre)} to ${n0(L.txns_post)} (${sgn(t.change_pct)}%) against ${sgn(netTxn)}% for the whole network, so ${gap}.${better.length ? ` Better than the network on: ${better.join(', ')}.` : ''}${worse.length ? ` Worse than the network on: ${worse.join(', ')}.` : ''}`;
  }
  if (bd.breakdown) {
    const b = bd.breakdown;
    const rm = b.parts[2];
    const luck = rm.significant ? ', more than luck' : rm.ci_low !== null ? `, but its range (${sgn(rm.ci_low)} to ${sgn(rm.ci_high)}) includes zero, so it could be luck` : '';
    bd.plain += ` Taking apart the ${sgn(b.total_pct)}% of matched CSPs that got both: ${sgn(netTxn)} points is what every CSP got (market, season, festivals), ${sgn(b.parts[1].pts)} points is TARA beyond that, and ${sgn(rm.pts)} points is the RM call on top${luck}.`;
  }
  const ra = out.find((g) => g.lane === 'rm_only');
  ra.plain += ' RM calls reach only CSPs that TARA also messages, so an RM acting alone cannot be separated; what an RM adds on top of TARA is measured in the TARA + RM card.';
  return out;
}

const movers = (rows) => {
  const ranked = rows.map((c) => ({ code: c.code, name: c.name, before: c.tpre, now: c.tpost, change: c.tpost - c.tpre })).filter((c) => c.before + c.now > 0);
  return { up: [...ranked].sort((a, b) => b.change - a.change).filter((c) => c.change > 0).slice(0, 5), down: [...ranked].sort((a, b) => a.change - b.change).filter((c) => c.change < 0).slice(0, 5) };
};


// ---- the working: what was looked at, who is in the group, what happened, how the judgement is made, with every number and threshold, so it can be checked by hand ----
const fmtDate = (d) => d;

/** Where every number on this page comes from: the table, the column, the filter. Counts are this business's own. */
function sourcesSection(csps, lanes) {
  const msg = csps.filter((c) => c.msgs > 0).length; const call = csps.filter((c) => c.calls > 0).length; const rm = csps.filter((c) => c.rm_planned > 0).length;
  return {
    title: 'Where every number comes from',
    intro: 'Nothing is typed in by hand. Each figure is read from one table with one filter, and the same rule is applied to every CSP.',
    table: {
      head: ['Number', 'Read from', 'Rule'],
      rows: [
        ['Transactions, enrolments', 'the bank\'s daily report per CSP (copied in every morning at 09:50 IST)', 'transactions = the daily transaction count; enrolments = PMJDY + PMJJBY + PMSBY + APY; summed over each window'],
        ['Active CSPs', 'the CSP list of TARA', `status active, not deleted, and has daily numbers in the windows: ${n0(csps.length)} CSPs`],
        ['A TARA message', 'the messages TARA planned', `status "handed to the sender" and scheduled inside the judged window. Failed and held-back messages do not count. ${n0(msg)} CSPs have at least one`],
        ['An AI call', 'the calling campaigns', `status "handed to the voice platform" on a campaign day inside the window. Handed over, not confirmed answered. ${n0(call)} CSPs have at least one`],
        ['An RM call', 'the RM daily call lists', `the CSP appears on an RM list dated inside the window; a listed call counts as made. ${n0(rm)} CSPs are on a list`],
        ['Size of a CSP', 'its transactions in the earlier window', 'CSPs are ranked big to small and cut into five equal groups'],
        ['Slipping', 'earlier window against the window before it', 'slipping when it fell by more than 20%; needs some transactions in the older window'],
        ['Working day', 'the calendar', 'not a Sunday, not 26 Jan, 15 Aug, 2 Oct or 25 Dec, and not a date the business entered as a holiday'],
        ['Rising / falling most', 'last window against earlier window, per CSP', 'the 5 biggest rises and 5 biggest falls in transactions'],
      ],
    },
  };
}

/** What else was going on: the weeks, the rest days, what messaging looked like at the start. It is what can make a before-and-after mislead. */
function contextSection(ba) {
  if (!ba || !ba.context) return null;
  const c = ba.context;
  const holidayLine = c.entered_holidays.length
    ? `${c.entered_holidays.length} holiday${c.entered_holidays.length === 1 ? '' : 's'} entered by the business in this period (${c.entered_holidays.map((h) => `${h.date} ${h.name}`).join('; ')}).`
    : 'The business has entered NO holidays for this period.';
  const fixed = c.rest_days.filter((r) => !c.entered_holidays.some((h) => h.date === r.date));
  return {
    title: 'What else was going on (context that can mislead a before-and-after)',
    intro: 'Transactions move with the calendar, festivals and the weather, not only with TARA. This is the business week by week, so a slump can be seen for what it is.',
    table: {
      head: c.weather ? ['Week starting', 'Working days', 'Transactions', 'Per working day', 'CSPs messaged', 'CSPs in a rain-hit district', ''] : ['Week starting', 'Working days', 'Transactions', 'Per working day', 'CSPs messaged', ''],
      rows: c.weekly.map((w) => [w.week, String(w.working_days), n0(w.txns), w.per_working_day === null ? 'n/a' : n0(w.per_working_day), String(w.csps_messaged), ...(c.weather ? [w.rain_share === null ? 'n/a' : `${w.rain_share}%`] : []), w.began ? 'TARA\'s daily messaging began this week' : '']),
    },
    facts: [
      ...(c.weather && c.weather.before !== null && c.weather.since !== null ? [{ label: 'Weather in the two periods', value: `${c.weather.before}% of CSPs were in a rain-hit district on an average working day before, ${c.weather.since}% since`, note: `rain-hit = ${c.weather.threshold_mm} mm or more in the district that day (the daily Area watch keeps this); a wetter period can lower activity whatever TARA does` }] : []),
      { label: 'Holidays the calendar knows', value: `Sundays, 26 Jan, 15 Aug, 2 Oct, 25 Dec${fixed.length ? `. In this period: ${fixed.map((r) => `${r.date} ${r.reason}`).join('; ')}` : ''}` },
      { label: 'Holidays entered by the business', value: holidayLine, note: c.entered_holidays.length === 0 ? 'Festival holidays move every year and are never guessed, so festival weeks (Navratri, Dussehra, Diwali) count as normal working days and pull the "since TARA" figure down. They can be entered on the RM plan page.' : undefined },
      { label: 'How messaging started', value: `${n0(c.first_day_csps)} of ${n0(c.active_csps)} CSPs messaged on the first day (${c.active_csps ? Math.round((c.first_day_csps / c.active_csps) * 100) : 0}%)`, note: 'it started at nearly full coverage, with no gradual rollout and no group left untouched, which is why there is nothing to compare with' },
      ...(c.pilot ? [{ label: 'An earlier small pilot', value: `${n0(c.pilot.messages)} messages marked "sent" between ${c.pilot.from} and ${c.pilot.to}`, note: 'not counted as TARA exposure (only messages handed to the sender are), so the "before" period contains a little messaging' }] : []),
    ],
  };
}

const P = (v, unit = '%') => (v === null || v === undefined ? 'n/a' : `${v > 0 ? '+' : ''}${v}${unit}`);

function workingFor(laneKey, x) {
  const { lanes, strat, ba, post, pre, pre2, csps, netTxn, netEnrol, net, control, wd } = x;
  const L = lanes[laneKey];
  const sections = [];

  sections.push({
    title: 'What we looked at',
    intro: 'Everything comes from the bank\'s own daily numbers for each CSP (the dashboard database), not from what TARA believes happened.',
    facts: [
      { label: 'Judged window', value: `${fmtDate(post[0])} to ${fmtDate(post[1])}`, note: `${CUR.post_days} days of data: ${wd.post} working days` },
      { label: 'Compared with', value: `${fmtDate(pre[0])} to ${fmtDate(pre[1])}`, note: `${CUR.pre_label}: ${wd.pre} working days` },
      { label: 'Scaled to the same working days', value: wd.scale === 1 ? 'no scaling needed' : `judged window × ${wd.scale}`, note: wd.scale === 1 ? `both windows have ${wd.pre} working days` : `the judged window has ${wd.post} working days and the earlier one ${wd.pre}, so its totals are multiplied by ${wd.pre}/${wd.post}; without this a window with a festival or an extra holiday looks like a fall` },
      { label: 'Earlier still', value: `${fmtDate(pre2[0])} to ${fmtDate(pre2[1])}`, note: 'used only to tell whether a CSP was already slipping' },
      { label: 'Transactions', value: 'daily transaction count', note: 'summed over the window' },
      { label: 'Enrolments', value: 'PMJDY + PMJJBY + PMSBY + APY', note: 'new sign-ups, summed over the window' },
      { label: 'CSPs counted', value: n0(csps.length), note: 'active CSPs that have daily numbers' },
    ],
  });

  sections.push(sourcesSection(csps, lanes));

  sections.push({
    title: 'Who is in this group',
    intro: 'Each CSP is placed in exactly one group by what it was exposed to in the judged window. The four groups add up to all CSPs.',
    table: {
      head: ['Group', 'Rule', 'CSPs', 'Share'],
      rows: LANES.map((k) => [LANE_NAME[k] + (k === laneKey ? '  (this one)' : ''), {
        tara_only: 'A TARA message sent, or an AI call handed over, and not on any RM list',
        tara_rm: 'A TARA message or AI call, and also on an RM call list',
        rm_only: 'On an RM call list, but no TARA message or AI call',
        neither: 'No TARA message, no AI call, not on an RM list',
      }[k], n0(lanes[k].csps), `${lanes[k].share_of_csps}%`]),
    },
    note: 'A CSP on an RM\'s call list counts as called. RMs have recorded an outcome for only a small share of planned calls, so this is generous to the RM group.',
  });

  sections.push({
    title: 'What happened to them',
    table: {
      head: ['', `Baseline: ${CUR.pre_label} (${wd.pre} working days)`, `Judged: ${CUR.post_label}, scaled to ${wd.pre} working days`, 'Change per working day', 'Whole network', 'Against the network'],
      rows: [
        ['Transactions', n0(L.txns_pre), n0(L.txns_post), P(L.txn_change_pct), P(netTxn), P(L.adv_txn_pts, ' pts')],
        ['Enrolments', n0(L.enrol_pre), n0(L.enrol_post), P(L.enrol_change_pct), P(netEnrol), P(L.adv_enrol_pts, ' pts')],
      ],
    },
    facts: [
      { label: 'Messages each', value: String(L.avg_msgs), note: `in the judged ${CUR.post_days} days` },
      { label: 'RM list days each', value: String(L.avg_rm_plans) },
      { label: 'RM outcomes recorded', value: L.rm_recorded_share === null ? 'n/a' : `${L.rm_recorded_share}%`, note: 'of planned RM calls' },
      { label: 'Near-inactive before', value: L.dormant_share === null ? 'n/a' : `${L.dormant_share}%`, note: 'under 5 transactions in the earlier window' },
      { label: 'Typical size before', value: `${n0(L.avg_pre_txns)} txns`, note: 'per CSP, earlier window' },
    ],
    note: `"Against the network" is the group's change minus the whole network's change, in percentage points. A group falling 9% when the network falls 10% is +1 point. The last-window totals are scaled to the working days of the earlier window${wd.scale === 1 ? ' (here the two windows have the same number, so nothing changed)' : ` (x ${wd.scale}; the raw last-window total of this group is ${n0(csps.filter((c) => c.lane === laneKey).reduce((a, c) => a + c.tpost_raw, 0))})`}.`,
  });

  if (laneKey === 'tara_rm') {
    const hasUsed = strat.used >= 3 && strat.txn_pts !== null;
    sections.push({
      title: 'How an RM call is separated from TARA',
      intro: 'Everyone here and in "TARA alone" got TARA messages, so the only difference is the RM call. We compare the two at the same size and the same recent history, because RM lists favour big CSPs and ones that just dropped, and a CSP that dropped tends to bounce back whatever anyone does.',
      facts: [
        { label: 'Size groups', value: '5', note: 'CSPs ranked by earlier-window transactions and split into five equal groups' },
        { label: 'Recent trend', value: 'slipping or not', note: `slipping = earlier window fell more than 20% against the window before it` },
        { label: 'Groups compared', value: '10', note: '5 sizes × slipping / not slipping' },
      ],
      table: {
        head: ['Size (earlier txns each)', 'Trend', 'With RM', 'TARA only', 'RM change', 'TARA-only change', 'Difference', 'Weight', 'Used'],
        rows: strat.cells.map((c) => {
          const b = strat.size_bands[c.band - 1];
          return [`Size ${c.band}${b && b.from !== null ? ` (${n0(b.to)} to ${n0(b.from)})` : ''}`, c.slipping ? 'slipping' : 'steady', String(c.with_rm), String(c.without),
            c.included ? P(c.rm_chg) : '—', c.included ? P(c.ai_chg) : '—', c.included ? P(c.txn_diff, ' pts') : '—', c.included ? n0(c.weight) : '—', c.included ? 'yes' : `no: ${c.reason}`];
        }),
      },
      formula: hasUsed
        ? `Weighted average of the differences, weighted by the earlier transactions of the RM side: ${strat.cells.filter((c) => c.included).map((c) => `(${P(c.txn_diff)} × ${n0(c.weight)})`).join(' + ')} ÷ ${n0(strat.cells.filter((c) => c.included).reduce((a, c) => a + c.weight, 0))} = ${P(strat.txn_pts, ' pts')}`
        : 'Fewer than 3 groups qualified, so no average is worked out.',
      checks: [
        { test: 'Groups with enough CSPs on both sides', value: String(strat.used), needed: `at least 3 (each side needs ${MIN_GROUP}+)`, pass: strat.used >= 3 },
        { test: 'Size of the difference', value: strat.txn_pts === null ? 'n/a' : P(strat.txn_pts, ' pts'), needed: `at least ${EFFECT_PTS} points either way`, pass: strat.txn_pts === null ? null : Math.abs(strat.txn_pts) >= EFFECT_PTS },
        { test: 'Groups pointing the same way', value: strat.used ? `${strat.consistent} of ${strat.used}` : 'n/a', needed: 'at least 60% of groups agree on the sign', pass: strat.used ? strat.consistent / strat.used >= 0.6 : null },
        { test: 'More than chance', value: strat.sig ? `${P(strat.sig.ci_low, ' pts')} to ${P(strat.sig.ci_high, ' pts')}` : 'n/a', needed: 'the 95% range excludes zero (next step)', pass: strat.sig ? strat.sig.significant : null },
      ],
      note: `Enrolments difference, same method: ${strat.enrol_pts === null ? 'n/a' : P(strat.enrol_pts, ' pts')}. Verdict: ${hasUsed ? (J_VERDICT_TEXT(strat)) : 'cannot tell, not enough comparable CSPs'}.`,
    });
    if (strat.sig) {
      sections.push({
        title: 'Is it more than chance?',
        intro: 'A gap between two groups of CSPs can appear by luck, especially in small groups. To test this, every group of CSPs is drawn again at random (with repeats), the gap is re-worked, and this is done 1,000 times. The middle 95% of those answers is the range. If the range does not include zero, the gap is more than luck within this data.',
        facts: [
          { label: 'Gap found', value: P(strat.txn_pts, ' pts') },
          { label: 'Range in 95 of 100 draws', value: `${P(strat.sig.ci_low, ' pts')} to ${P(strat.sig.ci_high, ' pts')}` },
          { label: 'Draws', value: n0(strat.sig.iterations), note: 'the same day always gives the same answer (fixed seed)' },
          { label: 'Chance of a gap this size by luck', value: strat.sig.p < 0.001 ? 'under 0.1%' : `${Math.round(strat.sig.p * 1000) / 10}%`, note: 'two-sided, from the draws' },
        ],
        checks: [{ test: 'The range excludes zero', value: `${P(strat.sig.ci_low, ' pts')} to ${P(strat.sig.ci_high, ' pts')}`, needed: 'the whole range on one side of zero', pass: strat.sig.significant }],
        note: 'A significant gap means it is unlikely to be luck. It does not prove the RM call caused it: RM lists are not random, which is why the comparison is matched on size and recent trend.',
      });
    }
    sections.push({
      title: 'How sure we are',
      facts: [{ label: 'Confidence', value: L.confidence, note: 'high only when 4 or more groups qualify, all of them agree and the gap is more than chance; medium otherwise; low when too few groups qualify' }],
    });
  } else if (laneKey === 'tara_only') {
    sections.push({
      title: 'How TARA\'s own effect is estimated',
      intro: 'Almost every CSP is messaged every day, so there is no group that got nothing to compare with. The only honest reading is the business before and since TARA began messaging, per working day. It is a before-and-after, not a proof.',
      checks: [
        { test: 'An untouched group big enough to compare with', value: `${n0(lanes.neither.csps)} CSPs`, needed: `at least ${MIN_CONTROL} CSPs with no TARA message and no RM call`, pass: Boolean(control) },
      ],
      facts: ba ? [
        { label: 'TARA began messaging', value: ba.first_message, note: 'the first message in the records' },
        { label: 'Data used from', value: ba.data_from, note: 'up to 8 weeks before the first message' },
        { label: 'Working days before', value: String(ba.working_days_before), note: 'Sundays and holidays left out' },
        { label: 'Working days since', value: String(ba.working_days_since) },
        { label: 'Transactions per working day', value: `${n0(ba.txns_per_day_before)} before → ${n0(ba.txns_per_day_since)} since`, note: P(ba.txn_change_pct) },
        { label: 'Enrolments per working day', value: `${ba.enrol_per_day_before} before → ${ba.enrol_per_day_since} since`, note: P(ba.enrol_change_pct) },
      ] : [{ label: 'Before and since', value: 'not enough days', note: 'needs at least 14 working days both before and since TARA began' }],
      formula: ba ? `Change = (${n0(ba.txns_per_day_since)} − ${n0(ba.txns_per_day_before)}) ÷ ${n0(ba.txns_per_day_before)} = ${P(ba.txn_change_pct)}` : undefined,
      table: undefined,
      note: ba && ba.txn_change_pct !== null
        ? `Rule: a rise of ${BEFORE_AFTER_PCT}% or more is called "helping"; anything less is "not proven". A before-and-after can show a lift but can never show harm, because the market, the season and holidays move the numbers too, so it never says "working against". Result: ${ba.txn_change_pct >= BEFORE_AFTER_PCT ? 'helping' : 'no visible lift'}.`
        : 'No before-and-after is possible yet, so there is no verdict.',
    });
    if (ba && ba.sig) {
      const nat = ba.natural; const sl = ba.slumps;
      sections.push({
        title: 'Is it more than chance? Is it more than the business\'s own swings?',
        intro: 'Three tests, each from the same daily numbers. The first asks whether the change is more than day-to-day noise. The second asks whether it is bigger than the swings the business made on its own before TARA began. The third asks what the change is if the weeks that look like festival slumps are left out.',
        facts: [
          { label: 'Change found', value: P(ba.txn_change_pct), note: 'transactions per working day, since against before' },
          { label: 'Range in 95 of 100 draws', value: `${P(ba.sig.ci_low)} to ${P(ba.sig.ci_high)}`, note: `working days drawn again at random ${n0(ba.sig.iterations)} times` },
          ...(nat ? [{ label: 'Biggest fortnight-to-fortnight swing before TARA', value: `${nat.max_abs}%`, note: `${nat.changes.map((c) => `${c.from} to ${c.to}: ${P(c.pct)}`).join('; ')}` }] : []),
          ...(sl ? [{ label: 'Weeks that look like a slump', value: sl.weeks.length ? sl.weeks.map((w) => `${w.week} (${n0(w.per_working_day)} a day against a typical ${n0(w.typical)})`).join('; ') : 'none found', note: sl.weeks.length ? 'below 80% of the typical week; likely festivals or holidays counted as working days' : undefined }] : []),
          ...(sl && sl.change_pct_without !== null ? [{ label: 'Change with those weeks left out', value: P(sl.change_pct_without), note: `${sl.days_before} working days before, ${sl.days_since} since` }] : []),
        ],
        checks: [
          { test: 'More than day-to-day noise', value: `${P(ba.sig.ci_low)} to ${P(ba.sig.ci_high)}`, needed: 'the whole range on one side of zero', pass: ba.sig.significant },
          ...(nat ? [{ test: 'Bigger than the business\'s own swings', value: `${P(ba.txn_change_pct)} against swings up to ${nat.max_abs}%`, needed: 'a change larger than the biggest swing before TARA', pass: Math.abs(ba.txn_change_pct) > nat.max_abs }] : []),
          ...(sl && sl.change_pct_without !== null ? [{ test: 'Holds without the slump weeks', value: P(sl.change_pct_without), needed: 'the same direction as the full change', pass: Math.sign(sl.change_pct_without) === Math.sign(ba.txn_change_pct) && sl.change_pct_without !== 0 }] : []),
        ],
        note: 'Passing all three would still not prove that TARA caused the change, because nothing was left untouched to compare with. Failing them says the change cannot be told apart from ordinary movement.',
      });
    }
    const ctxSec = contextSection(ba);
    if (ctxSec) sections.push(ctxSec);
    sections.push({
      title: 'How sure we are',
      facts: [{ label: 'Confidence', value: L.confidence, note: control ? 'an untouched group of enough CSPs exists as a cross-check, so medium' : 'there is no untouched group, so the market cannot be separated from TARA' }],
    });
  } else {
    sections.push({
      title: 'Why this group cannot be judged',
      checks: [
        { test: 'Enough CSPs to stand on their own', value: n0(L.csps), needed: `at least ${MIN_CONTROL}`, pass: L.csps >= MIN_CONTROL },
        { test: 'Active before the window', value: L.dormant_share === null ? 'n/a' : `${100 - L.dormant_share}% were not near-inactive`, needed: 'most CSPs clearly active, so a change is not a few transactions', pass: L.dormant_share === null ? null : L.dormant_share < 50 },
      ],
      note: laneKey === 'neither'
        ? `These CSPs got no TARA message and no RM call${L.dormant_share !== null && L.dormant_share >= 50 ? ', but most of them were near-inactive, so a change of a few transactions looks huge and they are not a clean "no treatment" group' : `, but there are only ${n0(L.csps)} of them, so a change in a handful of transactions looks large`}. The verdict is always "cannot tell".`
        : 'Too few CSPs, and RM lists favour a particular kind of CSP, so no fair comparison exists. The verdict is always "cannot tell".',
    });
  }
  return sections;
}

const J_VERDICT_TEXT = (strat) => {
  const e = strat.txn_pts; const agree = strat.consistent / strat.used >= 0.6; const real = Boolean(strat.sig && strat.sig.significant);
  return e >= EFFECT_PTS && agree && real ? 'helping (the RM call adds a clear lift that is more than chance)' : e <= -EFFECT_PTS && agree && real ? 'working against (CSPs with an RM call did clearly worse, more than chance)' : 'not proven (the difference is small, the groups disagree, or it could be chance)';
};

/** How the one-line headline is built. */
function headlineWorking(summary, ba, strat) {
  const ctxSec = contextSection(ba);
  return [
    { title: 'How the headline is built', intro: 'Two different questions are answered by two different methods and then added.',
      facts: [
        { label: 'TARA alone', value: P(summary.tara_pct), note: ba ? `activity per working day since TARA began messaging on ${ba.first_message}, against the weeks before (a before-and-after)` : 'not available: too few working days before and since' },
        { label: 'An RM call on top', value: P(summary.rm_adds_pts, ' pts'), note: strat.used >= 3 ? `how much more CSPs with an RM call changed than matched CSPs with only TARA (${strat.used} size and trend groups)` : 'not available: too few comparable CSPs' },
        { label: 'TARA + RM', value: P(summary.tara_rm_pct), note: summary.tara_pct !== null && summary.rm_adds_pts !== null ? `${P(summary.tara_pct)} + (${P(summary.rm_adds_pts, ' pts')}) = ${P(summary.tara_rm_pct)}` : 'needs both parts' },
      ],
      note: 'One is a percentage change and the other is a gap in percentage points between matched groups, so adding them is a rough guide, not an exact total. Neither is an experiment: the market, the season and holidays move the numbers too.' },
    { title: 'Is it more than chance?', intro: 'Each part of the headline is tested against luck by drawing the data again at random 1,000 times (fixed seed, so the same day gives the same answer). The range is where the figure lands in 95 of 100 draws.',
      facts: [
        { label: 'TARA alone', value: ba && ba.sig ? `${P(ba.sig.ci_low)} to ${P(ba.sig.ci_high)}` : 'not tested', note: ba && ba.sig ? (ba.sig.significant ? 'the range excludes zero: more than day-to-day noise' : 'the range includes zero: could be ordinary day-to-day noise') : 'no before-and-after' },
        { label: 'An RM call on top', value: strat.sig ? `${P(strat.sig.ci_low, ' pts')} to ${P(strat.sig.ci_high, ' pts')}` : 'not tested', note: strat.sig ? (strat.sig.significant ? 'the range excludes zero: more than luck' : 'the range includes zero: could be luck') : 'too few comparable CSPs' },
      ],
      note: 'A figure whose range includes zero cannot be told apart from no effect, whatever its sign.' },
    ...(ctxSec ? [ctxSec] : []),
  ];
}

function compute(db, businessId, { nowMs = Date.now() } = {}) {
  const asOf = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d;
  if (!asOf) return { available: false, reason: 'No daily numbers have arrived yet.' };
  const holidays = holidaysOf(db, businessId);
  const spans = judgeSpans(db, businessId, asOf, holidays);
  const window = { mode: spans.mode, pre: spans.pre, post: spans.post, pre_days: spanDays(spans.pre[0], spans.pre[1]), post_days: spanDays(spans.post[0], spans.post[1]),
    text: spans.mode === 'from_start_month' ? `${dayWords(spans.post[0])} to ${dayWords(spans.post[1])} (${spanDays(spans.post[0], spans.post[1])} days) against ${spans.baseline_month}, the month TARA began` : `the last ${WINDOW} days against the ${WINDOW} days before` };
  CUR = { pre_days: window.pre_days, post_days: window.post_days, pre_label: spans.mode === 'from_start_month' ? spans.baseline_month : `the ${WINDOW} days before`, post_label: spans.mode === 'from_start_month' ? `${dayWords(spans.post[0])} to ${dayWords(spans.post[1])}` : `the last ${WINDOW} days` };
  const { post, pre, pre2, csps, wd } = gather(db, businessId, asOf, holidays, spans);
  if (csps.length < 20) return { available: false, reason: 'Too few CSPs with daily numbers to judge anything.' };

  const net = agg(csps); const netTxn = pct(net.txns_post, net.txns_pre); const netEnrol = pct(net.enrol_post, net.enrol_pre);
  const lanes = {};
  for (const lane of LANES) {
    const rows = csps.filter((c) => c.lane === lane);
    const a = agg(rows);
    const chg = pct(a.txns_post, a.txns_pre); const echg = pct(a.enrol_post, a.enrol_pre);
    const dormant = rows.filter((c) => c.tpre < 5).length;
    lanes[lane] = { lane, name: LANE_NAME[lane], ...a, share_of_csps: Math.round((rows.length / csps.length) * 1000) / 10, share_of_txns: net.txns_post ? Math.round((a.txns_post / net.txns_post) * 1000) / 10 : null,
      txn_change_pct: chg, enrol_change_pct: echg, adv_txn_pts: pts(chg, netTxn), adv_enrol_pts: pts(echg, netEnrol),
      avg_msgs: rows.length ? Math.round((sum(rows, 'msgs') / rows.length) * 10) / 10 : 0, avg_rm_plans: rows.length ? Math.round((sum(rows, 'rm_planned') / rows.length) * 10) / 10 : 0,
      rm_recorded_share: sum(rows, 'rm_planned') ? Math.round((sum(rows, 'rm_recorded') / sum(rows, 'rm_planned')) * 1000) / 10 : null,
      dormant_share: rows.length ? Math.round((dormant / rows.length) * 1000) / 10 : null, avg_pre_txns: rows.length ? Math.round(a.txns_pre / rows.length) : 0, movers: movers(rows) };
  }
  const seed = parseInt(String(asOf).replace(/-/g, ''), 10) || 1; // the same day always gives the same interval
  const strat = stratified(csps);
  strat.sig = strat.used >= 3 ? significance.bootstrapRmEffect(strat.__raw || [], { seed }) : null;
  const ba = beforeAfter(db, businessId, asOf, holidays, seed);
  const era = eras(db, businessId, asOf, holidays, seed, lanes.rm_only);
  const groups = groupsFor(csps, lanes, strat, netTxn, netEnrol);
  const netAvg = Math.round(net.txns_pre / csps.length);

  // ---- the judgements ----
  const J = {};
  const rm = lanes.tara_rm; const ai = lanes.tara_only;

  // TARA + RM: judged by what the RM call adds over the same CSPs without it
  {
    const reasons = [];
    let verdict = 'unknown'; let confidence = 'low';
    if (strat.used >= 3 && strat.txn_pts !== null) {
      const e = strat.txn_pts;
      const real = Boolean(strat.sig && strat.sig.significant); // more than chance
      verdict = e >= EFFECT_PTS && strat.consistent / strat.used >= 0.6 && real ? 'helping' : e <= -EFFECT_PTS && strat.consistent / strat.used >= 0.6 && real ? 'against' : 'no_effect';
      confidence = strat.used >= 4 && strat.consistent === strat.used && real ? 'high' : 'medium';
      reasons.push({ tone: verdict === 'helping' ? 'good' : verdict === 'against' ? 'bad' : 'mute', title: 'What the RM call adds', text: `Among CSPs of the same size and recent history, those also on an RM's list changed ${sgn(e)} points more in transactions than CSPs that only had TARA${strat.enrol_pts !== null ? ` (${sgn(strat.enrol_pts)} points in enrolments)` : ''}. Groups are CSPs of the same size that were, or were not, already slipping, so a CSP picked because it had dropped is compared with similar dropped CSPs. The sign is the same in ${strat.consistent} of ${strat.used} groups. ${strat.bands.map((u) => `size ${u.band}${u.slipping ? ', already slipping' : ''}: ${sgn(u.rm_chg)}% with the RM against ${sgn(u.ai_chg)}% without (${u.with_rm} and ${u.without} CSPs)`).join('; ')}.` });
    } else {
      reasons.push({ tone: 'mute', title: 'Not enough to compare', text: `A fair comparison needs at least ${MIN_GROUP} CSPs with and without an RM call in the same size and recent-history group, in at least 3 groups. Only ${strat.used} group${strat.used === 1 ? '' : 's'} qualify.` });
    }
    if (strat.sig) reasons.push({ tone: strat.sig.significant ? 'good' : 'mute', title: 'Is it more than chance?', text: `Re-drawing the CSPs at random ${strat.sig.iterations.toLocaleString('en-IN')} times, the gap would land between ${sgn(strat.sig.ci_low)} and ${sgn(strat.sig.ci_high)} points in 95 of every 100 draws. ${strat.sig.significant ? 'That range does not include zero, so the gap is more than luck within this data.' : 'That range includes zero, so with this many CSPs the gap could be luck, and no lift is claimed.'}` });
    reasons.push({ tone: 'mute', title: 'What happened to them', text: `${n0(rm.csps)} CSPs (${rm.share_of_csps}% of all) got messages and were on an RM list. Their transactions went ${n0(rm.txns_pre)} to ${n0(rm.txns_post)} (${sgn(rm.txn_change_pct)}%) against ${sgn(netTxn)}% for the whole network, and enrolments ${sgn(rm.enrol_change_pct)}% against ${sgn(netEnrol)}%.` });
    reasons.push({ tone: 'warn', title: 'What could make this misleading', text: `RM lists are not random: they favour CSPs with the most money at stake and those SBI counts inactive. These CSPs averaged ${n0(rm.avg_pre_txns)} transactions in the baseline period against ${n0(ai.avg_pre_txns)} for TARA-alone CSPs, which is why the comparison is made between CSPs of the same size and recent history. A planned call is counted as a call that went, but RMs have recorded an outcome for only ${rm.rm_recorded_share === null ? 'n/a' : `${rm.rm_recorded_share}%`} of them.` });
    J.tara_rm = { verdict, confidence, headline: verdict === 'unknown' ? `${LANE_NAME.tara_rm}: not enough CSPs in matching size groups to say what the RM adds.` : `${LANE_NAME.tara_rm}: an RM call on top of TARA is ${verdict === 'helping' ? 'adding about' : verdict === 'against' ? 'associated with' : 'showing no clear difference, about'} ${sgn(strat.txn_pts)} points in transactions.`, reasons };
  }

  // TARA alone: before-and-after, with a control only when an untouched group is big enough
  {
    const reasons = [];
    let verdict = 'unknown'; let confidence = 'low';
    const control = lanes.neither.csps >= MIN_CONTROL ? lanes.neither : null;
    if (ba && ba.txn_change_pct !== null) {
      // a before-and-after can show a lift, but it cannot show harm: the market and the season move too. Only a control group can call something working against.
      verdict = ba.txn_change_pct >= BEFORE_AFTER_PCT && ba.sig && ba.sig.ci_low > 0 ? 'helping' : 'no_effect';
      reasons.push({ tone: verdict === 'helping' ? 'good' : ba.txn_change_pct <= -BEFORE_AFTER_PCT ? 'bad' : 'mute', title: 'Before and since TARA began messaging', text: `TARA's messages began on ${ba.first_message}. Per working day the business did ${n0(ba.txns_per_day_before)} transactions in the ${ba.working_days_before} working days before and ${n0(ba.txns_per_day_since)} in the ${ba.working_days_since} since (${sgn(ba.txn_change_pct)}%); enrolments ${ba.enrol_per_day_before} a day before and ${ba.enrol_per_day_since} since (${sgn(ba.enrol_change_pct)}%).` });
      if (ba.sig) reasons.push({ tone: ba.sig.significant ? 'good' : 'mute', title: 'Is it more than chance?', text: `Re-drawing the working days at random ${ba.sig.iterations.toLocaleString('en-IN')} times, the change in the average working day would land between ${sgn(ba.sig.ci_low)}% and ${sgn(ba.sig.ci_high)}% in 95 of every 100 draws. ${ba.sig.significant ? 'The range does not include zero, so the change is not just day-to-day noise' : 'The range includes zero, so the change could be ordinary day-to-day noise'}${ba.natural ? `. Before TARA, the business moved by up to ${ba.natural.max_abs}% from one fortnight to the next on its own.` : '.'}` });
      if (ba.slumps && ba.slumps.weeks.length) reasons.push({ tone: 'warn', title: 'Weeks that look like a slump', text: `${ba.slumps.weeks.length} week${ba.slumps.weeks.length === 1 ? '' : 's'} had under 80% of the typical week's transactions (${ba.slumps.weeks.map((w) => w.week).join(', ')}), which looks like festivals or holidays that are counted as normal working days. ${ba.slumps.change_pct_without === null ? '' : `With those weeks left out the change is ${sgn(ba.slumps.change_pct_without)}%.`}` });
    } else reasons.push({ tone: 'mute', title: 'No before-and-after', text: 'There are not enough working days of daily numbers both before and since TARA began messaging.' });
    reasons.push({ tone: 'mute', title: 'What happened to them', text: `${n0(ai.csps)} CSPs (${ai.share_of_csps}% of all) got only TARA: messages${ai.avg_msgs ? `, ${ai.avg_msgs} each in the judged ${CUR.post_days} days` : ''}, no RM call. Their transactions went ${n0(ai.txns_pre)} to ${n0(ai.txns_post)} (${sgn(ai.txn_change_pct)}%) against ${sgn(netTxn)}% for the whole network; enrolments ${sgn(ai.enrol_change_pct)}% against ${sgn(netEnrol)}%.` });
    if (control) {
      confidence = 'medium';
      reasons.push({ tone: 'mute', title: 'The untouched group', text: `${control.csps} CSPs had no TARA message and no RM call; their transactions moved ${sgn(control.txn_change_pct)}%. ${control.dormant_share}% of them were already near-inactive, so they are not a clean comparison either.` });
    } else {
      reasons.push({ tone: 'warn', title: 'Why TARA\'s own effect cannot be proved', text: `${n0(lanes.neither.csps + lanes.rm_only.csps)} of ${n0(csps.length)} CSPs (${Math.round(((lanes.neither.csps + lanes.rm_only.csps) / csps.length) * 100)}%) got no TARA message, and ${lanes.neither.dormant_share === null ? 'most' : `${lanes.neither.dormant_share}% of those`} were already near-inactive. With almost everyone messaged every day there is no untouched group to compare with, so the best available reading is the business before and since, which also contains the market, the season and the holidays.` });
    }
    J.tara_only = { verdict, confidence, headline: ba && ba.txn_change_pct !== null ? `${LANE_NAME.tara_only}: per working day, transactions are ${sgn(ba.txn_change_pct)}% since TARA began messaging on ${ba.first_message}. A before-and-after, not proof.` : `${LANE_NAME.tara_only}: no way yet to separate TARA from the market.`, reasons };
  }

  // RM alone and neither: too small to judge, and said so
  for (const lane of ['rm_only', 'neither']) {
    const L = lanes[lane];
    const small = L.csps < MIN_CONTROL;
    const reasons = [{ tone: 'mute', title: 'What happened to them', text: `${n0(L.csps)} CSPs (${L.share_of_csps}% of all). Transactions ${n0(L.txns_pre)} to ${n0(L.txns_post)} (${sgn(L.txn_change_pct)}%) against ${sgn(netTxn)}% for the whole network.` }];
    reasons.push({ tone: 'warn', title: small ? 'Too few to judge' : 'Not a clean comparison', text: lane === 'neither' ? `${L.dormant_share === null ? 'Most' : `${L.dormant_share}%`} of these CSPs had almost no activity before, so a change in a handful of transactions looks large. They are the closest thing to an untouched group, and the group is too small and too different to credit or blame TARA from.` : `These CSPs were on an RM list but got no TARA message in the window, which is rare (messages go to almost everyone), so this is a handful of unusual cases.` });
    J[lane] = { verdict: 'unknown', confidence: 'low', headline: `${LANE_NAME[lane]} (${L.csps} CSPs): too few and too different to judge.`, reasons };
  }

  // the one-line answer: what TARA alone and TARA + RM are each estimated to do
  const taraPct = ba && ba.txn_change_pct !== null ? ba.txn_change_pct : null;
  const rmAdd = strat.txn_pts;
  const summary = {
    tara_pct: taraPct, rm_adds_pts: rmAdd, tara_rm_pct: taraPct !== null && rmAdd !== null ? Math.round((taraPct + rmAdd) * 10) / 10 : null,
    sentence: `${taraPct !== null ? `Since TARA began messaging, activity per working day is ${sgn(taraPct)}%.` : 'TARA\'s own effect cannot be separated yet.'} ${rmAdd !== null ? `An RM call on top of TARA is worth about ${sgn(rmAdd)} points.` : 'What an RM call adds cannot be separated yet.'} ${taraPct !== null && rmAdd !== null ? `So TARA alone is about ${sgn(taraPct)}% and TARA with an RM about ${sgn(Math.round((taraPct + rmAdd) * 10) / 10)}%.` : ''}`.trim(),
    caution: 'These are estimates from before-and-after and size-matched comparisons, not an experiment. The market, the season and holidays move the numbers too.',
  };
  summary.working = headlineWorking(summary, ba, strat);
  summary.v = 8;
  summary.thresholds = { chance_draws: significance.ITERS, chance_level: significance.LEVEL, window_days: CUR.post_days, min_group: MIN_GROUP, min_control: MIN_CONTROL, effect_pts: EFFECT_PTS, before_after_pct: BEFORE_AFTER_PCT };

  // the verdict in one plain sentence, with the numbers, for the card of each group
  const plain = {};
  {
    const e = strat.txn_pts; const sg = strat.sig;
    plain.tara_rm = J.tara_rm.verdict === 'unknown' ? 'Too few comparable CSPs to say what an RM call adds.'
      : J.tara_rm.verdict === 'helping' ? `An RM call on top of TARA adds ${sgn(e)} points over matched CSPs (range ${sgn(sg.ci_low)} to ${sgn(sg.ci_high)}), more than chance.`
        : J.tara_rm.verdict === 'against' ? `CSPs with an RM call did ${sgn(e)} points worse than matched CSPs (range ${sgn(sg.ci_low)} to ${sgn(sg.ci_high)}), more than chance.`
          : `Against matched CSPs the RM call shows ${sgn(e)} points, but the range ${sg ? `(${sgn(sg.ci_low)} to ${sgn(sg.ci_high)}) ` : ''}includes zero, so it could be luck. Neither a benefit nor a harm is shown.`;
    plain.tara_only = !ba || ba.txn_change_pct === null ? 'No before-and-after yet, so TARA alone cannot be judged.'
      : J.tara_only.verdict === 'helping' ? `Up ${sgn(ba.txn_change_pct)}% per working day since TARA began, more than ordinary ups and downs.`
        : `${sgn(ba.txn_change_pct)}% per working day since TARA began${ba.sig ? ` (range ${sgn(ba.sig.ci_low)}% to ${sgn(ba.sig.ci_high)}%)` : ''}${ba.natural ? `; the business swings up to ${ba.natural.max_abs}% on its own` : ''}. This cannot be pinned on TARA or ruled out.`;
    for (const k of ['rm_only', 'neither']) plain[k] = `Only ${n0(lanes[k].csps)} CSP${lanes[k].csps === 1 ? '' : 's'} (${MIN_CONTROL}+ are needed), so the percentage is a handful of transactions. Not judged.`;
  }

  return {
    available: true, as_of: asOf, computed_at: nowMs, window_days: CUR.post_days, window, post, pre, working_days: wd, summary,
    network: { ...agg(csps), txn_change_pct: netTxn, enrol_change_pct: netEnrol, avg_pre_txns: netAvg },
    lanes: LANES.map((l) => ({ ...lanes[l], verdict: J[l].verdict, confidence: J[l].confidence, headline: J[l].headline, plain: plain[l], reasons: J[l].reasons, working: workingFor(l, { wd, lanes: Object.fromEntries(LANES.map((k) => [k, { ...lanes[k], confidence: J[k].confidence }])), strat, ba, post, pre, pre2, csps, netTxn, netEnrol, net, control: lanes.neither.csps >= MIN_CONTROL ? lanes.neither : null }) })),
    before_after: ba, stratified: strat, eras: era, groups,
    assumptions: [
      'A CSP on an RM\'s call list is counted as called. RMs have recorded an outcome for only a small share of planned calls, so this is generous to the RM lane.',
      'A message sent or a Login Day call handed over counts as TARA touching the CSP.',
      `Each judgement compares ${window.text}, and is rewritten every day.`,
    ],
  };
}

/** Rewritten daily: one row per lane for the latest day of data, so the verdict and its reasons can be read now and looked back at. */
function refresh(db, businessId, { nowMs = Date.now() } = {}) {
  const r = compute(db, businessId, { nowMs });
  if (!r.available) return { saved: 0, reason: r.reason };
  const up = db.prepare(`INSERT INTO impact_daily (business_id, as_of, lane, csps, txns_pre, txns_post, enrol_pre, enrol_post, adv_txn_pts, adv_enrol_pts, verdict, confidence, headline, detail, computed_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON CONFLICT (business_id, as_of, lane) DO UPDATE SET csps = excluded.csps, txns_pre = excluded.txns_pre, txns_post = excluded.txns_post, enrol_pre = excluded.enrol_pre,
                           enrol_post = excluded.enrol_post, adv_txn_pts = excluded.adv_txn_pts, adv_enrol_pts = excluded.adv_enrol_pts, verdict = excluded.verdict, confidence = excluded.confidence,
                           headline = excluded.headline, detail = excluded.detail, computed_at = excluded.computed_at`);
  db.exec('SAVEPOINT impact_refresh');
  try {
    for (const l of r.lanes) up.run(businessId, r.as_of, l.lane, l.csps, l.txns_pre, l.txns_post, l.enrol_pre, l.enrol_post, l.adv_txn_pts, l.adv_enrol_pts, l.verdict, l.confidence, l.headline, JSON.stringify({ ...l, headline: undefined }), nowMs);
    up.run(businessId, r.as_of, 'network', r.network.csps, r.network.txns_pre, r.network.txns_post, r.network.enrol_pre, r.network.enrol_post, null, null, 'unknown', 'high', r.summary.sentence,
      JSON.stringify({ summary: r.summary, network: r.network, before_after: r.before_after, stratified: r.stratified, eras: r.eras, groups: r.groups, window: r.window, assumptions: r.assumptions, post: r.post, pre: r.pre }), nowMs);
    db.exec('RELEASE impact_refresh');
  } catch (e) { db.exec('ROLLBACK TO impact_refresh; RELEASE impact_refresh'); throw e; }
  return { saved: r.lanes.length + 1, as_of: r.as_of };
}

/** What the page shows: today's judgement, and how each lane's reading has moved day by day. */
function overview(db, businessId, { nowMs = Date.now() } = {}) {
  const latest = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId).d;
  const stored = latest ? db.prepare('SELECT MAX(as_of) AS a FROM impact_daily WHERE business_id = ?').get(businessId).a : null;
  // a saved day is rewritten when it predates the working, or when weather history has arrived since it was saved
  const hasWorking = (() => {
    try {
      const row = db.prepare("SELECT detail FROM impact_daily WHERE business_id = ? AND as_of = ? AND lane = 'network'").get(businessId, stored);
      if (!row) return false;
      const prev = JSON.parse(row.detail);
      if (!(prev.summary.v >= 8)) return false;
      let hasRain = false;
      try { hasRain = Boolean(db.prepare('SELECT 1 FROM area_weather LIMIT 1').get()); } catch { /* no weather tables yet */ }
      return !hasRain || !prev.before_after || Boolean(prev.before_after.context && prev.before_after.context.weather);
    } catch { return false; }
  })();
  if (latest && (stored !== latest || !hasWorking)) refresh(db, businessId, { nowMs }); // the first look after new daily numbers arrive (or after the working was added) writes the day's judgement
  const asOf = db.prepare('SELECT MAX(as_of) AS a FROM impact_daily WHERE business_id = ?').get(businessId).a;
  if (!asOf) return { available: false, reason: 'No daily numbers have arrived yet, so there is nothing to judge.' };
  const rows = db.prepare('SELECT * FROM impact_daily WHERE business_id = ? AND as_of = ?').all(businessId, asOf);
  const net = rows.find((r) => r.lane === 'network');
  const nd = JSON.parse(net.detail);
  const history = db.prepare("SELECT as_of, lane, adv_txn_pts, verdict, txns_pre, txns_post FROM impact_daily WHERE business_id = ? AND lane <> 'network' ORDER BY as_of").all(businessId)
    .map((h) => ({ as_of: h.as_of, lane: h.lane, adv_txn_pts: h.adv_txn_pts, verdict: h.verdict, change_pct: pct(h.txns_post, h.txns_pre) }));
  return {
    available: true, as_of: asOf, computed_at: net.computed_at, window_days: (nd.window && nd.window.post_days) || WINDOW, window: nd.window || null, post: nd.post, pre: nd.pre, summary: nd.summary, network: nd.network, before_after: nd.before_after, eras: nd.eras || null, groups: nd.groups || null, assumptions: nd.assumptions,
    lanes: LANES.map((l) => { const r = rows.find((x) => x.lane === l); const d = JSON.parse(r.detail); return { ...d, lane: l, name: LANE_NAME[l], verdict: r.verdict, confidence: r.confidence, headline: r.headline }; }),
    history,
  };
}

module.exports = { compute, refresh, overview, stratified, eras, LANES, LANE_NAME };
