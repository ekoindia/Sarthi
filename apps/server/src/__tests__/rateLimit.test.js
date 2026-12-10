'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRateLimiter } = require('../rateLimit');

const req = (method, url, userId, ip = '1.1.1.1') => ({ method, url, auth: userId ? { userId } : null, headers: {}, socket: { remoteAddress: ip } });

test('a caller is limited to its fair share, then recovers as time passes', () => {
  let t = 0;
  const rl = createRateLimiter({ now: () => t, ruleSet: [{ name: 'api', match: (m, p) => p.startsWith('/api/'), limit: 3, windowMs: 60_000, by: 'user' }] });
  for (let i = 0; i < 3; i += 1) assert.equal(rl.check(req('GET', '/api/v1/x', 'u1')).ok, true);
  const blocked = rl.check(req('GET', '/api/v1/x', 'u1'));
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= 20);
  assert.equal(rl.check(req('GET', '/api/v1/x', 'u2')).ok, true, 'another user is not affected');
  t += 21_000; // one token refills every 20s
  assert.equal(rl.check(req('GET', '/api/v1/x', 'u1')).ok, true);
});

test('default rules: health and static are never limited, login is limited by address, workspace messages by user', () => {
  const rl = createRateLimiter();
  for (let i = 0; i < 1000; i += 1) assert.equal(rl.check(req('GET', '/api/health')).ok, true);
  for (let i = 0; i < 1000; i += 1) assert.equal(rl.check(req('GET', '/assets/index.js')).ok, true);
  let loginOk = 0;
  for (let i = 0; i < 30; i += 1) if (rl.check(req('POST', '/api/v1/login', null, '9.9.9.9')).ok) loginOk += 1;
  assert.equal(loginOk, 10);
  assert.equal(rl.check(req('POST', '/api/v1/login', null, '8.8.8.8')).ok, true, 'a different address is separate');
  let wsOk = 0;
  for (let i = 0; i < 30; i += 1) if (rl.check(req('POST', '/api/v1/workspace/sessions/abc/messages', 'u1')).ok) wsOk += 1;
  assert.equal(wsOk, 12);
  let apiOk = 0;
  for (let i = 0; i < 400; i += 1) if (rl.check(req('GET', '/api/v1/businesses', 'u7')).ok) apiOk += 1;
  assert.equal(apiOk, 300);
});

test('old idle buckets are swept so memory stays bounded', () => {
  let t = 0;
  const rl = createRateLimiter({ now: () => t });
  for (let i = 0; i < 50; i += 1) rl.check(req('GET', '/api/v1/b', `u${i}`));
  assert.equal(rl.size(), 50);
  t += 20 * 60_000;
  rl.check(req('GET', '/api/v1/b', 'later'));
  assert.equal(rl.size(), 1);
});
