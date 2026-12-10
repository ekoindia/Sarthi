'use strict';

// End-to-end tests for the three session routes over the REAL handler + a migrated temp DB.
// Boots a server that mirrors the app's dispatch order: auth.attachAuth(req) then the users
// handler — so GET /api/v1/session reads a genuinely resolved cookie, not an injected actor.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../../db');
const auth = require('../../../auth');
const users = require('..');

const TS = 1_753_000_000_000;

function seedBusiness(db, bizId) {
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(bizId, `EXT-${bizId}`, `Tenant ${bizId}`, TS, TS);
}

async function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'users-login-test-')), 'app.db');
  const db = openDb(dbFile);
  seedBusiness(db, 'biz-1');
  users.repository.create(db, {
    id: 'u-admin',
    businessId: 'biz-1',
    role: 'business_admin',
    email: 'Admin@Example.com', // stored mixed-case; login must find it case-insensitively
    passwordHash: users.password.hash('s3cret-pass'),
    actorId: 'system:test',
  });

  const handleUsers = users.createHandler(db);
  const server = http.createServer(async (req, res) => {
    auth.attachAuth(req);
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

const JSON_HEADERS = { 'Content-Type': 'application/json' };

test('correct credentials → 200 + Set-Cookie; actor comes from the stored row, not the body', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    // The body ALSO sends a hostile role/businessId — they must be ignored entirely.
    body: JSON.stringify({
      email: 'admin@example.com',
      password: 's3cret-pass',
      role: 'operator',
      businessId: 'biz-999',
      userId: 'attacker',
    }),
  });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('set-cookie'), 'expected a Set-Cookie');
  const body = await res.json();
  assert.deepEqual(body.actor, { role: 'business_admin', businessId: 'biz-1', userId: 'u-admin' });
});

test('unknown email and wrong password are indistinguishable 401s with no Set-Cookie', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const unknown = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'nobody@example.com', password: 'whatever' }),
  });
  const wrong = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'admin@example.com', password: 'not-the-password' }),
  });

  assert.equal(unknown.status, 401);
  assert.equal(wrong.status, 401);
  assert.equal(unknown.headers.get('set-cookie'), null);
  assert.equal(wrong.headers.get('set-cookie'), null);
  const ub = await unknown.text();
  const wb = await wrong.text();
  assert.equal(ub, wb, 'unknown-email and wrong-password bodies must be byte-identical');
  assert.equal(JSON.parse(ub).error.code, 'invalid_credentials');
});

test('missing email/password → 400 bad_request', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'admin@example.com' }),
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'bad_request');
});

test('full session lifecycle: no cookie → login → session → logout → session', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  // Logged-out session is a normal 200, never 401.
  const anon = await fetch(`${base}/api/v1/session`);
  assert.equal(anon.status, 200);
  assert.deepEqual(await anon.json(), { actor: null });

  const login = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'admin@example.com', password: 's3cret-pass' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const me = await fetch(`${base}/api/v1/session`, { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.deepEqual((await me.json()).actor, {
    role: 'business_admin',
    businessId: 'biz-1',
    userId: 'u-admin',
  });

  const out = await fetch(`${base}/api/v1/logout`, { method: 'POST', headers: { cookie } });
  assert.equal(out.status, 200);
  assert.deepEqual(await out.json(), { ok: true });
  const clear = out.headers.get('set-cookie');
  assert.match(clear, /Max-Age=0/);

  // After logout the client-cleared cookie carries no value → { actor: null }.
  const cleared = clear.split(';')[0];
  const after = await fetch(`${base}/api/v1/session`, { headers: { cookie: cleared } });
  assert.deepEqual(await after.json(), { actor: null });
});
