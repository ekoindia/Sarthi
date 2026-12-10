'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const password = require('../password');

test('correct password verifies, wrong password does not', () => {
  const stored = password.hash('correct horse battery staple');
  assert.equal(password.verify('correct horse battery staple', stored), true);
  assert.equal(password.verify('Correct Horse Battery Staple', stored), false);
  assert.equal(password.verify('wrong', stored), false);
});

test('hash is salted — same input hashes differently and never contains the plaintext', () => {
  const a = password.hash('hunter2');
  const b = password.hash('hunter2');
  assert.notEqual(a, b, 'two hashes of the same password must differ (random salt)');
  assert.ok(!a.includes('hunter2'), 'stored hash must not contain the plaintext');
  assert.match(a, /^scrypt\$\d+\$[^$]+\$[^$]+$/, 'stored format is scrypt$cost$salt$hash');
});

test('verify against a missing/malformed stored value returns false without throwing', () => {
  assert.equal(password.verify('anything', undefined), false);
  assert.equal(password.verify('anything', ''), false);
  assert.equal(password.verify('anything', 'not-a-real-hash'), false);
  assert.equal(password.verify('anything', 'scrypt$16384$onlythree'), false);
});
