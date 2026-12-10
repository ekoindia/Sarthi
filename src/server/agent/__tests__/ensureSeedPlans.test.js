'use strict';

// Fix #1 (it7-change): a fresh setup + seed + boot must yield real, persisted AgentPlans
// for the sample business — not an empty GET /api/v1/agent-plans. Drives the real
// seedSampleData(db) (scripts/lib/seedData.js) then this module's boot hook against a
// freshly migrated temp SQLite db, proving it reuses the real AgentEngine/
// SqliteAgentDataStore (agent_plan rows persist), stays scoped to the seeded business
// only, and is idempotent across repeated boots.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { openDb } = require('../../db');
const { seedSampleData } = require('../../../../scripts/lib/seedData');
const { ensureInitialAgentPlans } = require('../ensureSeedPlans');

function tempDb() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-seed-plans-')), 'app.db');
  return openDb(dbFile);
}

test('no-op when no sample business has been seeded', async () => {
  const db = tempDb();
  const result = await ensureInitialAgentPlans(db);
  assert.equal(result.ran, false);
  assert.equal(result.reason, 'no_sample_business');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_plan').get().n, 0);
});

test('generates real, persisted plans for the seeded business active goals', async () => {
  const db = tempDb();
  const seed = seedSampleData(db);
  assert.equal(seed.mode, 'fresh_install');

  const result = await ensureInitialAgentPlans(db);
  assert.equal(result.ran, true);
  assert.equal(result.businessId, seed.business.id);
  assert.ok(result.planned >= 1, 'expected at least one plan to be generated');

  const rows = db.prepare('SELECT * FROM agent_plan WHERE business_id = ?').all(seed.business.id);
  assert.ok(rows.length >= 1);
  for (const row of rows) {
    // Real, substantive plans — not a stub/placeholder row.
    assert.ok(row.goal_id);
    assert.ok(row.micro_entrepreneur_id);
    assert.ok(row.rationale && row.rationale.length > 0);
    assert.ok(['running', 'verified', 'parked', 'failed'].includes(row.status));
  }
});

test('idempotent — a second call is a no-op and never duplicates plans', async () => {
  const db = tempDb();
  const seed = seedSampleData(db);
  const first = await ensureInitialAgentPlans(db);
  assert.equal(first.ran, true);
  const countAfterFirst = db.prepare('SELECT COUNT(*) AS n FROM agent_plan WHERE business_id = ?').get(seed.business.id).n;

  const second = await ensureInitialAgentPlans(db);
  assert.equal(second.ran, false);
  assert.equal(second.reason, 'already_planned');
  const countAfterSecond = db.prepare('SELECT COUNT(*) AS n FROM agent_plan WHERE business_id = ?').get(seed.business.id).n;
  assert.equal(countAfterSecond, countAfterFirst);
});

test('never plans a business other than the sample one', async () => {
  const db = tempDb();
  const seed = seedSampleData(db);

  const otherBizId = 'other-biz';
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(otherBizId, 'other-business', 'Other Business', Date.now(), Date.now());

  await ensureInitialAgentPlans(db);

  const otherPlans = db.prepare('SELECT COUNT(*) AS n FROM agent_plan WHERE business_id = ?').get(otherBizId).n;
  assert.equal(otherPlans, 0);
  const samplePlans = db.prepare('SELECT COUNT(*) AS n FROM agent_plan WHERE business_id = ?').get(seed.business.id).n;
  assert.ok(samplePlans >= 1);
});
