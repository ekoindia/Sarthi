'use strict';

// Real end-to-end HTTP tests for the users-management (Team) resource, driven through the
// REAL login seam (not synthetic req.auth injection) -- same harness style as
// loginTenancy.test.js. Boots a server mirroring the app's real dispatch order:
// auth.attachAuth(req, db) then the users handler, so cookies are genuinely resolved and
// the live-session active-user check (docs/specs/api-authz-users.md §6) is actually exercised.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../../db');
const auth = require('../../../auth');
const users = require('..');

function seedBusiness(db, id) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, `EXT-${id}`, `Tenant ${id}`, now, now);
}

async function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'users-admin-http-test-')), 'app.db');
  const db = openDb(dbFile);
  seedBusiness(db, 'biz-A');
  seedBusiness(db, 'biz-B');

  users.repository.create(db, {
    id: 'admin-a', businessId: 'biz-A', role: 'business_admin',
    email: 'admin-a@a.test', passwordHash: users.password.hash('pw-admin-a'), actorId: 'system:test',
  });
  users.repository.create(db, {
    id: 'admin-b', businessId: 'biz-B', role: 'business_admin',
    email: 'admin-b@b.test', passwordHash: users.password.hash('pw-admin-b'), actorId: 'system:test',
  });

  const handleUsers = users.createHandler(db);
  const server = http.createServer(async (req, res) => {
    auth.attachAuth(req, db); // the real dispatch order, with the live-session db check wired in
    const handled = await handleUsers(req, res);
    if (!handled) res.writeHead(404).end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ base: `http://127.0.0.1:${port}`, db, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function login(base, email, password) {
  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `login for ${email} should succeed`);
  return { cookie: res.headers.get('set-cookie').split(';')[0], body: await res.json() };
}

// --- AC1 end-to-end: create -> list -> new user logs in ----------------------------
test('AC1 (e2e): admin creates a standard_user, it appears in the list, and the new user logs in and sees only their own business', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const { cookie: adminCookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');

  const createRes = await fetch(`${base}/api/v1/users`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie: adminCookie },
    body: JSON.stringify({ email: 'teammate@a.test', role: 'standard_user', password: 'Tr0ub4dor&3' }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()).user;
  assert.equal(created.business_id, 'biz-A');

  const listRes = await fetch(`${base}/api/v1/users`, { headers: { cookie: adminCookie } });
  const listBody = await listRes.json();
  assert.ok(listBody.users.some((u) => u.email === 'teammate@a.test'));

  const { body: loginBody } = await login(base, 'teammate@a.test', 'Tr0ub4dor&3');
  assert.deepEqual(loginBody.actor, { role: 'standard_user', businessId: 'biz-A', userId: created.id });

  // The new standard_user cannot open the users-management surface, even for their own business.
  const { cookie: stdCookie } = await login(base, 'teammate@a.test', 'Tr0ub4dor&3');
  const denied = await fetch(`${base}/api/v1/users`, { headers: { cookie: stdCookie } });
  assert.equal(denied.status, 403);
});

// --- AC2 end-to-end: cross-business is refused, no leak, no write ------------------
test('AC2 (e2e): admin of A cannot list or create users in B', async (t) => {
  const { base, db, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');

  const list = await fetch(`${base}/api/v1/users?business_id=biz-B`, { headers: { cookie } });
  assert.equal(list.status, 403);
  const listText = await list.text();
  assert.ok(!listText.includes('admin-b@b.test'));

  const create = await fetch(`${base}/api/v1/users`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie },
    body: JSON.stringify({ email: 'evil@b.test', role: 'standard_user', password: 'longenoughpw', business_id: 'biz-B' }),
  });
  assert.equal(create.status, 403);
  const row = db.prepare('SELECT * FROM user WHERE email = ?').get('evil@b.test');
  assert.equal(row, undefined);
});

// --- AC3 end-to-end: operator role can never be granted ----------------------------
test('AC3 (e2e): admin creating an operator is refused', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');

  const res = await fetch(`${base}/api/v1/users`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie },
    body: JSON.stringify({ email: 'wannabe-operator@a.test', role: 'operator', password: 'longenoughpw' }),
  });
  assert.notEqual(res.status, 201);
  assert.ok(res.status === 422 || res.status === 403);
});

// --- AC4 end-to-end: deactivate/reactivate round-trip + live-session + login gate --
test('AC4 (e2e): deactivate blocks new login AND revokes the existing live session on its next request; reactivate restores both', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie: adminCookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');

  const createRes = await fetch(`${base}/api/v1/users`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie: adminCookie },
    body: JSON.stringify({ email: 'teammate@a.test', role: 'standard_user', password: 'Tr0ub4dor&3' }),
  });
  const teammateId = (await createRes.json()).user.id;

  const { cookie: teammateCookie } = await login(base, 'teammate@a.test', 'Tr0ub4dor&3');
  // Live session works before deactivation.
  const before = await fetch(`${base}/api/v1/session`, { headers: { cookie: teammateCookie } });
  assert.deepEqual((await before.json()).actor.userId, teammateId);

  const deactivate = await fetch(`${base}/api/v1/users/${teammateId}`, {
    method: 'PATCH', headers: { ...JSON_HEADERS, cookie: adminCookie },
    body: JSON.stringify({ status: 'deactivated' }),
  });
  assert.equal(deactivate.status, 200);
  assert.equal((await deactivate.json()).user.status, 'deactivated');

  // New login is blocked with the SAME error as wrong-password (anti-enumeration).
  const blockedLogin = await fetch(`${base}/api/v1/login`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'teammate@a.test', password: 'Tr0ub4dor&3' }),
  });
  assert.equal(blockedLogin.status, 401);
  assert.equal((await blockedLogin.json()).error.code, 'invalid_credentials');

  // The teammate's PRE-EXISTING cookie stops working on its very next request.
  const after = await fetch(`${base}/api/v1/session`, { headers: { cookie: teammateCookie } });
  assert.deepEqual(await after.json(), { actor: null });

  const reactivate = await fetch(`${base}/api/v1/users/${teammateId}`, {
    method: 'PATCH', headers: { ...JSON_HEADERS, cookie: adminCookie },
    body: JSON.stringify({ status: 'active' }),
  });
  assert.equal(reactivate.status, 200);
  assert.equal((await reactivate.json()).user.status, 'active');

  const loginAgain = await fetch(`${base}/api/v1/login`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'teammate@a.test', password: 'Tr0ub4dor&3' }),
  });
  assert.equal(loginAgain.status, 200);
});

test('deactivating the last active admin is refused; the admin can still log in afterward', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');
  const meRes = await fetch(`${base}/api/v1/session`, { headers: { cookie } });
  const adminId = (await meRes.json()).actor.userId;

  const res = await fetch(`${base}/api/v1/users/${adminId}`, {
    method: 'PATCH', headers: { ...JSON_HEADERS, cookie },
    body: JSON.stringify({ status: 'deactivated' }),
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, 'last_admin');

  const stillWorks = await fetch(`${base}/api/v1/login`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'admin-a@a.test', password: 'pw-admin-a' }),
  });
  assert.equal(stillWorks.status, 200);
});

test('an active user is unaffected by the live-session check (no false revocation)', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');
  for (let i = 0; i < 3; i++) {
    const res = await fetch(`${base}/api/v1/session`, { headers: { cookie } });
    const body = await res.json();
    assert.equal(body.actor.userId, 'admin-a');
  }
});

test('unsupported methods on /api/v1/users and /api/v1/users/{id} -> 405, not 404/500', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  const { cookie } = await login(base, 'admin-a@a.test', 'pw-admin-a');

  const res1 = await fetch(`${base}/api/v1/users`, { method: 'DELETE', headers: { cookie } });
  assert.equal(res1.status, 405);

  const res2 = await fetch(`${base}/api/v1/users/some-id`, { method: 'GET', headers: { cookie } });
  assert.equal(res2.status, 405);
});
