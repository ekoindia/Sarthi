'use strict';

// Real end-to-end HTTP test: boots an actual Node http.Server wrapping this
// module's handler over a temp SQLite file, then drives it with real `fetch()`
// requests — exercising JSON body parsing, query parsing, and status codes for
// real, not just calling controller functions in-process.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../db');
const { createHandler } = require('../http');

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'biz-http-test-')), 'app.db');
  const db = openDb(dbFile);
  const handleBusinesses = createHandler(db);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handleBusinesses(req, res);
    if (!handled) {
      res.writeHead(404).end();
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/api/v1/businesses`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const OPERATOR_HEADER = { 'x-test-auth': JSON.stringify({ role: 'operator', userId: 'op-1' }) };

test('end-to-end: create, get, list, patch, archive over real HTTP', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ external_ref: 'AEPS', name: 'Eko Trading' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.external_ref, 'AEPS');

  const getRes = await fetch(`${baseUrl}/${created.id}`, { headers: OPERATOR_HEADER });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).id, created.id);

  const listRes = await fetch(`${baseUrl}?status=active`, { headers: OPERATOR_HEADER });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);
  assert.equal(listBody.page.total_count, 1);

  const patchRes = await fetch(`${baseUrl}/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ notes: 'patched via http' }),
  });
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).notes, 'patched via http');

  const deletePreview = await fetch(`${baseUrl}/${created.id}`, { method: 'DELETE', headers: OPERATOR_HEADER });
  assert.equal(deletePreview.status, 200);
  assert.equal((await deletePreview.json()).confirmation_required, true);

  const deleteConfirm = await fetch(`${baseUrl}/${created.id}?confirm=true`, {
    method: 'DELETE',
    headers: OPERATOR_HEADER,
  });
  assert.equal(deleteConfirm.status, 200);
  assert.equal((await deleteConfirm.json()).status, 'archived');
});

test('end-to-end: 401 with no auth, 403 for admin create, 409 duplicate external_ref, 422 bad body', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const noAuth = await fetch(baseUrl);
  assert.equal(noAuth.status, 401);

  const adminHeader = { 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'b-x', userId: 'a-1' }) };
  const forbidden = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...adminHeader },
    body: JSON.stringify({ external_ref: 'X', name: 'X' }),
  });
  assert.equal(forbidden.status, 403);

  const first = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ external_ref: 'DUP', name: 'First' }),
  });
  assert.equal(first.status, 201);

  const dup = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ external_ref: 'DUP', name: 'Second' }),
  });
  assert.equal(dup.status, 409);

  const badBody = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: 'not json',
  });
  assert.equal(badBody.status, 400);

  const unknownRoute = await fetch(`http://127.0.0.1${new URL(baseUrl).port ? ':' + new URL(baseUrl).port : ''}/api/v1/other-thing`);
  assert.equal(unknownRoute.status, 404);
});

test('end-to-end: 404 for missing id, 404 (not 403) for admin reading another business', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const missing = await fetch(`${baseUrl}/does-not-exist`, { headers: OPERATOR_HEADER });
  assert.equal(missing.status, 404);

  const created = await (
    await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
      body: JSON.stringify({ external_ref: 'AEPS', name: 'Eko Trading' }),
    })
  ).json();

  const otherAdminHeader = {
    'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'not-this-one', userId: 'a-2' }),
  };
  const res = await fetch(`${baseUrl}/${created.id}`, { headers: otherAdminHeader });
  assert.equal(res.status, 404);
});
