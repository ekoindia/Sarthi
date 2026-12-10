'use strict';

// Growth scoring run: reads the rack server's csp_data.db (the mirror the Ops
// Watchdog already uses) and scores two metrics at every level, storing the
// result in growth_score and keeping growth_escalation in step with the
// two-decline tripwire. Deterministic — see scoring.js; no LLM anywhere.
//
//   commission  earned commission per CSP per month (bc_products). It posts in
//               arrears, so every posted month is final and nothing is
//               provisional; the newest posted month is the headline.
//   activity    transactions per CSP per month (daily_ftd). Live, so the
//               current month is scored provisionally against a baseline
//               scaled to the days of data actually present.
//
// (monthly_achievements.commission is deliberately NOT used: its Sep-26 total
// equals the commission target total exactly and Jun-Aug are zero.)

const crypto = require('node:crypto');
const { openSource } = require('../opsWatchdog/runner');
const { mappedSource } = require('../../sourceSync/mapped');
const { istParts } = require('../opsWatchdog/checks');
const scoring = require('./scoring');

const METRICS = ['commission', 'activity'];
const MONTHS_TO_KEEP = 3; // closed months scored besides the open one
// Smallest gap that counts as a real change, in each metric's own unit: Rs 250
// of commission (the spec's figure), 10 transactions (about half a day of an
// average CSP) — Rs 250 means nothing against a transaction count.
const MATERIALITY = { commission: 250, activity: 10 };
const MIN_DAYS_FOR_COMPLETE_MONTH = 25; // a month with fewer days of daily data is partial, not a baseline

function daysInMonthIdx(idx) {
  return new Date(Date.UTC(Math.floor(idx / 12), (idx % 12) + 1, 0)).getUTCDate();
}

function cspList(sourceDb) {
  return sourceDb.prepare('SELECT code, name, rm_name, district, circle FROM csp_master').all();
}

function loadCommission(sourceDb) {
  const history = new Map();
  const months = new Set();
  for (const r of sourceDb.prepare('SELECT code, month, SUM(commission) AS c FROM bc_products GROUP BY code, month').all()) {
    const idx = scoring.parseMonth(r.month);
    if (idx === null) continue;
    months.add(idx);
    if (!history.has(r.code)) history.set(r.code, new Map());
    history.get(r.code).set(idx, Number(r.c) || 0);
  }
  const datasetMonths = [...months].sort((a, b) => b - a);
  // Nothing is "open": commission only ever appears once posted.
  return { history, datasetMonths, scoredMonths: datasetMonths.slice(0, MONTHS_TO_KEEP + 1), openMonthIdx: Infinity, fraction: 1 };
}

function loadActivity(sourceDb, openIdx) {
  const history = new Map();
  const daysByMonth = new Map();
  // daily_ftd carries junk (1899) dates — bound the window to this century.
  for (const r of sourceDb.prepare("SELECT code, substr(date, 1, 7) AS ym, SUM(txn_count) AS t, COUNT(DISTINCT date) AS d FROM daily_ftd WHERE date >= '2020-01-01' GROUP BY code, ym").all()) {
    const [y, m] = r.ym.split('-').map(Number);
    const idx = y * 12 + (m - 1);
    if (!history.has(r.code)) history.set(r.code, new Map());
    history.get(r.code).set(idx, Number(r.t) || 0);
    daysByMonth.set(idx, Math.max(daysByMonth.get(idx) || 0, r.d));
  }
  const complete = [...daysByMonth.entries()].filter(([idx, d]) => idx < openIdx && d >= MIN_DAYS_FOR_COMPLETE_MONTH).map(([idx]) => idx).sort((a, b) => b - a);
  const hasOpen = daysByMonth.has(openIdx);
  const fraction = hasOpen ? Math.min(1, daysByMonth.get(openIdx) / daysInMonthIdx(openIdx)) : 1;
  return {
    history,
    datasetMonths: complete,
    scoredMonths: [...(hasOpen ? [openIdx] : []), ...complete.slice(0, MONTHS_TO_KEEP)],
    openMonthIdx: openIdx,
    fraction,
  };
}

// Per-product commission for the two months of a tripwire ledger — what the
// spec calls "the ledger": which product lines the decline came from.
function productLedger(sourceDb, code, monthLabels) {
  try {
    const rows = sourceDb
      .prepare(`SELECT month, product, SUM(commission) AS commission FROM bc_products WHERE code = ? AND month IN (${monthLabels.map(() => '?').join(',')}) GROUP BY month, product`)
      .all(code, ...monthLabels);
    const byProduct = new Map();
    for (const r of rows) {
      const p = byProduct.get(r.product) || {};
      p[r.month] = Number(r.commission) || 0;
      byProduct.set(r.product, p);
    }
    const swing = (p) => Math.abs((p[monthLabels[1]] || 0) - (p[monthLabels[0]] || 0));
    return [...byProduct.entries()].map(([product, v]) => ({ product, ...v })).sort((a, b) => swing(b) - swing(a)).slice(0, 5);
  } catch {
    return [];
  }
}

function persistMetric(db, businessId, metric, scored, nowMs) {
  const insert = db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator,
       growth_pct, delta, status, provisional, rank_in_parent, sibling_count, child_count, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  let written = 0;
  db.prepare('DELETE FROM growth_score WHERE business_id = ? AND metric = ?').run(businessId, metric);
  for (const [month, rows] of scored) {
    const label = scoring.monthLabel(month);
    for (const r of rows) {
      insert.run(businessId, metric, label, r.level, r.node_key, r.node_name, r.parent_key, r.rm_name, r.revenue, r.baseline, r.comparator,
        r.growth_pct, r.delta, r.status, r.provisional, r.rank_in_parent ?? null, r.sibling_count ?? null, r.child_count, nowMs);
      written += 1;
    }
  }
  return written;
}

// Two-decline tripwire on CLOSED months only (the two newest non-provisional).
function reconcileEscalations(db, sourceDb, businessId, metric, scored, nowMs) {
  const closed = [...scored.keys()].filter((m) => scored.get(m)[0] && !scored.get(m)[0].provisional).sort((a, b) => b - a);
  const tripped = new Map();
  if (closed.length >= 2) {
    const [m1, m2] = closed;
    const labels = [scoring.monthLabel(m2), scoring.monthLabel(m1)];
    const byKey = (rows) => new Map(rows.map((r) => [`${r.level}|${r.node_key}`, r]));
    const a = byKey(scored.get(m1));
    const b = byKey(scored.get(m2));
    for (const [k, r1] of a) {
      const r2 = b.get(k);
      if (r1.level === 'business' || !r2 || !scoring.tripwire([r1.status, r2.status])) continue;
      tripped.set(k, {
        level: r1.level, node_key: r1.node_key, node_name: r1.node_name, rm_name: r1.rm_name,
        ledger: {
          metric,
          months: [
            { month: labels[1], revenue: r1.revenue, baseline: r1.baseline, status: r1.status },
            { month: labels[0], revenue: r2.revenue, baseline: r2.baseline, status: r2.status },
          ],
          products: metric === 'commission' && r1.level === 'csp' ? productLedger(sourceDb, r1.node_key, labels) : [],
        },
      });
    }
  }
  const open = db.prepare('SELECT id, level, node_key FROM growth_escalation WHERE business_id = ? AND metric = ? AND resolved_at IS NULL').all(businessId, metric);
  const openByKey = new Map(open.map((o) => [`${o.level}|${o.node_key}`, o.id]));
  for (const [k, t] of tripped) {
    if (openByKey.has(k)) {
      db.prepare('UPDATE growth_escalation SET ledger = ?, last_seen_at = ? WHERE id = ?').run(JSON.stringify(t.ledger), nowMs, openByKey.get(k));
    } else {
      db.prepare(
        'INSERT INTO growth_escalation (id, business_id, metric, level, node_key, node_name, rm_name, ledger, opened_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(crypto.randomUUID(), businessId, metric, t.level, t.node_key, t.node_name, t.rm_name, JSON.stringify(t.ledger), nowMs, nowMs);
    }
  }
  for (const [k, id] of openByKey) {
    if (!tripped.has(k)) db.prepare('UPDATE growth_escalation SET resolved_at = ? WHERE id = ?').run(nowMs, id);
  }
}

function runGrowthScoring(db, { businessId, trigger = 'scheduled', nowMs = Date.now(), source = () => mappedSource(db, businessId) }) {
  const runId = crypto.randomUUID();
  db.prepare('INSERT INTO growth_run (id, business_id, trigger, started_at, status) VALUES (?, ?, ?, ?, ?)').run(runId, businessId, trigger, nowMs, 'running');
  const { sourceDb, sourceMeta } = source();
  if (!sourceDb) {
    const error = (sourceMeta && sourceMeta.error) || 'source database unavailable';
    db.prepare("UPDATE growth_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(Date.now(), error, runId);
    return { run_id: runId, status: 'failed', error };
  }

  try {
    const csps = cspList(sourceDb);
    const openIdx = scoring.parseMonth(istParts(nowMs).monthLabel);
    const loaded = { commission: loadCommission(sourceDb), activity: loadActivity(sourceDb, openIdx) };

    let written = 0;
    db.exec('BEGIN');
    try {
      for (const metric of METRICS) {
        const { history, datasetMonths, scoredMonths, openMonthIdx, fraction } = loaded[metric];
        const scored = new Map();
        for (const month of scoredMonths) {
          scored.set(month, scoring.scoreMonth({ csps, history, datasetMonths, month, openMonthIdx, fraction, materiality: MATERIALITY[metric] }));
        }
        written += persistMetric(db, businessId, metric, scored, nowMs);
        reconcileEscalations(db, sourceDb, businessId, metric, scored, nowMs);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    db.prepare("UPDATE growth_run SET status = 'completed', finished_at = ?, month = ?, rows_written = ?, source_mtime = ? WHERE id = ?").run(
      Date.now(), scoring.monthLabel(openIdx), written, Math.round(sourceMeta.mtimeMs), runId
    );
    return { run_id: runId, status: 'completed', month: scoring.monthLabel(openIdx), rows_written: written };
  } catch (err) {
    db.prepare("UPDATE growth_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(Date.now(), err.message, runId);
    return { run_id: runId, status: 'failed', error: err.message };
  } finally {
    try {
      sourceDb.close();
    } catch {
      /* already closed */
    }
  }
}

// ---- reads for the API ----

function latestRun(db, businessId) {
  return db.prepare('SELECT * FROM growth_run WHERE business_id = ? ORDER BY started_at DESC LIMIT 1').get(businessId) || null;
}

// Newest first. Labels sort by their real date, not alphabetically.
function availableMonths(db, businessId, metric) {
  return db
    .prepare('SELECT DISTINCT month, provisional FROM growth_score WHERE business_id = ? AND metric = ?')
    .all(businessId, metric)
    .sort((a, b) => scoring.parseMonth(b.month) - scoring.parseMonth(a.month));
}

// Everything under one parent at one level, ranked.
function listNodes(db, businessId, { metric, month, level, parent, rm }) {
  return db
    .prepare(
      `SELECT * FROM growth_score WHERE business_id = ? AND metric = ? AND month = ? AND level = ? ${parent ? 'AND parent_key = ?' : ''} ${rm ? 'AND rm_name = ?' : ''}
       ORDER BY COALESCE(rank_in_parent, 999999), node_key`
    )
    .all(...[businessId, metric, month, level].concat(parent ? [parent] : [], rm ? [rm] : []));
}

function trend(db, businessId, metric, level, nodeKey) {
  return db
    .prepare('SELECT month, revenue, baseline, comparator, growth_pct, status, provisional FROM growth_score WHERE business_id = ? AND metric = ? AND level = ? AND node_key = ?')
    .all(businessId, metric, level, nodeKey)
    .sort((a, b) => scoring.parseMonth(a.month) - scoring.parseMonth(b.month));
}

function openEscalations(db, businessId, metric) {
  return db
    .prepare(`SELECT * FROM growth_escalation WHERE business_id = ? ${metric ? 'AND metric = ?' : ''} AND resolved_at IS NULL ORDER BY opened_at DESC`)
    .all(...[businessId].concat(metric ? [metric] : []))
    .map((e) => ({ ...e, ledger: JSON.parse(e.ledger) }));
}

module.exports = { productLedger, runGrowthScoring, latestRun, availableMonths, listNodes, trend, openEscalations, METRICS };
