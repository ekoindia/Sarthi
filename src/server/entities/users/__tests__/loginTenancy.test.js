'use strict';

// MANDATORY cross-tenant regression test (docs/architecture/server-auth-design.md §9, T-SEC-01).
//
// Proves the tenancy guarantee END TO END through the REAL login seam, not via synthetic
// req.auth injection: a real POST /api/v1/login mints a real signed cookie, and that cookie
// is the ONLY thing sent on every follow-up. An authenticated operator (businessId: null)
// still cannot read another business's data, and an authenticated business_admin cannot
// escape its pin — through both the agent router and the goals entity. The single canary
// that the new login path is not a bypass of the deny-by-default scope check.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../../db');
const auth = require('../../../auth');
const users = require('..');
const goals = require('../../goals');
const { createAgentHandler } = require('../../../agent/router');

const TS = 1_753_000_000_000;

// Minimal valid one-tenant tree (business + ME + product + goal), same shape as
// agent/__tests__/router-scope.test.js so the goal actually hydrates for the positive path.
function seedTenant(db, { bizId, goalId }) {
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(bizId, `EXT-${bizId}`, `Tenant ${bizId}`, TS, TS);

  const meId = `me-${bizId}`;
  db.prepare(
    `INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(meId, bizId, `ME-${bizId}`, `Partner ${bizId}`, TS, TS);

  const prodId = `prod-${bizId}`;
  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 'AePS cash-out', 'product', 'txn_value', 'inr', ?, 'seed', ?, 'seed')`
  ).run(prodId, bizId, `PROD-${bizId}`, TS, TS);

  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id,
       title, goal_type, metric, target_value, unit, direction, period, period_anchor_day,
       starts_on, current_period_start, current_period_end, status,
       created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, 'monthly_recurring', 'txn_value', 50000, 'inr', 'increase',
       'monthly', 1, '2026-07-01', '2026-07-01', '2026-07-31', 'active', ?, 'seed', ?, 'seed')`
  ).run(goalId, bizId, `G-${bizId}`, meId, prodId, `Goal ${bizId}`, TS, TS);
}

async function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'login-tenancy-test-')), 'app.db');
  const db = openDb(dbFile);
  seedTenant(db, { bizId: 'biz-A', goalId: 'goal-A' });
  seedTenant(db, { bizId: 'biz-B', goalId: 'goal-B' });

  // Real credential rows. The operator is seeded ONLY here (never by the shipped seed —
  // docs/architecture/server-auth-design.md §8) so we can exercise the operator deny path via a real login.
  users.repository.create(db, {
    id: 'user-admin-a', businessId: 'biz-A', role: 'business_admin',
    email: 'admin-a@x', passwordHash: users.password.hash('pw-admin-a'), actorId: 'system:test',
  });
  users.repository.create(db, {
    id: 'user-op', businessId: null, role: 'operator',
    email: 'op@x', passwordHash: users.password.hash('pw-op'), actorId: 'system:test',
  });

  const handleUsers = users.createHandler(db);
  const handleAgent = createAgentHandler(db);
  const handleGoals = goals.createHandler(db);
  const server = http.createServer(async (req, res) => {
    auth.attachAuth(req); // the ONLY way an actor is resolved — from the signed cookie
    if (await handleUsers(req, res)) return;
    if (await handleAgent(req, res)) return;
    if (await handleGoals(req, res)) return;
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function login(base, email, password, extra = {}) {
  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email, password, ...extra }),
  });
  assert.equal(res.status, 200, `login for ${email} should succeed`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return { cookie, body: await res.json() };
}

// A denied cross-tenant response may legitimately echo the requested businessId in its error
// string; a DATA leak is the foreign goal's id appearing. Assert the latter never happens.
function assertNoLeak(text) {
  assert.ok(!text.includes('goal-B'), `response leaked foreign tenant data: ${text}`);
}

test('operator (real login) cannot read another business via any agent endpoint', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'op@x', 'pw-op');
  const H = { ...JSON_HEADERS, cookie };

  // Explicit foreign scope → 403 forbidden on all three endpoints.
  const plan = await fetch(`${base}/api/v1/agent/plan`, {
    method: 'POST', headers: H, body: JSON.stringify({ goalId: 'goal-A', businessId: 'biz-B' }),
  });
  assert.equal(plan.status, 403);
  const planText = await plan.text();
  assert.equal(JSON.parse(planText).error.code, 'forbidden');
  assertNoLeak(planText);

  const sweep = await fetch(`${base}/api/v1/agent/sweep`, {
    method: 'POST', headers: H, body: JSON.stringify({ businessId: 'biz-B' }),
  });
  assert.equal(sweep.status, 403);
  assert.equal(JSON.parse(await sweep.text()).error.code, 'forbidden');

  const exp = await fetch(`${base}/api/v1/agent/daily-export?businessId=biz-B`, { headers: { cookie } });
  assert.equal(exp.status, 403);
  assert.equal(JSON.parse(await exp.text()).error.code, 'forbidden');

  // Absent scope → denied, never platform-wide (no planned/markdown, no foreign tenant present).
  const bareSweep = await fetch(`${base}/api/v1/agent/sweep`, {
    method: 'POST', headers: H, body: JSON.stringify({}),
  });
  assert.equal(bareSweep.status, 403);
  const bareBody = JSON.parse(await bareSweep.text());
  assert.equal(bareBody.error.code, 'business_scope_required');
  assert.equal(bareBody.planned, undefined);

  const bareExp = await fetch(`${base}/api/v1/agent/daily-export`, { headers: { cookie } });
  assert.equal(bareExp.status, 403);
  const bareExpText = await bareExp.text();
  assert.equal(JSON.parse(bareExpText).error.code, 'business_scope_required');
  assertNoLeak(bareExpText);
  assert.ok(!bareExpText.includes('biz-B'), `null scope leaked another tenant: ${bareExpText}`);
});

test('business_admin (real login) cannot escape its pin, but can act on its own goal', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'admin-a@x', 'pw-admin-a');
  const H = { ...JSON_HEADERS, cookie };

  // Foreign business via the agent router → 403 forbidden.
  const foreign = await fetch(`${base}/api/v1/agent/plan`, {
    method: 'POST', headers: H, body: JSON.stringify({ goalId: 'goal-A', businessId: 'biz-B' }),
  });
  assert.equal(foreign.status, 403);
  const foreignText = await foreign.text();
  assert.equal(JSON.parse(foreignText).error.code, 'forbidden');
  assertNoLeak(foreignText);

  // Cross-surface: the goals entity pins admin-A to biz-A regardless of the query param —
  // the foreign goal must never appear in the listing.
  const list = await fetch(`${base}/api/v1/goals?business_id=biz-B`, { headers: { cookie } });
  const listText = await list.text();
  assertNoLeak(listText);
  assert.ok(!listText.includes('biz-B') || list.status >= 400,
    `admin listing must not return foreign tenant rows: ${listText}`);

  // Positive control: own goal, no businessId supplied → 200.
  const own = await fetch(`${base}/api/v1/agent/plan`, {
    method: 'POST', headers: H, body: JSON.stringify({ goalId: 'goal-A' }),
  });
  assert.equal(own.status, 200);
  assert.ok((await own.json()).result, 'admin should plan its own goal');
});

test('login body cannot inject scope — actor comes only from the stored row', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  // Hostile body: try to become an operator scoped to biz-B.
  const { body } = await login(base, 'admin-a@x', 'pw-admin-a', { role: 'operator', businessId: 'biz-B' });
  assert.deepEqual(body.actor, { role: 'business_admin', businessId: 'biz-A', userId: 'user-admin-a' });
});
