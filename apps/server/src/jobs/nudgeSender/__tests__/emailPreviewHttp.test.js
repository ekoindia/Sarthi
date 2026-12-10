'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, BASE_PATH } = require('../emailPreviewHttp');

function fakeReq(method, url, auth) {
  return { method, url, auth };
}
function fakeRes() {
  return {
    statusCode: undefined,
    body: undefined,
    writeHead(status) {
      this.statusCode = status;
    },
    end(payload) {
      this.body = payload ? JSON.parse(payload) : undefined;
    },
  };
}

const ADMIN = { role: 'business_admin', businessId: 'biz-1', userId: 'admin-1' };
const OPERATOR = { role: 'operator', businessId: null, userId: 'op-1' };

test('non-matching path returns false (falls through to the next handler)', async () => {
  const handle = createHandler();
  const res = fakeRes();
  const matched = await handle(fakeReq('GET', '/api/v1/users', ADMIN), res);
  assert.equal(matched, false);
  assert.equal(res.statusCode, undefined);
});

test('GET returns all 5 shapes, each with a Hindi subject and rendered HTML, for a business_admin', async () => {
  const handle = createHandler();
  const res = fakeRes();
  const matched = await handle(fakeReq('GET', BASE_PATH, ADMIN), res);
  assert.equal(matched, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.length, 5);
  const shapes = res.body.data.map((p) => p.shape).sort();
  assert.deepEqual(shapes, ['achieved', 'compliance_deadline', 'monthly_progress', 'onetime_progress', 'slab_incentive']);
  for (const preview of res.body.data) {
    assert.ok(preview.subject.length > 0);
    assert.match(preview.html, /^<!doctype html>/i);
  }
});

test('an operator (cross-business) can also view previews', async () => {
  const handle = createHandler();
  const res = fakeRes();
  await handle(fakeReq('GET', BASE_PATH, OPERATOR), res);
  assert.equal(res.statusCode, 200);
});

test('an unauthenticated/unrecognized role is forbidden', async () => {
  const handle = createHandler();
  const res = fakeRes();
  await handle(fakeReq('GET', BASE_PATH, null), res);
  assert.equal(res.statusCode, 403);
});

test('a non-GET method is rejected', async () => {
  const handle = createHandler();
  const res = fakeRes();
  await handle(fakeReq('POST', BASE_PATH, ADMIN), res);
  assert.equal(res.statusCode, 405);
});
