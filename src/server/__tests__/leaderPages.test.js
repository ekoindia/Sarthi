'use strict';

// A view-only leader signs in for real and opens every page's data. No answer may be 401: the browser treats a 401 as "signed out" and
// throws the leader back to the sign-in page (that is how Partners logged leaders out on 7 Dec 2026). A 403 or 404 is fine; a 401 is not.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../db');
const { createApp } = require('../app');
const users = require('../entities/users');

const PATHS = ['/businesses', '/micro-entrepreneurs', '/goals', '/achievements', '/hierarchy', '/messages', '/today', '/welcome', '/instructions',
  '/dashboard/summary', '/dashboard/goals', '/dashboard/trends', '/dashboard/plans', '/dashboard/agent-activity', '/dashboard/agent-map',
  '/dashboard/message-log', '/dashboard/operational-brief', '/dashboard/csp-journey', '/agents-overview', '/agent/rm-plan', '/agent/forecast',
  '/agent/growth', '/agent/feed/csp', '/agent/feed/messages', '/product-projection', '/org/tree', '/org/csp', '/org/insights', '/org/campaigns',
  '/org/calendar', '/usage', '/activity', '/login-day', '/schedule', '/connectors', '/workspace/sessions', '/agent-decisions', '/dashboard-segments'];

test('a leader can open every page without being signed out', async () => {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leader-pages-')), 'app.db');
  const db = openDb(dbFile);
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('biz-A', 'EXT-A', 'SBI Kiosk', 1, 'seed', 1, 'seed')").run();
  users.repository.create(db, { id: 'leader', businessId: 'biz-A', role: 'standard_user', email: 'leader@x.test', passwordHash: users.password.hash('Leader-pass-2026'), actorId: 'system:test' });
  const server = http.createServer(createApp(db));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/v1/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'leader@x.test', password: 'Leader-pass-2026' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const bad = [];
    for (const p of PATHS) {
      const r = await fetch(`${base}/api/v1${p}?businessId=biz-A&business_id=biz-A`, { headers: { cookie } });
      if (r.status === 401) bad.push(p);
    }
    assert.deepEqual(bad, [], `these pages sign a leader out: ${bad.join(', ')}`);
    const biz = await (await fetch(`${base}/api/v1/businesses`, { headers: { cookie } })).json();
    assert.deepEqual((biz.data || []).map((b) => b.name), ['SBI Kiosk'], 'the leader sees its own business by name, and only that one');
    const w = await fetch(`${base}/api/v1/micro-entrepreneurs?business_id=biz-A`, { headers: { cookie }, method: 'POST', body: '{}' });
    assert.equal(w.status, 403, 'still cannot write');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
