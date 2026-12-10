'use strict';

// Runs every check, then reconciles ops_finding: a problem seen again keeps
// its row (last_seen_at moves); a problem no longer seen is resolved; one
// that returns after being resolved opens a fresh row, so the history shows
// how often it recurs.

const crypto = require('node:crypto');
const fs = require('node:fs');
const { CHECKS } = require('./checks');

// Mirrored into TARA's own mounted data folder by the rack server's
// mirror_csp_data.py (cron) — see that script for why a mirror and not a mount.
const SOURCE_DB_PATH = process.env.OPS_SOURCE_DB || '/app/data/ops_feed/csp_data.db';

// Opens the rack-server source database read-only. Never throws — an
// unreachable source is itself a finding (checks.source), not a crash.
function openSource(path = SOURCE_DB_PATH) {
  try {
    const stat = fs.statSync(path);
    const { DatabaseSync } = require('node:sqlite');
    const sourceDb = new DatabaseSync(path, { readOnly: true });
    return { sourceDb, sourceMeta: { mtimeMs: stat.mtimeMs, path } };
  } catch (err) {
    return { sourceDb: null, sourceMeta: { error: `${path}: ${err.code || err.message}` } };
  }
}

function runOpsWatchdog(db, { nowMs = Date.now(), source = openSource } = {}) {
  const runId = crypto.randomUUID();
  db.prepare('INSERT INTO ops_watchdog_run (id, started_at) VALUES (?, ?)').run(runId, nowMs);

  const { sourceDb, sourceMeta } = source();
  const ctx = { db, sourceDb, sourceMeta, nowMs };
  const problems = [];
  let error = null;

  for (const check of CHECKS) {
    try {
      problems.push(...check(ctx));
    } catch (err) {
      // A check that itself breaks must be visible, not silently skipped.
      problems.push({ key: `check_error_${check.name}`, severity: 'warn', title: `Watchdog check "${check.name}" crashed`, detail: err.message });
      error = error || err.message;
    }
  }
  if (sourceDb) {
    try {
      sourceDb.close();
    } catch {
      /* already closed */
    }
  }

  const open = db.prepare('SELECT id, check_key FROM ops_finding WHERE resolved_at IS NULL').all();
  const openByKey = new Map(open.map((r) => [r.check_key, r.id]));
  const seen = new Set();
  for (const p of problems) {
    seen.add(p.key);
    if (openByKey.has(p.key)) {
      db.prepare('UPDATE ops_finding SET severity = ?, title = ?, detail = ?, last_seen_at = ? WHERE id = ?').run(p.severity, p.title, p.detail || null, nowMs, openByKey.get(p.key));
    } else {
      db.prepare(
        'INSERT INTO ops_finding (id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(crypto.randomUUID(), p.key, p.severity, p.title, p.detail || null, nowMs, nowMs);
    }
  }
  for (const [key, id] of openByKey) {
    if (seen.has(key)) continue;
    const f = db.prepare('SELECT first_seen_at FROM ops_finding WHERE id = ?').get(id);
    const mins = Math.max(1, Math.round((nowMs - f.first_seen_at) / 60000));
    const open = mins < 120 ? `${mins} minutes` : mins < 2880 ? `${Math.round(mins / 60)} hours` : `${Math.round(mins / 1440)} days`;
    db.prepare('UPDATE ops_finding SET resolved_at = ?, resolution = ? WHERE id = ?').run(nowMs, `The check passed again on the watchdog's next run, after the problem had been open ${open}.`, id);
  }

  const crit = problems.filter((p) => p.severity === 'crit').length;
  const warn = problems.filter((p) => p.severity === 'warn').length;
  db.prepare('UPDATE ops_watchdog_run SET finished_at = ?, checks_run = ?, open_critical = ?, open_warning = ?, source_db_state = ?, error = ? WHERE id = ?').run(
    Date.now(), CHECKS.length, crit, warn, sourceDb ? 'ok' : 'unavailable', error, runId
  );
  return { run_id: runId, checks_run: CHECKS.length, critical: crit, warnings: warn, source_db: sourceDb ? 'ok' : 'unavailable' };
}

function getStatus(db, nowMs = Date.now()) {
  const findings = db
    .prepare(
      `SELECT id, check_key, severity, title, detail, first_seen_at, last_seen_at FROM ops_finding
        WHERE resolved_at IS NULL
        ORDER BY CASE severity WHEN 'crit' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, first_seen_at`
    )
    .all();
  const lastRun = db.prepare('SELECT * FROM ops_watchdog_run ORDER BY started_at DESC LIMIT 1').get() || null;
  const recentlyResolved = db
    .prepare('SELECT check_key, title, severity, first_seen_at, resolved_at FROM ops_finding WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 10')
    .all();
  const alive = lastRun && lastRun.finished_at && nowMs - lastRun.finished_at < 15 * 60_000;
  return {
    status: findings.some((f) => f.severity === 'crit') ? 'critical' : findings.length ? 'warning' : 'healthy',
    watchdog_alive: Boolean(alive),
    last_run: lastRun,
    open_findings: findings,
    recently_resolved: recentlyResolved,
  };
}

module.exports = { runOpsWatchdog, getStatus, openSource };
