'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { runSupervisorReconcile, listStaleCsps } = require('../runner');

test('a CSP with 2+ active goals and no focus plan yet is stale', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa1 = seedProductActivity(db, businessId, { external_ref: 'pa-1' });
  const pa2 = seedProductActivity(db, businessId, { external_ref: 'pa-2' });
  seedGoal(db, businessId, meId, pa1);
  seedGoal(db, businessId, meId, pa2);

  const stale = listStaleCsps(db);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].me_id, meId);
});

test('a CSP with a single active goal is never considered stale (nothing to focus between)', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa1 = seedProductActivity(db, businessId);
  seedGoal(db, businessId, meId, pa1);

  assert.deepEqual(listStaleCsps(db), []);
});

test('runSupervisorReconcile only redoes the stale CSPs, and their focus plan becomes current', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa1 = seedProductActivity(db, businessId, { external_ref: 'pa-1' });
  const pa2 = seedProductActivity(db, businessId, { external_ref: 'pa-2' });
  seedGoal(db, businessId, meId, pa1);
  seedGoal(db, businessId, meId, pa2);

  const result = await runSupervisorReconcile(db, { asOf: '2026-08-20' });

  assert.equal(result.checked, 1);
  assert.equal(result.reconciled, 1);

  const focusPlan = db
    .prepare('SELECT * FROM csp_focus_plan WHERE micro_entrepreneur_id = ? AND superseded_by IS NULL')
    .get(meId);
  assert.ok(focusPlan, 'a current focus plan now exists for this CSP');

  // Immediately re-running: nothing is stale anymore, but the rotation top-up
  // still re-verifies this CSP (there's nothing else to rotate through yet) —
  // real, idempotent re-verification, not a fresh "change detected".
  const second = await runSupervisorReconcile(db, { asOf: '2026-08-20' });
  assert.equal(second.stale_count, 0);
  assert.equal(second.checked, 1);
  assert.equal(second.rotation_count, 1);

  // With rotation explicitly disabled (minBatch: 0), the old "nothing left
  // to do" behavior still holds — confirms the stale-detection itself is
  // unchanged, only the top-up is new.
  const third = await runSupervisorReconcile(db, { asOf: '2026-08-20', minBatch: 0 });
  assert.equal(third.checked, 0);
});

test('a CSP whose goal progress moved after its last focus plan is stale again', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const pa1 = seedProductActivity(db, businessId, { external_ref: 'pa-1' });
  const pa2 = seedProductActivity(db, businessId, { external_ref: 'pa-2' });
  seedGoal(db, businessId, meId, pa1);
  const g2 = seedGoal(db, businessId, meId, pa2);

  await runSupervisorReconcile(db, { asOf: '2026-08-20' });
  assert.equal(listStaleCsps(db).length, 0);

  // Simulate fresh progress landing on g2 after the focus plan was made.
  db.prepare('UPDATE goal SET updated_at = ? WHERE id = ?').run(Date.now() + 60_000, g2);

  const stale = listStaleCsps(db);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].me_id, meId);
});

test('when nothing is stale, the tick still does real work — a rotating batch of the longest-unchecked CSPs', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  for (let i = 0; i < 8; i += 1) {
    const meId = seedMicroEntrepreneur(db, businessId, { external_ref: `ME-${i}` });
    const pa1 = seedProductActivity(db, businessId, { external_ref: `pa-${i}-1` });
    const pa2 = seedProductActivity(db, businessId, { external_ref: `pa-${i}-2` });
    seedGoal(db, businessId, meId, pa1);
    seedGoal(db, businessId, meId, pa2);
  }

  // First tick: all 8 are stale (no focus plan yet) — more than MIN_BATCH,
  // so no rotation top-up is needed this round.
  const first = await runSupervisorReconcile(db, { asOf: '2026-08-20' });
  assert.equal(first.stale_count, 8);
  assert.equal(first.rotation_count, 0);

  // Second tick: nothing is stale anymore, but the tick still checks a full
  // MIN_BATCH via rotation — every CSP, not zero.
  const second = await runSupervisorReconcile(db, { asOf: '2026-08-20' });
  assert.equal(second.stale_count, 0);
  assert.equal(second.checked, 5); // MIN_BATCH
  assert.equal(second.rotation_count, 5);
});

test('rotation never re-checks a CSP already covered by the stale batch this same tick', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  // 2 CSPs already have a current focus plan (not stale) — rotation candidates.
  for (let i = 0; i < 2; i += 1) {
    const meId = seedMicroEntrepreneur(db, businessId, { external_ref: `NOTSTALE-${i}` });
    const pa1 = seedProductActivity(db, businessId, { external_ref: `ns-${i}-1` });
    const pa2 = seedProductActivity(db, businessId, { external_ref: `ns-${i}-2` });
    seedGoal(db, businessId, meId, pa1);
    seedGoal(db, businessId, meId, pa2);
  }
  await runSupervisorReconcile(db, { asOf: '2026-08-20' }); // gives them a current focus plan

  // 3 fresh CSPs with no focus plan yet — genuinely stale this tick.
  for (let i = 0; i < 3; i += 1) {
    const meId = seedMicroEntrepreneur(db, businessId, { external_ref: `STALE-${i}` });
    const pa1 = seedProductActivity(db, businessId, { external_ref: `s-${i}-1` });
    const pa2 = seedProductActivity(db, businessId, { external_ref: `s-${i}-2` });
    seedGoal(db, businessId, meId, pa1);
    seedGoal(db, businessId, meId, pa2);
  }

  const result = await runSupervisorReconcile(db, { asOf: '2026-08-20' });
  const seenIds = result.results.map((r) => r.me_id);
  assert.equal(new Set(seenIds).size, seenIds.length); // no duplicates
  assert.equal(result.stale_count, 3);
  assert.equal(result.rotation_count, 2); // topped up to MIN_BATCH (5) with the 2 already-current CSPs
});
