'use strict';

// Catchment: widening the area each CSP serves. Our CSPs hold camps in the area of a nearby CSP (another bank's or company's point)
// to win that area's customers: new accounts, insurance, pension, Aadhaar cash.
//
//   nearby_point  the field's list: our CSP -> a nearby point (village, pincode, km), imported from Excel/CSV
//   csp_camp      the camps planned from it, and what each camp brought (recorded by the RM)
//
// Who uses it: the RM plan (camps of the day and of tomorrow, so the RM calls the CSP the day before and in the evening),
// the Workspace agent (the `catchment` lookup, whenever someone asks how to grow), and scripts/camps/build_camp_plan.js (import + Excel).
// Planning rules: weak CSPs first (well below the typical CSP, or closed most days), nearest places first, at most `perCspWeek`
// camps per CSP per week with a free day between two, at most `perRmDay` per RM per day, Sundays and holidays skipped.

const { randomUUID } = require('node:crypto');
const cal = require('../jobs/rmPlan/calendar');

const DEFAULTS = { weeks: 2, perCspWeek: 2, perRmDay: 4 };
const NO_RM = '(no RM in Calling Sheet)';
const up = (s) => String(s || '').trim().toUpperCase();

function loadOurs(db, businessId) {
  const csp = new Map(db.prepare(`
    SELECT m.external_ref AS code, m.full_name AS name, m.phone_e164 AS phone, m.whatsapp_opt_in AS wa, m.rm_name AS rm, m.dc_name AS dc
    FROM micro_entrepreneur m WHERE m.business_id = ? AND m.deleted_at IS NULL`).all(businessId).map((r) => [up(r.code), r]));
  let last = null; const perf = new Map();
  try {
    last = db.prepare('SELECT MAX(date) AS d FROM src_daily WHERE business_id = ?').get(businessId)?.d || null;
    if (last) {
      for (const r of db.prepare(`
        SELECT code, SUM(txn_count) AS txns, SUM(txn_count > 0) AS days, SUM(pmjdy) AS pmjdy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby, SUM(apy) AS apy
        FROM src_daily WHERE business_id = ? AND date > date(?, '-30 day') GROUP BY code`).all(businessId, last)) perf.set(up(r.code), r);
    }
  } catch { /* no daily file yet: every CSP counts as weak */ }
  const txns = [...perf.values()].map((p) => p.txns).filter((t) => t > 0).sort((a, b) => a - b);
  const median = txns.length ? txns[Math.floor(txns.length / 2)] : 0;
  let holidays = new Map();
  try { holidays = new Map(db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ?').all(businessId).map((h) => [h.date, h.name])); } catch { /* none declared */ }
  return { csp, perf, median, last, holidays };
}

/** weak = well below the typical CSP or not open most days: it needs the new customers most, so it camps first */
function standing(p, median) {
  if (!p || !p.txns) return { group: 'weak', why: 'no transactions in the last 30 days' };
  if (p.txns < median * 0.5) return { group: 'weak', why: `${p.txns} transactions in 30 days, typical CSP ${median}` };
  if (p.days < 15) return { group: 'weak', why: `open only ${p.days} of the last 30 days` };
  return { group: 'strong', why: `${p.txns} transactions in 30 days (typical ${median}), open ${p.days} days` };
}

/** what to offer at the camp: the schemes this CSP has done least of lately first */
function pushList(p) {
  const items = [
    ['New accounts (PMJDY)', 'नए खाते (जन-धन)', p?.pmjdy || 0],
    ['Life insurance (PMJJBY)', 'जीवन बीमा (PMJJBY)', p?.pmjjby || 0],
    ['Accident insurance (PMSBY)', 'दुर्घटना बीमा (PMSBY)', p?.pmsby || 0],
    ['Pension (APY)', 'पेंशन (APY)', p?.apy || 0],
  ].sort((a, b) => a[2] - b[2]);
  return { en: [...items.map((i) => i[0]), 'Aadhaar cash withdrawal and deposit'].join(', '), hi: [...items.map((i) => i[1]), 'आधार से पैसा निकालना-जमा'].join(', ') };
}

/** the list rows matched to our CSPs: { sites, notMatched } (nothing is written) */
function buildSites(ours, rows) {
  const sites = []; const notMatched = []; const seen = new Set();
  for (const r of rows) {
    const code = up(r.our ?? r.external_ref);
    const c = ours.csp.get(code);
    if (!c) { notMatched.push({ ...r, reason: 'not one of our CSP codes' }); continue; }
    const place = String(r.village || r.name || r.rivalName || '').trim();
    const key = `${code}|${place.toLowerCase()}|${String(r.pincode || '').trim()}`;
    if (seen.has(key)) { notMatched.push({ ...r, reason: 'same CSP and place already listed' }); continue; }
    seen.add(key);
    const p = ours.perf.get(code);
    const st = standing(p, ours.median);
    sites.push({
      id: r.id || null, code, c, p, group: st.group, why: st.why, rm: c.rm || NO_RM, push: pushList(p),
      name: r.name ?? r.rivalName ?? '', org: r.org ?? r.rivalOrg ?? '', village: r.village || '', pincode: r.pincode || '',
      km: Number.isFinite(Number(r.km)) && Number(r.km) > 0 ? Number(r.km) : null, notes: r.notes || '',
    });
  }
  return { sites, notMatched };
}

/** lay the camps out on working days. `taken` = camps already planned/held: they count against the same limits. Pure. */
function schedule(sites, { start, weeks = DEFAULTS.weeks, perCspWeek = DEFAULTS.perCspWeek, perRmDay = DEFAULTS.perRmDay, holidays = new Map(), taken = [] }) {
  const days = [];
  let d = start;
  while (days.length < weeks * 6) { if (cal.dayStatus(d, holidays).working) days.push(d); d = cal.addDays(d, 1); }
  const weekOf = (day) => Math.floor(days.indexOf(day) / 6);
  const rmDay = new Map(); const cspWeek = new Map(); const cspDays = new Map();
  const book = (code, rm, day) => {
    const w = weekOf(day);
    if (w >= 0) cspWeek.set(`${code}|${w}`, (cspWeek.get(`${code}|${w}`) || 0) + 1);
    rmDay.set(`${rm}|${day}`, (rmDay.get(`${rm}|${day}`) || 0) + 1);
    if (!cspDays.has(code)) cspDays.set(code, []);
    cspDays.get(code).push(day);
  };
  for (const t of taken) book(up(t.external_ref), t.rm_name || NO_RM, t.camp_date);
  const byCsp = new Map();
  for (const s of sites) { if (!byCsp.has(s.code)) byCsp.set(s.code, []); byCsp.get(s.code).push(s); }
  for (const list of byCsp.values()) list.sort((a, b) => (a.km ?? 99) - (b.km ?? 99));
  const order = [...byCsp.keys()].sort((a, b) => {
    const A = byCsp.get(a)[0]; const B = byCsp.get(b)[0];
    return (A.group === 'weak' ? 0 : 1) - (B.group === 'weak' ? 0 : 1) || (A.km ?? 99) - (B.km ?? 99) || a.localeCompare(b);
  });
  const camps = []; const left = [];
  for (const code of order) {
    for (const s of byCsp.get(code)) {
      const day = days.find((day) => {
        if ((cspWeek.get(`${code}|${weekOf(day)}`) || 0) >= perCspWeek) return false;
        if ((rmDay.get(`${s.rm}|${day}`) || 0) >= perRmDay) return false;
        return !(cspDays.get(code) || []).some((x) => Math.abs(Date.parse(x) - Date.parse(day)) < 2 * 86400e3); // a free day between two camps
      });
      if (!day) { left.push(s); continue; }
      book(code, s.rm, day);
      camps.push({ ...s, date: day });
    }
  }
  camps.sort((a, b) => a.date.localeCompare(b.date) || a.rm.localeCompare(b.rm) || a.code.localeCompare(b.code));
  return { camps, left, days };
}

const HI_DAYS = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
const fmt = (d) => `${d.slice(8)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

/** the CSP's WhatsApp for the day before a camp, in Hindi. shop = the nearby point (a shop or a locality), bank = whose point it is */
function message({ name, shop, pin, bank, push, rm, date }) {
  const where = shop ? `${shop} के पास${pin ? ` (पिन ${pin})` : ''}` : pin ? `पिन ${pin} वाले इलाके` : 'पास वाले इलाके';
  return [
    `नमस्ते ${name || ''} जी 🙏`,
    `${HI_DAYS[cal.dayOfWeek(date)]} ${fmt(date)} को ${where} कैंप लगाइए।${bank ? ` वहाँ ${bank} का CSP पॉइंट है, वहाँ के लोगों को अपने पास लाना है।` : ''}`,
    `कैंप में बताइए: ${push}।`,
    'साथ ले जाएँ: चार्ज किया हुआ डिवाइस, कैश, फॉर्म और बैनर। सुबह 10 से दोपहर 2 बजे तक रहें।',
    `शाम को ${rm && rm !== NO_RM ? rm : 'अपने RM'} जी को बताइए कितने खाते और बीमा हुए।`,
    '— टीम Eko',
  ].join('\n');
}

/** replace the business's list of nearby points, drop camps not yet held, and plan again. Returns what was saved and planned. */
function importAndPlan(db, businessId, rows, { by, nowMs = Date.now(), start, coverage = [], ...opts } = {}) {
  const ours = loadOurs(db, businessId);
  const { sites, notMatched } = buildSites(ours, rows);
  const today = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  const from = start || cal.addDays(today, 1);
  let planned;
  db.exec('BEGIN');
  try {
    db.prepare("DELETE FROM csp_camp WHERE business_id = ? AND status = 'planned' AND camp_date >= ?").run(businessId, from);
    db.prepare('UPDATE csp_camp SET nearby_point_id = NULL WHERE business_id = ?').run(businessId);
    db.prepare('DELETE FROM nearby_point WHERE business_id = ?').run(businessId);
    const ins = db.prepare('INSERT INTO nearby_point (id, business_id, external_ref, name, org, village, pincode, km, notes, imported_at, imported_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const s of sites) { s.id = randomUUID(); ins.run(s.id, businessId, s.code, s.name || null, s.org || null, s.village || null, s.pincode || null, s.km, s.notes || null, nowMs, by || 'unknown'); }
    if (coverage.length) {
      db.prepare('DELETE FROM csp_catchment WHERE business_id = ?').run(businessId);
      const cv = db.prepare('INSERT INTO csp_catchment (business_id, external_ref, district, roster_status, catchment_status, pin, csps_5km, csps_20km, services_20km, nearest_csp_km, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const c of coverage) cv.run(businessId, up(c.id), c.district || null, c.roster || null, c.status || null, c.pin || null, c.csps_5km, c.csps_20km, c.services_20km, c.nearest_csp_km, nowMs);
    }
    const taken = db.prepare('SELECT external_ref, rm_name, camp_date FROM csp_camp WHERE business_id = ? AND camp_date >= ?').all(businessId, from);
    planned = schedule(sites, { ...DEFAULTS, ...opts, start: from, holidays: ours.holidays, taken });
    const add = db.prepare('INSERT INTO csp_camp (id, business_id, nearby_point_id, external_ref, rm_name, camp_date, place, near, km, standing, push, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const c of planned.camps) {
      c.campId = randomUUID();
      add.run(c.campId, businessId, c.id, c.code, c.rm, c.date, [c.village, c.pincode].filter(Boolean).join(', ') || c.name || 'nearby area',
        [c.name, c.org && `(${c.org})`].filter(Boolean).join(' ') || null, c.km, c.group, c.push.en, nowMs, nowMs);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { saved: sites.length, notMatched, ...planned, dailyUpTo: ours.last };
}

/** the camps an RM has to act on for a day: held that day (call in the evening) and the next working day's (call the CSP today) */
function campsForRm(db, businessId, rmName, date) {
  try {
    const ours = loadOurs(db, businessId);
    let next = cal.addDays(date, 1);
    while (!cal.dayStatus(next, ours.holidays).working) next = cal.addDays(next, 1);
    const rows = db.prepare(`
      SELECT c.id, c.external_ref, m.full_name AS csp_name, m.phone_e164 AS phone, c.camp_date, c.place, c.near, c.km, c.standing, c.push, c.status, c.accounts, c.enrolments, c.note
      FROM csp_camp c LEFT JOIN micro_entrepreneur m ON m.business_id = c.business_id AND m.external_ref = c.external_ref AND m.deleted_at IS NULL
      WHERE c.business_id = ? AND c.rm_name = ? AND c.camp_date IN (?, ?) ORDER BY c.camp_date, c.external_ref`).all(businessId, rmName, date, next);
    return {
      today: rows.filter((r) => r.camp_date === date).map((r) => ({ ...r, task: 'Camp today: call the CSP in the evening and note accounts and enrolments.' })),
      tomorrow: rows.filter((r) => r.camp_date === next).map((r) => ({ ...r, task: `Camp on ${fmt(next)}: call the CSP today to confirm cash, charged device, forms and banner.` })),
    };
  } catch { return { today: [], tomorrow: [] }; } // before migration 0116, or no camps: the plan simply has none
}

/** the RM records how a camp went (only the RM's own camps) */
function recordCamp(db, businessId, rmName, { id, status, accounts, enrolments, note }, nowMs = Date.now()) {
  if (!['done', 'skipped', 'planned'].includes(status)) return { error: 'bad status' };
  const n = (v) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.round(Number(v))) || 0);
  const r = db.prepare('UPDATE csp_camp SET status = ?, accounts = ?, enrolments = ?, note = ?, updated_at = ? WHERE id = ? AND business_id = ? AND rm_name = ?')
    .run(status, n(accounts), n(enrolments), note ? String(note).slice(0, 500) : null, nowMs, String(id), businessId, rmName);
  return r.changes ? { ok: true } : { error: 'not found' };
}

/** what the Workspace agent sees: nearby points, camps and what they brought, and weak CSPs with a nearby point but no camp */
function summary(db, businessId, { csp, rm } = {}, nowMs = Date.now()) {
  const today = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  let points; let camps;
  try {
    points = db.prepare('SELECT external_ref, name, org, village, pincode, km, imported_at FROM nearby_point WHERE business_id = ?').all(businessId);
    camps = db.prepare('SELECT external_ref, rm_name, camp_date, place, near, standing, status, accounts, enrolments FROM csp_camp WHERE business_id = ?').all(businessId);
  } catch { return { ready: false, note: 'Catchment tables are not in this database yet.' }; }
  const ours = loadOurs(db, businessId);
  const inScope = (code, r) => (!csp || up(code) === up(csp)) && (!rm || String(r || '').toLowerCase() === String(rm).toLowerCase());
  const P = points.filter((p) => inScope(p.external_ref, ours.csp.get(up(p.external_ref))?.rm));
  const C = camps.filter((c) => inScope(c.external_ref, c.rm_name));
  const done = C.filter((c) => c.status === 'done');
  const withCamp = new Set(C.filter((c) => c.status !== 'skipped').map((c) => up(c.external_ref)));
  const weakNoCamp = [...new Set(P.map((p) => up(p.external_ref)))].filter((code) => !withCamp.has(code) && standing(ours.perf.get(code), ours.median).group === 'weak');
  return {
    ready: true,
    how_to_grow: 'To widen a CSP\'s catchment, it holds camps in the area of a nearby CSP (another bank or company): new accounts, PMJJBY, PMSBY, APY, Aadhaar cash. Weak CSPs camp first. Check with SBI/leaders that the village is not allotted to another SBI CSP.',
    nearby_points: P.length,
    list_imported_at: points.length ? new Date(Math.max(...points.map((p) => p.imported_at))).toISOString() : null,
    camps: { planned: C.filter((c) => c.status === 'planned').length, done: done.length, skipped: C.filter((c) => c.status === 'skipped').length },
    camp_results: { accounts: done.reduce((s, c) => s + (c.accounts || 0), 0), enrolments: done.reduce((s, c) => s + (c.enrolments || 0), 0), camps_with_results: done.filter((c) => c.accounts != null || c.enrolments != null).length },
    next_camps: C.filter((c) => c.status === 'planned' && c.camp_date >= today).sort((a, b) => a.camp_date.localeCompare(b.camp_date)).slice(0, 15),
    weak_csps_with_nearby_point_but_no_camp: weakNoCamp.slice(0, 30),
    points: csp ? P : undefined,
    surroundings: csp ? (() => { try { return db.prepare('SELECT district, catchment_status, pin, csps_5km, csps_20km, services_20km, nearest_csp_km FROM csp_catchment WHERE business_id = ? AND external_ref = ?').get(businessId, up(csp)) || null; } catch { return null; } })() : undefined,
    note: points.length ? null : 'No list of nearby CSPs has been imported yet: ask the field team for it (format: scripts/camps/camp_list_template.xlsx).',
  };
}

// ---- the camp invite in TARA's daily WhatsApp ----
// Template tara_camp_invite_v1 (Hindi, UTILITY). Six slots, never blank: name, day, place, whose point, what to offer, RM.
const INVITE_TEMPLATE = 'नमस्ते {{1}} जी, {{2}} को {{3}} के पास कैंप लगाइए। वहाँ {{4}} का CSP पॉइंट है, वहाँ के लोगों को अपने पास लाना है। कैंप में बताइए: {{5}}। साथ ले जाएँ: चार्ज किया हुआ डिवाइस, कैश, फॉर्म और बैनर। सुबह 10 से दोपहर 2 बजे तक रहें। शाम को {{6}} जी को बताइए कितने खाते और बीमा हुए। धन्यवाद, एको भारत वेंचर्स।';
const one = (v) => String(v == null ? '' : v).split(/\s+/).join(' ').trim();
const PUSH_HI = { 'New accounts (PMJDY)': 'नए खाते (जन-धन)', 'Life insurance (PMJJBY)': 'जीवन बीमा (PMJJBY)', 'Accident insurance (PMSBY)': 'दुर्घटना बीमा (PMSBY)', 'Pension (APY)': 'पेंशन (APY)', 'Aadhaar cash withdrawal and deposit': 'आधार से पैसा निकालना-जमा' };

function inviteFor(row) {
  const shop = one(row.np_name) || one(row.place).replace(/^near\s+/i, '');
  const vars = {
    campName: one(row.full_name) || 'CSP',
    campDay: `${HI_DAYS[cal.dayOfWeek(row.camp_date)]} ${fmt(row.camp_date)}`,
    campPlace: row.np_pincode ? `${shop} (पिन ${one(row.np_pincode)})` : shop || 'पास वाले इलाके',
    campBank: one(row.np_org) || 'दूसरे बैंक',
    campPush: String(row.push || '').split(',').map((x) => PUSH_HI[x.trim()] || x.trim()).filter(Boolean).join(', ') || 'नए खाते और बीमा',
    campRm: one(row.rm_name && row.rm_name !== NO_RM ? row.rm_name : '') || 'अपने RM',
  };
  const order = ['campName', 'campDay', 'campPlace', 'campBank', 'campPush', 'campRm'];
  const text = order.reduce((t, k, i) => t.replace(`{{${i + 1}}}`, vars[k]), INVITE_TEMPLATE);
  return { vars, text };
}

const INVITE_SQL = `
  SELECT c.id, c.camp_date, c.place, c.push, c.rm_name, c.external_ref, m.full_name, m.phone_e164, m.whatsapp_opt_in, np.name AS np_name, np.org AS np_org, np.pincode AS np_pincode
  FROM csp_camp c
  JOIN micro_entrepreneur m ON m.business_id = c.business_id AND m.external_ref = c.external_ref AND m.deleted_at IS NULL
  LEFT JOIN nearby_point np ON np.id = c.nearby_point_id`;

/** today's camp invites (camps on the next working day), each claimed once; rows for the WhatsApp export */
function claimCampInviteRows(db, businessId, dateStr, nowMs = Date.now(), { isBlocked = () => false } = {}) {
  let holidays = new Map();
  try { holidays = new Map(db.prepare('SELECT date, name FROM working_holiday WHERE business_id = ?').all(businessId).map((h) => [h.date, h.name])); } catch { /* none */ }
  let next = cal.addDays(dateStr, 1);
  while (!cal.dayStatus(next, holidays).working) next = cal.addDays(next, 1);
  let due;
  try {
    due = db.prepare(`${INVITE_SQL} WHERE c.business_id = ? AND c.camp_date = ? AND c.status = 'planned' AND c.messaged_at IS NULL ORDER BY c.rm_name, c.external_ref`).all(businessId, next);
  } catch { return []; } // before migration 0117
  const claim = db.prepare('UPDATE csp_camp SET messaged_at = ?, messaged_day = ?, updated_at = ? WHERE id = ? AND messaged_at IS NULL');
  const rows = [];
  for (const r of due) {
    if (!r.phone_e164 || !r.whatsapp_opt_in || isBlocked(r.phone_e164)) continue; // the RM's call covers these
    if (claim.run(nowMs, dateStr, nowMs, r.id).changes !== 1) continue;
    const { vars, text } = inviteFor(r);
    rows.push({ nudge_id: null, name: r.full_name, phone: r.phone_e164, shape: 'camp_invite', message: text, meta: { cspName: r.full_name, cspCode: r.external_ref, ...vars } });
  }
  return rows;
}

/** read-only: invites already claimed on this day (recovery, like the nudges) */
function listCampInvitesClaimed(db, businessId, dateStr) {
  try {
    return db.prepare(`${INVITE_SQL} WHERE c.business_id = ? AND c.messaged_day = ?`).all(businessId, dateStr).map((r) => {
      const { vars, text } = inviteFor(r);
      return { nudge_id: null, name: r.full_name, phone: r.phone_e164, shape: 'camp_invite', message: text, meta: { cspName: r.full_name, cspCode: r.external_ref, ...vars } };
    });
  } catch { return []; }
}

module.exports = { DEFAULTS, NO_RM, loadOurs, standing, pushList, buildSites, schedule, message, importAndPlan, campsForRm, recordCamp, summary, fmt, INVITE_TEMPLATE, inviteFor, claimCampInviteRows, listCampInvitesClaimed };
