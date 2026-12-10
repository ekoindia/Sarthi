'use strict';

// functional-spec §2.1 / CC4 — every non-Business bulk upload is scoped to exactly one
// Business for the whole file; a per-row `business_ref` column is honored only as a
// consistency check against that single scope, never as a way to span Businesses in
// one file. This is the single shared gate every non-Business entity module (goal,
// micro_entrepreneur, product_activity, progress_event) calls before anything else —
// direct unit coverage here, on top of each entity's own indirect exercise of it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkBusinessRefMatchesScope } = require('../domain/businessScope');

test('a blank/absent business_ref is always ok, regardless of context', () => {
  assert.deepEqual(checkBusinessRefMatchesScope({}, { businessId: 'biz-1', businessExternalRef: 'AEPS' }), {
    ok: true,
  });
  assert.deepEqual(checkBusinessRefMatchesScope({ business_ref: '' }, { businessId: 'biz-1', businessExternalRef: 'AEPS' }), {
    ok: true,
  });
  assert.deepEqual(checkBusinessRefMatchesScope({ business_ref: '   ' }, { businessId: 'biz-1', businessExternalRef: 'AEPS' }), {
    ok: true,
  });
});

test('a business_ref matching the upload scope (trimmed) is ok', () => {
  const result = checkBusinessRefMatchesScope(
    { business_ref: '  AEPS  ' },
    { businessId: 'biz-1', businessExternalRef: 'AEPS' }
  );
  assert.deepEqual(result, { ok: true });
});

test('a business_ref naming a different Business than the upload scope is rejected', () => {
  const result = checkBusinessRefMatchesScope(
    { business_ref: 'DMT' },
    { businessId: 'biz-1', businessExternalRef: 'AEPS' }
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /business_ref 'DMT' does not match this upload's Business \('AEPS'\)/);
});

test('when the context carries no businessExternalRef to check against, a present business_ref is not rejected', () => {
  // Guards against a false 409 when the caller didn't resolve the scoping Business's
  // external ref (e.g. a resolver stub in a lower-level test) — the check degrades to
  // a no-op rather than failing closed on missing context, which is the caller's
  // responsibility to supply, not this row-level gate's.
  const result = checkBusinessRefMatchesScope({ business_ref: 'DMT' }, { businessId: 'biz-1' });
  assert.deepEqual(result, { ok: true });
});
