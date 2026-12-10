'use strict';

// Cross-tenant isolation tests for the agent router (security-scope-isolation.md §5).
//
// Proves the deny-by-default fix to resolveScopeBusinessId: a caller may only reach a
// business they are an explicit member of, an absent/null scope never means "all
// businesses", and unauthorized cross-business access returns an authorization error
// BEFORE any tenant data is read. Boots the real handler over http.createServer against
// a migrated temp SQLite db and drives it with fetch(), injecting req.auth via the same
// x-test-auth header the entity HTTP tests use.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../db');
const { createAgentHandler, resolveScopeBusinessId } = require('../router');

const TS = 1_753_000_000_000; // fixed audit timestamp (Date.now() is irrelevant to these tests)

// --- seed helpers: minimal valid rows for one tenant (business + ME + product + goal) ---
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

  return { bizId, goalId, meId, prodId };
}

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-scope-test-')), 'app.db');
  const db = openDb(dbFile);
  seedTenant(db, { bizId: 'biz-A', goalId: 'goal-A' });
  seedTenant(db, { bizId: 'biz-B', goalId: 'goal-B' });

  const handleAgent = createAgentHandler(db);
  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handleAgent(req, res);
    if (!handled) res.writeHead(404).end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        base: `http://127.0.0.1:${port}/api/v1/agent`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const OPERATOR = { 'x-test-auth': JSON.stringify({ role: 'operator', businessId: null, userId: 'op-1' }) };
const ADMIN_A = {
  'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'biz-A', userId: 'ba-A' }),
};
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// No response may leak the foreign tenant's actual payload. We assert on the foreign
// GOAL id specifically — a denied cross-tenant request legitimately echoes the requested
// businessId back in its error message ("businessId 'biz-B' is outside your scope"), which
// is not a data leak; hydrated goal/plan data crossing the boundary would be.
function assertNoLeak(text) {
  assert.ok(!text.includes('goal-B'), `response leaked foreign tenant data: ${text}`);
}

// assert.throws() returns undefined; capture the thrown error so we can inspect code/status.
function catchErr(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new assert.AssertionError({ message: 'expected function to throw' });
}

// === T1 — operator cannot read another business's data (mandatory) ===
test('T1: operator is denied an explicit cross-tenant businessId on all three endpoints', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const plan = await fetch(`${base}/plan`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...OPERATOR },
    body: JSON.stringify({ goalId: 'goal-A', businessId: 'biz-B' }),
  });
  assert.equal(plan.status, 403);
  const planText = await plan.text();
  assert.equal(JSON.parse(planText).error.code, 'forbidden');
  assertNoLeak(planText);

  const sweep = await fetch(`${base}/sweep`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...OPERATOR },
    body: JSON.stringify({ businessId: 'biz-B' }),
  });
  assert.equal(sweep.status, 403);
  const sweepText = await sweep.text();
  assert.equal(JSON.parse(sweepText).error.code, 'forbidden');
  assertNoLeak(sweepText);

  const exp = await fetch(`${base}/daily-export?businessId=biz-B`, { headers: OPERATOR });
  assert.equal(exp.status, 403);
  const expText = await exp.text();
  assert.equal(JSON.parse(expText).error.code, 'forbidden');
  assertNoLeak(expText);
});

// === T2 — operator cannot enumerate all businesses via null (mandatory) ===
test('T2: operator omitting businessId is denied, never loaded platform-wide', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const sweep = await fetch(`${base}/sweep`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...OPERATOR },
    body: JSON.stringify({}),
  });
  assert.equal(sweep.status, 403);
  const sweepBody = JSON.parse(await sweep.text());
  assert.equal(sweepBody.error.code, 'business_scope_required');
  assert.equal(sweepBody.planned, undefined); // no platform-wide result rendered

  const exp = await fetch(`${base}/daily-export`, { headers: OPERATOR });
  assert.equal(exp.status, 403);
  const expText = await exp.text();
  const expBody = JSON.parse(expText);
  assert.equal(expBody.error.code, 'business_scope_required');
  assert.equal(expBody.markdown, undefined);
  // Regression guard: a null scope must not silently re-enable the load-all path — the
  // foreign tenant must be entirely absent from the response.
  assertNoLeak(expText);
  assert.ok(!expText.includes('biz-B'), `null scope leaked another tenant: ${expText}`);
});

// === T3 — business_admin scoped to own business (positive path, no regression) ===
test('T3: business_admin plans its own goal with no businessId supplied', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/plan`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...ADMIN_A },
    body: JSON.stringify({ goalId: 'goal-A' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.result, 'expected a plan/skip result for the admin\'s own goal');
});

// === T4 — business_admin cannot target a foreign business (no regression) ===
test('T4: business_admin cannot escape its pin via request businessId', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/plan`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...ADMIN_A },
    body: JSON.stringify({ goalId: 'goal-A', businessId: 'biz-B' }),
  });
  assert.equal(res.status, 403);
  const text = await res.text();
  assert.equal(JSON.parse(text).error.code, 'forbidden');
  assertNoLeak(text);
});

// === T5 — resolveScopeBusinessId unit table (fast, no HTTP) ===
test('T5: resolveScopeBusinessId deny-by-default table', () => {
  const admin = { role: 'business_admin', businessId: 'A' };
  const operator = { role: 'operator', businessId: null };

  assert.equal(resolveScopeBusinessId(admin, undefined), 'A');
  assert.equal(resolveScopeBusinessId(admin, 'A'), 'A');

  const foreignAdmin = catchErr(() => resolveScopeBusinessId(admin, 'B'));
  assert.equal(foreignAdmin.code, 'forbidden');
  assert.equal(foreignAdmin.status, 403);

  const opForeign = catchErr(() => resolveScopeBusinessId(operator, 'B'));
  assert.equal(opForeign.code, 'forbidden');

  const opNull = catchErr(() => resolveScopeBusinessId(operator, undefined));
  assert.equal(opNull.code, 'business_scope_required');

  const opEmpty = catchErr(() => resolveScopeBusinessId(operator, ''));
  assert.equal(opEmpty.code, 'business_scope_required'); // empty string == absent
});
