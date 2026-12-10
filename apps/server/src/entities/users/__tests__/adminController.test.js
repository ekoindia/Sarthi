'use strict';

// Unit tests for the users-management (Team) resource controller — Change A. Mirrors
// entities/businesses/__tests__/controller.test.js's style: pure controller calls over a
// real (in-memory) migrated DB, no HTTP layer. Maps to docs/architecture/security-users-change.md's
// checklist (T1-T4, R1-R7) and docs/specs/api-authz-users.md §8's AC1-AC4.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../db');
const controller = require('../adminController');
const repository = require('../repository');
const password = require('../password');

function seedBusiness(db, id) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, `EXT-${id}`, `Tenant ${id}`, now, now);
}

function seedUser(db, { id, businessId, role, email, plain = 'irrelevant-pass' }) {
  return repository.create(db, {
    id,
    businessId,
    role,
    email,
    passwordHash: password.hash(plain),
    actorId: 'system:test',
  });
}

function admin(businessId, userId = 'admin-1') {
  return { role: 'business_admin', businessId, userId };
}
function standard(businessId, userId = 'std-1') {
  return { role: 'standard_user', businessId, userId };
}
const OPERATOR = { role: 'operator', businessId: null, userId: 'op-1' };

function freshDb() {
  const db = openDb(':memory:');
  seedBusiness(db, 'biz-A');
  seedBusiness(db, 'biz-B');
  seedUser(db, { id: 'admin-a', businessId: 'biz-A', role: 'business_admin', email: 'admin-a@a.test' });
  seedUser(db, { id: 'admin-b', businessId: 'biz-B', role: 'business_admin', email: 'admin-b@b.test' });
  return db;
}

// --- AC1: create -> appears in list ------------------------------------------------
test('AC1: business admin creates a standard_user in their own business; it appears in the list', () => {
  const db = freshDb();
  const created = controller.create({ db, auth: admin('biz-A') }, {
    email: 'teammate@a.test',
    role: 'standard_user',
    password: 'Tr0ub4dor&3',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.user.business_id, 'biz-A');
  assert.equal(created.body.user.role, 'standard_user');
  assert.equal(created.body.user.status, 'active');
  assert.equal(created.body.user.password, undefined);
  assert.equal(created.body.user.password_hash, undefined);

  const listed = controller.list({ db, auth: admin('biz-A') }, {});
  assert.equal(listed.status, 200);
  const emails = listed.body.users.map((u) => u.email);
  assert.ok(emails.includes('teammate@a.test'));
  for (const u of listed.body.users) {
    assert.equal(u.password, undefined);
    assert.equal(u.password_hash, undefined);
  }
});

// --- AC2: cross-business is refused, symmetric on list + create --------------------
test('AC2: admin cannot list another business (query business_id ignored/refused)', () => {
  const db = freshDb();
  const res = controller.list({ db, auth: admin('biz-A') }, { business_id: 'biz-B' });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'forbidden');
});

test('AC2: admin cannot plant a user under another business via body business_id -- refused, nothing written', () => {
  const db = freshDb();
  const res = controller.create({ db, auth: admin('biz-A') }, {
    email: 'evil@b.test',
    role: 'standard_user',
    password: 'longenoughpw',
    business_id: 'biz-B',
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'forbidden');
  assert.equal(repository.findByEmail(db, 'evil@b.test'), undefined, 'no row written under any business');
});

// --- AC3: operator role can never be granted ---------------------------------------
test('AC3: creating role=operator is refused, never 201, no row written', () => {
  const db = freshDb();
  for (const bogus of ['operator', 'Operator', ' operator', 'superadmin', 'root']) {
    const res = controller.create({ db, auth: admin('biz-A') }, {
      email: `esc-${bogus.trim()}@a.test`,
      role: bogus,
      password: 'longenoughpw',
    });
    assert.notEqual(res.status, 201, `role="${bogus}" must never be accepted`);
    assert.ok(res.status === 422 || res.status === 403, `expected 4xx for role="${bogus}", got ${res.status}`);
    assert.equal(repository.findByEmail(db, `esc-${bogus.trim()}@a.test`), undefined);
  }
  const opRows = db.prepare("SELECT COUNT(*) AS n FROM user WHERE role = 'operator'").get();
  assert.equal(opRows.n, 0);
});

test('array-shaped role is rejected, not coerced', () => {
  const db = freshDb();
  const res = controller.create({ db, auth: admin('biz-A') }, {
    email: 'weird@a.test',
    role: ['standard_user', 'operator'],
    password: 'longenoughpw',
  });
  assert.notEqual(res.status, 201);
});

// --- Capability-before-tenancy: standard_user and operator get 403 on every route --
test('standard_user is refused on list/create/patch, including against their own business', () => {
  const db = freshDb();
  seedUser(db, { id: 'std-a', businessId: 'biz-A', role: 'standard_user', email: 'std-a@a.test' });

  const list = controller.list({ db, auth: standard('biz-A', 'std-a') }, {});
  assert.equal(list.status, 403);

  const create = controller.create({ db, auth: standard('biz-A', 'std-a') }, {
    email: 'x@a.test', role: 'standard_user', password: 'longenoughpw',
  });
  assert.equal(create.status, 403);

  const patch = controller.patch({ db, auth: standard('biz-A', 'std-a') }, 'std-a', { status: 'deactivated' });
  assert.equal(patch.status, 403);
});

test('operator is refused on every users-management route (no cross-business roster in this change)', () => {
  const db = freshDb();
  assert.equal(controller.list({ db, auth: OPERATOR }, {}).status, 403);
  assert.equal(
    controller.create({ db, auth: OPERATOR }, { email: 'x@a.test', role: 'standard_user', password: 'longenoughpw' }).status,
    403
  );
  assert.equal(controller.patch({ db, auth: OPERATOR }, 'admin-a', { status: 'deactivated' }).status, 403);
});

test('no session (req.auth absent) -> 401 on every route', () => {
  const db = freshDb();
  assert.equal(controller.list({ db, auth: null }, {}).status, 401);
  assert.equal(controller.create({ db, auth: null }, {}).status, 401);
  assert.equal(controller.patch({ db, auth: null }, 'admin-a', { status: 'deactivated' }).status, 401);
});

// --- Mass assignment: server owns id/business_id/status/created_by ----------------
test('mass-assignment fields on create are ignored; server owns id/business_id/status/created_by', () => {
  const db = freshDb();
  const res = controller.create({ db, auth: admin('biz-A') }, {
    email: 'mass@a.test',
    role: 'standard_user',
    password: 'longenoughpw',
    business_id: 'biz-A', // matches own business, so allowed through, but the rest is bogus:
    status: 'deactivated',
    id: 'u_pwned',
    created_by: 'user_sample_operator',
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.notEqual(res.body.user.id, 'u_pwned');
  assert.equal(res.body.user.status, 'active');
  const row = repository.findById(db, res.body.user.id);
  assert.equal(row.status, 'active');
});

// --- Duplicate email / validation ---------------------------------------------------
test('duplicate email (platform-wide) is refused with a non-enumerating 409', () => {
  const db = freshDb();
  const res = controller.create({ db, auth: admin('biz-A') }, {
    email: 'admin-b@b.test', // belongs to biz-B's admin
    role: 'standard_user',
    password: 'longenoughpw',
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'email_taken');
  assert.ok(!/exists/i.test(res.body.error.message), 'message must not confirm existence in wording');
});

test('missing email/password/role -> 422 validation error, no row written', () => {
  const db = freshDb();
  const res = controller.create({ db, auth: admin('biz-A') }, {});
  assert.equal(res.status, 422);
  assert.ok(res.body.error.field_errors.some((f) => f.field === 'email'));
  assert.ok(res.body.error.field_errors.some((f) => f.field === 'password'));
  assert.ok(res.body.error.field_errors.some((f) => f.field === 'role'));
});

test('a too-short password is rejected', () => {
  const db = freshDb();
  const res = controller.create({ db, auth: admin('biz-A') }, {
    email: 'short@a.test', role: 'standard_user', password: 'x',
  });
  assert.equal(res.status, 422);
});

// --- Deactivate / reactivate scoping -------------------------------------------------
test('deactivate is scoped: a foreign-business id is 404, never confirmed to exist', () => {
  const db = freshDb();
  const res = controller.patch({ db, auth: admin('biz-A') }, 'admin-b', { status: 'deactivated' });
  assert.equal(res.status, 404);
  const stillActive = repository.findById(db, 'admin-b');
  assert.equal(stillActive.status, 'active', "biz-B's admin must be untouched");
});

test('deactivate + reactivate round-trip works for a standard_user in the caller\'s own business', () => {
  const db = freshDb();
  seedUser(db, { id: 'std-a', businessId: 'biz-A', role: 'standard_user', email: 'std-a@a.test' });

  const deactivated = controller.patch({ db, auth: admin('biz-A') }, 'std-a', { status: 'deactivated' });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.body.user.status, 'deactivated');

  const reactivated = controller.patch({ db, auth: admin('biz-A') }, 'std-a', { status: 'active' });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.body.user.status, 'active');
});

test('last-admin guardrail: deactivating the sole active admin is refused with 409, admin stays active', () => {
  const db = freshDb();
  // biz-A has exactly one active admin: admin-a.
  const res = controller.patch({ db, auth: admin('biz-A') }, 'admin-a', { status: 'deactivated' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'last_admin');
  const row = repository.findById(db, 'admin-a');
  assert.equal(row.status, 'active');
});

test('last-admin guardrail does not block deactivating a standard_user, or a second admin', () => {
  const db = freshDb();
  seedUser(db, { id: 'admin-a2', businessId: 'biz-A', role: 'business_admin', email: 'admin-a2@a.test' });
  seedUser(db, { id: 'std-a', businessId: 'biz-A', role: 'standard_user', email: 'std-a@a.test' });

  const deactStd = controller.patch({ db, auth: admin('biz-A') }, 'std-a', { status: 'deactivated' });
  assert.equal(deactStd.status, 200);

  // Two active admins -> deactivating one is fine.
  const deactAdmin = controller.patch({ db, auth: admin('biz-A') }, 'admin-a2', { status: 'deactivated' });
  assert.equal(deactAdmin.status, 200);

  // Now only admin-a is active -> guardrail trips.
  const blocked = controller.patch({ db, auth: admin('biz-A') }, 'admin-a', { status: 'deactivated' });
  assert.equal(blocked.status, 409);
});

test('an already-deactivated user cannot be deactivated again (idempotent 404, not a silent 200)', () => {
  const db = freshDb();
  seedUser(db, { id: 'std-a', businessId: 'biz-A', role: 'standard_user', email: 'std-a@a.test' });
  const first = controller.patch({ db, auth: admin('biz-A') }, 'std-a', { status: 'deactivated' });
  assert.equal(first.status, 200);
  const second = controller.patch({ db, auth: admin('biz-A') }, 'std-a', { status: 'deactivated' });
  assert.equal(second.status, 404);
});

test('patch rejects any status other than active/deactivated (no role-change surface here)', () => {
  const db = freshDb();
  const res = controller.patch({ db, auth: admin('biz-A') }, 'admin-a', { role: 'business_admin' });
  assert.equal(res.status, 422);
});
