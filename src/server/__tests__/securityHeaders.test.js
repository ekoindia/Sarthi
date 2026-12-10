'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { applySecurityHeaders, CSP } = require('../securityHeaders');
const { openDb } = require('../db');
const { createApp } = require('../app');

function fakeRes() {
  const headers = {};
  const written = {};
  return {
    headers,
    written,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    writeHead(status, a, b) { written.status = status; written.headers = typeof a === 'string' ? b : a; },
  };
}

test('every response gets the standard protections; the policy is report-only unless enforcement is switched on', () => {
  const res = fakeRes();
  applySecurityHeaders({ headers: {}, url: '/' }, res, { enforce: false });
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.match(res.headers['permissions-policy'], /camera=\(\)/);
  assert.equal(res.headers['content-security-policy-report-only'], CSP);
  assert.equal(res.headers['content-security-policy'], undefined);
  const on = fakeRes();
  applySecurityHeaders({ headers: {}, url: '/' }, on, { enforce: true });
  assert.equal(on.headers['content-security-policy'], CSP);
  assert.equal(on.headers['content-security-policy-report-only'], undefined);
});

test('the policy only allows what the app really loads: its own scripts, Google Fonts, inline styles, no framing', () => {
  assert.match(CSP, /script-src 'self'(;|$)/);
  assert.ok(!/script-src[^;]*unsafe/.test(CSP), 'no inline or eval scripts');
  assert.match(CSP, /fonts\.googleapis\.com/);
  assert.match(CSP, /fonts\.gstatic\.com/);
  assert.match(CSP, /frame-ancestors 'none'/);
  assert.match(CSP, /object-src 'none'/);
});

test('API answers are never cached; pages are left alone', () => {
  const api = fakeRes();
  applySecurityHeaders({ headers: {}, url: '/orchestrator/api/v1/today?businessId=b1' }, api, {});
  assert.equal(api.headers['cache-control'], 'no-store');
  const page = fakeRes();
  applySecurityHeaders({ headers: {}, url: '/orchestrator/' }, page, {});
  assert.equal(page.headers['cache-control'], undefined);
});

test('over HTTPS the session cookie is marked Secure, however it is written; over plain HTTP it is left as is', () => {
  const viaProxy = { headers: { 'x-forwarded-proto': 'https' }, url: '/' };
  const a = fakeRes();
  applySecurityHeaders(viaProxy, a, {});
  a.setHeader('Set-Cookie', 'session=abc; Path=/; HttpOnly');
  assert.equal(a.headers['set-cookie'], 'session=abc; Path=/; HttpOnly; Secure');
  const b = fakeRes();
  applySecurityHeaders(viaProxy, b, {});
  b.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'session=abc; Path=/; HttpOnly' });
  assert.equal(b.written.headers['Set-Cookie'], 'session=abc; Path=/; HttpOnly; Secure');
  assert.equal(b.written.headers['Content-Type'], 'application/json');
  const c = fakeRes();
  applySecurityHeaders(viaProxy, c, {});
  c.setHeader('Set-Cookie', 'session=abc; Secure');
  assert.equal(c.headers['set-cookie'], 'session=abc; Secure', 'never added twice');
  const plain = fakeRes();
  applySecurityHeaders({ headers: {}, url: '/' }, plain, {});
  plain.setHeader('Set-Cookie', 'session=abc; Path=/; HttpOnly');
  assert.equal(plain.headers['set-cookie'], 'session=abc; Path=/; HttpOnly');
});

test('the real app sends the headers on a real request', async () => {
  const db = openDb(':memory:');
  const server = http.createServer(createApp(db));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-security-policy-report-only'));
  } finally {
    server.close();
    db.close();
  }
});
