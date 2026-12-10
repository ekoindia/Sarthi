'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const telemetry = require('../telemetry');

const NOW = Date.parse('2026-10-26T12:00:00Z');
const H = 3600e3;

test('an empty business says so job by job instead of showing zeros as measurements', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const t = telemetry.compute(db, businessId, NOW);
  assert.equal(t.running.jobs.length, telemetry.JOBS.length);
  assert.ok(t.running.jobs.every((j) => j.state === 'no_history'), 'no run recorded is not "ok"');
  assert.equal(t.headline.jobs_ok, 0);
  assert.equal(t.worked.outcome, null, 'no outcome check yet is null, not 0%');
  assert.equal(t.did.sends[0].series.length, 14);
});

test('a job that finished recently is ok, one that is overdue is late, and one whose last run failed is failed', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const run = db.prepare("INSERT INTO growth_run (id, business_id, trigger, started_at, finished_at, status, month, rows_written) VALUES (?, ?, 'scheduled', ?, ?, ?, 'Oct-26', 10)");
  run.run('g1', businessId, NOW - 2 * H, NOW - 2 * H + 1000, 'completed');
  const forecast = db.prepare("INSERT INTO forecast_run (id, business_id, trigger, started_at, finished_at, status) VALUES (?, ?, 'scheduled', ?, ?, ?)");
  forecast.run('f1', businessId, NOW - 60 * H, NOW - 60 * H + 1000, 'completed'); // two and a half days ago: overdue for a daily job
  const rm = db.prepare("INSERT INTO rm_plan_run (id, business_id, plan_date, trigger, started_at, finished_at, status) VALUES (?, ?, '2026-10-26', 'scheduled', ?, ?, ?)");
  rm.run('r1', businessId, NOW - 5 * H, NOW - 5 * H + 500, 'completed');
  rm.run('r2', businessId, NOW - 1 * H, NOW - 1 * H + 500, 'failed');
  const t = telemetry.compute(db, businessId, NOW);
  const by = (k) => t.running.jobs.find((j) => j.key === k);
  assert.equal(by('growth').state, 'ok');
  assert.equal(by('forecast').state, 'late');
  assert.ok(by('forecast').late_by_hours > 30);
  assert.equal(by('rmplan').state, 'failed');
  assert.equal(by('rmplan').failed_7d, 1);
  assert.equal(by('growth').duration_ms, 1000);
  assert.equal(t.headline.jobs_ok, 1);
  assert.equal(t.headline.jobs_with_problem, 2);
});

test('what went out is counted per day for 14 days, and an outcome check shows the rate with a message against the rate without one', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare("INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, started_at, updated_at) VALUES ('s1', ?, 'whatsapp', '2026-10-25', 'completed', 900, 890, 4, ?, ?)").run(businessId, NOW, NOW);
  db.prepare("INSERT INTO agent_eval_node (business_id, as_of, level, node_key, node_name, csps, sent, failed, matured, acted, base_windows, base_acted) VALUES (?, '2026-10-26', 'business', 'all', 'All', 542, 1000, 10, 400, 120, 200, 100)").run(businessId);
  const t = telemetry.compute(db, businessId, NOW);
  const day = t.did.sends.find((s) => s.channel === 'whatsapp').series.find((r) => r.date === '2026-10-25');
  assert.deepEqual([day.sent, day.failed], [890, 4]);
  assert.equal(t.worked.outcome.acted_pct, 30);
  assert.equal(t.worked.outcome.base_pct, 50);
  assert.equal(t.worked.outcome.lift_points, -20, 'acting less after a message than without one is shown, not hidden');
});

test('open alerts and what the last check held back are listed with their severity', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('o1', ?, 'k1', 'crit', 'Backup is old', 'x', ?, ?), ('o2', ?, 'k2', 'warn', 'Inactive share high', 'x', ?, ?)").run(businessId, NOW - H, NOW, businessId, NOW - H, NOW);
  const t = telemetry.compute(db, businessId, NOW);
  assert.deepEqual([t.headline.critical, t.headline.warnings], [1, 1]);
  assert.equal(t.right.open[0].title, 'Backup is old', 'critical first');
  assert.equal(t.right.held.n, 0);
});

// ---- promises (SLOs), job timings, owner and runbook ----
const slo = require('../slo');
const { runbookFor } = require('../runbooks');
const IST = 5.5 * 3600e3;
const istAt = (date, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return Date.parse(`${date}T00:00:00Z`) + (h * 60 + m) * 60000 - IST; };
const AFTER_NOON_28 = istAt('2026-10-28', '13:00'); // Wednesday 1 pm IST

test('a promise is counted only after its deadline, a miss uses the error budget, and nothing counted is never shown as 100%', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const empty = slo.evaluate(db, businessId, AFTER_NOON_28).find((s) => s.key === 'data');
  assert.equal(empty.status, 'no_data', 'nothing ever recorded: no verdict, and never 100%');
  assert.equal(empty.pct, null);
  // once a run exists, the days after it that were missed count against the promise
  db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at, finished_at) VALUES ('x', ?, 'scheduled', 'completed', ?, ?)").run(businessId, istAt('2026-10-25', '09:50'), istAt('2026-10-25', '10:00'));
  const some = slo.evaluate(db, businessId, AFTER_NOON_28).find((s) => s.key === 'data');
  assert.equal(some.total, 4, '25, 26, 27 and 28 Oct');
  assert.equal(some.good, 1);
  assert.equal(some.status, 'breached');
  // today's 10:30 deadline is counted, but a 12:00 one is not counted at 09:00
  const early = slo.evaluate(db, businessId, istAt('2026-10-28', '09:00')).find((s) => s.key === 'whatsapp');
  assert.equal(early.days[early.days.length - 1].ok, null, 'not due yet');
});

test('the SBI copy finishing before 10:30 on a day is a hit; finishing at noon is a miss', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const run = db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at, finished_at) VALUES (?, ?, 'scheduled', 'completed', ?, ?)");
  run.run('a', businessId, istAt('2026-10-27', '09:50'), istAt('2026-10-27', '10:05')); // on time
  run.run('b', businessId, istAt('2026-10-26', '09:50'), istAt('2026-10-26', '12:00')); // late
  const d = slo.evaluate(db, businessId, AFTER_NOON_28).find((s) => s.key === 'data').days;
  assert.equal(d.find((x) => x.date === '2026-10-27').ok, true);
  assert.equal(d.find((x) => x.date === '2026-10-26').ok, false);
});

test('error budget: 14 days at 95% allows 0 misses, and the delivery promise counts messages, not days', () => {
  assert.deepEqual(slo.verdict(14, 14, 95).budget, { allowed: 0, used: 0, left: 0 });
  assert.equal(slo.verdict(13, 14, 95).status, 'breached');
  assert.equal(slo.verdict(990, 1000, 99).status, 'at_risk', '10 misses of 10 allowed: target met but the budget is spent');
  assert.equal(slo.verdict(999, 1000, 99).status, 'met');
  assert.equal(slo.verdict(0, 0, 99).status, 'no_data');
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare("INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, started_at, updated_at) VALUES ('w1', ?, 'whatsapp', '2026-10-27', 'completed', 1000, 990, 10, ?, ?)").run(businessId, AFTER_NOON_28, AFTER_NOON_28);
  const del = slo.evaluate(db, businessId, AFTER_NOON_28).find((s) => s.key === 'delivery');
  assert.equal(del.total, 1000);
  assert.equal(del.pct, 99);
  assert.equal(del.status, 'at_risk');
});

test('every job reports how long it usually takes (P50) and how long the slow runs take (P95)', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const run = db.prepare("INSERT INTO growth_run (id, business_id, trigger, started_at, finished_at, status, month, rows_written) VALUES (?, ?, 'scheduled', ?, ?, 'completed', 'Oct-26', 1)");
  for (let i = 1; i <= 20; i += 1) run.run(`g${i}`, businessId, NOW - i * 3600e3, NOW - i * 3600e3 + i * 1000); // durations 1s..20s
  const j = telemetry.compute(db, businessId, NOW).running.jobs.find((x) => x.key === 'growth');
  assert.equal(j.p50_ms, 10000);
  assert.equal(j.p95_ms, 19000);
  assert.equal(j.timed_runs, 20);
});

test('every open alert carries an owner and what to check first, and an unknown one gets the general steps', () => {
  assert.equal(runbookFor('send_unaccounted').owner, 'Operations (the rack server)');
  assert.ok(runbookFor('send_unaccounted').runbook.length >= 2);
  assert.equal(runbookFor('job_failed_insights').owner, 'Operator (TARA admin)');
  assert.ok(runbookFor('something_new').runbook.length >= 2);
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('o1', ?, 'backup_failed', 'crit', 'Backup failed', 'x', ?, ?)").run(businessId, NOW, NOW);
  const f = telemetry.compute(db, businessId, NOW).right.open[0];
  assert.ok(f.owner && f.runbook.length >= 1);
});
