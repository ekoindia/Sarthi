'use strict';

// Real runtime verification: boots an actual node:http server on the loopback
// interface, wired to this track's router + an in-memory SQLite DB (migrations
// applied), and drives it with real `fetch()` calls end-to-end — no mocking of
// req/res, no calling handlers directly. This is the closest thing to "launch the
// app" available given this track's scope (no app-shell/server entrypoint exists
// yet anywhere in the repo to bind to).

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

function adminHeaders(businessId, extra = {}) {
  return { 'Content-Type': 'application/json', 'x-role': 'business_admin', 'x-business-id': businessId, 'x-user-id': 'admin-1', ...extra };
}

test('unauthenticated request -> 401', async () => {
  const db = freshDb();
  await withServer(db, async (base) => {
    const res = await fetch(`${base}?business_id=x`);
    assert.equal(res.status, 401);
  });
});

test('full create -> get -> list -> patch -> delete lifecycle (operator)', async () => {
  const db = freshDb();
  const bizId = insertBusiness(db, { external_ref: 'AEPS' });

  await withServer(db, async (base) => {
    // 201 create
    const createRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({
        business_id: bizId,
        external_ref: 'ME-AEPS-1',
        full_name: 'Rekha Sharma',
        phone_e164: '+919876543210',
        sms_opt_in: true,
        tags: ['vip'],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.full_name, 'Rekha Sharma');
    assert.equal(created.sms_opt_in, true);
    assert.deepEqual(created.tags, ['vip']);
    assert.ok(created.id);

    // 409 duplicate external_ref within the same Business (strict create, api-contract §0.9)
    const dupRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizId, external_ref: 'ME-AEPS-1', full_name: 'Someone Else' }),
    });
    assert.equal(dupRes.status, 409);

    // GET one
    const getRes = await fetch(`${base}/${created.id}`, { headers: operatorHeaders() });
    assert.equal(getRes.status, 200);
    assert.equal((await getRes.json()).id, created.id);

    // GET by-ref convenience alias
    const byRefRes = await fetch(`${base}/by-ref/ME-AEPS-1?business_id=${bizId}`, { headers: operatorHeaders() });
    assert.equal(byRefRes.status, 200);
    assert.equal((await byRefRes.json()).id, created.id);

    // LIST with pagination envelope
    const listRes = await fetch(`${base}?business_id=${bizId}`, { headers: operatorHeaders() });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.data.length, 1);
    assert.equal(listBody.page.total_count, 1);
    assert.equal(listBody.page.next_cursor, null);

    // PATCH (JSON Merge Patch): partial update + explicit clear
    const patchRes = await fetch(`${base}/${created.id}`, {
      method: 'PATCH',
      headers: operatorHeaders(),
      body: JSON.stringify({ tier: 'Gold', tags: ['kyc-pending'], call_opt_in: null }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.tier, 'Gold');
    assert.deepEqual(patched.tags, ['kyc-pending']);
    assert.equal(patched.full_name, 'Rekha Sharma'); // untouched by the patch

    // 422 cross-field validation on a bad PATCH
    const badPatchRes = await fetch(`${base}/${created.id}`, {
      method: 'PATCH',
      headers: operatorHeaders(),
      body: JSON.stringify({ phone_e164: null }), // sms_opt_in is still true
    });
    assert.equal(badPatchRes.status, 422);
    const badPatchBody = await badPatchRes.json();
    assert.equal(badPatchBody.error.code, 'validation_error');

    // DELETE (soft-delete)
    const delRes = await fetch(`${base}/${created.id}`, { method: 'DELETE', headers: operatorHeaders() });
    assert.equal(delRes.status, 200);
    const deleted = await delRes.json();
    assert.equal(deleted.status, 'inactive');
    assert.notEqual(deleted.deleted_at, null);

    // Soft-deleted row is still readable (history is never destroyed, functional-spec §2.5 AC4)
    const getAfterDeleteRes = await fetch(`${base}/${created.id}`, { headers: operatorHeaders() });
    assert.equal(getAfterDeleteRes.status, 200);
  });
});

test('404 (not 403) when a Business Admin reaches for another Business\'s ME by id', async () => {
  const db = freshDb();
  const bizA = insertBusiness(db, { external_ref: 'A' });
  const bizB = insertBusiness(db, { external_ref: 'B' });

  await withServer(db, async (base) => {
    const createRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizA, external_ref: 'ME-1', full_name: 'Someone' }),
    });
    const created = await createRes.json();

    const res = await fetch(`${base}/${created.id}`, { headers: adminHeaders(bizB) });
    assert.equal(res.status, 404);
  });
});

test('Business Admin session is implicitly scoped; cannot list another Business', async () => {
  const db = freshDb();
  const bizA = insertBusiness(db, { external_ref: 'A' });
  const bizB = insertBusiness(db, { external_ref: 'B' });

  await withServer(db, async (base) => {
    await fetch(base, { method: 'POST', headers: operatorHeaders(), body: JSON.stringify({ business_id: bizA, external_ref: 'ME-A', full_name: 'A Person' }) });
    await fetch(base, { method: 'POST', headers: operatorHeaders(), body: JSON.stringify({ business_id: bizB, external_ref: 'ME-B', full_name: 'B Person' }) });

    const ownList = await fetch(base, { headers: adminHeaders(bizA) });
    const ownBody = await ownList.json();
    assert.equal(ownBody.data.length, 1);
    assert.equal(ownBody.data[0].external_ref, 'ME-A');

    const crossAttempt = await fetch(`${base}?business_id=${bizB}`, { headers: adminHeaders(bizA) });
    assert.equal(crossAttempt.status, 403);
  });
});

// functional-spec §2.5 AC1 (write path): a Business Admin naming another Business's id
// in the body is rejected, not silently overridden or ignored (api-contract §0.2).
test('403 when a Business Admin tries to create a ME under another Business', async () => {
  const db = freshDb();
  const bizA = insertBusiness(db, { external_ref: 'A' });
  const bizB = insertBusiness(db, { external_ref: 'B' });

  await withServer(db, async (base) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: adminHeaders(bizA),
      body: JSON.stringify({ business_id: bizB, external_ref: 'ME-X', full_name: 'Someone' }),
    });
    assert.equal(res.status, 403);
  });
});

// functional-spec §2.5 AC1 (by-ref path): a me_code that exists only in another
// Business must read back as "not found," not confirm it exists elsewhere.
test('404 (not found) when looking up another Business\'s me_code by-ref', async () => {
  const db = freshDb();
  const bizA = insertBusiness(db, { external_ref: 'A' });
  const bizB = insertBusiness(db, { external_ref: 'B' });

  await withServer(db, async (base) => {
    await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizB, external_ref: 'ME-ONLY-IN-B', full_name: 'B Person' }),
    });

    const res = await fetch(`${base}/by-ref/ME-ONLY-IN-B`, { headers: adminHeaders(bizA) });
    assert.equal(res.status, 404);
  });
});

test('422 when creating with sms_opt_in=true and no phone (manual create form path)', async () => {
  const db = freshDb();
  const bizId = insertBusiness(db);
  await withServer(db, async (base) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizId, external_ref: 'ME-1', full_name: 'Rekha', sms_opt_in: true }),
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.error.field_errors[0].field, 'phone_e164');
  });
});

test('malformed JSON body -> 400', async () => {
  const db = freshDb();
  await withServer(db, async (base) => {
    const res = await fetch(base, { method: 'POST', headers: operatorHeaders(), body: '{not json' });
    assert.equal(res.status, 400);
  });
});

test('unknown route -> 404', async () => {
  const db = freshDb();
  await withServer(db, async (base) => {
    const res = await fetch(`${base}/x/y/z`, { headers: operatorHeaders() });
    assert.equal(res.status, 404);
  });
});

// functional-spec §10 CC1: "Every create/edit/deactivate action ... records who
// performed it and when, visible in that object's detail view." Verifies the
// attribution fields are both correctly attributed to the acting session AND
// actually surfaced in the GET/detail-view response body, not just stored in the DB.
test('CC1: create/edit/deactivate attribution (who + when) is visible in the detail view', async () => {
  const db = freshDb();
  const bizId = insertBusiness(db, { external_ref: 'ATTR' });

  await withServer(db, async (base) => {
    const createRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders({ 'x-user-id': 'op-creator' }),
      body: JSON.stringify({ business_id: bizId, external_ref: 'ME-ATTR-1', full_name: 'Attribution Test' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.created_by, 'op-creator');
    assert.equal(created.updated_by, 'op-creator');
    assert.ok(created.created_at, 'created_at must be present in the detail view');
    assert.equal(created.updated_at, created.created_at);

    // GET (the "detail view") independently surfaces the same attribution, not just
    // the create response.
    const getRes = await fetch(`${base}/${created.id}`, { headers: operatorHeaders() });
    const fetched = await getRes.json();
    assert.equal(fetched.created_by, 'op-creator');

    const patchRes = await fetch(`${base}/${created.id}`, {
      method: 'PATCH',
      headers: adminHeaders(bizId, { 'x-user-id': 'admin-editor' }),
      body: JSON.stringify({ tier: 'Silver' }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.created_by, 'op-creator', 'created_by is immutable across edits');
    assert.equal(patched.updated_by, 'admin-editor', 'updated_by reflects the editing actor');
    assert.notEqual(patched.updated_at, created.updated_at, 'updated_at advances on edit');

    const delRes = await fetch(`${base}/${created.id}`, {
      method: 'DELETE',
      headers: operatorHeaders({ 'x-user-id': 'op-deactivator' }),
    });
    assert.equal(delRes.status, 200);
    const deactivated = await delRes.json();
    assert.equal(deactivated.updated_by, 'op-deactivator', 'deactivation is attributed to the acting operator');
    assert.ok(deactivated.deleted_at);
  });
});

// functional-spec §10 CC3: deactivating a Micro-entrepreneur with dependent Goals must
// surface a dependent-count confirmation, never silently orphan them. This module's
// contribution to that guarantee is exposing an accurate `active_goal_count` on every
// detail view so a caller can gate deactivation on it — verified here since no test
// previously exercised `activeGoalCountFor` at all.
test('CC3: active_goal_count on the detail view accurately reflects dependent Goals (active only)', async () => {
  const db = freshDb();
  const bizId = insertBusiness(db, { external_ref: 'DEP' });

  await withServer(db, async (base) => {
    const createRes = await fetch(base, {
      method: 'POST',
      headers: operatorHeaders(),
      body: JSON.stringify({ business_id: bizId, external_ref: 'ME-DEP-1', full_name: 'Has Goals' }),
    });
    const created = await createRes.json();
    assert.equal(created.active_goal_count, 0, 'no Goals yet');

    insertGoal(db, bizId, created.id, { status: 'active' });
    insertGoal(db, bizId, created.id, { status: 'active' });
    insertGoal(db, bizId, created.id, { status: 'paused' }); // must not count
    insertGoal(db, bizId, created.id, { status: 'cancelled' }); // must not count

    const getRes = await fetch(`${base}/${created.id}`, { headers: operatorHeaders() });
    const fetched = await getRes.json();
    assert.equal(fetched.active_goal_count, 2, 'only active Goals count toward the dependent-count confirmation');

    const listRes = await fetch(`${base}?business_id=${bizId}`, { headers: operatorHeaders() });
    const listBody = await listRes.json();
    assert.equal(listBody.data[0].active_goal_count, 2, 'active_goal_count is also present on list rows');
  });
});
