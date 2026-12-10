'use strict';

// functional-spec §10 CC3: "Deactivating any object with downstream dependents
// (Business -> partners; Product -> Goals; Micro-entrepreneur -> Goals; Goal ->
// in-flight agent plan) always surfaces a dependent-count confirmation before the
// action completes, and never silently orphans an in-flight agent plan."
//
// http.integration.test.js already proves `active_goal_count` is exposed on the
// detail/list view (the *data* half of CC3). This file proves the other, load-bearing
// half: that DELETE (deactivate) itself is gated on that count and requires an
// explicit confirmation step, mirroring the proven Businesses precedent
// (`apps/server/src/entities/businesses/controller.js`'s `confirmation_required` /
// `?confirm=true` pattern, cited directly in `docs/specs/coverage-completion-plan.md` C4/C7).

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createRequestHandler } = require('../router');
const { freshDb, insertBusiness, insertGoal } = require('./testDb');

async function withServer(db, fn) {
  const server = http.createServer(createRequestHandler(db));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/v1/micro-entrepreneurs`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function operatorHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', 'x-role': 'operator', 'x-user-id': 'op-1', ...extra };
}

test('CC3: deactivating a Micro-entrepreneur with active dependent Goals requires confirmation and does not delete on the first call', async () => {
  const db = freshDb();
  const bizId = insertBusiness(db, { external_ref: 'CC3-DEP' });

  await withServer(db, async (base) => {
    const createRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizId, external_ref: 'ME-CC3-1', full_name: 'Has Active Goals' }),
    });
    const created = await createRes.json();

    insertGoal(db, bizId, created.id, { status: 'active' });
    insertGoal(db, bizId, created.id, { status: 'active' });

    // First DELETE without ?confirm=true must NOT delete — it must surface the
    // dependent count so a caller can render the confirmation step.
    const firstDelete = await fetch(`${base}/${created.id}`, { method: 'DELETE', headers: operatorHeaders() });
    assert.equal(firstDelete.status, 200);
    const firstBody = await firstDelete.json();
    assert.equal(firstBody.confirmation_required, true, 'CC3: a dependent-count confirmation must be surfaced before the action completes');
    assert.equal(firstBody.dependents, 2, 'the confirmation must report the actual active-Goal dependent count');

    // Prove the first call was genuinely a no-op — the row must still be active/live.
    const getAfterFirst = await fetch(`${base}/${created.id}`, { headers: operatorHeaders() });
    const afterFirst = await getAfterFirst.json();
    assert.equal(afterFirst.status, 'active', 'CC3: an unconfirmed deactivation attempt must never silently complete');
    assert.equal(afterFirst.deleted_at, null);

    // With ?confirm=true, the deactivation proceeds.
    const confirmedDelete = await fetch(`${base}/${created.id}?confirm=true`, { method: 'DELETE', headers: operatorHeaders() });
    assert.equal(confirmedDelete.status, 200);
    const confirmedBody = await confirmedDelete.json();
    assert.equal(confirmedBody.status, 'inactive');
    assert.ok(confirmedBody.deleted_at);
  });
});

test('CC3: deactivating a Micro-entrepreneur with zero active dependent Goals proceeds without a confirmation round-trip', async () => {
  const db = freshDb();
  const bizId = insertBusiness(db, { external_ref: 'CC3-NODEP' });

  await withServer(db, async (base) => {
    const createRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizId, external_ref: 'ME-CC3-2', full_name: 'No Goals' }),
    });
    const created = await createRes.json();

    const delRes = await fetch(`${base}/${created.id}`, { method: 'DELETE', headers: operatorHeaders() });
    assert.equal(delRes.status, 200);
    const body = await delRes.json();
    assert.equal(body.status, 'inactive', 'with no dependents there is nothing to confirm, so the first call may complete directly');
    assert.ok(body.deleted_at);
  });
});
