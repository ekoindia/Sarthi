'use strict';

// Real SQL against real (in-memory) migrated DBs — TARA's own, plus a fake
// stand-in for the rack server's csp_data.db. Every check here exists because
// of a real failure from 2026-09-28..10-06; the test names say which.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal, seedCallDay } = require('../../../entities/jobs/__tests__/helpers');
const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
const checks = require('../checks');
const { runOpsWatchdog, getStatus } = require('../runner');

const HOUR = 3600 * 1000;
// 2026-10-06 13:00 IST (07:30 UTC) — after the 11:00 syncs, 11:30 planning and 12:20 send window.
const NOW = Date.parse('2026-10-06T07:30:00Z');
const TODAY = '2026-10-06';

function makeSync(overrides = {}) {
  return {
    name: 'PMJJBY sync', enabled: true,
    data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A2:FI', secretKey: 'k' },
    conditions: null, identity_field: 'cspCode', product_external_ref: 'pmjjby', product_name: 'PMJJBY',
    metric: 'txn_count', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly', target_value: 5,
    value_field: 'x', cadence: 'daily', time_of_day: '05:30', ...overrides,
  };
}

function sourceDbWith(rows) {
  const s = new DatabaseSync(':memory:');
  s.exec('CREATE TABLE monthly_achievements (code TEXT, month TEXT, pmjjby INT, pmsby INT, apy INT, pmjdy INT)');
  s.exec('CREATE TABLE daily_ftd (code TEXT, date TEXT)');
  for (const r of rows.achievements || []) s.prepare('INSERT INTO monthly_achievements VALUES (?,?,?,?,?,?)').run(r.code, r.month, r.pmjjby ?? 0, r.pmsby ?? 0, r.apy ?? 0, r.pmjdy ?? 0);
  for (const d of rows.daily || []) s.prepare('INSERT INTO daily_ftd VALUES (?,?)').run('x', d);
  return s;
}

function addRun(db, syncId, businessId, { status = 'completed', startedAt, finishedAt }) {
  const id = sheetSyncsRepo.createRun(db, { syncId, businessId, trigger: 'scheduled', startedAt });
  if (status !== 'running') sheetSyncsRepo.finishRun(db, id, { status, finishedAt: finishedAt ?? startedAt + 3000 });
}

// -- sheet syncs ----------------------------------------------------------

test('sheetSyncs: a sync that has not completed in 26h is critical (the 25-day PMJJBY/APY freeze)', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSync(), biz, 'a');
  addRun(db, sync.id, biz, { startedAt: NOW - 30 * HOUR });
  const found = checks.sheetSyncs({ db, nowMs: NOW });
  assert.equal(found.length, 1);
  assert.equal(found[0].key, 'sheet_sync_stale');
  assert.equal(found[0].severity, 'crit');
});

test('sheetSyncs: a run orphaned in "running" over 30 min is flagged; a fresh completed run is healthy', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSync(), biz, 'a');
  addRun(db, sync.id, biz, { startedAt: NOW - 2 * HOUR });
  assert.deepEqual(checks.sheetSyncs({ db, nowMs: NOW }), []);
  addRun(db, sync.id, biz, { status: 'running', startedAt: NOW - 3 * HOUR });
  assert.equal(checks.sheetSyncs({ db, nowMs: NOW })[0].key, 'sheet_sync_stuck');
});

// -- system jobs + ordering -----------------------------------------------

test('systemJobs: planning that started before the day\'s syncs finished is warned (the same-minute 10:00 IST schedule)', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSync(), biz, 'a');
  const sweepAt = Date.parse('2026-10-06T04:30:00Z');
  addRun(db, sync.id, biz, { startedAt: sweepAt + 5 * 60_000, finishedAt: sweepAt + 12 * 60_000 });
  db.prepare("UPDATE job_schedule_state SET enabled = 1, last_run_started_at = ?, last_run_ok = 1 WHERE job_name = 'agentSweep'").run(sweepAt);
  db.prepare("UPDATE job_schedule_state SET enabled = 1, last_run_started_at = ?, last_run_ok = 1 WHERE job_name = 'insights'").run(sweepAt);
  const keys = checks.systemJobs({ db, nowMs: NOW }).map((f) => f.key);
  assert.deepEqual(keys, ['sweep_before_sync']);
});

test('systemJobs: sync first, then planning (the 11:00 -> 11:30 IST order) raises nothing; a failed run is critical', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const sync = sheetSyncsRepo.create(db, makeSync(), biz, 'a');
  addRun(db, sync.id, biz, { startedAt: Date.parse('2026-10-06T05:30:00Z') });
  db.prepare("UPDATE job_schedule_state SET enabled = 1, last_run_started_at = ?, last_run_ok = 1 WHERE job_name = 'agentSweep'").run(Date.parse('2026-10-06T06:00:00Z'));
  db.prepare("UPDATE job_schedule_state SET enabled = 1, last_run_started_at = ?, last_run_ok = 1 WHERE job_name = 'insights'").run(Date.parse('2026-10-06T05:50:00Z'));
  assert.deepEqual(checks.systemJobs({ db, nowMs: NOW }), []);

  db.prepare("UPDATE job_schedule_state SET last_run_ok = 0, last_run_error = 'boom' WHERE job_name = 'agentSweep'").run();
  const f = checks.systemJobs({ db, nowMs: NOW });
  assert.equal(f[0].key, 'job_failed_agentSweep');
});

// -- source database ---------------------------------------------------------

test('source: unreachable csp_data.db is a visible warning, never a silent pass', () => {
  const f = checks.source({ sourceDb: null, sourceMeta: { error: 'ENOENT' }, nowMs: NOW });
  assert.equal(f[0].key, 'source_db_unavailable');
});

test('source: a database not rebuilt in 30h is critical (the daily SBI download died)', () => {
  const s = sourceDbWith({ daily: ['2026-10-05'] });
  const f = checks.source({ sourceDb: s, sourceMeta: { mtimeMs: NOW - 40 * HOUR }, nowMs: NOW });
  assert.ok(f.some((x) => x.key === 'source_db_stale' && x.severity === 'crit'));
});

test('source: fresh file with yesterday\'s daily data is healthy; junk 1899 dates are ignored', () => {
  const s = sourceDbWith({ daily: ['1899-12-30', '2026-10-05'] });
  assert.deepEqual(checks.source({ sourceDb: s, sourceMeta: { mtimeMs: NOW - 5 * HOUR }, nowMs: NOW }), []);
});

// -- accuracy ---------------------------------------------------------------

function seedSchemeGoal(db, biz, meCode, ref, progress, paId) {
  const meId = db.prepare('SELECT id FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ?').get(biz, meCode)?.id
    || seedMicroEntrepreneur(db, biz, { external_ref: meCode, full_name: meCode });
  const pa = paId || seedProductActivity(db, biz, { external_ref: ref, name: ref.toUpperCase() });
  const goalId = seedGoal(db, biz, meId, pa, { external_ref: `g-${meCode}-${ref}` });
  db.prepare('UPDATE goal SET progress_value = ?, status = ? WHERE id = ?').run(progress, 'active', goalId);
  return pa;
}

test('accuracy: TARA numbers that differ from the source database are flagged (the original "2 short vs 12" bug)', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  const pa = seedSchemeGoal(db, biz, 'C1', 'pmjjby', 2);
  for (const code of ['C2', 'C3']) seedSchemeGoal(db, biz, code, 'pmjjby', 5, pa);
  const s = sourceDbWith({ achievements: [
    { code: 'C1', month: 'Oct-26', pmjjby: 12 }, { code: 'C2', month: 'Oct-26', pmjjby: 5 }, { code: 'C3', month: 'Oct-26', pmjjby: 5 },
  ] });
  const f = checks.accuracy({ db, sourceDb: s, nowMs: NOW });
  assert.equal(f.length, 1);
  assert.equal(f[0].key, 'accuracy_mismatch');
  assert.match(f[0].detail, /C1 pmjjby: TARA 2 vs source 12/);
});

test('accuracy: matching data raises nothing, and it is not judged before the 11:30 IST post-sync window', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  seedSchemeGoal(db, biz, 'C1', 'pmjjby', 12);
  const s = sourceDbWith({ achievements: [{ code: 'C1', month: 'Oct-26', pmjjby: 12 }] });
  assert.deepEqual(checks.accuracy({ db, sourceDb: s, nowMs: NOW }), []);

  const db2 = openDb(':memory:');
  const biz2 = seedBusiness(db2);
  seedSchemeGoal(db2, biz2, 'C1', 'pmjjby', 2);
  const early = Date.parse('2026-10-06T04:00:00Z'); // 09:30 IST — TARA is a day behind by design
  assert.deepEqual(checks.accuracy({ db: db2, sourceDb: s, nowMs: early }), []);
});

// -- WhatsApp send ---------------------------------------------------------

function seedWhatsappNudge(db, biz) {
  const meId = seedMicroEntrepreneur(db, biz);
  const goalId = seedGoal(db, biz, meId, seedProductActivity(db, biz));
  const planId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 1, 'verified', ?, 't', 'whatsapp', 0, 0, ?, ?, 's', ?, 's')`
  ).run(planId, biz, goalId, meId, TODAY, NOW, NOW, NOW);
  db.prepare(
    `INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'whatsapp', 'w', 'y', 'c', ?, 'normal', 'hi', 'included_in_export', ?, 's', ?, 's')`
  ).run(crypto.randomUUID(), biz, planId, goalId, meId, TODAY, NOW, NOW);
}

function report(db, biz, fields) {
  db.prepare(
    `INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, unclassified, detail, started_at, updated_at)
     VALUES (?, ?, 'whatsapp', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(crypto.randomUUID(), biz, TODAY, fields.status, fields.claimed ?? null, fields.sent ?? 0, fields.failed ?? 0, fields.unclassified ?? 0, fields.detail ?? null, fields.startedAt ?? NOW - HOUR, fields.updatedAt ?? NOW - 60_000);
}

test('whatsappSend: planned WhatsApp messages but NO run report after 12:20 IST is critical (Oct 3/4: claimed, then silence)', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  seedWhatsappNudge(db, biz);
  assert.equal(checks.whatsappSend({ db, nowMs: NOW })[0].key, 'send_not_started');
});

test('whatsappSend: aborted, stalled, and "claimed but unaccounted" runs are each critical; a clean completed run is not', () => {
  const mk = () => { const db = openDb(':memory:'); const biz = seedBusiness(db); seedWhatsappNudge(db, biz); return { db, biz }; };

  let { db, biz } = mk();
  report(db, biz, { status: 'aborted', claimed: 1452, detail: 'TimeoutError' });
  assert.equal(checks.whatsappSend({ db, nowMs: NOW })[0].key, 'send_aborted');

  ({ db, biz } = mk());
  report(db, biz, { status: 'running', claimed: 1200, sent: 300, updatedAt: NOW - 40 * 60_000 });
  assert.equal(checks.whatsappSend({ db, nowMs: NOW })[0].key, 'send_stalled');

  ({ db, biz } = mk());
  report(db, biz, { status: 'completed', claimed: 1000, sent: 600, failed: 1 });
  const keys = checks.whatsappSend({ db, nowMs: NOW }).map((f) => f.key);
  assert.ok(keys.includes('send_unaccounted'));

  ({ db, biz } = mk());
  report(db, biz, { status: 'completed', claimed: 1000, sent: 1000 });
  assert.deepEqual(checks.whatsappSend({ db, nowMs: NOW }), []);
});

test('whatsappSend: nothing is judged before the 12:20 IST window', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  seedWhatsappNudge(db, biz);
  assert.deepEqual(checks.whatsappSend({ db, nowMs: Date.parse('2026-10-06T05:00:00Z') }), []);
});

// -- planning + email --------------------------------------------------------

test('planToday: no nudges at all for today after the planning run is critical', () => {
  const db = openDb(':memory:');
  assert.equal(checks.planToday({ db, nowMs: NOW })[0].key, 'no_plan_today');
});

function seedEmailNudge(db, biz) {
  seedWhatsappNudge(db, biz);
  db.prepare("UPDATE nudge SET channel = 'email', status = 'planned'").run();
}

function emailReport(db, biz, { status, claimed = null, sent = null, failed = null, detail = null, updatedAt = NOW }) {
  db.prepare(
    `INSERT INTO external_send_run (id, business_id, channel, run_date, status, claimed, sent, failed, unclassified, detail, started_at, updated_at)
     VALUES (?, ?, 'email', '2026-10-06', ?, ?, ?, ?, 0, ?, ?, ?)`
  ).run(require('node:crypto').randomUUID(), biz, status, claimed, sent, failed, detail, NOW - 60 * 60_000, updatedAt);
}

test('emailSend: planned CSP emails but NO run report after 12:20 IST is critical', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  seedEmailNudge(db, biz);
  const f = checks.emailSend({ db, nowMs: NOW });
  assert.equal(f[0].key, 'email_not_started');
  assert.equal(f[0].severity, 'crit');
});

test('emailSend: aborted, stalled and "claimed but unaccounted" are critical; failures warn; a clean run is silent', () => {
  const mk = () => { const db = openDb(':memory:'); const biz = seedBusiness(db); seedEmailNudge(db, biz); return { db, biz }; };

  let { db, biz } = mk();
  emailReport(db, biz, { status: 'aborted', claimed: 300, sent: 10, detail: '290 not sent yet — will retry' });
  assert.equal(checks.emailSend({ db, nowMs: NOW })[0].key, 'email_aborted');

  ({ db, biz } = mk());
  emailReport(db, biz, { status: 'running', claimed: 300, sent: 100, updatedAt: NOW - 40 * 60_000 });
  assert.equal(checks.emailSend({ db, nowMs: NOW })[0].key, 'email_stalled');

  ({ db, biz } = mk());
  emailReport(db, biz, { status: 'completed', claimed: 300, sent: 200, failed: 1 });
  assert.ok(checks.emailSend({ db, nowMs: NOW }).map((f) => f.key).includes('email_unaccounted'));

  ({ db, biz } = mk());
  emailReport(db, biz, { status: 'completed', claimed: 300, sent: 297, failed: 3 });
  const warn = checks.emailSend({ db, nowMs: NOW });
  assert.deepEqual(warn.map((f) => [f.key, f.severity]), [['email_failures', 'warn']]);

  ({ db, biz } = mk());
  emailReport(db, biz, { status: 'completed', claimed: 300, sent: 300, failed: 0 });
  assert.deepEqual(checks.emailSend({ db, nowMs: NOW }), []);
});

test('emailSend: nothing is judged before 12:20 IST, and a day with no planned emails is silent', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  seedEmailNudge(db, biz);
  assert.deepEqual(checks.emailSend({ db, nowMs: Date.parse('2026-10-06T06:30:00Z') }), []); // 12:00 IST
  const empty = openDb(':memory:');
  assert.deepEqual(checks.emailSend({ db: empty, nowMs: NOW }), []);
});

// -- Login Day calls --------------------------------------------------------

function seedLoginDay(db, status, calls = {}, updatedAt = 1) {
  db.exec('PRAGMA foreign_keys = OFF'); // this test writes made-up rows (CSPs and calls that were never created)
  const biz = seedBusiness(db);
  seedCallDay(db, { id: 'ld1', businessId: biz, circle: 'Patna', loginDate: '2026-10-06', callDate: '2026-10-06', schemeText: 'PMJJBY aur PMSBY', status, createdBy: 'x', createdAt: 1, updatedAt });
  let n = 0;
  for (const [st, count] of Object.entries(calls)) {
    for (let k = 0; k < count; k += 1) {
      n += 1;
      db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, scheme_name, call_id, status, planned_at) VALUES (?, 'ld1', ?, ?, ?, 'N', 's', ?, ?, 1)").run(`c${n}`, biz, `m${n}`, `1A${n}`, `LD-${n}`, st);
    }
  }
}

test('loginDayCalls: calls due that the sender never picked up are critical (within calling hours, after 20 minutes)', () => {
  const db = openDb(':memory:');
  seedLoginDay(db, 'scheduled');
  const f = checks.loginDayCalls({ db, nowMs: NOW });
  assert.equal(f.length, 1);
  assert.match(f[0].key, /^login_day_not_started:/);
  assert.equal(f[0].severity, 'crit');
});

test('loginDayCalls: calls still waiting are critical, failures warn, a clean day and a quiet day are silent, nothing is judged early', () => {
  let db = openDb(':memory:');
  seedLoginDay(db, 'calling', { queued: 5, planned: 3 });
  assert.match(checks.loginDayCalls({ db, nowMs: NOW })[0].key, /^login_day_waiting:/);

  db = openDb(':memory:');
  seedLoginDay(db, 'done', { queued: 5, failed: 2, skipped: 1 });
  assert.deepEqual(checks.loginDayCalls({ db, nowMs: NOW }).map((x) => x.severity), ['warn']);

  db = openDb(':memory:');
  seedLoginDay(db, 'done', { queued: 8, skipped: 2 });
  assert.deepEqual(checks.loginDayCalls({ db, nowMs: NOW }), []);

  assert.deepEqual(checks.loginDayCalls({ db: openDb(':memory:'), nowMs: NOW }), [], 'no login day today: nothing to say');

  // just started (5 minutes ago): the sender has not had its turn yet
  db = openDb(':memory:');
  seedLoginDay(db, 'scheduled', {}, NOW - 5 * 60_000);
  assert.deepEqual(checks.loginDayCalls({ db, nowMs: NOW }), [], 'a fresh login day is not judged yet');
  // outside calling hours the sender is not supposed to be calling: no alarm (19:30 IST)
  db = openDb(':memory:');
  seedLoginDay(db, 'scheduled');
  assert.deepEqual(checks.loginDayCalls({ db, nowMs: Date.parse('2026-10-06T14:00:00Z') }), [], 'after 7 pm: silent');
  assert.deepEqual(checks.loginDayCalls({ db, nowMs: Date.parse('2026-10-06T03:00:00Z') }), [], 'before 9 am: silent');
});

// -- runner / reconciliation -------------------------------------------------

test('runner: a problem opens a finding, persists across ticks, resolves when fixed, and reopens as a NEW row if it returns', () => {
  const db = openDb(':memory:');
  const none = () => ({ sourceDb: null, sourceMeta: { error: 'x' } });

  runOpsWatchdog(db, { nowMs: NOW, source: none }); // planToday + source unavailable
  let status = getStatus(db, NOW + 1000);
  assert.equal(status.status, 'critical');
  const firstId = status.open_findings.find((f) => f.check_key === 'no_plan_today').id;

  runOpsWatchdog(db, { nowMs: NOW + 5 * 60_000, source: none });
  status = getStatus(db, NOW + 5 * 60_000 + 1000);
  assert.equal(status.open_findings.filter((f) => f.check_key === 'no_plan_today').length, 1, 'not duplicated');
  assert.equal(status.open_findings.find((f) => f.check_key === 'no_plan_today').id, firstId);

  // Fix it: a nudge for today now exists.
  const biz = seedBusiness(db);
  seedWhatsappNudge(db, biz);
  report(db, biz, { status: 'completed', claimed: 1, sent: 1 });
  runOpsWatchdog(db, { nowMs: NOW + 10 * 60_000, source: none });
  status = getStatus(db, NOW + 10 * 60_000 + 1000);
  assert.ok(!status.open_findings.some((f) => f.check_key === 'no_plan_today'));
  assert.ok(status.recently_resolved.some((f) => f.check_key === 'no_plan_today'));
  // How it ended is kept with the problem, and Telemetry reads it back as "solved"
  const kept = db.prepare('SELECT resolution FROM ops_finding WHERE check_key = ? AND resolved_at IS NOT NULL').get('no_plan_today');
  assert.match(kept.resolution, /check passed again.*open 10 minutes/);

  // It returns -> a new row, history kept.
  db.prepare('DELETE FROM nudge').run();
  runOpsWatchdog(db, { nowMs: NOW + 15 * 60_000, source: none });
  status = getStatus(db, NOW + 15 * 60_000 + 1000);
  const again = status.open_findings.find((f) => f.check_key === 'no_plan_today');
  assert.ok(again && again.id !== firstId);
});

test('runner: a check that itself crashes shows up as a finding instead of silently passing', () => {
  const db = openDb(':memory:');
  const biz = seedBusiness(db);
  sheetSyncsRepo.create(db, makeSync(), biz, 'a');
  db.exec('DROP TABLE sheet_sync_run');
  runOpsWatchdog(db, { nowMs: NOW, source: () => ({ sourceDb: null, sourceMeta: { error: 'x' } }) });
  const keys = getStatus(db, NOW).open_findings.map((f) => f.check_key);
  assert.ok(keys.some((k) => k.startsWith('check_error_')));
});

test('getStatus: reports the watchdog as not alive when its last run is old', () => {
  const db = openDb(':memory:');
  runOpsWatchdog(db, { nowMs: Date.now(), source: () => ({ sourceDb: null, sourceMeta: { error: 'x' } }) });
  assert.equal(getStatus(db, Date.now() + 5000).watchdog_alive, true);
  assert.equal(getStatus(db, Date.now() + 60 * 60_000).watchdog_alive, false);
});

test('sourceSyncFresh: a failed sync is critical; a missing one after 10:20 IST is a warning; a completed one today is quiet', () => {
  const { sourceSyncFresh } = require('../checks');
  const { openDb } = require('../../../entities/jobs/db');
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'SBI Kiosk', ?, 'x', ?, 'x')").run(t, t);
  const run = (status, at, error = null) => db.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, error, started_at) VALUES (?, 'b1', 'scheduled', ?, ?, ?)").run(`r${Math.random()}`, status, error, at);
  const yesterday = Date.parse('2026-10-21T04:20:00Z');
  run('completed', yesterday);
  const at1030 = Date.parse('2026-10-22T05:00:00Z'); // 10:30 IST
  const at1000 = Date.parse('2026-10-22T04:30:00Z'); // 10:00 IST
  assert.deepEqual(sourceSyncFresh({ db, nowMs: at1000 }), [], 'before 10:20 it may still be on its way');
  assert.deepEqual(sourceSyncFresh({ db, nowMs: at1030 }).map((p) => [p.key, p.severity]), [['source_sync_missing:b1', 'warn']]);
  run('completed', Date.parse('2026-10-22T04:21:00Z'));
  assert.deepEqual(sourceSyncFresh({ db, nowMs: at1030 }), []);
  run('failed', Date.parse('2026-10-22T04:40:00Z'), 'database is locked');
  const f = sourceSyncFresh({ db, nowMs: at1030 });
  assert.deepEqual(f.map((p) => [p.key, p.severity]), [['source_sync_failed:b1', 'crit']]);
  assert.match(f[0].detail, /locked/);
});

test('snapshots: during the working day the hourly sheet copy must have completed within 3 hours', () => {
  const { snapshots } = require('../checks');
  const { openDb } = require('../../../entities/jobs/db');
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF'); // this test writes made-up rows (CSPs and calls that were never created)
  const noon = Date.parse('2026-10-22T07:00:00Z'); // 12:30 IST
  db.prepare("INSERT INTO csp_sheet_snapshot_run (id, business_id, trigger, started_at, status) VALUES ('a', 'b1', 'scheduled', ?, 'completed')").run(noon - 2 * 3600_000);
  assert.deepEqual(snapshots({ db, nowMs: noon }), []);
  assert.equal(snapshots({ db, nowMs: noon + 2 * 3600_000 })[0].key, 'snapshot_stale', '4 hours without a copy, in working hours');
  assert.deepEqual(snapshots({ db, nowMs: Date.parse('2026-10-22T20:00:00Z') }).length, 0, 'at night only the 26-hour rule applies');
});
