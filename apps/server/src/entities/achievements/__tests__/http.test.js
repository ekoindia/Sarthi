'use strict';

// Real end-to-end HTTP test: boots an actual Node http.Server wrapping this module's
// handler over a temp SQLite file, then drives it with real `fetch()` requests —
// exercising JSON body parsing, query parsing, routing, and status codes for real
// (api-contract §5 routes), not just calling controller functions in-process.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { openDb } = require('../db');
const { createHandler } = require('../http');

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ach-http-test-')), 'app.db');
  const db = openDb(dbFile);
  const handleAchievements = createHandler(db);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handleAchievements(req, res);
    if (!handled) {
      res.writeHead(404).end();
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ db, baseUrl: `http://127.0.0.1:${port}/api/v1/achievements`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const OPERATOR_HEADER = { 'x-test-auth': JSON.stringify({ role: 'operator', userId: 'op-1' }) };

function uid(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

// The controller reads the real clock, so fixture dates must be relative to today —
// a hardcoded past date would fall into an already-closed prior month and spuriously 409.
function openPeriodDate(daysBack = 0) {
  const now = new Date();
  const day = Math.max(1, now.getUTCDate() - daysBack);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day)).toISOString().slice(0, 10);
}

// Seeds business/ME/product-activity/goal directly via SQL, matching the isolation
// pattern __tests__/testFixtures.js uses (Goal CRUD is owned by a different track).
function seedGoalStack(db, overrides = {}) {
  const now = Date.now();
  const businessId = uid('biz');
  const meId = uid('me');
  const paId = uid('pa');
  const goalId = uid('goal');

  db.prepare(
    `INSERT INTO business (id, external_ref, name, status, default_currency, default_timezone, default_locale, default_channels_allowed, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'HTTP Test Biz', 'active', 'INR', 'Asia/Kolkata', 'en-IN', '[]', ?, 'seed', ?, 'seed')`
  ).run(businessId, businessId, now, now);

  db.prepare(
    `INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 'HTTP Test ME', 'active', ?, 'seed', ?, 'seed')`
  ).run(meId, businessId, meId, now, now);

  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, is_active, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 'HTTP Test Product', 'product', 'txn_value', 'inr', 1, ?, 'seed', ?, 'seed')`
  ).run(paId, businessId, paId, now, now);

  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, direction, period, due_date, starts_on, status, baseline_value, current_period_start, current_period_end, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'HTTP Test Goal', 'monthly_recurring', 'txn_value', ?, 'inr', 'increase', 'monthly', NULL, '2020-01-01', 'active', NULL, NULL, NULL, ?, 'seed', ?, 'seed')`
  ).run(goalId, businessId, goalId, meId, paId, overrides.target_value ?? 1000, now, now);

  return { businessId, meId, paId, goalId };
}

test('end-to-end: create (201), re-create upserts (200), get, list, patch over real HTTP', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const { businessId, goalId } = seedGoalStack(db);

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ goal_id: goalId, business_id: businessId, occurred_on: openPeriodDate(), value: 300 }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.value, 300);

  const upsertRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ goal_id: goalId, business_id: businessId, occurred_on: openPeriodDate(), value: 550 }),
  });
  assert.equal(upsertRes.status, 200);
  const upserted = await upsertRes.json();
  assert.equal(upserted.id, created.id);
  assert.equal(upserted.value, 550);

  const getRes = await fetch(`${baseUrl}/${created.id}`, { headers: OPERATOR_HEADER });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).value, 550);

  const listRes = await fetch(`${baseUrl}?business_id=${businessId}`, { headers: OPERATOR_HEADER });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);
  assert.equal(listBody.page.total_count, 1);

  const patchRes = await fetch(`${baseUrl}/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ note: 'patched via http' }),
  });
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).note, 'patched via http');

  // No DELETE — progress_event is an append-only ledger (api-contract §5).
  const deleteRes = await fetch(`${baseUrl}/${created.id}`, { method: 'DELETE', headers: OPERATOR_HEADER });
  assert.equal(deleteRes.status, 405);
});

test('end-to-end: 401 no auth, 404 cross-tenant goal, 403 own-Goal + mismatched business_id, 422 bad body, 404 unknown route', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const { businessId, goalId } = seedGoalStack(db);

  const noAuth = await fetch(baseUrl);
  assert.equal(noAuth.status, 401);

  // An Admin naming a Goal outside their own Business gets 404 — existence is not
  // confirmed cross-tenant (api-contract §0.2).
  const otherAdminHeader = { 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'not-this-one', userId: 'a-1' }) };
  const crossTenant = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...otherAdminHeader },
    body: JSON.stringify({ goal_id: goalId, occurred_on: openPeriodDate(), value: 100 }),
  });
  assert.equal(crossTenant.status, 404);

  // An Admin naming their OWN Goal but a `business_id` body field that differs from
  // their session pin is 403 — the pin is never silently overridden (api-contract §0.2).
  const ownAdminHeader = { 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId, userId: 'a-2' }) };
  const forbidden = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ownAdminHeader },
    body: JSON.stringify({ goal_id: goalId, business_id: 'not-this-one', occurred_on: openPeriodDate(), value: 100 }),
  });
  assert.equal(forbidden.status, 403);

  const badBody = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: 'not json',
  });
  assert.equal(badBody.status, 400);

  const missingValue = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ goal_id: goalId, business_id: businessId, occurred_on: openPeriodDate() }),
  });
  assert.equal(missingValue.status, 422);

  const unknownRoute = await fetch(`http://127.0.0.1${new URL(baseUrl).port ? ':' + new URL(baseUrl).port : ''}/api/v1/other-thing`);
  assert.equal(unknownRoute.status, 404);
});

test('end-to-end: POST /achievements/{id}/corrections is operator-only and supersedes over real HTTP', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const { businessId, goalId } = seedGoalStack(db);

  // Backdate the record into a closed (prior-month) period directly, since the http
  // layer has no clock control — insert a closed-period row via SQL and drive only
  // the /corrections call through real HTTP.
  const crypto2 = require('node:crypto');
  const closedId = crypto2.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO progress_event (id, business_id, external_ref, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind, unit, period_key, source, note, superseded_at, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, NULL, ?, (SELECT micro_entrepreneur_id FROM goal WHERE id = ?), '2000-01-10', ?, 300, 'delta', 'inr', '2000-01', 'manual', NULL, NULL, ?, 'seed', ?, 'seed')`
  ).run(closedId, businessId, goalId, goalId, now, now, now);

  const adminHeader = { 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId, userId: 'a-1' }) };
  const adminAttempt = await fetch(`${baseUrl}/${closedId}/corrections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...adminHeader },
    body: JSON.stringify({ value: 400, reason: 'admin should not be able to do this' }),
  });
  assert.equal(adminAttempt.status, 403);

  const opAttempt = await fetch(`${baseUrl}/${closedId}/corrections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...OPERATOR_HEADER },
    body: JSON.stringify({ value: 450, reason: 'reconciliation via http' }),
  });
  assert.equal(opAttempt.status, 201);
  const body = await opAttempt.json();
  assert.equal(body.superseded_event.id, closedId);
  assert.equal(body.new_event.value, 450);
  assert.ok(body.correction_log_id);

  const oldRow = await (await fetch(`${baseUrl}/${closedId}`, { headers: OPERATOR_HEADER })).json();
  assert.ok(oldRow.superseded_at, 'the original row is marked superseded, never overwritten');
});

// Real routing proof: GET /achievements/summary must resolve to the summary
// rollup, not be swallowed by GET /achievements/{id} (id="summary") and 404
// on "no such Achievement".
test('end-to-end: GET /achievements/summary routes to the real rollup, not GET /achievements/{id}', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const { businessId, goalId } = seedGoalStack(db, { target_value: 40 });
  db.prepare('UPDATE goal SET progress_value = 20, progress_pct = 50 WHERE id = ?').run(goalId);

  const res = await fetch(`${baseUrl}/summary?business_id=${businessId}`, { headers: OPERATOR_HEADER });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totals.goal_count, 1);
  assert.equal(body.by_product[0].total_progress, 20);
  assert.equal(body.by_product[0].total_target, 40);
  assert.equal(body.by_csp[0].avg_progress_pct, 50);
});

test('end-to-end: GET /achievements/summary/{productActivityId} returns the per-CSP drill-down for that product', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const { businessId, paId, goalId } = seedGoalStack(db, { target_value: 40 });
  db.prepare('UPDATE goal SET progress_value = 20, progress_pct = 50 WHERE id = ?').run(goalId);

  const res = await fetch(`${baseUrl}/summary/${paId}?business_id=${businessId}`, { headers: OPERATOR_HEADER });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].progress_value, 20);
  assert.equal(body.data[0].target_value, 40);
  assert.equal(body.data[0].pct, 50);
});
