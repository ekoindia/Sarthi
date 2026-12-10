'use strict';

// The payments and messaging endpoints (/api/checkout, /api/refund, /api/orders, /api/messages, /api/outbox) were removed: nothing
// called them, and they exposed every business's records. They must stay gone — even for an operator.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDb } = require('../db');
const { createApp } = require('../app');

function startApp() {
  const db = openDb(':memory:');
  const app = createApp(db);
  const server = http.createServer((req, res) => {
    req.auth = { role: 'operator', businessId: null, userId: 'u_test' };
    return app(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ db, baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }));
  });
}

test('the removed payments and messaging endpoints do not exist, even for an operator', async () => {
  const { db, baseUrl, close } = await startApp();
  try {
    for (const [method, path] of [['POST', '/api/checkout'], ['POST', '/api/refund'], ['GET', '/api/orders'], ['POST', '/api/messages'], ['GET', '/api/outbox']]) {
      const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
  } finally {
    db.close();
    await close();
  }
});

test('the message record seam is still loaded for the jobs that use it', () => {
  const db = openDb(':memory:');
  try {
    createApp(db);
    assert.ok(require.cache[require.resolve('../adapters')], 'adapters.js is still reached from the app');
  } finally {
    db.close();
  }
});
