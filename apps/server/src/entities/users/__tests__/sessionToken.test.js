'use strict';

// Proves the iat/exp hardening in apps/server/src/auth.js (T-AUTH-00,
// docs/specs/auth-session-contract.md §5): a fresh cookie resolves; an expired, exp-stripped,
// or tampered cookie resolves to null (treated identically to "no cookie").

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const auth = require('../../../auth');
const { config } = require('../../../config');

// Rebuild a cookie header string from a raw payload object, signing it the same way
// createSession does — lets us forge past-exp / no-exp payloads to prove they're rejected.
function cookieFor(payload) {
  const encoded = Buffer.from(JSON.stringify(payload))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const sig = crypto.createHmac('sha256', config.sessionSecret).update(encoded).digest('base64url');
  return { headers: { cookie: `${auth.COOKIE_NAME}=${encoded}.${sig}` } };
}

test('a freshly minted session resolves to its clean actor (no iat/exp fields leak out)', () => {
  const { cookie } = auth.createSession({ role: 'business_admin', businessId: 'biz-1', userId: 'u-1' });
  const token = cookie.split(';')[0].split('=').slice(1).join('=');
  const actor = auth.resolveActor({ headers: { cookie: `${auth.COOKIE_NAME}=${token}` } });
  assert.deepEqual(actor, { role: 'business_admin', businessId: 'biz-1', userId: 'u-1' });
});

test('an expired cookie resolves to null', () => {
  const past = Date.now() - 1000;
  const actor = auth.resolveActor(
    cookieFor({ role: 'operator', businessId: null, userId: 'u-9', iat: past - 10, exp: past })
  );
  assert.equal(actor, null);
});

test('a cookie with no exp claim resolves to null (legacy/forged, never trusted forever)', () => {
  const actor = auth.resolveActor(
    cookieFor({ role: 'business_admin', businessId: 'biz-1', userId: 'u-1' })
  );
  assert.equal(actor, null);
});

test('a tampered signature still resolves to null (regression)', () => {
  const { cookie } = auth.createSession({ role: 'business_admin', businessId: 'biz-1', userId: 'u-1' });
  let token = cookie.split(';')[0].split('=').slice(1).join('=');
  token = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'); // flip last sig char
  const actor = auth.resolveActor({ headers: { cookie: `${auth.COOKIE_NAME}=${token}` } });
  assert.equal(actor, null);
});
