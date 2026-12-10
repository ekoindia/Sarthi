'use strict';

// Controller-level tests for the Achievements resource, mapped to
// docs/specs/functional-spec.md §5.7 (numbered AC1-AC5) and docs/specs/api-contract.md §0.2/§5
// (auth scoping, tenant isolation, wire error codes). Exercises `controller.js`
// in-process (pure functions, no HTTP) against an isolated in-memory DB per test —
// see __tests__/http.test.js for the real-transport end-to-end variant.

const test = require('node:test');
const assert = require('node:assert/strict');
const controller = require('../controller');
const { freshDb, seedGoalStack, insertProgressEvent, OPERATOR, admin } = require('./testFixtures');

function ctxFor(db, auth) {
  return { db, auth };
}

// The controller reads the real clock (validation.todayIso() takes no injected `now`),
// so fixture dates must be computed relative to today, not hardcoded — a hardcoded
// past date would fall into an already-closed prior month and spuriously 409/(not) 409.

// A date within the current calendar month, on/before today (open period).
// `daysBack` is clamped so it never goes before day 1 of the month.
function openPeriodDate(daysBack = 0) {
  const now = new Date();
  const day = Math.max(1, now.getUTCDate() - daysBack);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day)).toISOString().slice(0, 10);
}

// A date in the previous calendar month — always a closed period for a monthly goal.
function closedPeriodDate() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString().slice(0, 10);
}

// A date in the next calendar month — never closed (only a strictly earlier month is).
function futurePeriodDate() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 10)).toISOString().slice(0, 10);
}

// AC1 (functional-spec §5.7): "Recording an Achievement for an Active Monthly Goal
// immediately updates that Goal's visible progress % and pace status without
// requiring a page refresh delay beyond normal request latency."
test('AC1: creating an Achievement for an active Monthly Goal immediately updates the Goal rollup', () => {
  const db = freshDb();
  const { businessId, goalId } = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });

  const res = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(),
    value: 400,
  });

  assert.equal(res.status, 201, JSON.stringify(res.body));
  const goal = db.prepare('SELECT progress_value, progress_pct, pace_status FROM goal WHERE id = ?').get(goalId);
  assert.equal(goal.progress_value, 400);
  assert.equal(goal.progress_pct, 40);
  assert.ok(['on_track', 'at_risk', 'achieved', 'missed'].includes(goal.pace_status));
});

// Single-record analogue of AC2 ("re-stating the same natural key overwrites, not
// duplicates"): POST upserts in place on (goal_id, occurred_on) — 201 then 200, one row.
test('AC2 analogue: re-POSTing the same (goal_id, occurred_on) upserts in place (201 then 200), no duplicate row', () => {
  const db = freshDb();
  const { businessId, goalId } = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });

  const first = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(),
    value: 300,
  });
  assert.equal(first.status, 201);

  const second = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(),
    value: 550,
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.id, first.body.id);
  assert.equal(second.body.value, 550);

  const count = db.prepare('SELECT COUNT(*) AS n FROM progress_event WHERE goal_id = ?').get(goalId);
  assert.equal(count.n, 1);
});

// AC3: a value lower than an existing later-dated record surfaces a warning rather
// than being silently accepted. I.e. an existing record dated AFTER the one being
// created has a LOWER value than the one being created now — between the new
// (earlier) date and the existing (later) date, cumulative progress would have to
// have gone down, so this is flagged (functional-spec §5.4/§5.7 AC3).
test('AC3: a value lower than a later-dated record surfaces a non-blocking warning', () => {
  const db = freshDb();
  const { businessId, goalId } = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });

  // Existing record: later date (today), lower value.
  controller.create(ctxFor(db, OPERATOR), { goal_id: goalId, business_id: businessId, occurred_on: openPeriodDate(0), value: 100 });

  // New record: earlier date, higher value than the later-dated existing record.
  const res = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(2),
    value: 500,
  });

  assert.equal(res.status, 201);
  assert.match(res.body.warning, /progress appears to have gone backward/);
});

// AC4 (single-entity analogue): a Goal not in an open status (active/paused) rejects
// a new Achievement — "Achieved"/"Missed"/"Cancelled" are not silently ignored.
test('AC4 analogue: creating an Achievement against a non-open Goal (achieved) is rejected, not silently ignored', () => {
  const db = freshDb();
  const { businessId, goalId } = seedGoalStack(db, {
    goal: { target_value: 1000, goal_type: 'one_time', due_date: '2099-12-31', status: 'achieved' },
  });

  const res = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(),
    value: 100,
  });

  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'validation_error');
});

// AC5: only a Platform Operator may invoke the Historical Correction path; a Business
// Admin is forbidden (403), even for their own Business's record.
test('AC5: business_admin is forbidden (403) from Historical Correction; operator succeeds', () => {
  const db = freshDb();
  const closedOn = closedPeriodDate();
  const { businessId, goalId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000 } });
  const id = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: closedOn,
    value: 300,
    period_key: closedOn.slice(0, 7),
  });

  const adminAttempt = controller.correct(ctxFor(db, admin(businessId)), id, { value: 350, reason: 'fix' });
  assert.equal(adminAttempt.status, 403);

  const opAttempt = controller.correct(ctxFor(db, OPERATOR), id, { value: 350, reason: 'reconciliation' });
  assert.equal(opAttempt.status, 201, JSON.stringify(opAttempt.body));
  assert.equal(opAttempt.body.new_event.value, 350);
  assert.ok(opAttempt.body.superseded_event.superseded_at);
  assert.ok(opAttempt.body.correction_log_id);
});

// api-contract §5: PATCH is only for the currently-open period; a closed-period edit
// is 409 with code `period_closed`, naming the /corrections alternative.
test('PATCH on a closed-period Achievement is 409 period_closed, not silently applied', () => {
  const db = freshDb();
  const closedOn = closedPeriodDate();
  const { businessId, goalId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000 } });
  const id = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: closedOn,
    value: 300,
    period_key: closedOn.slice(0, 7),
  });

  const res = controller.patch(ctxFor(db, OPERATOR), id, { value: 500 });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'period_closed');

  const unchanged = controller.get(ctxFor(db, OPERATOR), id);
  assert.equal(unchanged.body.value, 300);
});

// api-contract §5: PATCH on an open-period record succeeds and recomputes the rollup;
// goal_id/occurred_on are immutable record identity (§0.7) — present in the body is 422.
test('PATCH on an open-period Achievement succeeds; goal_id/occurred_on are immutable', () => {
  const db = freshDb();
  const { businessId, goalId } = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });
  const created = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(),
    value: 300,
  }).body;

  const ok = controller.patch(ctxFor(db, OPERATOR), created.id, { value: 450, note: 'adjusted' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.value, 450);
  const goal = db.prepare('SELECT progress_value FROM goal WHERE id = ?').get(goalId);
  assert.equal(goal.progress_value, 450);

  const immutableAttempt = controller.patch(ctxFor(db, OPERATOR), created.id, { occurred_on: openPeriodDate(1) });
  assert.equal(immutableAttempt.status, 422);
});

// api-contract §0.2: naming a Goal outside an Admin's own Business is 404 (existence
// not confirmed cross-tenant); an Admin naming their OWN Goal but a mismatched
// `business_id` body field is 403 (the pin is never silently overridden/ignored).
test('tenant scoping: cross-tenant goal_id is 404; own-Goal + mismatched business_id body is 403; cross-tenant get is 404', () => {
  const db = freshDb();
  const stackA = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });
  const otherBusinessAdmin = admin('some-other-business-id');

  const crossTenantCreate = controller.create(ctxFor(db, otherBusinessAdmin), {
    goal_id: stackA.goalId,
    occurred_on: openPeriodDate(),
    value: 100,
  });
  assert.equal(crossTenantCreate.status, 404);

  const ownBusinessAdmin = admin(stackA.businessId);
  const mismatchedBodyCreate = controller.create(ctxFor(db, ownBusinessAdmin), {
    goal_id: stackA.goalId,
    business_id: 'some-other-business-id',
    occurred_on: openPeriodDate(),
    value: 100,
  });
  assert.equal(mismatchedBodyCreate.status, 403);

  const created = controller.create(ctxFor(db, OPERATOR), {
    goal_id: stackA.goalId,
    business_id: stackA.businessId,
    occurred_on: openPeriodDate(),
    value: 100,
  }).body;

  const crossTenantGet = controller.get(ctxFor(db, otherBusinessAdmin), created.id);
  assert.equal(crossTenantGet.status, 404);

  const ownGet = controller.get(ctxFor(db, ownBusinessAdmin), created.id);
  assert.equal(ownGet.status, 200);
});

// api-contract §0.4/§0.2: list requires business scoping for an Operator call (no
// "unscoped" list), and is implicitly pinned for a Business Admin.
test('list: operator must pass business scoping; admin is implicitly pinned to their own Business', () => {
  const db = freshDb();
  const stack = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });
  const seeded = controller.create(ctxFor(db, OPERATOR), { goal_id: stack.goalId, business_id: stack.businessId, occurred_on: openPeriodDate(), value: 100 });
  assert.equal(seeded.status, 201, JSON.stringify(seeded.body));

  const unscoped = controller.list(ctxFor(db, OPERATOR), {});
  assert.equal(unscoped.status, 400);

  const scoped = controller.list(ctxFor(db, OPERATOR), { business_id: stack.businessId });
  assert.equal(scoped.status, 200);
  assert.equal(scoped.body.data.length, 1);

  const adminList = controller.list(ctxFor(db, admin(stack.businessId)), {});
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.data.length, 1);
});

// api-contract §0.3: exactly one of goal_id/goal_ref is required — both or neither is 422.
test('exactly-one-of goal_id/goal_ref: neither or both is 422', () => {
  const db = freshDb();
  const { businessId } = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });

  const neither = controller.create(ctxFor(db, OPERATOR), { business_id: businessId, occurred_on: openPeriodDate(), value: 100 });
  assert.equal(neither.status, 422);

  const both = controller.create(ctxFor(db, OPERATOR), {
    business_id: businessId,
    goal_id: 'g-1',
    goal_ref: 'g-1',
    occurred_on: openPeriodDate(),
    value: 100,
  });
  assert.equal(both.status, 422);
});

// api-contract §0.6: no session at all is 401 on every route.
test('unauthenticated calls are 401', () => {
  const db = freshDb();
  const noAuthCtx = { db, auth: undefined };
  assert.equal(controller.list(noAuthCtx, {}).status, 401);
  assert.equal(controller.get(noAuthCtx, 'x').status, 401);
  assert.equal(controller.create(noAuthCtx, {}).status, 401);
  assert.equal(controller.patch(noAuthCtx, 'x', {}).status, 401);
  assert.equal(controller.correct(noAuthCtx, 'x', {}).status, 401);
});

// functional-spec §10 CC1: "records who performed it and when, visible in that
// object's detail view." Verifies attribution is both correctly attributed to the
// acting session AND actually surfaced in the GET/detail-view response, across
// create, edit, and the Historical Correction path (which additionally reports
// AC5's "and is logged" clause via correction_log_id — see repository.test.js for
// the underlying log row's corrected_by/corrected_at assertions).
test('CC1: create/edit/correct attribution (who + when) is visible in the detail view', () => {
  const db = freshDb();
  const closedOn = closedPeriodDate();
  const { businessId, goalId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000, status: 'active' } });

  const created = controller.create(ctxFor(db, OPERATOR), {
    goal_id: goalId,
    business_id: businessId,
    occurred_on: openPeriodDate(),
    value: 100,
  }).body;
  assert.equal(created.created_by, OPERATOR.userId);
  assert.equal(created.updated_by, OPERATOR.userId);
  assert.ok(created.created_at);

  const editor = admin(businessId);
  const edited = controller.patch(ctxFor(db, editor), created.id, { value: 150 }).body;
  assert.equal(edited.created_by, OPERATOR.userId, 'created_by is immutable across edits');
  assert.equal(edited.updated_by, editor.userId, 'updated_by reflects the editing actor');

  // GET (the "detail view") independently surfaces the same attribution.
  const fetched = controller.get(ctxFor(db, OPERATOR), created.id).body;
  assert.equal(fetched.updated_by, editor.userId);

  // Historical Correction path: the new (corrected) event and the audit-log
  // reference are both attributed to the operator who performed the correction.
  const closedId = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: closedOn,
    value: 300,
    period_key: closedOn.slice(0, 7),
  });
  const corrected = controller.correct(ctxFor(db, OPERATOR), closedId, { value: 350, reason: 'audit fix' });
  assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
  assert.ok(corrected.body.correction_log_id, 'AC5: the correction is separately audit-logged');

  const correctedEvent = controller.get(ctxFor(db, OPERATOR), corrected.body.new_event.id).body;
  assert.equal(correctedEvent.created_by, OPERATOR.userId);
  assert.equal(correctedEvent.updated_by, OPERATOR.userId);
});

// data-architecture §1.5.1 / api-contract §5: a correction on an already-superseded
// row is rejected, and a correction attempted while the period is still open is
// rejected in favor of PATCH — the /corrections path never overwrites in place.
test('correction: already-superseded row is 409; correcting a still-open record is rejected (use PATCH)', () => {
  const db = freshDb();
  const closedOn = closedPeriodDate();
  const { businessId, goalId, microEntrepreneurId } = seedGoalStack(db, { goal: { target_value: 1000 } });
  const closedId = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: closedOn,
    value: 300,
    period_key: closedOn.slice(0, 7),
  });
  const firstCorrection = controller.correct(ctxFor(db, OPERATOR), closedId, { value: 350, reason: 'first correction' });
  assert.equal(firstCorrection.status, 201, JSON.stringify(firstCorrection.body));

  const secondCorrection = controller.correct(ctxFor(db, OPERATOR), closedId, { value: 400, reason: 'second attempt' });
  assert.equal(secondCorrection.status, 409);

  const openOn = openPeriodDate();
  const openId = insertProgressEvent(db, {
    business_id: businessId,
    goal_id: goalId,
    micro_entrepreneur_id: microEntrepreneurId,
    occurred_on: openOn,
    value: 100,
    period_key: openOn.slice(0, 7),
  });
  const openCorrection = controller.correct(ctxFor(db, OPERATOR), openId, { value: 200, reason: 'nope' });
  assert.equal(openCorrection.status, 409);
  assert.equal(openCorrection.body.error.code, 'period_open');
});
