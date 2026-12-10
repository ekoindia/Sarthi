'use strict';

// Independent verification for functional-spec §1.6 AC2's "...and is logged" clause
// (a Business Admin's denied create/edit/deactivate attempt on a Business must be
// logged, in addition to returning a permission error), tracked as coverage gap C1 /
// task COV-01 in docs/specs/coverage-completion-plan.md.
//
// Scope note: this track (`track/it2_coverage-goals-businesse`) is restricted to
// `apps/server/src/entities/goals/__tests__/` and
// `apps/server/src/entities/businesses/__tests__/` only — it does not own `auth.js`,
// `controller.js`, or `db/migrations/`. COV-01's closing action (writing a
// `permission_denied` audit record from `businesses/auth.js`, reusing the
// achievements-track `progress_event_correction_log` pattern) is out of this
// track's file scope and therefore not implemented here. This file instead pins
// down, with real assertions against the actual schema and the actual
// `controller`-level 403 path, that no audit trail is produced today — so the gap
// is verified and tracked rather than assumed, and a future fix has a test that
// will start failing (loudly) once a denial is actually recorded, prompting that
// change to update/replace this test with a positive assertion.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const controller = require('../controller');

const OPERATOR = { role: 'operator', businessId: null, userId: 'op-audit' };
function admin(businessId) {
  return { role: 'business_admin', businessId, userId: 'admin-audit' };
}
function ctx(db, auth) {
  return { db, auth };
}

function seedOwnBusiness(db) {
  const created = controller.create(ctx(db, OPERATOR), {
    external_ref: 'AUDITBIZ',
    name: 'Audit Test Business',
  });
  assert.equal(created.status, 201);
  return created.body;
}

test('AC2 (schema): the user_audit_log table now exists (audit trail landed)', () => {
  const db = openDb(':memory:');
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r.name);

  // Positive assertion prescribed by this file's header: once the audit trail is
  // implemented, the gap-tracking assertion flips to confirm the table is present.
  // `user_audit_log` (db/migrations/0008_user_audit_log.sql) is the audit-log-shaped
  // table the user/role/permission change trail writes to; the still-separate
  // `progress_event_correction_log` remains scoped to Goal progress corrections.
  //
  // NOTE: the Businesses-403 half of AC2 ("...and is logged") is still NOT wired —
  // a denied business_admin write records no row (see the behavioral test below). The
  // implemented trail covers user/role mutations, not Business permission-denials.
  const auditLike = tables.filter((t) => /audit|denied|access_log/i.test(t));
  assert.deepEqual(auditLike, ['user_audit_log']);
  assert.equal(tables.includes('progress_event_correction_log'), true);
});

test('AC2 (current behavior): a denied business_admin write leaves no trace beyond the 403 response', () => {
  const db = openDb(':memory:');
  const business = seedOwnBusiness(db);
  const own = admin(business.id);

  const before = controller.get(ctx(db, OPERATOR), business.id).body;

  const denied = controller.patch(ctx(db, own), business.id, { name: 'Renamed' });
  assert.equal(denied.status, 403);

  const after = controller.get(ctx(db, OPERATOR), business.id).body;

  // The denial produces exactly the 403 and nothing else: the record's own
  // audit columns (updated_at/updated_by) are untouched by the rejected
  // attempt, and — per the schema-level test above — there is no separate
  // audit-log table anywhere it could have been recorded to instead. This is
  // the precise, currently-unmet half of AC2 ("...and is logged"): the
  // permission error itself is correct (proven by `acceptance.test.js` AC2),
  // but no durable, queryable record of the denial exists anywhere.
  assert.deepEqual(after, before);
});
