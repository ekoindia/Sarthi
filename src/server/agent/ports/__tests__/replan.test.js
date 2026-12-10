'use strict';

// Regression cover for the RE-plan path against the REAL SqliteAgentDataStore.
//
// Every prior agent test drives InMemoryDataStore, which enforces no foreign keys, and the
// only sqlite-backed test (ensureSeedPlans) creates v1 plans exclusively — so nothing
// exercised "insert plan N+1 for a goal that already has a current plan" on real SQLite.
// That gap hid a live defect: `agent_plan.superseded_by REFERENCES agent_plan(id)`, and
// insertPlan points the prior row at the NEW plan's id one statement before that row exists.
// With `PRAGMA foreign_keys = ON` (which src/server/db.js sets) SQLite rejected it, so the
// daily sweep and the context-refresh re-plan both died with "FOREIGN KEY constraint failed"
// while first-ever plans kept working.
//
// These tests re-plan the same goal repeatedly on real SQLite and assert both the FK/index
// invariants and that the refreshed ME context actually lands on the new plan.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { openDb } = require('../../../db');
const { seedSampleData } = require('../../../../../scripts/lib/seedData');
const { SqliteAgentDataStore } = require('../sqliteDataStore');
const { planGoal } = require('../../planner');

function seededDb() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-replan-')), 'app.db');
  const db = openDb(dbFile);
  const seed = seedSampleData(db);
  return { db, seed };
}

function firstActiveGoal(db, businessId) {
  return db
    .prepare("SELECT * FROM goal WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL LIMIT 1")
    .get(businessId);
}

test('re-planning the same goal on real SQLite supersedes the prior plan instead of failing the FK', async () => {
  const { db, seed } = seededDb();
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'FK enforcement must be on');

  const goal = firstActiveGoal(db, seed.business.id);
  const store = new SqliteAgentDataStore(db, seed.business.id, 'test-actor');

  const v1 = await planGoal(store, goal.id, { asOf: '2026-08-01' });
  assert.ok(v1.plan, 'first plan should be written');

  // The call that used to throw "FOREIGN KEY constraint failed".
  const v2 = await planGoal(store, goal.id, { asOf: '2026-08-02' });
  assert.ok(v2.plan, 'second plan should be written');
  assert.equal(v2.plan.version, v1.plan.version + 1);

  // Exactly one current plan, and it is the newest one.
  const current = db
    .prepare('SELECT * FROM agent_plan WHERE goal_id = ? AND superseded_by IS NULL')
    .all(goal.id);
  assert.equal(current.length, 1, 'the partial unique index must still hold');
  assert.equal(current[0].id, v2.plan.id);

  // The superseded row points at a plan that really exists (the FK holds at COMMIT).
  const prior = db.prepare('SELECT superseded_by FROM agent_plan WHERE id = ?').get(v1.plan.id);
  assert.equal(prior.superseded_by, v2.plan.id);
  assert.ok(db.prepare('SELECT id FROM agent_plan WHERE id = ?').get(prior.superseded_by));

  // And the database as a whole is still referentially intact.
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('repeated sweeps keep versioning cleanly (no FK error, no duplicate current plan)', async () => {
  const { db, seed } = seededDb();
  const goal = firstActiveGoal(db, seed.business.id);
  const store = new SqliteAgentDataStore(db, seed.business.id, 'test-actor');

  for (const asOf of ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04']) {
    await planGoal(store, goal.id, { asOf });
  }

  const rows = db.prepare('SELECT version, superseded_by FROM agent_plan WHERE goal_id = ? ORDER BY version').all(goal.id);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.version), [1, 2, 3, 4]);
  assert.equal(rows.filter((r) => r.superseded_by === null).length, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a re-planned goal carries the ME background context onto the new plan as citations', async () => {
  const { db, seed } = seededDb();
  const store = new SqliteAgentDataStore(db, seed.business.id, 'test-actor');

  // Find a goal whose ME has the background-context fields the chips are built from.
  const goal = db
    .prepare(
      `SELECT g.* FROM goal g JOIN micro_entrepreneur m ON m.id = g.micro_entrepreneur_id
        WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL
          AND m.tier IS NOT NULL AND m.geo_city IS NOT NULL AND m.tenure_start IS NOT NULL
        LIMIT 1`
    )
    .get(seed.business.id);
  assert.ok(goal, 'seed data should include an ME with tier/city/tenure background context');
  const me = db.prepare('SELECT * FROM micro_entrepreneur WHERE id = ?').get(goal.micro_entrepreneur_id);

  await planGoal(store, goal.id, { asOf: '2026-08-01' });
  const result = await planGoal(store, goal.id, { asOf: '2026-08-02' });
  if (result.decision !== 'proceed') return; // a parked/achieved goal cites nothing by design

  const persisted = db.prepare('SELECT grounded_in, is_generic_fallback FROM agent_plan WHERE id = ?').get(result.plan.id);
  const chips = JSON.parse(persisted.grounded_in);
  assert.ok(chips.length > 0, 'a grounded plan must persist its citations');
  assert.equal(persisted.is_generic_fallback, 0);

  const signals = chips.map((c) => c.signal);
  assert.ok(signals.includes('location'), 'the ME location must reach the plan');
  assert.ok(signals.includes('tier'), 'the ME tier must reach the plan');
  assert.ok(signals.includes('tenure'), 'the ME tenure must reach the plan');
  assert.equal(chips.find((c) => c.signal === 'location').label, me.geo_city);

  // Tenure is measured against the PLANNING DATE, not the last progress event — a partner
  // with no event in the current period must not read back as "0-mo tenure".
  const tenureChip = chips.find((c) => c.signal === 'tenure');
  const expectedMonths = Math.max(
    0,
    Math.round((Date.parse('2026-08-02') - Date.parse(me.tenure_start)) / 86400000 / 30)
  );
  assert.equal(tenureChip.label, `${expectedMonths}-mo tenure`);
  assert.ok(expectedMonths > 0, 'the seeded ME should have a non-zero tenure to make this meaningful');

  // Every chip traces to a real source — the "no false evidence" guarantee.
  for (const chip of chips) assert.ok(chip.source && chip.source.type, `chip ${chip.signal} must cite a source`);
});

// Regression for a real production bug: countMeNudgesInWindow counted every
// nudge row scheduled in the window, including ones whose OWN plan version
// had since been superseded by a later re-plan and therefore never sent.
// A goal that gets re-planned repeatedly (daily sweep, feedback re-plan,
// context refresh, manual re-run) left a trail of these stale rows behind —
// on real data this alone was enough to exhaust the platform's 3/week
// fatigue cap with nothing ever actually sent, parking every subsequent plan
// as `fatigue_cap` forever.
test('repeated re-planning on real SQLite does not inflate the fatigue-cap count with never-sent superseded nudges', async () => {
  const { db, seed } = seededDb();
  const goal = firstActiveGoal(db, seed.business.id);
  const store = new SqliteAgentDataStore(db, seed.business.id, 'test-actor');

  // Re-plan the same goal 6 times on the same day — simulating six sweeps in
  // a row, each superseding the last, none of them ever actually sending.
  let last = null;
  for (let i = 0; i < 6; i += 1) {
    last = await planGoal(store, goal.id, { asOf: '2026-08-20' });
  }
  if (last.decision !== 'proceed' || !last.nudge) return; // nothing to assert if this goal never proceeds

  const count = store.countMeNudgesInWindow(goal.micro_entrepreneur_id, '2026-08-14', '2026-08-20');
  assert.equal(count, 1, 'only the current plan version\'s nudge should count — 5 stale re-plans must not inflate it');
});
