'use strict';

// Real integration coverage (real SQLite, real SqliteAgentDataStore, real
// planGoal) for the SARA/Eric plan-preview override added 2026-08-27 — see
// planner.js#buildPlanPreviewOverride's header for the real "what a human
// reviews must match what actually gets sent" problem this fixes. Every
// other planner.test.js case uses the in-memory fake store, which has no
// `.db`/`getCurrentCspFocusPlan` — this exercises the real code path those
// can't reach.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../db');
const { SqliteAgentDataStore } = require('../ports/sqliteDataStore');
const { planGoal } = require('../planner');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');

// A real progress_event ('delta', nonzero) dated `daysAgo` days ago — same
// shape jobs/inactivityControl/__tests__/runner.test.js uses; this is what
// checkNewCheckpoint() (called from the planner override under test) reads.
function seedRealActivity(db, { businessId, goalId, meId, daysAgo, now = Date.now() }) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const at = now - daysAgo * DAY_MS;
  const occurredOn = new Date(at).toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 'delta', 'inr', 'lifetime', 'system_feed', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, goalId, meId, occurredOn, at, at, at);
}

function seedFocusPlan(db, { businessId, meId, focusGoalId, considered }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO csp_focus_plan (
      id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id,
      focus_reason, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, 1, 'running', '2026-08-27', ?, 'furthest_behind', 'test', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, meId, focusGoalId, JSON.stringify(considered), now, now, now);
  // the digest reads the LIVE goals, so the goals carry the same numbers the plan was saved with
  for (const c of considered) db.prepare('UPDATE goal SET progress_value = ?, target_value = ? WHERE id = ?').run(c.progress_value, c.target_value, c.goal_id);
  return id;
}

test('planGoal for the CSP\'s current DFS-scheme focus Goal writes SARA\'s real content into the plan preview, not generic composed text', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Rekha Sharma', phone_e164: '+919800000001' });
  db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'pmsby', kind: 'activity', name: 'PMSBY' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'pmsby-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 20, progress_value = 5 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    goalId
  );

  seedFocusPlan(db, {
    businessId,
    meId,
    focusGoalId: goalId,
    considered: [{ goal_id: goalId, product: 'pmsby', progress_value: 5, target_value: 20, gap: 15 }],
  });

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  const result = await planGoal(store, goalId, { asOf: '2026-08-27' });

  assert.ok(result.plan, 'a real plan must be written');
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge, 'a real nudge must be written');
  // planGoal re-rolls the goal's progress from its real events (none here) before the preview is made, and the digest reads
  // that live goal, not the copy of 5 saved in the focus plan: so the preview says 0 done and the full 20 still to do.
  assert.match(nudge.what, /Is mahine ab tak: PMSBY-0/);
  assert.match(nudge.what, /Aaj ka focus: Pradhan Mantri Suraksha Bima Yojana mein abhi 20 enrollment baki hain/);
  assert.match(nudge.why, /SARA/);
  assert.equal(nudge.channel, 'whatsapp');
});

test('planGoal for a SIBLING (non-focus) DFS goal is untouched — ordinary composed content, not SARA\'s', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Rekha Sharma', phone_e164: '+919800000001' });
  db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1, email_opt_in = 1 WHERE id = ?').run(meId);
  const pmjjbyPaId = seedProductActivity(db, businessId, { external_ref: 'pmjjby', kind: 'activity', name: 'PMJJBY' });
  const pmjjbyGoalId = seedGoal(db, businessId, meId, pmjjbyPaId, { external_ref: 'pmjjby-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 5, progress_value = 2 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    pmjjbyGoalId
  );
  const pmsbyPaId = seedProductActivity(db, businessId, { external_ref: 'pmsby', kind: 'activity', name: 'PMSBY' });
  const pmsbyGoalId = seedGoal(db, businessId, meId, pmsbyPaId, { external_ref: 'pmsby-goal' });

  // Focus is on PMSBY, not PMJJBY — so planning PMJJBY must NOT get SARA content.
  seedFocusPlan(db, {
    businessId,
    meId,
    focusGoalId: pmsbyGoalId,
    considered: [
      { goal_id: pmjjbyGoalId, product: 'pmjjby', progress_value: 2, target_value: 5, gap: 3 },
      { goal_id: pmsbyGoalId, product: 'pmsby', progress_value: 0, target_value: 20, gap: 20 },
    ],
  });

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  const result = await planGoal(store, pmjjbyGoalId, { asOf: '2026-08-27' });

  assert.ok(result.plan);
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge);
  assert.ok(!nudge.what.includes('Is mahine ab tak'), 'not SARA content — this Goal is not the current focus');
});

test('planGoal for the real total-transactions Goal inside a real window writes Eric\'s real commission-eligibility content', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh', email: 'ramesh@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', kind: 'activity', name: 'Login Days' });
  const loginGoalId = seedGoal(db, businessId, meId, loginPaId, { external_ref: 'login-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 21, progress_value = 10 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    loginGoalId
  );
  const txnPaId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', kind: 'activity', name: 'Total Transactions' });
  const txnGoalId = seedGoal(db, businessId, meId, txnPaId, { external_ref: 'txn-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 100, progress_value = 40 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    txnGoalId
  );

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  // Real month-start window (day 1-5 UTC).
  const result = await planGoal(store, txnGoalId, { asOf: '2026-08-03' });

  assert.ok(result.plan);
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge);
  assert.match(nudge.why, /₹2,000/);
  assert.equal(nudge.channel, 'email');
});

test('planGoal for total-transactions OUTSIDE a real month-start/month-end window is untouched by Eric', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Ramesh', email: 'ramesh@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', kind: 'activity', name: 'Login Days' });
  seedGoal(db, businessId, meId, loginPaId, { external_ref: 'login-goal' });
  const txnPaId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', kind: 'activity', name: 'Total Transactions' });
  const txnGoalId = seedGoal(db, businessId, meId, txnPaId, { external_ref: 'txn-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 100, progress_value = 40 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    txnGoalId
  );

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  // Mid-month — outside both real windows.
  const result = await planGoal(store, txnGoalId, { asOf: '2026-08-15' });

  assert.ok(result.plan);
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge);
  assert.ok(!nudge.why.includes('₹2,000'), 'outside a real window, Eric never overrides the plan');
});

// E.Y.E.S plan-preview override, added 2026-09-07 — the same real move
// SARA/Eric already went through 2026-08-27. Checked FIRST, ahead of SARA,
// so a real new checkpoint crossing wins over routine scheme-focus content
// on the same carrier Goal.
test("planGoal for the CSP's current focus Goal writes E.Y.E.S's real checkpoint content when a NEW checkpoint has been crossed — not SARA's", async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Rekha Sharma', phone_e164: '+919800000001', email: 'rekha@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1, email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'pmsby', kind: 'activity', name: 'PMSBY' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'pmsby-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 20, progress_value = 5 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    goalId
  );
  seedFocusPlan(db, {
    businessId,
    meId,
    focusGoalId: goalId,
    considered: [{ goal_id: goalId, product: 'pmsby', progress_value: 5, target_value: 20, gap: 15 }],
  });

  const now = Date.parse('2026-08-27T12:00:00Z');
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  const result = await planGoal(store, goalId, { asOf: '2026-08-27' });

  assert.ok(result.plan);
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge);
  assert.match(nudge.why, /E\.Y\.E\.S/);
  assert.match(nudge.why, /5-day checkpoint/);
  assert.equal(nudge.channel, 'email');
  assert.ok(!nudge.what.includes('Is mahine ab tak'), 'E.Y.E.S wins the same carrier Goal — not SARA content');
});

test('planGoal for a single-goal CSP (no focus plan at all) still gets E.Y.E.S content on their sole active Goal', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Suresh', email: 'suresh@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'login-days', kind: 'activity', name: 'Login Days' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'login-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 21, progress_value = 5 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    goalId
  );
  // Deliberately NO csp_focus_plan row — focusPlanner.js never runs for a single-goal CSP.

  const now = Date.parse('2026-08-27T12:00:00Z');
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 3, now });

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  const result = await planGoal(store, goalId, { asOf: '2026-08-27' });

  assert.ok(result.plan);
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge);
  assert.match(nudge.why, /E\.Y\.E\.S/);
  assert.match(nudge.why, /3-day checkpoint/);
});

test('planGoal for the focus Goal with NO new checkpoint crossed falls through to SARA, untouched by E.Y.E.S', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Rekha Sharma', phone_e164: '+919800000001' });
  db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId, { external_ref: 'pmsby', kind: 'activity', name: 'PMSBY' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'pmsby-goal' });
  db.prepare('UPDATE goal SET goal_type = ?, period = ?, due_date = NULL, target_value = 20, progress_value = 5 WHERE id = ?').run(
    'monthly_recurring',
    'monthly',
    goalId
  );
  seedFocusPlan(db, {
    businessId,
    meId,
    focusGoalId: goalId,
    considered: [{ goal_id: goalId, product: 'pmsby', progress_value: 5, target_value: 20, gap: 15 }],
  });

  const now = Date.parse('2026-08-27T12:00:00Z');
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 1, now }); // real activity yesterday — no checkpoint crossed

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  const result = await planGoal(store, goalId, { asOf: '2026-08-27' });

  assert.ok(result.plan);
  const nudge = db.prepare('SELECT * FROM nudge WHERE agent_plan_id = ?').get(result.plan.id);
  assert.ok(nudge);
  assert.match(nudge.what, /Is mahine ab tak: PMSBY-0/, 'SARA content, since E.Y.E.S has nothing to say today');
  assert.ok(!nudge.why.includes('E.Y.E.S'));
});

// Real bug found 2026-08-31: SqliteAgentDataStore has no `withheld_reason` column on
// `agent_plan` (agent_plan.sql's own migration never added one — see this store's own
// header) so it best-effort re-derives the value from the persisted `rationale` text.
// Until planner.js#withheldRationale actually embedded a matching token, that derivation
// silently NEVER matched anything real planGoal ever wrote — so every real parked/failed
// plan came back from a real read with `withheld_reason: null`, and every UI surface keyed
// on it (RationaleCard, NextActionBanner, NudgeBlock) silently never saw it. This is the
// exact real scenario a genuinely-seeded partner with no phone/email opt-in hits.
test("a real failed plan (no consented contact channel), re-read from the real store, carries the real withheld_reason — not null", async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  // Deliberately no opt-in on either channel — the exact real "missing_contact" case.
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Dineshkumar Upadhyay' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'login-days', kind: 'activity', name: 'Login Days' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'login-goal' });

  const store = new SqliteAgentDataStore(db, businessId, 'test-actor');
  const result = await planGoal(store, goalId, { asOf: '2026-08-30' });

  assert.equal(result.plan.status, 'failed');
  assert.equal(result.plan.withheld_reason, 'missing_contact', "the freshly-returned plan object itself must carry it");

  const reRead = store.getPlan(result.plan.id);
  assert.equal(reRead.withheld_reason, 'missing_contact', "a plan re-read from the real store — what the API actually serves — must carry it too");
});
