'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const rc = require('../reportCheck');
const http = require('../http');

// 7 Dec 2026, 06:30 UTC = 12:00 IST, when the leader report goes
const NOW = Date.parse('2026-12-07T06:30:00Z');
const DAYS = ['2026-11-01', '2026-11-15', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];

/** n CSPs, all on the Calling Sheet, in TARA, transacting every day; `quiet` of them stopped after 1 Nov */
function world({ n = 40, quiet = 4, extraInTara = 0, partialLastDay = false } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, 'X', 'active', 1, 'x', 1, 'x')");
  const org = db.prepare('INSERT INTO csp_org (business_id, csp_code, micro_entrepreneur_id, synced_at) VALUES (?, ?, ?, 1)');
  const sheet = db.prepare('INSERT INTO sheet_csp (business_id, code, synced_at) VALUES (?, ?, 1)');
  const day = db.prepare('INSERT INTO src_daily (business_id, code, date, txn_count) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < n + extraInTara; i += 1) {
    const code = `1A85${String(i).padStart(4, '0')}`;
    me.run(`m${i}`, businessId, code);
    org.run(businessId, code, `m${i}`);
    if (i >= n) continue; // in TARA only: not on the sheet, never transacted (the 7 Dec mistake)
    sheet.run(businessId, code);
    for (const d of DAYS) {
      if (partialLastDay && d === '2026-12-06' && i >= n / 2) continue;
      day.run(businessId, code, d, i < quiet && d > '2026-11-01' ? 0 : 5);
    }
  }
  db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at, finished_at) VALUES ('s1', ?, 'scheduled', 'completed', ?, ?)").run(businessId, NOW - 3 * 3600e3, NOW - 3 * 3600e3 + 1000);
  db.prepare("INSERT INTO forecast_daily (business_id, month, as_of, level, node_key, cum_txns, accrued_inr, projected_txns, projected_inr, computed_at) VALUES (?, 'Dec 2026', '2026-12-06', 'business', 'all', 0, 1, 0, 8950000, ?)").run(businessId, NOW - 3600e3);
  return { db, businessId };
}

test('figures that match the Calling Sheet and the dashboard database pass, and say how they were checked', () => {
  const { db, businessId } = world();
  const r = rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW });
  assert.equal(r.ok, true, r.reasons.join(' '));
  assert.equal(r.figures.csps.tara, 40);
  assert.equal(r.figures.csps.recount, 40);
  assert.equal(r.figures.inactivity.recount.over30, 4);
  assert.match(r.basis.join(' '), /Calling Sheet/);
  assert.match(rc.basisHtml(r), /Watchdog agent recalculated its figures/);
  assert.equal(db.prepare("SELECT status FROM report_check").get().status, 'passed');
});

test('CSPs in TARA that are on no sheet and never transacted hold the report (the 7 Dec 11.25% mistake)', () => {
  const { db, businessId } = world({ extraInTara: 6 });
  const r = rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(' '), /TARA counts 46 CSPs, but the Calling Sheet plus the CSPs transacting in the dashboard database give 40/);
  assert.equal(db.prepare("SELECT status FROM report_check").get().status, 'held');
});

test('a day whose data has only partly arrived holds the report (the 5 Dec forecast mistake)', () => {
  const { db, businessId } = world({ partialLastDay: true });
  const r = rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(' '), /only partly arrived: 20 CSP rows against the usual 40/);
});

test('a forecast made before the latest data holds the report', () => {
  const { db, businessId } = world();
  db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at, finished_at) VALUES ('s2', ?, 'manual', 'completed', ?, ?)").run(businessId, NOW - 600e3, NOW - 500e3);
  const r = rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(' '), /forecast .* was made before the latest dashboard data arrived/);
});

test('a sharp move in the CSP count since the last passed report holds it', () => {
  const { db, businessId } = world();
  assert.equal(rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW }).ok, true);
  db.prepare("UPDATE micro_entrepreneur SET deleted_at = 1 WHERE id IN ('m30','m31','m32','m33','m34')").run(); // 40 -> 35, and the recount agrees
  const r = rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW + 1000 });
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(' '), /moved from 40 to 35/);
});

test('the leader report endpoint returns held: true with the reasons, and a passed one carries the basis', () => {
  const good = world();
  const op = { userId: 'op', role: 'operator' };
  const a = http.route({ db: good.db, actor: op, now: NOW }, { businessId: good.businessId });
  assert.equal(a.status, 200);
  assert.equal(a.body.held, false);
  assert.match(a.body.html, /How these figures were checked/);
  const bad = world({ extraInTara: 6 });
  const b = http.route({ db: bad.db, actor: op, now: NOW }, { businessId: bad.businessId });
  assert.equal(b.body.held, true);
  assert.ok(b.body.check.reasons.length);
  assert.doesNotMatch(b.body.html, /How these figures were checked/);
  // a dry check (the sender's preview) records nothing
  const before = bad.db.prepare('SELECT COUNT(*) AS n FROM report_check').get().n;
  http.route({ db: bad.db, actor: op, now: NOW }, { businessId: bad.businessId, check: 'dry' });
  assert.equal(bad.db.prepare('SELECT COUNT(*) AS n FROM report_check').get().n, before);
});

test('the Watchdog shows a held report as critical', () => {
  const { db, businessId } = world({ extraInTara: 6 });
  rc.check(db, businessId, { report_day: '2026-12-06' }, { nowMs: NOW });
  const f = require('../../jobs/opsWatchdog/checks').leaderReportCheck({ db, nowMs: NOW + 60e3 });
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'crit');
  assert.match(f[0].detail, /TARA counts 46 CSPs/);
});
