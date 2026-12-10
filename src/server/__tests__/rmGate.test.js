'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isBlockedForRm } = require('../rmGate');

const rm = { role: 'rm', businessId: 'b1', userId: 'u1' };

test('an RM may use only the RM portal routes; every admin-style route is blocked', () => {
  assert.equal(isBlockedForRm(rm, '/api/v1/rm/plan'), false);
  assert.equal(isBlockedForRm(rm, '/api/v1/rm/plan/outcome'), false);
  for (const p of [
    '/api/v1/agent/whatsapp-export', '/api/v1/agent/watchdog', '/api/v1/agent/growth', '/api/v1/agent/rm-plan/run', '/api/v1/agent/holidays',
    '/api/v1/dashboard/summary', '/api/v1/settings', '/api/v1/rm-accounts/provision', '/api/v1/micro-entrepreneurs', '/api/v1/rmx',
  ]) {
    assert.equal(isBlockedForRm(rm, p), true, p);
  }
});

test('other roles and signed-out callers are not affected by this gate', () => {
  for (const auth of [{ role: 'business_admin', businessId: 'b1' }, { role: 'operator' }, { role: 'standard_user', businessId: 'b1' }, undefined, null]) {
    assert.equal(isBlockedForRm(auth, '/api/v1/agent/watchdog'), false);
  }
});
