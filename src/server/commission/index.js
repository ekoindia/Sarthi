'use strict';

// The Commission tab: what the business is expected to earn, month by month, and how close the estimate was once SBI's real commission arrives.
//
//   The running month   the commission accrued so far, the projection for the whole month with a range, and the gap to the target. Before the first day of a month has any data
//                       (the daily numbers run a day or two behind), a STARTING ESTIMATE is shown: the part of the commission that does not depend on activity, plus the activity part
//                       of the month before, scaled by how heavy the new month is on the calendar (Sundays, bank Saturdays, festivals and the holidays the business entered).
//                       It is replaced by the day-by-day projection as soon as the month has data.
//   Months that ended   the estimate TARA froze at the end of the month, waiting for the real sheet ("awaiting"). When the real commission arrives, either by itself (the rack copy of
//                       SBI's report) or because a person uploads the sheet here, the actual is recorded and set beside the estimate: the total, each RM, and each product.
//
//   GET  /api/v1/commission?businessId=
//   POST /api/v1/commission/sheet/preview   { businessId, filename, data (base64), month? }   reads the sheet and compares; saves nothing
//   POST /api/v1/commission/sheet           { businessId, filename, data (base64), month }    saves it as the month's actual

const crypto = require('node:crypto');
const forecast = require('../jobs/commissionForecast/runner');
const scoring = require('../jobs/growthScoring/scoring');
const businessSettings = require('../businessSettings/store');
const { istParts } = require('../jobs/opsWatchdog/checks');
const { parseSheet } = require('./parse');

const BASE_PATH = '/api/v1/commission';
const PATHS = [BASE_PATH, `${BASE_PATH}/sheet/preview`, `${BASE_PATH}/sheet`];
const matches = (pathname) => PATHS.includes(pathname);
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const round = (v) => (v === null || v === undefined ? null : Math.round(v));
const errPct = (estimate, actual) => (estimate && actual ? Number((((estimate - actual) / actual) * 100).toFixed(2)) : null);
const labelAt = (idx) => scoring.monthLabel(idx);
const idxOf = (label) => scoring.parseMonth(label);

const lastRunDetail = (db, businessId) => {
  const run = db.prepare("SELECT detail FROM forecast_run WHERE business_id = ? AND status = 'completed' ORDER BY started_at DESC LIMIT 1").get(businessId);
  try { return run && run.detail ? JSON.parse(run.detail) : null; } catch { return null; }
};

/** the RM of each CSP code, as TARA holds it */
const rmOfCodes = (db, businessId) => new Map(db.prepare("SELECT external_ref AS code, COALESCE(NULLIF(TRIM(rm_name), ''), 'Unmapped') AS rm FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL").all(businessId).map((r) => [r.code, r.rm]));

/** the estimate of a month that has no data yet: stable part + activity part of the month before, scaled by the calendar */
function startingEstimate(db, businessId, label, months, detail, bandPct) {
  const prevLabel = labelAt(idxOf(label) - 1);
  const prev = months.find((m) => m.month === prevLabel);
  if (!prev || !detail || !detail.month_weights || detail.stable_inr === undefined) return null;
  const wCur = detail.month_weights[label]; const wPrev = detail.month_weights[prevLabel];
  const prevEst = prev.frozen_estimate_inr || prev.projected_inr;
  if (!wCur || !wPrev || !prevEst) return null;
  const stable = Math.min(detail.stable_inr, prevEst);
  const variable = Math.max(0, prevEst - stable);
  const ratio = wCur / wPrev;
  const estimate = stable + variable * ratio;
  const band = bandPct + 2; // wider than a running month: nothing of this month has been seen yet
  return {
    estimate_inr: round(estimate), low_inr: round(estimate * (1 - band / 100)), high_inr: round(estimate * (1 + band / 100)), band_pct: band,
    from: { month: prevLabel, estimate_inr: round(prevEst), stable_inr: round(stable), activity_inr: round(variable), calendar_weight_before: wPrev, calendar_weight_now: wCur, ratio: Number(ratio.toFixed(3)) },
    scale: prevEst ? estimate / prevEst : 1,
  };
}

function monthRows(db, businessId, label) {
  return db.prepare("SELECT node_key AS rm, estimate_inr, actual_inr, error_pct FROM forecast_month WHERE business_id = ? AND month = ? AND level = 'rm' ORDER BY COALESCE(actual_inr, estimate_inr) DESC").all(businessId, label)
    .map((r) => ({ rm: r.rm, estimate_inr: round(r.estimate_inr), actual_inr: round(r.actual_inr), error_pct: r.error_pct }));
}

const SCHEMES = ['pmjdy', 'pmjjby', 'pmsby', 'apy'];
const ymOfLabel = (label) => { const i = idxOf(label); return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`; };

/** a month that has ended, in one place: what the business did (daily SBI numbers), how the plan went, and what was expected to be earned. Activity is compared with the month before. */
function monthSummary(db, businessId, label) {
  const ym = ymOfLabel(label);
  const prevLabel = labelAt(idxOf(label) - 1); const prevYm = ymOfLabel(prevLabel);
  const act = (m) => db.prepare(`SELECT COUNT(DISTINCT date) AS days, COALESCE(SUM(txn_count), 0) AS txns, COALESCE(SUM(txn_gtv), 0) AS gtv, COALESCE(SUM(pmjdy), 0) AS pmjdy, COALESCE(SUM(pmjjby), 0) AS pmjjby,
                                         COALESCE(SUM(pmsby), 0) AS pmsby, COALESCE(SUM(apy), 0) AS apy, COALESCE(SUM(matm), 0) AS matm, COALESCE(SUM(passbook), 0) AS passbook
                                    FROM src_daily WHERE business_id = ? AND date LIKE ?`).get(businessId, `${m}-%`);
  const now = act(ym); const was = act(prevYm);
  if (!now.days) return null;
  const change = (a, b) => (b > 0 ? Number((((a - b) / b) * 100).toFixed(1)) : null);
  const active = db.prepare('SELECT COUNT(*) AS n FROM (SELECT code FROM src_daily WHERE business_id = ? AND date LIKE ? GROUP BY code HAVING SUM(txn_count) > 0)').get(businessId, `${ym}-%`).n;
  const rm = rmOfCodes(db, businessId);
  const perCsp = db.prepare('SELECT code, SUM(txn_count) AS t FROM src_daily WHERE business_id = ? AND date LIKE ? GROUP BY code').all(businessId, `${ym}-%`);
  const byRm = new Map();
  for (const r of perCsp) { const k = rm.get(r.code) || 'Unmapped'; const e = byRm.get(k) || { rm: k, csps: 0, txns: 0 }; e.csps += 1; e.txns += r.t || 0; byRm.set(k, e); }
  let plan = null;
  try { plan = db.prepare("SELECT COUNT(*) AS csps, COALESCE(SUM(share_inr), 0) AS share, COALESCE(SUM(target_txns), 0) AS target, COALESCE(SUM(mtd_txns), 0) AS done FROM csp_month_plan WHERE business_id = ? AND month = ?").get(businessId, ym); } catch { /* no monthly plan */ }
  return {
    month: label, previous_month: prevLabel, days_with_data: now.days,
    transactions: { value: now.txns, previous: was.txns, change_pct: change(now.txns, was.txns) },
    gtv_inr: { value: Math.round(now.gtv), previous: Math.round(was.gtv), change_pct: change(now.gtv, was.gtv) },
    active_csps: active,
    schemes: SCHEMES.map((k) => ({ scheme: k.toUpperCase(), value: now[k], previous: was[k], change_pct: change(now[k], was[k]) })),
    by_rm: [...byRm.values()].sort((a, b) => b.txns - a.txns),
    plan: plan && plan.csps ? { csps: plan.csps, target_txns: Math.round(plan.target), done_txns: Math.round(plan.done), done_pct: plan.target ? Number(((plan.done / plan.target) * 100).toFixed(1)) : null, target_inr: Math.round(plan.share) } : null,
  };
}

function overview(db, { businessId, nowMs = Date.now(), source = undefined } = {}) {
  const fo = forecast.overview(db, source ? { businessId, nowMs, source } : { businessId, nowMs });
  const detail = lastRunDetail(db, businessId);
  const cur = istParts(nowMs).monthLabel;
  const target = fo.business_target_inr;
  const sheets = db.prepare("SELECT id, month, filename, rows, csps, total_inr, uploaded_by, uploaded_at FROM commission_sheet WHERE business_id = ? AND status = 'active' ORDER BY uploaded_at DESC").all(businessId);
  const sheetOf = (label) => sheets.find((s) => s.month === label) || null;

  const months = fo.months.map((m) => {
    const rmRows = monthRows(db, businessId, m.month);
    const sheet = sheetOf(m.month);
    const estimate = m.frozen_estimate_inr || m.projected_inr;
    const products = sheet ? db.prepare('SELECT product, SUM(commission_inr) AS inr FROM commission_sheet_row WHERE sheet_id = ? GROUP BY product ORDER BY inr DESC').all(sheet.id).map((r) => ({ product: r.product, inr: round(r.inr) })) : [];
    return {
      month: m.month, status: m.status, as_of: m.as_of, days_elapsed: m.days_elapsed, days_in_month: m.days_in_month,
      accrued_inr: m.accrued_inr, projected_inr: m.projected_inr, estimate_inr: estimate, low_inr: m.low_inr, high_inr: m.high_inr, frozen_estimate_inr: m.frozen_estimate_inr,
      actual_inr: m.actual_inr, error_pct: m.error_pct, actual_source: m.actual_inr === null ? null : sheet ? 'sheet' : 'sbi',
      gap_to_target_inr: m.status === 'running' ? round(target - m.projected_inr) : null,
      by_rm: m.status === 'running' && !rmRows.length ? m.rms.map((r) => ({ rm: r.rm, estimate_inr: r.projected_inr, actual_inr: null, error_pct: null })) : rmRows,
      products, sheet, series: m.series, drivers: m.drivers || null, scenarios: m.scenarios || null, overlay: m.overlay || null,
      frozen_note: m.status !== 'running' ? 'The estimate was frozen when the month ended, so it can be judged fairly against the real sheet.' : null,
    };
  });

  let starting = null;
  if (!months.some((m) => m.month === cur)) {
    starting = startingEstimate(db, businessId, cur, fo.months, detail, fo.band_pct);
    if (starting) {
      const prev = fo.months.find((m) => m.month === starting.from.month);
      starting.by_rm = (prev ? prev.rms : []).map((r) => ({ rm: r.rm, estimate_inr: round(r.projected_inr * starting.scale), actual_inr: null, error_pct: null }));
      starting.month = cur;
      starting.days_in_month = null;
      starting.gap_to_target_inr = round(target - starting.estimate_inr);
    }
  }

  const previousLabel = labelAt(idxOf(cur) - 1);
  return {
    previous: { month: previousLabel, summary: monthSummary(db, businessId, previousLabel), commission: months.find((m) => m.month === previousLabel) || null },
    // older months whose real sheet has still not come: they stay on the page (with their upload) until it does, however many months have passed
    awaiting: months.filter((m) => m.status === 'awaiting_actual' && m.month !== previousLabel).sort((a, b) => idxOf(b.month) - idxOf(a.month)),
    today: new Date(nowMs + 5.5 * 3600e3).toISOString().slice(0, 10), current_month: cur, target_inr: target, band_pct: fo.band_pct,
    last_run: fo.last_run, backtest: fo.backtest, accuracy: fo.accuracy, latest_posted_month: fo.latest_posted_month,
    starting, months: months.sort((a, b) => idxOf(b.month) - idxOf(a.month)), sheets: sheets.map((s) => ({ ...s, total_inr: round(s.total_inr) })),
  };
}

/** reads the uploaded sheet and sets it beside the estimate; saves nothing */
async function preview(db, { businessId, filename, data, month = null }) {
  let buffer;
  try { buffer = Buffer.from(String(data || ''), 'base64'); } catch { return { ok: false, error: 'The file could not be read.' }; }
  if (!buffer.length) return { ok: false, error: 'The file is empty.' };
  let parsed;
  try { parsed = await parseSheet(buffer, filename); } catch (e) { return { ok: false, error: `The file could not be opened as an Excel or CSV sheet (${String(e.message).slice(0, 100)}).` }; }
  if (!parsed.ok) return parsed;
  const label = month || (parsed.months.length === 1 ? parsed.months[0] : null);
  if (!label || scoring.parseMonth(label) === null) return { ok: false, error: parsed.months.length > 1 ? `The sheet has several months (${parsed.months.join(', ')}). Choose which month it is for.` : 'Say which month this sheet is for.', parsed_months: parsed.months, mapping: parsed.mapping };
  const rows = parsed.months.length > 1 ? parsed.rows.filter((r) => r.month === label) : parsed.rows;
  const rm = rmOfCodes(db, businessId);
  const byRm = new Map();
  let total = 0;
  for (const r of rows) { total += r.commission; const k = rm.get(r.code) || 'Unmapped'; byRm.set(k, (byRm.get(k) || 0) + r.commission); }
  const fm = db.prepare("SELECT node_key, estimate_inr FROM forecast_month WHERE business_id = ? AND month = ?").all(businessId, label);
  const estimate = (fm.find((r) => r.node_key === 'business') || {}).estimate_inr || null;
  const estRm = new Map(fm.filter((r) => r.node_key !== 'business').map((r) => [r.node_key, r.estimate_inr]));
  return {
    ok: true, month: label, filename, mapping: parsed.mapping, sheet: parsed.sheet, rows: rows.length, csps: new Set(rows.map((r) => r.code)).size, skipped: parsed.skipped,
    total_inr: Math.round(total), products: parsed.products.slice(0, 12), estimate_inr: round(estimate), error_pct: errPct(estimate, total),
    by_rm: [...byRm].map(([name, inr]) => ({ rm: name, actual_inr: Math.round(inr), estimate_inr: round(estRm.get(name) || null), error_pct: errPct(estRm.get(name), inr) })).sort((a, b) => b.actual_inr - a.actual_inr),
    unmapped_csps: [...new Set(rows.filter((r) => !rm.has(r.code)).map((r) => r.code))].length,
    _rows: rows,
  };
}

/** saves the sheet as the actual of the month and records how far the estimate was, for the business and for each RM */
async function accept(db, { businessId, filename, data, month, actor, nowMs = Date.now() }) {
  const p = await preview(db, { businessId, filename, data, month });
  if (!p.ok) return p;
  const id = crypto.randomUUID();
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE commission_sheet SET status = 'replaced' WHERE business_id = ? AND month = ? AND status = 'active'").run(businessId, p.month);
    db.prepare('INSERT INTO commission_sheet (id, business_id, month, filename, status, rows, csps, total_inr, mapping, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, businessId, p.month, String(filename || 'sheet').slice(0, 200), 'active', p.rows, p.csps, p.total_inr, JSON.stringify(p.mapping), String(actor || 'unknown').slice(0, 120), nowMs);
    const ins = db.prepare('INSERT INTO commission_sheet_row (sheet_id, code, product, commission_inr) VALUES (?, ?, ?, ?) ON CONFLICT (sheet_id, code, product) DO UPDATE SET commission_inr = commission_inr + excluded.commission_inr');
    for (const r of p._rows) ins.run(id, r.code, r.product, r.commission);
    const up = db.prepare(`INSERT INTO forecast_month (business_id, month, level, node_key, estimate_inr, estimated_at, actual_inr, error_pct, actual_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?)
                           ON CONFLICT (business_id, month, level, node_key) DO UPDATE SET actual_inr = excluded.actual_inr, error_pct = excluded.error_pct, actual_at = excluded.actual_at`);
    const est = (level, key) => (db.prepare('SELECT estimate_inr FROM forecast_month WHERE business_id = ? AND month = ? AND level = ? AND node_key = ?').get(businessId, p.month, level, key) || {}).estimate_inr || null;
    up.run(businessId, p.month, 'business', 'business', p.total_inr, errPct(est('business', 'business'), p.total_inr), nowMs);
    for (const r of p.by_rm) up.run(businessId, p.month, 'rm', r.rm, r.actual_inr, errPct(est('rm', r.rm), r.actual_inr), nowMs);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const { _rows, ...rest } = p;
  return { ...rest, saved: true, sheet_id: id };
}

// ---------------------------------------------------------------- HTTP
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('That file is too large (24 MB at most).'), { statusCode: 413 })); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('The request was not valid JSON.'), { statusCode: 400 })); } });
    req.on('error', reject);
  });
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'The commission page is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
  return { status: 200, businessId };
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!matches(url.pathname)) return false;
    const send = (r) => { res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(r.body)); return true; };
    try {
      if (url.pathname === BASE_PATH) {
        if (req.method !== 'GET') { res.writeHead(405).end(); return true; }
        const ok = route({ db, actor: req.auth }, Object.fromEntries(url.searchParams));
        if (ok.status !== 200) return send(ok);
        return send({ status: 200, body: overview(db, { businessId: ok.businessId }) });
      }
      if (req.method !== 'POST') { res.writeHead(405).end(); return true; }
      const body = await readJson(req);
      const ok = route({ db, actor: req.auth }, { businessId: body.businessId });
      if (ok.status !== 200) return send(ok);
      const args = { businessId: ok.businessId, filename: body.filename, data: body.data, month: body.month || null };
      if (url.pathname.endsWith('/preview')) { const { _rows, ...p } = await preview(db, args); return send({ status: 200, body: p }); } // a sheet that cannot be read is an answer (with the reason and the headings it saw), not a failure of the request
      const r = await accept(db, { ...args, actor: req.auth.email || req.auth.userId });
      const { _rows, ...rest } = r;
      return send({ status: 200, body: rest });
    } catch (e) { return send(err(e.statusCode || 500, 'error', e.statusCode ? e.message : 'The sheet could not be processed.')); }
  };
}

module.exports = { BASE_PATH, PATHS, matches, overview, monthSummary, preview, accept, startingEstimate, createHandler, route };
