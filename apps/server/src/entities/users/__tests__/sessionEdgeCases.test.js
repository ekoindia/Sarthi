'use strict';

// Closes the edge-case gaps left by loginRoute.test.js / sessionToken.test.js, mapped
// directly to docs/specs/acceptance-criteria-and-coverage.md:
//   AC-A3 (malformed JSON, not just missing fields, -> 400 bad_request)
//   AC-A5 (GET /api/v1/session with a malformed/tampered/expired cookie -> 200 {actor:null},
//          exercised at the HTTP route, not just resolveActor() directly)
//   AC-A6 (POST /api/v1/logout is idempotent against no cookie / an expired cookie / a
//          tampered cookie -- all still 200 {ok:true})
//   AC-A9 (a structurally-invalid business_admin row with NULL business_id fails closed:
//          500 internal_error at login, never a 200 with a null-scoped admin session)
//
// Same real-server harness as loginRoute.test.js: auth.attachAuth(req) then the users
// handler, over a migrated temp DB -- no synthetic req.auth injection.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { openDb } = require('../../../db');
const auth = require('../../../auth');
const { config } = require('../../../config');
const users = require('..');

async function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'users-edge-test-')), 'app.db');
  const db = openDb(dbFile);

  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES ('biz-1', 'EXT-biz-1', 'Tenant biz-1', 1753000000000, 'seed', 1753000000000, 'seed')`
  ).run();
  users.repository.create(db, {
    id: 'u-admin',
    businessId: 'biz-1',
    role: 'business_admin',
    email: 'admin@example.com',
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
      resolve({
        base: `http://127.0.0.1:${port}`,
        db,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Forges a well-signed but expired cookie, bypassing createSession's TTL so we can hit an
// exp-in-the-past payload directly (mirrors sessionToken.test.js's cookieFor helper).
function expiredCookie() {
  const past = Date.now() - 1000;
  const payload = { role: 'business_admin', businessId: 'biz-1', userId: 'u-admin', iat: past - 10, exp: past };
  const encoded = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', config.sessionSecret).update(encoded).digest('base64url');
  return `${auth.COOKIE_NAME}=${encoded}.${sig}`;
}

function tamperedCookie() {
  const { cookie } = auth.createSession({ role: 'business_admin', businessId: 'biz-1', userId: 'u-admin' });
  const token = cookie.split(';')[0].split('=').slice(1).join('=');
  const flipped = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
  return `${auth.COOKIE_NAME}=${flipped}`;
}

test('AC-A3: malformed JSON body -> 400 bad_request, no Set-Cookie', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: '{ this is not json',
  });
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal((await res.json()).error.code, 'bad_request');
});

test('AC-A5: GET /api/v1/session with a malformed cookie -> 200 {actor:null}', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/v1/session`, {
    headers: { cookie: `${auth.COOKIE_NAME}=not-a-real-token` },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { actor: null });
});

test('AC-A5: GET /api/v1/session with a tampered-signature cookie -> 200 {actor:null}', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/v1/session`, { headers: { cookie: tamperedCookie() } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { actor: null });
});

test('AC-A5: GET /api/v1/session with an expired cookie -> 200 {actor:null}', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/v1/session`, { headers: { cookie: expiredCookie() } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { actor: null });
});

test('AC-A6: POST /api/v1/logout is idempotent -- no cookie, expired cookie, tampered cookie all -> 200 {ok:true}', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const noCookie = await fetch(`${base}/api/v1/logout`, { method: 'POST' });
  assert.equal(noCookie.status, 200);
  assert.deepEqual(await noCookie.json(), { ok: true });

  const expired = await fetch(`${base}/api/v1/logout`, {
    method: 'POST',
    headers: { cookie: expiredCookie() },
  });
  assert.equal(expired.status, 200);
  assert.deepEqual(await expired.json(), { ok: true });

  const tampered = await fetch(`${base}/api/v1/logout`, {
    method: 'POST',
    headers: { cookie: tamperedCookie() },
  });
  assert.equal(tampered.status, 200);
  assert.deepEqual(await tampered.json(), { ok: true });
});

test('AC-A9: business_admin row with NULL business_id fails closed -- rejected at the DB layer, never a loginable row', async (t) => {
  const { base, db, close } = await startServer();
  t.after(close);

  // A corrupt row only a broken seed/migration could produce: role=business_admin but no
  // business_id. repository.create() defaults businessId to null when omitted. Since
  // db/migrations/0007_user_roles_status.sql, the (role, business_id) CHECK constraint
  // rejects this INSERT outright -- a stronger guarantee than the pre-migration behavior
  // (which let the bad row land and only failed closed later, at session-mint/login).
  assert.throws(
    () =>
      users.repository.create(db, {
        id: 'u-broken-admin',
        role: 'business_admin',
        email: 'broken-admin@example.com',
        passwordHash: users.password.hash('whatever-pass'),
        actorId: 'system:test',
      }),
    /CHECK constraint failed/
  );

  // The row was never written, so it can never be logged into either.
  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'broken-admin@example.com', password: 'whatever-pass' }),
  });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal((await res.json()).error.code, 'invalid_credentials');
});
