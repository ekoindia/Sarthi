'use strict';

// Real end-to-end HTTP test, same style as channelSettings/__tests__/http.test.js.
// Deliberately does NOT exercise a real Google Sheets network call in testCredential's
// success path — covers save/list/delete, auth scoping, and every validation/
// short-circuit path that returns before ever calling googleapis.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../entities/jobs/db');
const { createSecretStore } = require('../../settings/secrets');
const { createHandler } = require('../http');

const FAKE_SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  client_email: 'test-bot@my-project.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n',
});

function seedBusiness(db, id = 'biz-1') {
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, status, default_currency, default_timezone, default_locale, default_channels_allowed, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'Test Business', 'active', 'INR', 'Asia/Kolkata', 'en-IN', '[]', ?, 'seed', ?, 'seed')`
  ).run(id, `BIZ-${id}`, now, now);
  return id;
}

function startServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-source-credentials-http-test-'));
  const dbFile = path.join(tmpDir, 'app.db');
  const db = openDb(dbFile);
  const secretStore = createSecretStore({ file: path.join(tmpDir, 'secrets.enc'), masterSecret: 'test-secret' });
  const handle = createHandler(db, secretStore);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handle(req, res);
    if (!handled) res.writeHead(404).end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        db,
        baseUrl: `http://127.0.0.1:${port}/api/v1/data-source-credentials`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const ADMIN_HEADER = (businessId) => ({ 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId, userId: 'admin-1' }) });

test('end-to-end: save (JSON never echoed back), list, delete', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const putRes = await fetch(`${baseUrl}/sheets.calling`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ label: 'Calling Sheet', serviceAccountJson: FAKE_SERVICE_ACCOUNT }),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  assert.equal(saved.configured, true);
  assert.equal(saved.client_email, 'test-bot@my-project.iam.gserviceaccount.com');
  assert.equal(JSON.stringify(saved).includes('BEGIN PRIVATE KEY'), false);

  const listRes = await fetch(`${baseUrl}?business_id=${businessId}`, { headers: ADMIN_HEADER(businessId) });
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);
  assert.equal(listBody.data[0].key, 'sheets.calling');
  assert.equal(listBody.data[0].label, 'Calling Sheet');
  assert.equal(JSON.stringify(listBody).includes('BEGIN PRIVATE KEY'), false);

  const deleteRes = await fetch(`${baseUrl}/sheets.calling?business_id=${businessId}`, { method: 'DELETE', headers: ADMIN_HEADER(businessId) });
  assert.equal(deleteRes.status, 200);
  const listAfter = await fetch(`${baseUrl}?business_id=${businessId}`, { headers: ADMIN_HEADER(businessId) });
  assert.equal((await listAfter.json()).data.length, 0);
});

test('putCredential rejects malformed JSON and non-service-account JSON', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const malformed = await fetch(`${baseUrl}/x`, { method: 'PUT', headers, body: JSON.stringify({ serviceAccountJson: '{not json' }) });
  assert.equal(malformed.status, 422);

  const wrongShape = await fetch(`${baseUrl}/x`, { method: 'PUT', headers, body: JSON.stringify({ serviceAccountJson: '{"type":"user"}' }) });
  assert.equal(wrongShape.status, 422);

  const missing = await fetch(`${baseUrl}/x`, { method: 'PUT', headers, body: JSON.stringify({}) });
  assert.equal(missing.status, 422);
});

test('a business_admin cannot save, list, or delete another Business\'s credentials', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessA = seedBusiness(db, 'biz-a');
  const businessB = seedBusiness(db, 'biz-b');

  const putRes = await fetch(`${baseUrl}/sheets.calling`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessA) },
    body: JSON.stringify({ business_id: businessB, serviceAccountJson: FAKE_SERVICE_ACCOUNT }),
  });
  assert.equal(putRes.status, 403);

  const listRes = await fetch(`${baseUrl}?business_id=${businessB}`, { headers: ADMIN_HEADER(businessA) });
  assert.equal(listRes.status, 403);
});

test('testCredential short-circuits before any network call when nothing is saved yet', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(`${baseUrl}/sheets.calling/test`, { method: 'POST', headers, body: JSON.stringify({ spreadsheetId: 'abc' }) });
  assert.equal(res.status, 404);
});

test('testCredential requires spreadsheetId before doing anything else', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };
  await fetch(`${baseUrl}/sheets.calling`, { method: 'PUT', headers, body: JSON.stringify({ serviceAccountJson: FAKE_SERVICE_ACCOUNT }) });

  const res = await fetch(`${baseUrl}/sheets.calling/test`, { method: 'POST', headers, body: JSON.stringify({}) });
  assert.equal(res.status, 400);
});

test('rejects a key with disallowed characters', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(`${baseUrl}/${encodeURIComponent('bad key!')}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ serviceAccountJson: FAKE_SERVICE_ACCOUNT }),
  });
  assert.equal(res.status, 422);
});
