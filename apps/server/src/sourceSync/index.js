'use strict';

// The daily source sync. Once a day, at one fixed time, TARA copies everything the rack's daily database holds into tables of its own
// (migration 0079: src_*), checks it against SBI's official scheme report, and makes its own partner list agree with it. What it did,
// and everything that did not agree, is written down (source_sync_run / source_sync_issue) so nothing drifts quietly.
//
// What the sync CHANGES in TARA's partner list (and only for a business that owns this database, i.e. its partners are in it):
//   * a CSP in the daily database that TARA does not have      -> added (active, with NO consent to be contacted, so nothing is sent to them)
//   * a CSP whose RM differs and the database names an RM      -> the RM is updated
//   * a partner whose "code" is not a CSP code at all (test or junk rows) -> made inactive (reversible, never deleted)
//   * a partner with no phone, where the database has a valid one -> the phone is filled in
// What it only REPORTS (never silently changes): different names for the same code, partners that are real codes but not in the database,
// scheme counts that differ from SBI's official report.
//
// Sources are read-only. The daily database is the mirror in data/ops_feed/csp_data.db; the official scheme report arrives as a small JSON
// file the rack writes beside it (scheme_snapshot.json), because the raw reports live in a folder with credentials the app must never see.

const crypto = require('node:crypto');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const SOURCE_DB = process.env.OPS_SOURCE_DB || '/app/data/ops_feed/csp_data.db';
const SNAPSHOT_FILE = process.env.OPS_SCHEME_SNAPSHOT || '/app/data/ops_feed/scheme_snapshot.json';
const CSP_CODE = /^1A\d{5,}$/;
const newId = () => crypto.randomUUID();
const has = (src, t) => Boolean(src.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t));

function phoneOf(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

function ownsMirror(db, businessId, src) {
  const mine = db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL').all(businessId).map((r) => r.external_ref);
  if (mine.length === 0) return false;
  const known = new Set(src.prepare('SELECT code FROM csp_master').all().map((r) => r.code));
  return mine.filter((c) => known.has(c)).length / mine.length >= 0.5;
}

// copy one table of the source into ours, replacing this business's rows; returns how many rows
function copy(db, src, { from, into, columns, where = '1=1', map = (r) => r, businessId, filter = () => true }) {
  if (!has(src, from)) return 0;
  const rows = src.prepare(`SELECT ${columns.join(', ')} FROM ${from} WHERE ${where}`).all().filter(filter);
  db.prepare(`DELETE FROM ${into} WHERE business_id = ?`).run(businessId);
  const ins = db.prepare(`INSERT OR REPLACE INTO ${into} (business_id, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})`);
  for (const r of rows) {
    const m = map(r);
    ins.run(businessId, ...columns.map((c) => (m[c] === undefined ? null : m[c])));
  }
  return rows.length;
}

function readSnapshot(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.schemes && typeof j.schemes === 'object') return j;
  } catch { /* not there yet */ }
  return null;
}

/**
 * Runs the sync for one business. Never throws: the run row says 'completed', 'skipped' (this business does not own the database)
 * or 'failed' (with the reason).
 */
function runSourceSync(db, { businessId, trigger = 'scheduled', nowMs = Date.now(), sourcePath = SOURCE_DB, snapshotPath = SNAPSHOT_FILE, apply = true } = {}) {
  const runId = newId();
  db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at) VALUES (?, ?, ?, 'running', ?)").run(runId, businessId, trigger, nowMs);
  const finish = (status, counts, error) => {
    db.prepare('UPDATE source_sync_run SET status = ?, counts = ?, error = ?, finished_at = ? WHERE id = ?').run(status, counts ? JSON.stringify(counts) : null, error || null, Date.now(), runId);
    return { run_id: runId, status, counts, error: error || null };
  };
  let src;
  try {
    src = new DatabaseSync(sourcePath, { readOnly: true });
  } catch (e) {
    return finish('failed', null, `The daily database could not be opened: ${e.message}`);
  }
  try {
    if (!ownsMirror(db, businessId, src)) return finish('skipped', null, 'This business has no partners in the daily database.');
    const counts = { applied: apply };
    const issues = [];
    const issue = (kind, code, detail) => issues.push({ kind, code: code || null, detail });
    const validCode = (r) => CSP_CODE.test(String(r.code || ''));

    db.exec('BEGIN IMMEDIATE');
    try {
      // ---- 1. the copy: every table of the daily database that matters ----
      counts.csp = copy(db, src, { from: 'csp_master', into: 'src_csp', businessId, columns: ['code', 'name', 'category', 'rm_name', 'district', 'branch_code', 'branch_name', 'state', 'mobile', 'circle'], filter: validCode, map: (r) => ({ ...r, synced_at: nowMs }) });
      // synced_at is not in the select list; set it for the rows just written
      db.prepare('UPDATE src_csp SET synced_at = ? WHERE business_id = ?').run(nowMs, businessId);
      counts.daily = copy(db, src, { from: 'daily_ftd', into: 'src_daily', businessId, where: "date >= '2020-01-01'", columns: ['code', 'date', 'pmjjby', 'pmsby', 'pmjdy', 'apy', 'passbook', 'txn_count', 'txn_gtv', 'matm'], filter: validCode, map: (r) => ({ ...r, pmjjby: r.pmjjby || 0, pmsby: r.pmsby || 0, pmjdy: r.pmjdy || 0, apy: r.apy || 0, passbook: r.passbook || 0, txn_count: r.txn_count || 0, txn_gtv: r.txn_gtv || 0, matm: r.matm || 0 }) });
      counts.targets = copy(db, src, { from: 'monthly_targets', into: 'src_month_target', businessId, columns: ['code', 'month', 'pmjjby', 'pmsby', 'pmjdy', 'apy', 'passbook', 'rd', 'fd', 'matm', 'comm_target'], filter: validCode });
      counts.actuals = copy(db, src, { from: 'monthly_achievements', into: 'src_month_actual', businessId, columns: ['code', 'month', 'pmjjby', 'pmsby', 'pmjdy', 'apy', 'passbook', 'rd', 'fd', 'matm', 'txn_count', 'txn_gtv'], filter: validCode });
      counts.commission = copy(db, src, { from: 'bc_products', into: 'src_bc_product', businessId, columns: ['code', 'month', 'product', 'txns', 'commission'], filter: validCode });
      counts.payments = copy(db, src, { from: 'bc_payment', into: 'src_bc_payment', businessId, columns: ['code', 'month', 'total_comm', 'payable_to_csp', 'csp_paid', 'penalty', 'pay_issue'], filter: validCode });

      // ---- 2. SBI's official scheme report, and the check against the daily numbers ----
      const snap = readSnapshot(snapshotPath);
      db.prepare('DELETE FROM src_scheme_snapshot WHERE business_id = ?').run(businessId);
      if (snap) {
        const ins = db.prepare('INSERT OR REPLACE INTO src_scheme_snapshot (business_id, code, period_from, period_to, apy, pmjjby, pmsby) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const [code, v] of Object.entries(snap.schemes)) if (CSP_CODE.test(code)) ins.run(businessId, code, snap.from || null, snap.to || null, v.apy || 0, v.pmjjby || 0, v.pmsby || 0);
        counts.official_report = Object.keys(snap.schemes).length;
        const from = snap.from; const to = snap.to;
        if (from && to) {
          const sums = db.prepare('SELECT code, SUM(apy) apy, SUM(pmjjby) pmjjby, SUM(pmsby) pmsby FROM src_daily WHERE business_id = ? AND date BETWEEN ? AND ? GROUP BY code').all(businessId, from, to);
          const ours = new Map(sums.map((r) => [r.code, r]));
          for (const k of ['apy', 'pmjjby', 'pmsby']) {
            let official = 0; let daily = 0; let differ = 0;
            for (const code of new Set([...Object.keys(snap.schemes), ...ours.keys()])) {
              const a = (snap.schemes[code] || {})[k] || 0; const b = (ours.get(code) || {})[k] || 0;
              official += a; daily += b; if (a !== b) differ += 1;
            }
            counts[`scheme_${k}`] = { official, daily, partners_that_differ: differ };
            if (official !== daily) issue('scheme_count_differs', null, `${k.toUpperCase()} from ${from} to ${to}: SBI's official report says ${official}, the daily numbers say ${daily} (${differ} partners differ). The official report is the one to trust.`);
          }
        }
      } else {
        issue('official_report_missing', null, 'The official SBI scheme report was not found today, so the scheme counts could not be checked.');
      }

      // ---- 3. TARA's partner list agrees with the directory ----
      const directory = new Map(db.prepare('SELECT * FROM src_csp WHERE business_id = ?').all(businessId).map((r) => [r.code, r]));
      const partners = db.prepare('SELECT id, external_ref, full_name, phone_e164, rm_name, status FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL').all(businessId);
      const mine = new Map(partners.map((p) => [p.external_ref, p]));
      const deletedCodes = new Set(db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NOT NULL').all(businessId).map((r) => r.external_ref));
      const by = 'source-sync';
      let added = 0; let rmFixed = 0; let phonesFilled = 0; let junkOff = 0;

      // The Calling Sheet is the list of real RMs. The daily database may name someone who is not in it; that name is not adopted
      // (and is cleared where an earlier run adopted it), so no RM exists in TARA that the sheet does not have.
      const sheetRms = new Set(db.prepare("SELECT DISTINCT lower(trim(rm_name)) AS n FROM sheet_csp WHERE business_id = ? AND rm_name IS NOT NULL AND trim(rm_name) <> ''").all(businessId).map((r) => r.n));
      const rmOf = (d) => { const n = d.rm_name && d.rm_name.trim(); return n && (!sheetRms.size || sheetRms.has(n.toLowerCase())) ? n : null; };

      for (const [code, d] of directory) {
        // A CSP deleted in TARA on purpose (7 Dec 2026: 20 terminals the kiosk sheet lists as deleted, surrendered or in the deletion queue) stays deleted even
        // though SBI's daily database still lists it: it is not added back (that INSERT would also break on the business's unique CSP code).
        if (deletedCodes.has(code)) continue;
        const p = mine.get(code);
        if (!p) {
          issue('csp_missing_in_tara', code, `${d.name || code} (${code}) is in the daily database but was not in TARA${apply ? ': added' : ''}.`);
          if (apply) {
            db.prepare(`INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, geo_state, rm_name, created_at, created_by, updated_at, updated_by)
                        VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`).run(newId(), businessId, code, (d.name || code).trim(), phoneOf(d.mobile), d.state || null, rmOf(d), nowMs, by, nowMs, by);
            added += 1;
          }
          if (!d.rm_name || !d.rm_name.trim()) issue('no_rm_in_source', code, `${d.name || code} (${code}) has no RM in the daily database.`);
          continue;
        }
        if (d.rm_name && d.rm_name.trim() && !rmOf(d)) {
          issue('rm_not_in_sheet', code, `${p.full_name} (${code}): the daily database names RM ${d.rm_name.trim()}, who is not in the Calling Sheet${apply && (p.rm_name || '') === d.rm_name.trim() ? ': RM cleared' : ': not used'}.`);
          if (apply && (p.rm_name || '') === d.rm_name.trim()) { db.prepare('UPDATE micro_entrepreneur SET rm_name = NULL, updated_at = ?, updated_by = ? WHERE id = ?').run(nowMs, by, p.id); rmFixed += 1; }
        } else if (d.rm_name && d.rm_name.trim() && (p.rm_name || '') !== d.rm_name.trim()) {
          issue('rm_differs', code, `${p.full_name} (${code}): RM was ${p.rm_name || 'blank'}, the daily database says ${d.rm_name.trim()}${apply ? ': updated' : ''}.`);
          if (apply) { db.prepare('UPDATE micro_entrepreneur SET rm_name = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(d.rm_name.trim(), nowMs, by, p.id); rmFixed += 1; }
        }
        if (!p.phone_e164 && phoneOf(d.mobile) && apply) {
          db.prepare('UPDATE micro_entrepreneur SET phone_e164 = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(phoneOf(d.mobile), nowMs, by, p.id);
          phonesFilled += 1;
        }
        const a = (d.name || '').trim().toLowerCase(); const b = (p.full_name || '').trim().toLowerCase();
        if (a && b && a !== b) issue('name_differs', code, `${code}: TARA says "${p.full_name}", the daily database says "${d.name}". Not changed.`);
        if (!d.rm_name || !d.rm_name.trim()) issue('no_rm_in_source', code, `${p.full_name} (${code}) has no RM in the daily database.`);
      }
      for (const p of partners) {
        if (directory.has(p.external_ref)) continue;
        if (!CSP_CODE.test(p.external_ref)) {
          issue('junk_partner', p.external_ref, `"${p.full_name}" (code "${p.external_ref}") is not a CSP code${apply && p.status === 'active' ? ': made inactive' : ''}.`);
          if (apply && p.status === 'active') { db.prepare("UPDATE micro_entrepreneur SET status = 'inactive', updated_at = ?, updated_by = ? WHERE id = ?").run(nowMs, by, p.id); junkOff += 1; }
        } else {
          issue('not_in_source', p.external_ref, `${p.full_name} (${p.external_ref}) is in TARA but not in the daily database.`);
        }
      }
      // ---- 3b. Only real CSPs count as partners: the ones on the kiosk team's Calling Sheet, plus any CSP that is transacting ----
      // The user's rule (7 Dec 2026): "mention only the CSPs present on the Calling Sheet, and keep any CSP code that is transacting". A CSP that is not on the sheet
      // and has had no transaction for 30 days is made inactive (not deleted: it keeps its history, and comes back by itself the day it is on the sheet or transacts).
      // On 7 Dec this took TARA from 560 partners to the sheet's 555. A terminal marked Inactive on the sheet still counts, because the CSP is on the sheet.
      const closed = closedTerminals(db, businessId, nowMs);
      let closedOff = 0; let reopened = 0;
      const CLOSED_BY = 'source-sync:not-on-calling-sheet';
      for (const p of db.prepare('SELECT id, external_ref, full_name, status, updated_by FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL').all(businessId)) {
        const why = closed.get(p.external_ref);
        if (why && p.status === 'active') {
          issue('not_on_calling_sheet', p.external_ref, `${p.full_name} (${p.external_ref}): ${why}${apply ? ': made inactive' : ''}.`);
          if (apply) { db.prepare("UPDATE micro_entrepreneur SET status = 'inactive', updated_at = ?, updated_by = ? WHERE id = ?").run(nowMs, CLOSED_BY, p.id); closedOff += 1; }
        } else if (!why && p.status === 'inactive' && p.updated_by === CLOSED_BY && directory.has(p.external_ref)) {
          issue('terminal_reopened', p.external_ref, `${p.full_name} (${p.external_ref}) is active again (sheet or transactions)${apply ? ': made active' : ''}.`);
          if (apply) { db.prepare("UPDATE micro_entrepreneur SET status = 'active', updated_at = ?, updated_by = ? WHERE id = ?").run(nowMs, 'source-sync', p.id); reopened += 1; }
        }
      }
      Object.assign(counts, { partners_added: added, rm_updated: rmFixed, phones_filled: phonesFilled, junk_made_inactive: junkOff, closed_made_inactive: closedOff, reopened, issues: issues.length });

      const insIssue = db.prepare('INSERT INTO source_sync_issue (id, run_id, business_id, kind, code, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const i of issues) insIssue.run(newId(), runId, businessId, i.kind, i.code, i.detail, nowMs);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw e;
    }
    // the dashboard database is the truth for the four schemes: bring this month's scheme goals in line with it before anything is built from them
    try { counts.goals = require('./schemeReconcile').reconcileSchemeGoals(db, businessId, { nowMs }); } catch (e) { counts.goals = { error: e.message }; }
    // the Monthly Plan agent: the business target split by previous performance, with what each CSP has done so far from the report just copied
    try { counts.month_plan = require('../org/monthPlan').refresh(db, businessId, { nowMs }); } catch (e) { counts.month_plan = { error: e.message }; }
    // the day's judgement of who is moving the numbers, rewritten as soon as the new daily figures are in
    try { counts.impact = require('../org/impact').refresh(db, businessId, { nowMs }); } catch (e) { counts.impact = { error: e.message }; }
    // every active campaign is re-measured against the new daily figures
    try { counts.campaigns = require('../org/campaign').refreshAll(db, businessId, { nowMs }); } catch (e) { counts.campaigns = { error: e.message }; }
    try { counts.sheet = require('./sheetMap').mapSheet(db, businessId, { nowMs }); } catch (e) { counts.sheet = { error: e.message }; }
    try { counts.org = require('./orgMap').orgMap(db, businessId, { nowMs }); } catch (e) { counts.org = { error: e.message }; }
    try { counts.backfill = require('../org/backfill').backfillNudges(db, businessId, { nowMs }); } catch (e) { counts.backfill = { error: e.message }; }
    try { counts.context = require('../org/contextRefresh').refreshContext(db, businessId, { nowMs }); } catch (e) { counts.context = { error: e.message }; }
    return finish('completed', counts, null);
  } catch (e) {
    return finish('failed', null, e.message);
  } finally {
    try { src.close(); } catch { /* closed */ }
  }
}

/** The latest finished run and its issues (grouped by kind with a few examples). */
function latest(db, businessId) {
  const run = db.prepare("SELECT * FROM source_sync_run WHERE business_id = ? AND status <> 'running' ORDER BY started_at DESC LIMIT 1").get(businessId) || null;
  if (!run) return { run: null, issues: [] };
  const all = db.prepare('SELECT kind, code, detail FROM source_sync_issue WHERE run_id = ? ORDER BY kind, code').all(run.id);
  const groups = new Map();
  for (const i of all) { const g = groups.get(i.kind) || { kind: i.kind, count: 0, examples: [] }; g.count += 1; if (g.examples.length < 5) g.examples.push(i.detail); groups.set(i.kind, g); }
  return { run: { id: run.id, status: run.status, trigger: run.trigger, started_at: run.started_at, finished_at: run.finished_at, error: run.error, counts: run.counts ? JSON.parse(run.counts) : null }, issues: [...groups.values()] };
}

module.exports = { runSourceSync, latest, CSP_CODE, SOURCE_DB, SNAPSHOT_FILE, ownsMirror };

// ---- HTTP: GET /api/v1/source-sync?businessId=   (the latest run and what did not agree)
//            POST /api/v1/source-sync/run?businessId=&dry=1   (operators: run it now; dry=1 changes nothing in the partner list)
const BASE_PATH = '/api/v1/source-sync';
const httpErr = (status, code, message) => ({ status, body: { error: { code, message } } });

function route(ctx, method, rest, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return httpErr(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return httpErr(403, 'forbidden', 'This is for operators and business admins.');
  if (!businessId) return httpErr(400, 'bad_request', 'Name a businessId.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return httpErr(404, 'not_found', 'No such business.');
  if (method === 'GET' && rest === '') return { status: 200, body: latest(ctx.db, businessId) };
  if (method === 'POST' && rest === '/run') {
    if (a.role !== 'operator') return httpErr(403, 'forbidden', 'Only an operator can run the sync by hand.');
    const r = runSourceSync(ctx.db, { businessId, trigger: 'manual', nowMs: Date.now(), apply: query.dry !== '1', sourcePath: ctx.sourcePath || SOURCE_DB, snapshotPath: ctx.snapshotPath || SNAPSHOT_FILE });
    return { status: 200, body: { ...r, ...latest(ctx.db, businessId) } };
  }
  return httpErr(404, 'not_found', 'No such route.');
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH && !url.pathname.startsWith(`${BASE_PATH}/`)) return false;
    const r = route({ db, actor: req.auth }, req.method, url.pathname.slice(BASE_PATH.length), Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports.BASE_PATH = BASE_PATH;
module.exports.route = route;

const CLOSED_QUIET_DAYS = 30;
/** code -> reason, for every CSP that is not a real partner: not on the kiosk Calling Sheet and no transaction in the last 30 days of SBI's daily data */
function closedTerminals(db, businessId, nowMs) {
  const out = new Map();
  let sheet; let range;
  try {
    sheet = new Set(db.prepare('SELECT code FROM sheet_csp WHERE business_id = ?').all(businessId).map((r) => String(r.code || '').trim()).filter((c) => CSP_CODE.test(c)));
    range = db.prepare('SELECT MIN(date) AS lo, MAX(date) AS hi FROM src_daily WHERE business_id = ?').get(businessId);
  } catch { return out; }
  const partners = db.prepare("SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL AND status = 'active'").get(businessId).n;
  if (!sheet.size || sheet.size < partners * 0.5 || !range || !range.hi) return out; // no sheet, a broken half-empty one, or no daily data yet: judge nobody
  const istToday = new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10);
  if ((Date.parse(istToday) - Date.parse(range.hi)) / 86400e3 > 3) return out; // stale daily data: judge nobody
  const since = new Date(Date.parse(`${range.hi}T00:00:00Z`) - CLOSED_QUIET_DAYS * 86400e3).toISOString().slice(0, 10);
  const lastTxn = new Map(db.prepare('SELECT code, MAX(CASE WHEN txn_count > 0 THEN date END) AS last FROM src_daily WHERE business_id = ? GROUP BY code').all(businessId).map((r) => [r.code, r.last]));
  for (const p of db.prepare('SELECT external_ref AS code FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL').all(businessId)) {
    if (sheet.has(p.code) || !CSP_CODE.test(p.code)) continue; // on the sheet: real. Not a CSP code at all: the junk rule above handles it
    const last = lastTxn.get(p.code);
    if (last && last > since) continue; // transacting: kept
    out.set(p.code, `not on the kiosk Calling Sheet and ${last ? `no transaction since ${last}` : 'no transaction in the daily data'}`);
  }
  return out;
}

module.exports.createHandler = createHandler;
