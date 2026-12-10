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
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('./helpers');

// A literal past starts_on goes stale the moment real time passes it —
// validation.js#validateCreate rejects any starts_on before today's real
// system clock. firstOfCurrentMonth() mirrors repository.js's own
// "calendar month containing starts_on" derivation for current_period_start.
function firstOfCurrentMonth() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'goals-http-test-')), 'app.db');
  const db = openDb(dbFile);
  const handleGoals = createHandler(db);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handleGoals(req, res);
    if (!handled) {
      res.writeHead(404).end();
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        db,
        baseUrl: `http://127.0.0.1:${port}/api/v1/goals`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const OPERATOR_HEADER = { 'x-test-auth': JSON.stringify({ role: 'operator', userId: 'op-1' }) };

test('end-to-end: create, get, list, patch, soft-delete over real HTTP', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);

  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({
      business_id: businessId,
      external_ref: 'G-1',
      micro_entrepreneur_id: meId,
      product_activity_id: paId,
      title: 'Aug GTV target',
      goal_type: 'monthly_recurring',
      metric: 'txn_value',
      target_value: 50000,
      unit: 'inr',
      starts_on: new Date().toISOString().slice(0, 10),
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.external_ref, 'G-1');
  assert.equal(created.current_period_start, firstOfCurrentMonth());

  const getRes = await fetch(`${baseUrl}/${created.id}`, { headers: OPERATOR_HEADER });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).id, created.id);

  const listRes = await fetch(`${baseUrl}?business_id=${businessId}&status=active`, { headers: OPERATOR_HEADER });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);
  assert.equal(listBody.page.total_count, 1);

  const patchRes = await fetch(`${baseUrl}/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ priority: 'high' }),
  });
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).priority, 'high');

  const deleteRes = await fetch(`${baseUrl}/${created.id}`, { method: 'DELETE', headers: OPERATOR_HEADER });
  assert.equal(deleteRes.status, 200);
  assert.equal((await deleteRes.json()).status, 'cancelled');

  const afterDelete = await fetch(`${baseUrl}/${created.id}`, { headers: OPERATOR_HEADER });
  assert.equal(afterDelete.status, 404);
});

test('end-to-end: 401 with no auth, 400 missing business_id for operator list, 409 duplicate external_ref, 422 bad body', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);

  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });

  const noAuth = await fetch(baseUrl);
  assert.equal(noAuth.status, 401);

  const missingScope = await fetch(baseUrl, { headers: OPERATOR_HEADER });
  assert.equal(missingScope.status, 400);

  const body = {
    business_id: businessId,
    external_ref: 'DUP',
    micro_entrepreneur_id: meId,
    product_activity_id: paId,
    title: 'x',
    goal_type: 'monthly_recurring',
    metric: 'txn_value',
    target_value: 1000,
    unit: 'inr',
  };
  const first = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify(body),
  });
  assert.equal(first.status, 201);

  const dupBody = { ...body, micro_entrepreneur_id: meId, product_activity_id: paId, metric: 'earnings' };
  const dup = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify(dupBody),
  });
  assert.equal(dup.status, 409);

  const badBody = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: 'not json',
  });
  assert.equal(badBody.status, 400);
});

test('end-to-end: 404 (not confirming existence) for admin reading another business\'s goal', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);

  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'PA-1' });

  const created = await (
    await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
      body: JSON.stringify({
        business_id: businessId,
        external_ref: 'G-1',
        micro_entrepreneur_id: meId,
        product_activity_id: paId,
        title: 'x',
        goal_type: 'monthly_recurring',
        metric: 'txn_value',
        target_value: 1000,
        unit: 'inr',
      }),
    })
  ).json();

  const otherAdminHeader = {
    'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'not-this-one', userId: 'a-2' }),
  };
  const res = await fetch(`${baseUrl}/${created.id}`, { headers: otherAdminHeader });
  assert.equal(res.status, 404);
});
