'use strict';

// Real SQL against a real (in-memory) migrated DB, with a FAKE fetchRowsFn —
// no network, no real Google Sheets call. Covers the full-sheet snapshot:
// every non-empty column stored per CSP, re-runs overwrite rather than
// duplicate, the sheet is taken from the business's own Sheet Sync with the
// range widened, and a crashed run can't block later days.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../../entities/jobs/__tests__/helpers');
const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
const { runSheetSnapshot, getSnapshot, widenRange, compactRecord } = require('../runner');
const { createScheduler, scheduledInstant } = require('../scheduler');

function makeSync(overrides = {}) {
  return {
    name: 'Test sync',
    enabled: true,
    data_source: {
      type: 'google_sheet',
      spreadsheetId: 'sheet-1',
      range: "'Calling Sheet New'!A2:FI",
      secretKey: 'k',
      fieldTransforms: [{ sourceField: 'CSP ID', as: 'cspCode', parser: 'passthrough' }],
    },
    conditions: null,
    identity_field: 'cspCode',
    product_external_ref: 'pmjjby',
    product_name: 'PMJJBY',
    metric: 'txn_count',
    unit: 'count',
    goal_type: 'monthly_recurring',
    period: 'monthly',
    target_value: 5,
    value_field: 'x',
    cadence: 'daily',
    time_of_day: '05:30',
    ...overrides,
  };
}

test('widenRange keeps the tab and start cell, widens only the end column', () => {
  assert.equal(widenRange("'Calling Sheet New'!A2:FI"), "'Calling Sheet New'!A2:ZZ");
  assert.equal(widenRange('A2:CK10'), 'A2:ZZ10');
  assert.equal(widenRange('not a range'), 'not a range');
});

test('compactRecord keeps only non-empty cells, trimmed', () => {
  assert.deepEqual(compactRecord({ a: ' 1 ', b: '', c: null, d: undefined, e: '  ', f: 0 }), { a: '1', f: '0' });
});

test('snapshot stores every non-empty column per CSP, taken from the business\'s own sheet sync with the range widened', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: '1A850143', full_name: 'Sumit Kumar Sanu' });
  sheetSyncsRepo.create(db, makeSync(), businessId, 'actor-1');

  let seenSource = null;
  const fake = async (source) => {
    seenSource = source;
    return [
      {
        'CSP ID': '1A850143',
        'CSP Name': 'Sumit Kumar Sanu',
        'Relationship Manager': 'Vandana',
        "CSP Commission :: Sep'26": '4210',
        'Growth Streak :: Jul\'26': '3',
        '06/10/2026 :: Calling Remarks': '',
      },
      { 'CSP ID': '', 'CSP Name': 'no identity — skipped' },
    ];
  };

  const result = await runSheetSnapshot(db, { businessId }, fake);
  assert.equal(result.status, 'completed');
  assert.equal(result.row_count, 1);
  assert.equal(seenSource.range, "'Calling Sheet New'!A2:ZZ");
  assert.equal(seenSource.fieldTransforms, undefined, 'the raw sheet is wanted, not one product slice');

  const snap = getSnapshot(db, businessId, '1A850143');
  assert.equal(snap.micro_entrepreneur_id, meId);
  assert.equal(snap.data['Relationship Manager'], 'Vandana');
  assert.equal(snap.data["CSP Commission :: Sep'26"], '4210');
  assert.equal(snap.data['06/10/2026 :: Calling Remarks'], undefined, 'empty cells are not stored');
  assert.equal(snap.field_count, 5);
});

test('a second run overwrites the CSP\'s row instead of adding another', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  sheetSyncsRepo.create(db, makeSync(), businessId, 'actor-1');

  await runSheetSnapshot(db, { businessId }, async () => [{ 'CSP ID': 'C1', Score: '10' }]);
  await runSheetSnapshot(db, { businessId }, async () => [{ 'CSP ID': 'C1', Score: '20' }]);

  const rows = db.prepare('SELECT COUNT(*) AS n FROM csp_sheet_snapshot WHERE business_id = ?').get(businessId);
  assert.equal(rows.n, 1);
  assert.equal(getSnapshot(db, businessId, 'C1').data.Score, '20');
});

test('a business with no enabled google_sheet sheet sync fails cleanly, writing nothing', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);

  const result = await runSheetSnapshot(db, { businessId }, async () => [{ 'CSP ID': 'C1' }]);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /no enabled google_sheet/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM csp_sheet_snapshot').get().n, 0);
});

test('a fetch error marks the run failed and leaves earlier snapshots intact', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  sheetSyncsRepo.create(db, makeSync(), businessId, 'actor-1');
  await runSheetSnapshot(db, { businessId }, async () => [{ 'CSP ID': 'C1', Score: '10' }]);

  const result = await runSheetSnapshot(db, { businessId }, async () => {
    throw new Error('sheet unreachable');
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'sheet unreachable');
  assert.equal(getSnapshot(db, businessId, 'C1').data.Score, '10');
});

test('scheduler: not before the first time of the day, then once an hour until the last, never more often', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  sheetSyncsRepo.create(db, makeSync(), businessId, 'actor-1');

  const calls = [];
  const clock = { t: new Date('2026-10-06T03:00:00Z').getTime() }; // 08:30 IST
  const runFn = async (d, args) => {
    calls.push(clock.t);
    d.prepare(`INSERT INTO csp_sheet_snapshot_run (id, business_id, trigger, started_at, status) VALUES (?, ?, 'scheduled', ?, 'completed')`).run(`r${calls.length}`, args.businessId, clock.t);
  };
  const sched = createScheduler({ db, now: () => new Date(clock.t), runFn, timeOfDay: '03:30', lastOfDay: '14:30', everyMs: 60 * 60_000 });
  await sched.tick();
  assert.equal(calls.length, 0, 'before 09:00 IST nothing runs');
  clock.t = new Date('2026-10-06T03:31:00Z').getTime();
  await sched.tick(); await sched.tick();
  assert.equal(calls.length, 1, 'the first copy of the day, once');
  clock.t += 30 * 60_000;
  await sched.tick();
  assert.equal(calls.length, 1, 'half an hour later: not yet');
  clock.t += 31 * 60_000;
  await sched.tick();
  assert.equal(calls.length, 2, 'an hour after the last one: again');
  clock.t = new Date('2026-10-06T15:00:00Z').getTime(); // 20:30 IST
  await sched.tick();
  assert.equal(calls.length, 2, 'after 20:00 IST nothing runs');
});

test('scheduler reaps a run orphaned in "running" so it cannot block later days', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare(`INSERT INTO csp_sheet_snapshot_run (id, business_id, trigger, started_at, status) VALUES ('old', ?, 'scheduled', ?, 'running')`).run(
    businessId, Date.parse('2026-10-01T05:35:00Z')
  );

  await createScheduler({ db, now: () => new Date('2026-10-06T05:00:00Z'), runFn: async () => {} }).tick();

  const row = db.prepare(`SELECT status, error FROM csp_sheet_snapshot_run WHERE id = 'old'`).get();
  assert.equal(row.status, 'failed');
  assert.match(row.error, /reaped/);
});

test('snapshot fills a missing (or stale) RM on the CSP from the sheet column Relationship Manager, and leaves CSPs the sheet has no RM for alone', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const blank = seedMicroEntrepreneur(db, businessId, { external_ref: 'A1', full_name: 'No RM yet' });
  const stale = seedMicroEntrepreneur(db, businessId, { external_ref: 'A2', full_name: 'Moved RM' });
  const noSheetRm = seedMicroEntrepreneur(db, businessId, { external_ref: 'A3', full_name: 'Sheet silent' });
  db.prepare("UPDATE micro_entrepreneur SET rm_name = 'Old RM' WHERE id = ?").run(stale);
  db.prepare("UPDATE micro_entrepreneur SET rm_name = 'Keep Me' WHERE id = ?").run(noSheetRm);
  sheetSyncsRepo.create(db, makeSync(), businessId, 'actor-1');

  const res = await runSheetSnapshot(db, { businessId }, async () => [
    { 'CSP ID': 'A1', 'Relationship Manager': ' Vandana ' },
    { 'CSP ID': 'A2', 'Relationship Manager': 'Shiwani' },
    { 'CSP ID': 'A3', 'Relationship Manager': '' },
  ]);
  assert.equal(res.status, 'completed');
  assert.equal(res.rm_updated, 2);
  const rm = (id) => db.prepare('SELECT rm_name FROM micro_entrepreneur WHERE id = ?').get(id).rm_name;
  assert.equal(rm(blank), 'Vandana');
  assert.equal(rm(stale), 'Shiwani');
  assert.equal(rm(noSheetRm), 'Keep Me');
});
