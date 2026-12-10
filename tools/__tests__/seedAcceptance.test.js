'use strict';

// Acceptance-criteria tests for docs/runbooks/first-run-seed.md, mapped to the numbered criteria in
// docs/specs/goal-agents-acceptance-coverage.md §3 (AC-C1..AC-C6) that tools/__tests__/seedData.test.js
// does not already cover directly: AC-C1 (login actually works against the seeded row),
// AC-C2 (seeded data is visible through the real scoped list() queries the UI screens use),
// AC-C3 (both goal lifecycle types are present), and the operator-login half of AC-C6.
//
// Runs against an isolated :memory: db per test (migrations applied by db.js#openDb).
// This suite exercises the real `entities/users` login handler directly (the correct seam
// for this track, per docs/runbooks/first-run-seed.md's own "does not implement login routes" note) —
// it does NOT go through apps/server/src/app.js, because app.js does not currently mount
// entities/users at all (a pre-existing gap already caught by
// apps/server/src/agent/__tests__/pruneOrphans.test.js's reachability guard, outside this
// track's scope to fix — see docs/product/tracks/first-run-seed/test-report.md).

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const { openDb } = require(path.join(ROOT, 'apps', 'server', 'src', 'db.js'));
const authModule = require(path.join(ROOT, 'apps', 'server', 'src', 'auth.js'));
const users = require(path.join(ROOT, 'apps', 'server', 'src', 'entities', 'users'));
const goals = require(path.join(ROOT, 'apps', 'server', 'src', 'entities', 'goals'));
const microEntrepreneurs = require(path.join(ROOT, 'apps', 'server', 'src', 'entities', 'microEntrepreneurs'));
const products = require(path.join(ROOT, 'apps', 'server', 'src', 'entities', 'products'));
const { seedSampleData } = require('../lib/seedData');

const FIXED_NOW = new Date('2026-07-28T12:00:00Z');
const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function startLoginServer(db) {
  const handleUsers = users.createHandler(db);
  const server = http.createServer(async (req, res) => {
    authModule.attachAuth(req);
    const handled = await handleUsers(req, res);
    if (!handled) res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

test('AC-C1: a fresh install produces a working business_admin login on the first try', async (t) => {
  const db = openDb(':memory:');
  const seedResult = seedSampleData(db, { now: FIXED_NOW });
  assert.equal(seedResult.mode, 'fresh_install');

  const { base, close } = await startLoginServer(db);
  t.after(close);

  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'admin@sample-business.example', password: 'ChangeMe!Sample2026' }),
  });

  assert.equal(res.status, 200, 'documented seeded credential must log in with no manual DB editing');
  assert.ok(res.headers.get('set-cookie'), 'expected a session cookie');
  const body = await res.json();
  assert.deepEqual(body.actor, {
    role: 'business_admin',
    businessId: seedResult.business.id,
    userId: 'user_sample_admin',
  });
});

test('AC-C6 (login half): the seeded operator can also log in, and gets no business scope', async (t) => {
  const db = openDb(':memory:');
  seedSampleData(db, { now: FIXED_NOW });

  const { base, close } = await startLoginServer(db);
  t.after(close);

  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'operator@sample-business.example', password: 'ChangeMe!Operator2026' }),
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.actor.role, 'operator');
  assert.equal(body.actor.businessId, null, 'seeded operator must carry no implicit business scope');
});

test('AC-C2: the seeded business_admin sees non-empty data on the real scoped list() queries', () => {
  const db = openDb(':memory:');
  const result = seedSampleData(db, { now: FIXED_NOW });
  const businessId = result.business.id;
  const adminAuth = { role: 'business_admin', businessId, userId: 'user_sample_admin' };

  const meList = microEntrepreneurs.repository.list(db, { businessIds: [adminAuth.businessId] });
  const productList = products.repository.list(db, { businessIds: [adminAuth.businessId] });
  const goalList = goals.repository.list(db, { businessIds: [adminAuth.businessId] });

  assert.ok(meList.totalCount >= 3, `expected >=3 micro-entrepreneurs, got ${meList.totalCount}`);
  assert.ok(productList.totalCount >= 2, `expected >=2 products/activities, got ${productList.totalCount}`);
  assert.ok(goalList.totalCount >= 1, `expected >=1 goal, got ${goalList.totalCount}`);
});

test('AC-C3: both goal lifecycle types are seeded and visible in the Goals list', () => {
  const db = openDb(':memory:');
  const result = seedSampleData(db, { now: FIXED_NOW });

  const goalList = goals.repository.list(db, { businessIds: [result.business.id] });
  const types = goalList.data.map((g) => g.goalType ?? g.goal_type);

  assert.ok(types.includes('monthly_recurring'), 'expected >=1 monthly_recurring goal');
  assert.ok(types.includes('one_time'), 'expected >=1 one_time goal');
});

test('AC-C6 (labeling): documented seed credentials match the source-labeled dev/demo values', () => {
  const db = openDb(':memory:');
  const result = seedSampleData(db, { now: FIXED_NOW });

  assert.deepEqual(result.credentials, {
    admin: { email: 'admin@sample-business.example', password: 'ChangeMe!Sample2026' },
    operator: { email: 'operator@sample-business.example', password: 'ChangeMe!Operator2026' },
  });
  // printCredentials must be true only on the run that actually created both accounts
  // (fresh install), matching docs/runbooks/first-run-seed.md §3.2's "never printed again on a
  // TOP UP run" — a second, top-up run must not re-announce the credentials.
  const topUp = seedSampleData(db, { now: FIXED_NOW });
  assert.equal(topUp.printCredentials, false);
});
