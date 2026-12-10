'use strict';

// Real end-to-end HTTP test: boots an actual Node http.Server wrapping this
// module's handler over a temp SQLite file + temp secret store, then drives it with
// real `fetch()` requests, mirroring
// apps/server/src/entities/businesses/__tests__/http.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../db');
const { createSecretStore } = require('../secrets');
const { createHandler } = require('../http');

function startServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-http-test-'));
  const db = openDb(path.join(tmpDir, 'app.db'));
  const secretStore = createSecretStore({ file: path.join(tmpDir, 'secrets.enc'), masterSecret: 'test-master-secret' });
  const handleSettings = createHandler(db, secretStore);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handleSettings(req, res);
    if (!handled) {
      res.writeHead(404).end();
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/api/v1/settings/llm`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const OPERATOR_HEADER = { 'x-test-auth': JSON.stringify({ role: 'operator', userId: 'op-1' }) };
const ADMIN_HEADER = { 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'biz-1', userId: 'admin-1' }) };

test('end-to-end: GET starts unconfigured, PUT key + selection makes it configured, key is never returned', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const initial = await fetch(baseUrl, { headers: OPERATOR_HEADER });
  assert.equal(initial.status, 200);
  const initialBody = await initial.json();
  assert.equal(initialBody.provider, null);
  assert.equal(initialBody.providers.find((p) => p.id === 'anthropic').configured, false);

  const putKeyRes = await fetch(`${baseUrl}/key`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ provider: 'anthropic', apiKey: 'sk-ant-real-secret-value' }),
  });
  assert.equal(putKeyRes.status, 200);
  assert.equal(JSON.stringify(await putKeyRes.json()).includes('sk-ant-real-secret-value'), false);

  const putSelectionRes = await fetch(baseUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ provider: 'anthropic' }),
  });
  assert.equal(putSelectionRes.status, 200);

  const after = await fetch(baseUrl, { headers: OPERATOR_HEADER });
  const afterBody = await after.json();
  assert.equal(afterBody.provider, 'anthropic');
  assert.equal(afterBody.activeConfigured, true);
  const anthropic = afterBody.providers.find((p) => p.id === 'anthropic');
  assert.equal(anthropic.hasKey, true);
  assert.equal(JSON.stringify(afterBody).includes('sk-ant-real-secret-value'), false);

  const deleteRes = await fetch(`${baseUrl}/key`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ provider: 'anthropic' }),
  });
  assert.equal(deleteRes.status, 200);

  const afterDelete = await fetch(baseUrl, { headers: OPERATOR_HEADER });
  const afterDeleteBody = await afterDelete.json();
  assert.equal(afterDeleteBody.providers.find((p) => p.id === 'anthropic').hasKey, false);
  assert.equal(afterDeleteBody.activeConfigured, false);
});

test('end-to-end: 401 with no auth, 403 for a business_admin on every route', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const noAuth = await fetch(baseUrl);
  assert.equal(noAuth.status, 401);

  const getForbidden = await fetch(baseUrl, { headers: ADMIN_HEADER });
  assert.equal(getForbidden.status, 403);

  const putForbidden = await fetch(baseUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...ADMIN_HEADER },
    body: JSON.stringify({ provider: 'offline' }),
  });
  assert.equal(putForbidden.status, 403);

  const keyForbidden = await fetch(`${baseUrl}/key`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...ADMIN_HEADER },
    body: JSON.stringify({ provider: 'anthropic', apiKey: 'x' }),
  });
  assert.equal(keyForbidden.status, 403);

  const testForbidden = await fetch(`${baseUrl}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ADMIN_HEADER },
    body: JSON.stringify({ provider: 'offline' }),
  });
  assert.equal(testForbidden.status, 403);
});

test('end-to-end: an operator can never enumerate another businesses data through this route (no businessId concept here), 404 for unknown sub-route, 400 for malformed JSON', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const unknown = await fetch(`${baseUrl}/not-a-real-thing`, { headers: OPERATOR_HEADER });
  assert.equal(unknown.status, 404);

  const badJson = await fetch(baseUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: 'not json',
  });
  assert.equal(badJson.status, 400);

  const otherRoute = await fetch(`http://127.0.0.1${new URL(baseUrl).port ? ':' + new URL(baseUrl).port : ''}/api/v1/other-thing`);
  assert.equal(otherRoute.status, 404);
});

test('end-to-end: /test reports configured true for offline and false for an unconfigured provider', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const offlineTest = await fetch(`${baseUrl}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ provider: 'offline' }),
  });
  assert.equal(offlineTest.status, 200);
  assert.equal((await offlineTest.json()).configured, true);

  const openrouterTest = await fetch(`${baseUrl}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ provider: 'openrouter' }),
  });
  assert.equal(openrouterTest.status, 200);
  assert.equal((await openrouterTest.json()).configured, false);
});

test('end-to-end: unsupported methods on each route are rejected with 405, not 404 or 500', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const deleteOnCollection = await fetch(baseUrl, { method: 'DELETE', headers: OPERATOR_HEADER });
  assert.equal(deleteOnCollection.status, 405);

  const postOnKey = await fetch(`${baseUrl}/key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ provider: 'anthropic', apiKey: 'x' }),
  });
  assert.equal(postOnKey.status, 405);

  const getOnTest = await fetch(`${baseUrl}/test`, { headers: OPERATOR_HEADER });
  assert.equal(getOnTest.status, 405);
});
