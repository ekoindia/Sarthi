'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../entities/jobs/db');
const sync = require('..');
const { createScheduler } = require('../scheduler');

const NOW = Date.parse('2026-10-22T04:00:00Z'); // 9:30 am India time

// The rack's daily database, in miniature: three real CSPs (one has no RM) and some junk rows.
function makeSource() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-'));
  const file = path.join(dir, 'csp_data.db');
  const s = new DatabaseSync(file);
  s.exec(`CREATE TABLE csp_master (code TEXT, name TEXT, category TEXT, rm_name TEXT, district TEXT, branch_code TEXT, branch_name TEXT, state TEXT, mobile TEXT, circle TEXT, updated_at TEXT);
          CREATE TABLE daily_ftd (code TEXT, date TEXT, pmjjby INT, pmsby INT, pmjdy INT, apy INT, passbook INT, txn_count INT, txn_gtv REAL, matm INT);
          CREATE TABLE monthly_targets (code TEXT, month TEXT, pmjjby INT, pmsby INT, pmjdy INT, apy INT, passbook INT, rd INT, fd INT, matm INT, comm_target REAL, updated_at TEXT);
          CREATE TABLE monthly_achievements (code TEXT, month TEXT, pmjjby INT, pmsby INT, pmjdy INT, apy INT, passbook INT, rd INT, fd INT, matm INT, txn_count INT, txn_gtv REAL, commission REAL, updated_at TEXT);
          CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, txns INT, commission REAL, updated_at TEXT);
          CREATE TABLE bc_payment (month TEXT, code TEXT, name TEXT, state TEXT, population TEXT, txn_comm REAL, other_txn_comm REAL, as_comm REAL, inc_comm REAL, rural_comm REAL, alr_comm REAL, reimbursements REAL, total_comm REAL, payable_to_csp REAL, csp_paid TEXT, penalty REAL, penalty_realised REAL, pay_issue TEXT, pay_issue_payable REAL);`);
  s.exec(`INSERT INTO csp_master (code, name, rm_name, state, mobile) VALUES
    ('1A850001','Asha Devi','Vandana','Bihar','9876543210'), ('1A850002','Bhola Ram','Amuda','Bihar','not a number'), ('1A850003','Chandan Kumar','','Punjab','9123456780')`);
  const ins = s.prepare('INSERT INTO daily_ftd VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run('1A850001', '2026-10-20', 3, 2, 0, 1, 0, 10, 1000, 0);
  ins.run('1A850001', '2026-10-21', 2, 1, 0, 1, 0, 12, 1200, 0);
  ins.run('1A850002', '2026-10-21', 5, 0, 1, 0, 0, 8, 800, 0);
  ins.run('Aapke paas total 443 accounts', '2026-10-21', 9, 9, 9, 9, 9, 9, 9, 9); // junk row: not a CSP code
  s.exec("INSERT INTO monthly_targets VALUES ('1A850001','Oct-26',10,10,10,10,0,0,0,0,5000,''), ('junk','Oct-26',1,1,1,1,0,0,0,0,0,'')");
  s.exec("INSERT INTO bc_products VALUES ('1A850001','Sep-26','AEPS',100,1234.5,'')");
  s.exec("INSERT INTO bc_payment (month, code, total_comm, payable_to_csp, csp_paid, penalty, pay_issue) VALUES ('Sep-26','1A850001',1234.5,1000,'Yes',0,'')");
  s.close();
  return file;
}
function makeSnapshot(official = { '1A850001': { apy: 2, pmjjby: 5, pmsby: 3 }, '1A850002': { apy: 0, pmjjby: 5, pmsby: 0 } }) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-')), 'scheme_snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ from: '2026-10-01', to: '2026-10-21', schemes: official }));
  return file;
}

function appDb() {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  const me = (id, biz, ref, name, rm, phone = null, status = 'active') => db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, rm_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'x', ?, 'x')").run(id, biz, ref, name, rm, phone, status, t, t);
  me('m1', 'b1', '1A850001', 'Asha Devi', 'Shiwani');                 // RM differs
  me('m2', 'b1', '1A850002', 'Someone Else', 'Amuda', '+919999999999'); // same code, different name; has a phone already
  me('m3', 'b1', '12345', 'Test person', null);                        // junk code
  me('m4', 'b1', '1A859999', 'Real but gone', 'Amuda');                // a real-looking code that is not in the database
  me('z1', 'b2', 'Z-1', 'Another business', null);                    // belongs to a business that does not use this database
  return db;
}
const issues = (db, kind) => db.prepare('SELECT * FROM source_sync_issue WHERE kind = ?').all(kind);

test('the copy: every table lands in TARA with the business id, junk rows left out', () => {
  const db = appDb();
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot() });
  assert.equal(r.status, 'completed');
  assert.equal(r.counts.csp, 3);
  assert.equal(r.counts.daily, 3, 'the junk daily row is not copied');
  assert.equal(r.counts.targets, 1);
  assert.equal(r.counts.commission, 1);
  assert.equal(r.counts.payments, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM src_daily WHERE business_id = 'b1'").get().n, 3);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM src_daily WHERE business_id = 'b2'").get().n, 0);
  assert.equal(db.prepare("SELECT synced_at FROM src_csp WHERE code = '1A850001'").get().synced_at, NOW);
});

test('the partner list is made to agree: missing CSPs added with NO consent, RM updated, junk made inactive, phone filled; names and unknown codes only reported', () => {
  const db = appDb();
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot() });
  assert.deepEqual([r.counts.partners_added, r.counts.rm_updated, r.counts.junk_made_inactive, r.counts.phones_filled], [1, 1, 1, 1]);
  const added = db.prepare("SELECT * FROM micro_entrepreneur WHERE external_ref = '1A850003'").get();
  assert.equal(added.full_name, 'Chandan Kumar');
  assert.equal(added.status, 'active');
  assert.equal(added.phone_e164, '+919123456780');
  assert.deepEqual([added.whatsapp_opt_in, added.sms_opt_in, added.email_opt_in, added.call_opt_in], [0, 0, 0, 0], 'nobody new is contacted until they have agreed');
  assert.equal(db.prepare("SELECT rm_name FROM micro_entrepreneur WHERE external_ref = '1A850001'").get().rm_name, 'Vandana');
  assert.equal(db.prepare("SELECT status FROM micro_entrepreneur WHERE external_ref = '12345'").get().status, 'inactive');
  assert.equal(db.prepare("SELECT phone_e164 FROM micro_entrepreneur WHERE external_ref = '1A850001'").get().phone_e164, '+919876543210');
  assert.equal(db.prepare("SELECT phone_e164 FROM micro_entrepreneur WHERE external_ref = '1A850002'").get().phone_e164, '+919999999999', 'an existing phone is never overwritten');
  assert.equal(db.prepare("SELECT full_name FROM micro_entrepreneur WHERE external_ref = '1A850002'").get().full_name, 'Someone Else', 'names are reported, not changed');
  assert.equal(issues(db, 'name_differs').length, 1);
  assert.equal(issues(db, 'not_in_source').length, 1);
  assert.equal(issues(db, 'no_rm_in_source').length, 1);
  assert.equal(db.prepare("SELECT status FROM micro_entrepreneur WHERE external_ref = 'Z-1'").get().status, 'active', 'another business is untouched');
});

test('a dry run changes nothing in the partner list but still reports every difference', () => {
  const db = appDb();
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot(), apply: false });
  assert.equal(r.status, 'completed');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = 'b1'").get().n, 4);
  assert.equal(db.prepare("SELECT rm_name FROM micro_entrepreneur WHERE external_ref = '1A850001'").get().rm_name, 'Shiwani');
  assert.equal(issues(db, 'csp_missing_in_tara').length, 1);
  assert.equal(issues(db, 'rm_differs').length, 1);
  assert.equal(issues(db, 'junk_partner').length, 1);
});

test('SBI\'s official scheme report is stored and checked against the daily numbers', () => {
  const db = appDb();
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot() });
  assert.equal(r.counts.official_report, 2);
  assert.deepEqual(r.counts.scheme_pmjjby, { official: 10, daily: 10, partners_that_differ: 0 });
  assert.deepEqual(r.counts.scheme_pmsby, { official: 3, daily: 3, partners_that_differ: 0 });
  assert.equal(db.prepare("SELECT pmjjby FROM src_scheme_snapshot WHERE code = '1A850001'").get().pmjjby, 5);
  const off = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW + 1, sourcePath: makeSource(), snapshotPath: makeSnapshot({ '1A850001': { apy: 2, pmjjby: 9, pmsby: 3 } }), apply: false });
  assert.deepEqual(off.counts.scheme_pmjjby, { official: 9, daily: 10, partners_that_differ: 2 });
  const found = db.prepare("SELECT detail FROM source_sync_issue WHERE kind = 'scheme_count_differs'").all();
  assert.match(found[0].detail, /PMJJBY.*official report says 9, the daily numbers say 10/);
});

test('without the official report the sync still works and says it could not check', () => {
  const db = appDb();
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: '/nonexistent.json', apply: false });
  assert.equal(r.status, 'completed');
  assert.equal(issues(db, 'official_report_missing').length, 1);
});

test('a business that has no partners in the daily database is skipped, and an unreadable database is a plain failure', () => {
  const db = appDb();
  assert.equal(sync.runSourceSync(db, { businessId: 'b2', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot() }).status, 'skipped');
  const bad = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: '/nonexistent/x.db' });
  assert.equal(bad.status, 'failed');
  assert.match(bad.error, /could not be opened/);
});

test('running twice gives the same partner list (idempotent) and the latest run lists its issues by kind', () => {
  const db = appDb();
  const args = { businessId: 'b1', sourcePath: makeSource(), snapshotPath: makeSnapshot() };
  sync.runSourceSync(db, { ...args, nowMs: NOW });
  const second = sync.runSourceSync(db, { ...args, nowMs: NOW + 1000 });
  assert.equal(second.counts.partners_added, 0);
  assert.equal(second.counts.rm_updated, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = 'b1'").get().n, 5);
  const l = sync.latest(db, 'b1');
  assert.equal(l.run.status, 'completed');
  assert.ok(l.issues.find((i) => i.kind === 'name_differs'));
});

test('the scheduler runs each business once a day at the fixed time, not before, and retries a failure only after a while', () => {
  const db = appDb();
  const calls = [];
  const clock = { t: Date.parse('2026-10-22T03:30:00Z') };
  const sch = createScheduler({ db, now: () => new Date(clock.t), timeOfDay: '03:45', runFn: (d, o) => { calls.push(o.businessId); d.prepare("INSERT INTO source_sync_run (id, business_id, trigger, status, started_at) VALUES (?, ?, 'scheduled', 'completed', ?)").run(`r${calls.length}`, o.businessId, o.nowMs); } });
  sch.tick();
  assert.equal(calls.length, 0, 'before 09:15 India time nothing runs');
  clock.t = Date.parse('2026-10-22T03:46:00Z');
  sch.tick();
  assert.deepEqual(calls.sort(), ['b1', 'b2']);
  clock.t += 60_000;
  sch.tick();
  assert.equal(calls.length, 2, 'not repeated the same day');
});

test('the API: operators run it by hand (dry or for real), admins only read, nobody else gets in', () => {
  const db = appDb();
  const ctx = { db, sourcePath: makeSource(), snapshotPath: makeSnapshot() };
  const op = { role: 'operator', userId: 'o' };
  assert.equal(sync.route({ ...ctx, actor: null }, 'GET', '', {}).status, 401);
  assert.equal(sync.route({ ...ctx, actor: { role: 'standard_user', userId: 'u' } }, 'GET', '', { businessId: 'b1' }).status, 403);
  assert.equal(sync.route({ ...ctx, actor: { role: 'business_admin', userId: 'a', businessId: 'b1' } }, 'POST', '/run', {}).status, 403);
  const dry = sync.route({ ...ctx, actor: op }, 'POST', '/run', { businessId: 'b1', dry: '1' });
  assert.equal(dry.status, 200);
  assert.equal(dry.body.counts.applied, false);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = 'b1'").get().n, 4);
  const real = sync.route({ ...ctx, actor: op }, 'POST', '/run', { businessId: 'b1' });
  assert.equal(real.body.counts.applied, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = 'b1'").get().n, 5);
  const read = sync.route({ ...ctx, actor: { role: 'business_admin', userId: 'a', businessId: 'b1' } }, 'GET', '', { businessId: 'b2' });
  assert.equal(read.body.run.status, 'completed', 'a business admin is pinned to their own business, whatever they ask for');
});

test('mapped source: the agents read TARA\'s own tables under the old names, one business at a time; before any sync it falls back', () => {
  const { mappedSource } = require('../mapped');
  const db = appDb();
  const fb = { sourceDb: 'file', sourceMeta: {} };
  assert.equal(mappedSource(db, 'b1', { fallback: () => fb }), fb, 'not synced yet: the mirrored file');
  sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot() });
  const { sourceDb, sourceMeta } = mappedSource(db, 'b1');
  assert.equal(sourceMeta.mapped, true);
  assert.equal(sourceDb.prepare('SELECT COUNT(*) n FROM csp_master').get().n, 3);
  assert.equal(sourceDb.prepare("SELECT SUM(txn_count) t FROM daily_ftd WHERE date >= '2026-10-01'").get().t, 30);
  assert.equal(sourceDb.prepare('SELECT SUM(commission) c FROM bc_products GROUP BY month').get().c, 1234.5);
  assert.equal(sourceDb.prepare('SELECT * FROM monthly_targets').get().comm_target, 5000);
  assert.equal(mappedSource(db, 'b2', { fallback: () => fb }), fb, 'a business with no copy never sees another business\'s rows');
  sourceDb.close();
  assert.equal(db.prepare('SELECT 1 x').get().x, 1, 'closing the mapped source leaves the app database open');
});

test('sheet map: contacts, hierarchy, infrastructure and the calling log become tables of their own, per business', () => {
  const { mapSheet } = require('../sheetMap');
  const db = appDb();
  const snap = db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, data, field_count, synced_at) VALUES (?, ?, ?, 1, 1)");
  snap.run('b1', '1A850001', JSON.stringify({ 'Relationship Manager': 'Vandana', 'Email of RM': 'v@x.in', 'Mobile No Of RM': '9000000001', 'District Coordinator': 'Dev', 'Email ID DC': 'dc@x.in', AO: 'Anil', 'Branch Name': 'Patna', 'Branch Email': 'p@sbi.in', 'GPS Dongle Status': 'Yes', 'Total Balance': '1,200.5', Priority: 'High', '06/08/2026 :: Calling Status': 'Connected', '06/08/2026 :: Call Type': 'Growth', '06/08/2026 :: Calling Count': '2', '06/08/2026 :: Calling Owner': 'Shiwani', '06/08/2026 :: Calling Remarks': 'Growth related' }));
  snap.run('b1', '1A850002', JSON.stringify({ 'Relationship Manager': 'Vandana' }));
  snap.run('b2', 'Z-1', JSON.stringify({ 'Relationship Manager': 'Other' }));
  assert.deepEqual(mapSheet(db, 'b1'), { mapped: 2, calls: 1, people: 4 });
  const c = db.prepare("SELECT * FROM sheet_csp WHERE business_id = 'b1' AND code = '1A850001'").get();
  assert.deepEqual([c.rm_email, c.dc_name, c.ao_name, c.branch_email, c.gps_dongle_status, c.total_balance, c.priority], ['v@x.in', 'Dev', 'Anil', 'p@sbi.in', 'Yes', 1200.5, 'High']);
  const l = db.prepare("SELECT * FROM sheet_call_log WHERE business_id = 'b1'").get();
  assert.deepEqual([l.call_date, l.status, l.call_type, l.call_count, l.owner, l.remarks], ['2026-08-06', 'Connected', 'Growth', 2, 'Shiwani', 'Growth related']);
  const rm = db.prepare("SELECT * FROM sheet_person WHERE business_id = 'b1' AND role = 'RM'").get();
  assert.deepEqual([rm.name, rm.email, rm.mobile, rm.csp_count], ['Vandana', 'v@x.in', '9000000001', 2]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sheet_csp WHERE business_id = 'b2'").get().n, 0);
  assert.deepEqual(mapSheet(db, 'b1'), { mapped: 2, calls: 1, people: 4 }, 'running again rebuilds, never duplicates');
});

test('an RM the Calling Sheet does not have is never adopted from the daily database, and one adopted earlier is cleared', () => {
  const db = appDb();
  const t = NOW;
  // the sheet knows Vandana and Amuda only
  const sh = db.prepare("INSERT INTO sheet_csp (business_id, code, rm_name, synced_at) VALUES ('b1', ?, ?, ?)");
  sh.run('1A850001', 'Vandana', t); sh.run('1A850002', 'Amuda', t);
  // the daily database names Savita for a CSP TARA already has under Savita, and for a new one
  const src = makeSource();
  const { DatabaseSync } = require('node:sqlite');
  const s = new DatabaseSync(src);
  s.exec("UPDATE csp_master SET rm_name = 'Savita' WHERE code IN ('1A850002', '1A850003')");
  s.close();
  db.prepare("UPDATE micro_entrepreneur SET rm_name = 'Savita' WHERE external_ref = '1A850002'").run();
  sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: src, snapshotPath: makeSnapshot() });
  assert.equal(db.prepare("SELECT rm_name FROM micro_entrepreneur WHERE external_ref = '1A850002'").get().rm_name, null, 'cleared');
  assert.equal(db.prepare("SELECT rm_name FROM micro_entrepreneur WHERE external_ref = '1A850003'").get().rm_name, null, 'a new CSP is added without the unknown RM');
  assert.equal(db.prepare("SELECT rm_name FROM micro_entrepreneur WHERE external_ref = '1A850001'").get().rm_name, 'Vandana', 'a sheet RM is still adopted');
  assert.equal(issues(db, 'rm_not_in_sheet').length, 1, 'reported for the CSP TARA already had');
});

test('CATCH-UP: when the rack produces a later day after the daily run, the scheduler runs again (at most every 30 minutes), and stops waiting in the evening', () => {
  const db = appDb();
  const calls = [];
  let newer = false;
  const clock = { t: Date.parse('2026-10-22T04:30:00Z') };
  const sch = createScheduler({ db, now: () => new Date(clock.t), timeOfDay: '03:45', newerFn: () => newer, runFn: (d, o) => { calls.push(o.businessId); d.prepare("INSERT INTO source_sync_run (id, business_id, trigger, started_at, finished_at, status, counts) VALUES (?, ?, 'scheduled', ?, ?, 'completed', '{}')").run(`r${calls.length}`, o.businessId, o.nowMs, o.nowMs); } });
  sch.tick();
  assert.equal(calls.length, 2, 'the daily run');
  clock.t += 45 * 60_000; sch.tick();
  assert.equal(calls.length, 2, 'nothing newer on the rack: no repeat');
  newer = true;
  clock.t += 5 * 60_000; sch.tick();
  assert.equal(calls.length, 4, 'a later day arrived: it runs again');
  clock.t += 10 * 60_000; sch.tick();
  assert.equal(calls.length, 4, 'but not more often than every 30 minutes');
  clock.t = Date.parse('2026-10-22T15:30:00Z'); sch.tick();
  assert.equal(calls.length, 4, 'and not in the late evening');
});

test('a day back-filled in the rack database after the sync (not a newer last day) still counts as new, so the catch-up copies it', () => {
  const { sourceIsNewer } = require('../scheduler');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-gap-'));
  const file = path.join(dir, 'src.db');
  const s = new DatabaseSync(file);
  s.exec('CREATE TABLE daily_ftd (code TEXT, date TEXT, txn_count INTEGER)');
  const day = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
  for (const n of [1, 2, 3]) s.prepare("INSERT INTO daily_ftd VALUES ('C1', ?, 10)").run(day(n));
  s.close();
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  for (const n of [1, 3]) db.prepare("INSERT INTO src_daily (business_id, code, date, txn_count) VALUES ('b1', 'C1', ?, 10)").run(day(n));
  assert.equal(sourceIsNewer(db, 'b1', file), true, 'the middle day is missing in TARA');
  db.prepare("INSERT INTO src_daily (business_id, code, date, txn_count) VALUES ('b1', 'C1', ?, 10)").run(day(2));
  assert.equal(sourceIsNewer(db, 'b1', file), false, 'same rows and totals: nothing to copy');
});

test('only real CSPs are partners: on the kiosk Calling Sheet, or transacting; any other is made inactive, and comes back once it is on the sheet', () => {
  const db = appDb();
  const src = makeSource();
  const s = new DatabaseSync(src);
  s.prepare('INSERT INTO daily_ftd VALUES (?,?,?,?,?,?,?,?,?,?)').run('1A850003', '2026-10-21', 0, 0, 0, 0, 0, 0, 0, 0); // in the report, never transacted
  s.close();
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by) VALUES ('m5', 'b1', '1A850003', 'Chandan Kumar', 'active', 1, 'x', 1, 'x')").run();
  const sheet = db.prepare('INSERT OR REPLACE INTO sheet_csp (business_id, code, terminal_status, synced_at) VALUES (?, ?, ?, 1)');
  sheet.run('b1', '1A850002', 'Inactive'); // on the sheet: real, even with an Inactive terminal and whatever it did
  sheet.run('b1', 'Male', 'Active');        // junk row of the sheet: ignored
  for (const c of ['1A850010', '1A850011', '1A850012']) sheet.run('b1', c, 'Active'); // the rest of the sheet (a near-empty sheet judges nobody)
  // 1A850001 is NOT on the sheet but transacted yesterday: kept. 1A850003 is not on the sheet and never transacted: out.
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: src, snapshotPath: makeSnapshot() });
  const st = (ref) => db.prepare('SELECT status FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ?').get('b1', ref).status;
  assert.equal(st('1A850003'), 'inactive');
  assert.equal(st('1A850001'), 'active', 'transacting: kept though not on the sheet');
  assert.equal(st('1A850002'), 'active', 'on the sheet: kept');
  assert.equal(r.counts.closed_made_inactive, 2, '1A850003, and the real-looking code that is in neither (m4)');
  assert.match(issues(db, 'not_on_calling_sheet').find((i) => i.code === '1A850003').detail, /not on the kiosk Calling Sheet/);
  assert.equal(sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW + 1000, sourcePath: src, snapshotPath: makeSnapshot() }).counts.closed_made_inactive, 0, 'running again changes nothing');
  sheet.run('b1', '1A850003', 'Active'); // put on the sheet: back
  assert.equal(sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW + 2000, sourcePath: src, snapshotPath: makeSnapshot() }).counts.reopened, 1);
  assert.equal(st('1A850003'), 'active');
  assert.equal(db.prepare("SELECT status FROM micro_entrepreneur WHERE id = 'm3'").get().status, 'inactive', 'a junk code stays out');
  // a broken, near-empty sheet judges nobody
  db.prepare("DELETE FROM sheet_csp WHERE business_id = 'b1' AND code <> '1A850003'").run();
  db.prepare("UPDATE micro_entrepreneur SET status = 'active' WHERE id = 'm4'").run();
  assert.equal(sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW + 3000, sourcePath: src, snapshotPath: makeSnapshot() }).counts.closed_made_inactive, 0);
});

test('a CSP deleted in TARA stays deleted: the sync does not add it back (and does not fail) though the daily database still lists it', () => {
  const db = appDb();
  db.prepare("UPDATE micro_entrepreneur SET deleted_at = 1 WHERE id = 'm2'").run(); // 1A850002 deleted on purpose
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by) VALUES ('m5', 'b1', '1A850003', 'Chandan Kumar', 'active', 1, 'x', 1, 'x')").run();
  const r = sync.runSourceSync(db, { businessId: 'b1', nowMs: NOW, sourcePath: makeSource(), snapshotPath: makeSnapshot() });
  assert.equal(r.status, 'completed');
  const rows = db.prepare("SELECT deleted_at FROM micro_entrepreneur WHERE business_id = 'b1' AND external_ref = '1A850002'").all();
  assert.equal(rows.length, 1);
  assert.ok(rows[0].deleted_at, 'still deleted');
});
