'use strict';

// Independent acceptance-criteria verification for the Businesses (C2) CRUD module,
// written by the Tester role — separate from the implementer's own unit tests
// (controller/repository/validation/http.test.js). Maps directly to the NUMBERED
// acceptance criteria in docs/specs/functional-spec.md §1.6 ("Businesses") and the
// cross-cutting criteria in §10 that apply to this entity, plus the wire-contract
// rules in docs/specs/api-contract.md §1 this module claims to implement.
//
// Each test is labelled with the criterion it verifies. Criteria that this module
// cannot satisfy (bulk upload, agent-plan channel enforcement) are asserted as
// explicitly out of scope below rather than skipped silently — see the final block
// and docs/product/tracks/entities-businesses/test-report.md for the reasoning.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');

const OPERATOR = { role: 'operator', businessId: null, userId: 'op-tester' };
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-tester' };
}
function ctx(db, auth) {
  return { db, auth };
}

function create(db, auth, body) {
  return controller.create(ctx(db, auth), body);
}

// --- AC1 -------------------------------------------------------------------
// "A Platform Operator can create a Business with all required fields and it
// appears in the Businesses list within the same session, status Active."
test('AC1: operator creates a Business with all fields; it appears in the list as active', () => {
  const db = openDb(':memory:');
  const res = create(db, OPERATOR, {
    external_ref: 'TRADING',
    name: 'Eko Trading',
    default_currency: 'INR',
    default_timezone: 'Asia/Kolkata',
    default_locale: 'en-IN',
    contact_email: 'ops@example.com',
    nudge_frequency_cap: 5,
    default_channels_allowed: ['sms', 'whatsapp', 'email'],
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, 'active');

  const listed = controller.list(ctx(db, OPERATOR), {});
  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.length, 1);
  assert.equal(listed.body.data[0].id, res.body.id);
  assert.equal(listed.body.data[0].status, 'active');

  const single = controller.get(ctx(db, OPERATOR), res.body.id);
  assert.equal(single.status, 200);
  assert.equal(single.body.external_ref, 'TRADING');
});

// --- AC2 -------------------------------------------------------------------
// "A Business Admin cannot create, edit identity fields of, or deactivate any
// Business, including their own — attempting to do so via UI or API returns a
// permission error and is logged."
test('AC2: business_admin is denied create, identity-field edit, and deactivate (403 each)', () => {
  const db = openDb(':memory:');
  const created = create(db, OPERATOR, { external_ref: 'SELF', name: 'Own Business' }).body;
  const own = admin(created.id);

  const createAttempt = create(db, own, { external_ref: 'NEW', name: 'New Biz' });
  assert.equal(createAttempt.status, 403);

  // Identity fields explicitly named in api-contract §1: name, status,
  // default_currency, default_timezone, default_locale — try each.
  for (const field of ['name', 'status', 'default_currency', 'default_timezone', 'default_locale']) {
    const val = field === 'status' ? 'suspended' : 'x';
    const res = controller.patch(ctx(db, own), created.id, { [field]: val });
    assert.equal(res.status, 403, `expected 403 patching identity field '${field}'`);
  }

  const deactivateAttempt = controller.remove(ctx(db, own), created.id, { confirm: 'true' });
  assert.equal(deactivateAttempt.status, 403);
  // Confirm no side effect occurred despite the attempted deactivation.
  assert.equal(controller.get(ctx(db, OPERATOR), created.id).body.status, 'active');
});

// --- AC3 / AC4 (bulk upload) — NOT IMPLEMENTED IN THIS MODULE --------------
// functional-spec §1.6 AC3 (partial-commit CSV upload) and AC4 (re-upload upsert
// by external_ref) both require `POST /businesses/bulk-upload`
// (api-contract §1). This track's http.js only routes GET/POST/PATCH/DELETE on
// the collection/{id}; there is no bulk-upload route at all, so these criteria
// cannot pass yet. Asserted explicitly (not skipped) so the gap is visible.
test('AC3/AC4: bulk-upload endpoint does not exist yet (documented gap, not a pass)', () => {
  const db = openDb(':memory:');
  const { createHandler } = require('../http');
  const handler = createHandler(db);
  // Simulate the route dispatch http.js would receive for the bulk-upload path.
  const fakeReq = {
    url: '/api/v1/businesses/bulk-upload',
    method: 'POST',
    auth: OPERATOR,
    on: () => {},
  };
  const chunks = [];
  const fakeRes = {
    writeHead: (status) => {
      fakeRes.statusCode = status;
    },
    end: (body) => {
      chunks.push(body);
    },
  };
  // http.js treats any non-empty `rest` after the base path as an `{id}` path
  // segment (here "bulk-upload"), and POST on an `{id}` path is 405 — proving
  // there is no dedicated bulk-upload handler, distinct from a real 202/422
  // bulk-import response.
  return handler(fakeReq, fakeRes).then((matched) => {
    assert.equal(matched, true);
    assert.equal(fakeRes.statusCode, 405);
  });
});

// --- AC5 (channel-exclusion enforcement on agent plans) — OUT OF SCOPE -----
// "Setting default_channels_allowed to exclude call prevents any agent plan ...
// from selecting Call" is agent-planning behavior (functional-spec §5), not
// this CRUD module. This module's only obligation is to persist and return
// the field faithfully, which is covered by the round-trip check below.
test('AC5 (partial): default_channels_allowed persists faithfully (enforcement is agent-engine\'s responsibility, not tested here)', () => {
  const db = openDb(':memory:');
  const res = create(db, OPERATOR, {
    external_ref: 'NOCALL',
    name: 'No Call Biz',
    default_channels_allowed: ['sms', 'whatsapp', 'email'],
  });
  assert.equal(res.status, 201);
  assert.ok(!res.body.default_channels_allowed.includes('call'));

  const fetched = controller.get(ctx(db, OPERATOR), res.body.id);
  assert.ok(!fetched.body.default_channels_allowed.includes('call'));
});

// --- AC6 ---------------------------------------------------------------
// "Deactivating a Business surfaces the dependent-count confirmation and, once
// confirmed, excludes that business from next-cycle plan generation while
// preserving its historical dashboard data."
test('AC6: deactivate previews accurate dependent counts, then archives on confirm; history preserved', () => {
  const db = openDb(':memory:');
  const created = create(db, OPERATOR, { external_ref: 'DEP', name: 'Has Dependents' }).body;
  const now = Date.now();
  db.prepare(
    `INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'ME-1', 'Rekha', 'active', ?, 'op', ?, 'op')`
  ).run('me-acc-1', created.id, now, now);
  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'PA-1', 'AePS', 'product', 'txn_value', 'inr', ?, 'op', ?, 'op')`
  ).run('pa-acc-1', created.id, now, now);
  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, period, starts_on, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'G-1', ?, ?, 'Goal', 'monthly_recurring', 'txn_value', 50000, 'inr', 'monthly', '2026-08-01', 'active', ?, 'op', ?, 'op')`
  ).run('g-acc-1', created.id, 'me-acc-1', 'pa-acc-1', now, now);

  const preview = controller.remove(ctx(db, OPERATOR), created.id, {});
  assert.equal(preview.status, 200);
  assert.equal(preview.body.confirmation_required, true);
  assert.deepEqual(preview.body.dependents, { micro_entrepreneurs: 1, goals: 1 });
  // Not yet archived by the preview alone.
  assert.equal(controller.get(ctx(db, OPERATOR), created.id).body.status, 'active');

  const confirmed = controller.remove(ctx(db, OPERATOR), created.id, { confirm: 'true' });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.status, 'archived');

  // "Preserving historical dashboard data" — the archived Business record and
  // its identity fields are still readable, not deleted.
  const afterArchive = controller.get(ctx(db, OPERATOR), created.id);
  assert.equal(afterArchive.status, 200);
  assert.equal(afterArchive.body.external_ref, 'DEP');
  assert.equal(afterArchive.body.status, 'archived');
});

test('AC6: re-archiving an already-archived Business is idempotent (no error)', () => {
  const db = openDb(':memory:');
  const created = create(db, OPERATOR, { external_ref: 'IDEM', name: 'Idempotent Co' }).body;
  controller.remove(ctx(db, OPERATOR), created.id, { confirm: 'true' });
  const second = controller.remove(ctx(db, OPERATOR), created.id, { confirm: 'true' });
  assert.equal(second.status, 200);
  assert.equal(second.body.status, 'archived');
});

test('AC6 (§1.5 reactivation): an operator can reactivate an archived Business via PATCH status', () => {
  const db = openDb(':memory:');
  const created = create(db, OPERATOR, { external_ref: 'REACT', name: 'Reactivate Co' }).body;
  controller.remove(ctx(db, OPERATOR), created.id, { confirm: 'true' });
  const reactivated = controller.patch(ctx(db, OPERATOR), created.id, { status: 'active' });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.body.status, 'active');
});

// --- CC1 ---------------------------------------------------------------
// "Every create/edit/deactivate action ... records who performed it and when,
// visible in that object's detail view."
test('CC1: create/edit/archive record actor and timestamp, visible on the object', async () => {
  const db = openDb(':memory:');
  const created = create(db, { ...OPERATOR, userId: 'op-creator' }, { external_ref: 'AUDIT', name: 'Audit Co' }).body;
  assert.equal(created.created_by, 'op-creator');
  assert.equal(created.updated_by, 'op-creator');
  assert.ok(Number.isFinite(Date.parse(created.created_at)));

  await new Promise((r) => setTimeout(r, 2));
  const patched = controller.patch(ctx(db, { ...OPERATOR, userId: 'op-editor' }), created.id, { notes: 'edited' })
    .body;
  assert.equal(patched.created_by, 'op-creator'); // unchanged
  assert.equal(patched.updated_by, 'op-editor');
  assert.notEqual(patched.updated_at, created.updated_at);

  const archived = controller.remove(ctx(db, { ...OPERATOR, userId: 'op-archiver' }), created.id, {
    confirm: 'true',
  }).body;
  assert.equal(archived.updated_by, 'op-archiver');
});

// --- CC4 ---------------------------------------------------------------
// "A Business Admin's session-scoped Business context is enforced identically
// across manual UI actions ... there is no capability where Business scoping is
// UI-only and bypassable via a different entry point."
test('CC4: business_admin cannot bypass their own-business scope via query params on list/get/delete', () => {
  const db = openDb(':memory:');
  const own = create(db, OPERATOR, { external_ref: 'OWN', name: 'Own' }).body;
  const other = create(db, OPERATOR, { external_ref: 'OTHER', name: 'Other' }).body;
  const ownAdmin = admin(own.id);

  // Attempting to widen the list via business_id/business_ids query params does
  // not leak the other Business — list stays pinned server-side.
  const listWithForeignParam = controller.list(ctx(db, ownAdmin), {
    business_id: other.id,
    business_ids: `${own.id},${other.id}`,
  });
  assert.equal(listWithForeignParam.body.data.length, 1);
  assert.equal(listWithForeignParam.body.data[0].id, own.id);

  // GET/DELETE on the other Business's id: not found, not merely forbidden —
  // existence of an out-of-tenant row is not confirmed (api-contract §0.2).
  assert.equal(controller.get(ctx(db, ownAdmin), other.id).status, 404);
  const deleteAttempt = controller.remove(ctx(db, ownAdmin), other.id, {});
  // business_admin is never permitted to delete at all (operator-only), so this
  // is 403 rather than 404 — verified consistent with the create/patch checks
  // in AC2, not a scoping leak.
  assert.equal(deleteAttempt.status, 403);
});

// --- Supporting wire-contract checks (api-contract §1) ---------------------
test('PATCH to an external_ref that collides with another Business is 409, not a silent overwrite', () => {
  const db = openDb(':memory:');
  create(db, OPERATOR, { external_ref: 'ALPHA', name: 'Alpha' });
  const beta = create(db, OPERATOR, { external_ref: 'BETA', name: 'Beta' }).body;

  const res = controller.patch(ctx(db, OPERATOR), beta.id, { external_ref: 'ALPHA' });
  assert.equal(res.status, 409);
});

test('list filters by status=archived returns only archived Businesses', () => {
  const db = openDb(':memory:');
  const a = create(db, OPERATOR, { external_ref: 'ARC1', name: 'Arc One' }).body;
  create(db, OPERATOR, { external_ref: 'ARC2', name: 'Arc Two' });
  controller.remove(ctx(db, OPERATOR), a.id, { confirm: 'true' });

  const res = controller.list(ctx(db, OPERATOR), { status: 'archived' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].id, a.id);
});
