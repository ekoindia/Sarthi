'use strict';

// Real end-to-end HTTP test, same style as entities/sheetSyncs/__tests__/http.test.js.
// POST .../run IS exercised here (unlike sheetSyncs' skip-it note) because on an
// empty DB both runAgentSweep and runInsightsAgent are cheap, real, no-mock
// no-ops — a genuine end-to-end check that the route wires through to the real
// runner, not a fixture stand-in.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../../jobs/db');
const { createHandler } = require('../http');

function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'system-jobs-http-test-')), 'app.db');
  const db = openDb(dbFile);
  const handle = createHandler(db);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handle(req, res);
    if (!handled) res.writeHead(404).end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ db, baseUrl: `http://127.0.0.1:${port}/api/v1/system-jobs`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const OPERATOR = { 'x-test-auth': JSON.stringify({ role: 'operator', userId: 'op-1' }) };
const ADMIN = { 'x-test-auth': JSON.stringify({ role: 'business_admin', businessId: 'biz-1', userId: 'admin-1' }) };

test('GET list returns all seeded jobs with their migration defaults', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const res = await fetch(baseUrl, { headers: OPERATOR });
  assert.equal(res.status, 200);
  const body = await res.json();
  const names = body.data.map((j) => j.job_name).sort();
  assert.deepEqual(names, ['agentSweep', 'insights']);

  const sweep = body.data.find((j) => j.job_name === 'agentSweep');
  assert.equal(sweep.enabled, true);
  assert.equal(sweep.cadence, 'daily');
  assert.equal(sweep.time_of_day, '04:30');
  assert.equal(sweep.last_run_started_at, null);
  assert.equal(sweep.label, 'Daily Partner Check');
});

test('GET one job by name', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const res = await fetch(`${baseUrl}/insights`, { headers: OPERATOR });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).job_name, 'insights');

  const missing = await fetch(`${baseUrl}/not-a-real-job`, { headers: OPERATOR });
  assert.equal(missing.status, 404);
});

test('PATCH is operator-only; a business_admin gets 403', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const res = await fetch(`${baseUrl}/agentSweep`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...ADMIN },
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(res.status, 403);
});

test('PATCH toggles enabled and switches cadence to manual', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);
  const headers = { 'Content-Type': 'application/json', ...OPERATOR };

  const off = await fetch(`${baseUrl}/agentSweep`, { method: 'PATCH', headers, body: JSON.stringify({ enabled: false }) });
  assert.equal(off.status, 200);
  assert.equal((await off.json()).enabled, false);

  const manual = await fetch(`${baseUrl}/insights`, { method: 'PATCH', headers, body: JSON.stringify({ cadence: 'manual' }) });
  assert.equal(manual.status, 200);
  const manualBody = await manual.json();
  assert.equal(manualBody.cadence, 'manual');
  // time_of_day is left as whatever it was — only required to be present
  // when cadence IS 'daily', not cleared when switching away from it.
});

test('PATCH cadence:daily without an existing or newly-supplied time_of_day is 422', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);
  const headers = { 'Content-Type': 'application/json', ...OPERATOR };

  // First clear time_of_day (allowed: cadence stays 'daily' implicitly via
  // existing value is untouched... so switch to manual+null first).
  await fetch(`${baseUrl}/agentSweep`, { method: 'PATCH', headers, body: JSON.stringify({ cadence: 'manual', time_of_day: null }) });

  const res = await fetch(`${baseUrl}/agentSweep`, { method: 'PATCH', headers, body: JSON.stringify({ cadence: 'daily' }) });
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error.field_errors[0].field, 'time_of_day');
});

test('POST .../run triggers the real runner and updates last_run_started_at, even with cadence manual', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const headers = { 'Content-Type': 'application/json', ...OPERATOR };

  await fetch(`${baseUrl}/agentSweep`, { method: 'PATCH', headers, body: JSON.stringify({ cadence: 'manual' }) });

  const before = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.equal(before.last_run_started_at, 0);

  const res = await fetch(`${baseUrl}/agentSweep/run`, { method: 'POST', headers });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.business_count, 0); // no goals seeded — real runner, real empty result

  const after = db.prepare("SELECT last_run_started_at FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.ok(after.last_run_started_at > 0);
});

// Real gap found 2026-08-31: a manual "Run now" never called
// recordRunOutcome at all — only the scheduler's own tick did (and even
// that wiring didn't exist until the same day). A human clicking "Run now"
// deserves the same real last_run_ok/last_run_error tracking a scheduled
// tick gets.
test('POST .../run also records the real outcome (last_run_ok), same as a scheduled tick', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const headers = { 'Content-Type': 'application/json', ...OPERATOR };

  const res = await fetch(`${baseUrl}/agentSweep/run`, { method: 'POST', headers });
  assert.equal(res.status, 202);

  const row = db.prepare("SELECT last_run_ok, last_run_error FROM job_schedule_state WHERE job_name = 'agentSweep'").get();
  assert.equal(row.last_run_ok, 1);
  assert.equal(row.last_run_error, null);
});

test('POST .../run is operator-only', async (t) => {
  const { baseUrl, close } = await startServer();
  t.after(close);

  const res = await fetch(`${baseUrl}/insights/run`, { method: 'POST', headers: ADMIN });
  assert.equal(res.status, 403);
});
