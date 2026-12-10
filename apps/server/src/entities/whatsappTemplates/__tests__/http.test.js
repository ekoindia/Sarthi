'use strict';

// Real end-to-end HTTP test, same style as entities/jobs/__tests__/http.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../jobs/db');
const { createHandler } = require('../http');

function seedBusiness(db, id = 'biz-1') {
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, status, default_currency, default_timezone, default_locale, default_channels_allowed, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'Test Business', 'active', 'INR', 'Asia/Kolkata', 'en-IN', '[]', ?, 'seed', ?, 'seed')`
  ).run(id, `BIZ-${id}`, now, now);
  return id;
}

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wa-templates-http-test-')), 'app.db');
  const db = openDb(dbFile);
  const handle = createHandler(db);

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
        baseUrl: `http://127.0.0.1:${port}/api/v1/whatsapp-templates`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const ADMIN_HEADER = (businessId) => ({ 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId, userId: 'admin-1' }) });

test('end-to-end: create, list, get, patch, delete', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'CSP nudge', template_id: '1770836', variables: ['CSP Name'] }),
  });
  assert.equal(createRes.status, 201);
  const tmpl = await createRes.json();
  assert.equal(tmpl.name, 'CSP nudge');
  assert.equal(tmpl.template_id, '1770836');
  assert.deepEqual(tmpl.variables, ['CSP Name']);

  const listRes = await fetch(`${baseUrl}?business_id=${businessId}`, { headers: ADMIN_HEADER(businessId) });
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);

  const getRes = await fetch(`${baseUrl}/${tmpl.id}`, { headers: ADMIN_HEADER(businessId) });
  assert.equal(getRes.status, 200);

  const patchRes = await fetch(`${baseUrl}/${tmpl.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ variables: ['CSP Name', 'CSP Code'] }),
  });
  assert.equal(patchRes.status, 200);
  assert.deepEqual((await patchRes.json()).variables, ['CSP Name', 'CSP Code']);

  const deleteRes = await fetch(`${baseUrl}/${tmpl.id}`, { method: 'DELETE', headers: ADMIN_HEADER(businessId) });
  assert.equal(deleteRes.status, 200);

  const getAfterDelete = await fetch(`${baseUrl}/${tmpl.id}`, { headers: ADMIN_HEADER(businessId) });
  assert.equal(getAfterDelete.status, 404);
});

test('validation: name and a numeric template_id are required', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify({ template_id: 'abc' }) });
  assert.equal(res.status, 422);
  const fields = (await res.json()).error.field_errors.map((f) => f.field);
  assert.ok(fields.includes('name'));
  assert.ok(fields.includes('template_id'));
});

test('duplicate name within the same Business is a 409', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };
  const body = JSON.stringify({ name: 'Dup', template_id: '123', variables: [] });

  const first = await fetch(baseUrl, { method: 'POST', headers, body });
  assert.equal(first.status, 201);
  const second = await fetch(baseUrl, { method: 'POST', headers, body });
  assert.equal(second.status, 409);
});

test('a business_admin cannot read or list another Business\'s templates', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessA = seedBusiness(db, 'biz-a');
  const businessB = seedBusiness(db, 'biz-b');

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessA) },
    body: JSON.stringify({ name: 'A-only', template_id: '1', variables: [] }),
  });
  const tmpl = await createRes.json();

  const getRes = await fetch(`${baseUrl}/${tmpl.id}`, { headers: ADMIN_HEADER(businessB) });
  assert.equal(getRes.status, 404);

  // A business_admin is always scoped to their OWN business regardless of what
  // business_id they pass in the query — never businessA's data.
  const listRes = await fetch(`${baseUrl}?business_id=${businessA}`, { headers: ADMIN_HEADER(businessB) });
  assert.equal(listRes.status, 200);
  assert.equal((await listRes.json()).data.length, 0);
});
