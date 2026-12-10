'use strict';

// AC5 (docs/product/audit-trail-prd.md) / P0-1 (docs/architecture/audit-trail-security-review.md): "no cleartext
// secrets in old->new capture" must be a STRUCTURAL property of append() itself, not a
// convention observed by its callers. This exercises the remediation the security review
// mandates: append() allowlists the `changes` keys it will accept (role/status today) and,
// belt-and-suspenders, denylists any key that looks credential-shaped even if it were ever
// added to the allowlist by mistake.

const test = require('node:test');
const assert = require('node:assert/strict');
const repository = require('../repository');
const { openTestDb, auditRecord } = require('./testDb');

test('append rejects a changes payload carrying password_hash (P0-1 structural guard)', () => {
  const db = openTestDb();
  assert.throws(
    () =>
      repository.append(
        db,
        auditRecord('biz_a', {
          changes: { password_hash: { old: null, new: 'scrypt$abc123' } },
        })
      ),
    /password_hash|not allowed|allowlist/i
  );
  assert.equal(repository.list(db, {}).totalCount, 0);
});

test('append rejects any credential-shaped key in changes, not just password_hash', () => {
  const db = openTestDb();
  for (const badKey of ['password', 'secret', 'token', 'otp', 'credential', 'api_key']) {
    assert.throws(
      () =>
        repository.append(
          db,
          auditRecord('biz_a', { changes: { [badKey]: { old: null, new: 'x' } } })
        ),
      /not allowed|allowlist|denylist|credential/i,
      `should reject changes key "${badKey}"`
    );
  }
  assert.equal(repository.list(db, {}).totalCount, 0);
});

test('append rejects a changes key outside the role/status allowlist even if benign-looking', () => {
  const db = openTestDb();
  assert.throws(
    () =>
      repository.append(
        db,
        auditRecord('biz_a', { changes: { email: { old: 'a@x.com', new: 'b@x.com' } } })
      ),
    /not allowed|allowlist/i
  );
  assert.equal(repository.list(db, {}).totalCount, 0);
});

test('append still accepts the legitimate role/status changes shapes', () => {
  const db = openTestDb();
  const created = repository.append(
    db,
    auditRecord('biz_a', {
      changes: { role: { old: null, new: 'standard_user' }, status: { old: null, new: 'active' } },
    })
  );
  assert.deepEqual(created.changes, {
    role: { old: null, new: 'standard_user' },
    status: { old: null, new: 'active' },
  });

  const deactivated = repository.append(
    db,
    auditRecord('biz_a', { changes: { status: { old: 'active', new: 'deactivated' } } })
  );
  assert.deepEqual(deactivated.changes, { status: { old: 'active', new: 'deactivated' } });
});
