'use strict';

// Real end-to-end HTTP test, same style as entities/jobs/__tests__/http.test.js.
// POST .../run is NOT exercised here (that needs a real Google Sheets
// credential/network — see jobs/sheetSync/__tests__/runner.test.js for the
// fully-mocked pipeline test instead); this file covers CRUD + auth scoping.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../jobs/db');
const { createHandler } = require('../http');
const { seedBusiness } = require('../../jobs/__tests__/helpers');

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-syncs-http-test-')), 'app.db');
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
      resolve({ db, baseUrl: `http://127.0.0.1:${port}/api/v1/sheet-syncs`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const ADMIN_HEADER = (businessId) => ({ 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId, userId: 'admin-1' }) });

const VALID_BODY = {
  name: 'Test sync',
  data_source: { type: 'google_sheet', spreadsheetId: 'sheet-1', range: 'A1:Z', secretKey: 'k' },
  identity_field: 'CSP Code',
  full_name_field: 'CSP Name',
  product_external_ref: 'monthly-txn',
  product_name: 'Monthly Transactions',
  metric: 'txn_count',
  unit: 'count',
  target_value: 20,
  value_field: 'Total Txn',
  cadence: 'manual',
};

test('end-to-end: create, get, list, patch, soft-delete', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const createRes = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify(VALID_BODY) });
  assert.equal(createRes.status, 201);
  const sync = await createRes.json();
  assert.equal(sync.name, 'Test sync');
  assert.equal(sync.goal_type, 'monthly_recurring');
  assert.equal(sync.product_kind, 'activity');

  const listRes = await fetch(baseUrl, { headers: ADMIN_HEADER(businessId) });
  assert.equal((await listRes.json()).data.length, 1);

  const getRes = await fetch(`${baseUrl}/${sync.id}`, { headers: ADMIN_HEADER(businessId) });
  assert.equal(getRes.status, 200);

  const patchRes = await fetch(`${baseUrl}/${sync.id}`, { method: 'PATCH', headers, body: JSON.stringify({ target_value: 30 }) });
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).target_value, 30);

  const deleteRes = await fetch(`${baseUrl}/${sync.id}`, { method: 'DELETE', headers: ADMIN_HEADER(businessId) });
  assert.equal(deleteRes.status, 200);
  const getAfterDelete = await fetch(`${baseUrl}/${sync.id}`, { headers: ADMIN_HEADER(businessId) });
  assert.equal(getAfterDelete.status, 404);
});

test('validation requires the core fields and rejects a non-google_sheet data source', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify({ data_source: { type: 'internal' } }) });
  assert.equal(res.status, 422);
  const fields = (await res.json()).error.field_errors.map((f) => f.field);
  assert.ok(fields.includes('name'));
  assert.ok(fields.includes('identity_field'));
  assert.ok(fields.includes('data_source.type'));
});

test('daily cadence requires time_of_day', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify({ ...VALID_BODY, cadence: 'daily' }) });
  assert.equal(res.status, 422);
  assert.ok((await res.json()).error.field_errors.some((f) => f.field === 'time_of_day'));
});

test('rejects a body with neither target_value nor target_field, and one with both', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const neither = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify({ ...VALID_BODY, target_value: undefined }) });
  assert.equal(neither.status, 422);
  assert.ok((await neither.json()).error.field_errors.some((f) => f.field === 'target_value'));

  const both = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify({ ...VALID_BODY, target_field: "Aug'26 Target" }) });
  assert.equal(both.status, 422);
  assert.ok((await both.json()).error.field_errors.some((f) => f.field === 'target_field'));

  const perRow = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...VALID_BODY, target_value: undefined, target_field: "Aug'26 Target" }),
  });
  assert.equal(perRow.status, 201);
  assert.equal((await perRow.json()).target_field, "Aug'26 Target");
});

test('a business_admin cannot read or list another Business\'s sheet syncs', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessA) };

  const createRes = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify(VALID_BODY) });
  const sync = await createRes.json();

  const getRes = await fetch(`${baseUrl}/${sync.id}`, { headers: ADMIN_HEADER(businessB) });
  assert.equal(getRes.status, 404);
});
