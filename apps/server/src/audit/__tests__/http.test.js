'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, BASE_PATH } = require('../http');
const repository = require('../repository');
const { openTestDb, auditRecord } = require('./testDb');

function fakeReq(method, url, auth) {
  return { method, url, auth };
}
function fakeRes() {
  return {
    statusCode: undefined,
    headers: undefined,
    body: undefined,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(payload) {
      this.body = payload ? JSON.parse(payload) : undefined;
    },
  };
}

const OPERATOR = { role: 'operator', businessId: null, userId: 'op1' };

test('non-matching path returns false (falls through to the next handler)', async () => {
  const handle = createHandler(openTestDb());
  const res = fakeRes();
  const matched = await handle(fakeReq('GET', '/api/v1/users', OPERATOR), res);
  assert.equal(matched, false);
  assert.equal(res.statusCode, undefined); // nothing was written
});

test('GET /api/v1/audit-log lists records for an authorized caller', async () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { createdAt: 100 }));
  const handle = createHandler(db);
  const res = fakeRes();
  const matched = await handle(fakeReq('GET', BASE_PATH, OPERATOR), res);
  assert.equal(matched, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.page.total_count, 1);
});

test('GET passes query params through to the controller', async () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { entityId: 'u_keep', createdAt: 100 }));
  repository.append(db, auditRecord('biz_a', { entityId: 'u_drop', createdAt: 200 }));
  const handle = createHandler(db);
  const res = fakeRes();
  await handle(fakeReq('GET', `${BASE_PATH}?entity_id=u_keep`, OPERATOR), res);
  assert.equal(res.body.page.total_count, 1);
  assert.equal(res.body.data[0].entity_id, 'u_keep');
});

test('repeated business_ids query param arrives as an array', async () => {
  const db = openTestDb();
  repository.append(db, auditRecord('biz_a', { createdAt: 1 }));
  repository.append(db, auditRecord('biz_b', { createdAt: 2 }));
  const handle = createHandler(db);
  const res = fakeRes();
  await handle(fakeReq('GET', `${BASE_PATH}?business_ids=biz_a&business_ids=biz_b`, OPERATOR), res);
  assert.equal(res.body.page.total_count, 2);
});

test('every write verb on the path -> 405 method_not_allowed (read-only by construction)', async () => {
  const db = openTestDb();
  const handle = createHandler(db);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = fakeRes();
    const matched = await handle(fakeReq(method, BASE_PATH, OPERATOR), res);
    assert.equal(matched, true, `${method} matched`);
    assert.equal(res.statusCode, 405, `${method} status`);
    assert.equal(res.body.error.code, 'method_not_allowed');
  }
});

test('unauthenticated GET is 401 (auth enforced through the adapter)', async () => {
  const handle = createHandler(openTestDb());
  const res = fakeRes();
  await handle(fakeReq('GET', BASE_PATH, undefined), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error.code, 'unauthorized');
});
