'use strict';

// Real end-to-end HTTP test, same style as entities/goals/__tests__/http.test.js:
// boots an actual Node http.Server over a temp SQLite file and drives it with real
// fetch() calls — including POST .../run, which exercises the full
// internal-data-source -> evaluator -> messageSender(outbox) -> audit-trail pipeline.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../db');
const { createHandler } = require('../http');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('./helpers');

// Default deps: LLM provider forced to 'offline' (deterministic, no network/key
// needed) so every existing test keeps passing unchanged; tests that care about
// drafting override `deps`.
function fakeDeps(overrides = {}) {
  const settingsStore = { 'llm.provider': 'offline', ...(overrides.settingsValues || {}) };
  return {
    settings: { get: (key) => settingsStore[key] },
    secrets: { get: () => null, set: () => {}, has: () => false, delete: () => {} },
  };
}

function startServer(deps = fakeDeps()) {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-http-test-')), 'app.db');
  const db = openDb(dbFile);
  const handleJobs = createHandler(db, deps);

  const server = http.createServer(async (req, res) => {
    const authHeader = req.headers['x-test-auth'];
    if (authHeader) req.auth = JSON.parse(authHeader);
    const handled = await handleJobs(req, res);
    if (!handled) res.writeHead(404).end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        db,
        baseUrl: `http://127.0.0.1:${port}/api/v1/playbooks`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const ADMIN_HEADER = (businessId) => ({
  'x-test-auth': JSON.stringify({ role: 'business_admin', businessId, userId: 'admin-1' }),
});

test('end-to-end: create, run, and read the audit trail over real HTTP', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);

  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email: 'rekha@example.com' });
  const paId = seedProductActivity(db, businessId);
  const paId2 = seedProductActivity(db, businessId);
  // Inactive 10 days > the job's `> 7` threshold, so it should match and alert.
  seedGoal(db, businessId, meId, paId, { daysInactive: 10 });
  // Fresh goal (different Product/Activity, to avoid the one-active-goal-per-triple
  // unique index), should NOT match.
  seedGoal(db, businessId, meId, paId2, { daysInactive: 1 });

  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Inactivity nudge',
      data_source: { type: 'internal', entity: 'goal' },
      conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
      recipients: [
        { label: 'ME', channels: [{ type: 'email', field: 'me_email', template: 'Hi {{me_full_name}}, please act.' }] },
      ],
      cadence: 'manual',
    }),
  });
  assert.equal(createRes.status, 201);
  const job = await createRes.json();
  assert.equal(job.name, 'Inactivity nudge');

  const listRes = await fetch(baseUrl, { headers: ADMIN_HEADER(businessId) });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.data.length, 1);

  const runRes = await fetch(`${baseUrl}/${job.id}/run`, { method: 'POST', headers: ADMIN_HEADER(businessId) });
  assert.equal(runRes.status, 202);
  const runResult = await runRes.json();
  assert.equal(runResult.status, 'completed');
  assert.equal(runResult.matched_count, 1); // only the stale goal matches
  assert.equal(runResult.alerts.length, 1);
  assert.equal(runResult.alerts[0].status, 'sent');
  assert.equal(runResult.alerts[0].recipient, 'rekha@example.com');

  const runsRes = await fetch(`${baseUrl}/${job.id}/runs`, { headers: ADMIN_HEADER(businessId) });
  const runsBody = await runsRes.json();
  assert.equal(runsBody.data.length, 1);
  assert.equal(runsBody.data[0].id, runResult.run_id);

  const alertsRes = await fetch(`${baseUrl}/${job.id}/runs/${runResult.run_id}/alerts`, {
    headers: ADMIN_HEADER(businessId),
  });
  const alertsBody = await alertsRes.json();
  assert.equal(alertsBody.data.length, 1);
  assert.equal(alertsBody.data[0].channel, 'email');

  // The outbox actually recorded the rendered message (adapters.js's outboxSender).
  const outboxRow = db.prepare('SELECT * FROM outbox WHERE recipient = ?').get('rekha@example.com');
  assert.ok(outboxRow);
  assert.match(outboxRow.body, /Hi Rekha Sharma, please act\./);

  const patchRes = await fetch(`${baseUrl}/${job.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).enabled, false);

  const deleteRes = await fetch(`${baseUrl}/${job.id}`, { method: 'DELETE', headers: ADMIN_HEADER(businessId) });
  assert.equal(deleteRes.status, 200);

  const getAfterDelete = await fetch(`${baseUrl}/${job.id}`, { headers: ADMIN_HEADER(businessId) });
  assert.equal(getAfterDelete.status, 404);
});

test('a business_admin cannot read or run a Job belonging to another Business', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);

  const businessA = seedBusiness(db);
  const businessB = seedBusiness(db);

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessA) },
    body: JSON.stringify({
      name: 'A-only job',
      data_source: { type: 'internal', entity: 'micro_entrepreneur' },
      conditions: [{ field: 'tier', op: 'eq', value: 'gold' }],
      recipients: [{ label: 'ME', channels: [{ type: 'sms', field: 'me_phone', template: 'hi' }] }],
      cadence: 'manual',
    }),
  });
  const job = await createRes.json();

  const getRes = await fetch(`${baseUrl}/${job.id}`, { headers: ADMIN_HEADER(businessB) });
  assert.equal(getRes.status, 404);

  const runRes = await fetch(`${baseUrl}/${job.id}/run`, { method: 'POST', headers: ADMIN_HEADER(businessB) });
  assert.equal(runRes.status, 404);
});

test('POST /playbooks/draft turns a description into a Job draft (offline provider, no network) that then creates successfully', async (t) => {
  const { db, baseUrl, close } = await startServer(fakeDeps());
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const draftRes = await fetch(`${baseUrl}/draft`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ description: 'If a goal is inactive for more than 10 days, email the RM.' }),
  });
  assert.equal(draftRes.status, 200);
  const { draft, field_errors } = await draftRes.json();
  assert.equal(field_errors, undefined);
  assert.equal(draft.data_source.type, 'internal');
  assert.equal(draft.conditions[0].field, 'days_inactive');
  assert.equal(draft.conditions[0].value, 10);
  assert.equal(draft.recipients[0].channels[0].type, 'email');

  // The draft is create-ready as-is — proves sanitizeDraftShape + the offline
  // heuristic together produce something validation.validateCreate accepts.
  const createRes = await fetch(baseUrl, { method: 'POST', headers, body: JSON.stringify(draft) });
  assert.equal(createRes.status, 201);
});

test('POST /playbooks/draft requires a non-empty description', async (t) => {
  const { db, baseUrl, close } = await startServer(fakeDeps());
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(`${baseUrl}/draft`, { method: 'POST', headers, body: JSON.stringify({ description: '' }) });
  assert.equal(res.status, 400);
});

test('POST /playbooks/draft fails loud when no LLM provider is selected', async (t) => {
  const deps = { settings: { get: () => undefined }, secrets: { get: () => null, set: () => {}, has: () => false, delete: () => {} } };
  const { db, baseUrl, close } = await startServer(deps);
  t.after(close);
  const businessId = seedBusiness(db);
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const res = await fetch(`${baseUrl}/draft`, { method: 'POST', headers, body: JSON.stringify({ description: 'anything' }) });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error.code, 'provider_not_configured');
});

test('a Job with guardrails sends once, then a second run within the cooldown window skips instead of re-sending', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email: 'rekha@example.com' });
  const paId = seedProductActivity(db, businessId);
  seedGoal(db, businessId, meId, paId, { daysInactive: 10 });
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Guardrailed job',
      data_source: { type: 'internal', entity: 'goal' },
      conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
      recipients: [{ label: 'ME', channels: [{ type: 'email', field: 'me_email', template: 'Hi {{me_full_name}}' }] }],
      cadence: 'manual',
      guardrails: { identityField: 'id', cooldownDays: 1 },
    }),
  });
  const job = await createRes.json();
  assert.deepEqual(job.guardrails, { identityField: 'id', cooldownDays: 1 });

  const firstRun = await (await fetch(`${baseUrl}/${job.id}/run`, { method: 'POST', headers: ADMIN_HEADER(businessId) })).json();
  assert.equal(firstRun.matched_count, 1);
  assert.equal(firstRun.alerts[0].status, 'sent');

  const secondRun = await (await fetch(`${baseUrl}/${job.id}/run`, { method: 'POST', headers: ADMIN_HEADER(businessId) })).json();
  assert.equal(secondRun.matched_count, 1);
  assert.equal(secondRun.alerts[0].status, 'skipped');
  assert.equal(secondRun.alerts[0].skip_reason, 'cooldown');

  // The audit trail agrees, not just the immediate response.
  const alertsRes = await fetch(`${baseUrl}/${job.id}/runs/${secondRun.run_id}/alerts`, { headers: ADMIN_HEADER(businessId) });
  const alertsBody = await alertsRes.json();
  assert.equal(alertsBody.data[0].status, 'skipped');
  assert.equal(alertsBody.data[0].skip_reason, 'cooldown');
});

test('a Job with guardrails but a suppressed recipient never sends to them', async (t) => {
  const { db, baseUrl, close } = await startServer();
  t.after(close);
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email: 'suppressed@example.com' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId, { daysInactive: 10 });
  const headers = { 'Content-Type': 'application/json', ...ADMIN_HEADER(businessId) };

  const createRes = await fetch(baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Suppression job',
      data_source: { type: 'internal', entity: 'goal' },
      conditions: [{ field: 'days_inactive', op: 'gt', value: 7 }],
      recipients: [{ label: 'ME', channels: [{ type: 'email', field: 'me_email', template: 'hi' }] }],
      cadence: 'manual',
      guardrails: { identityField: 'id' },
    }),
  });
  const job = await createRes.json();

  const repository = require('../repository');
  repository.setSuppressed(db, job.id, goalId, 'email', 'replied_stop');

  const runRes = await (await fetch(`${baseUrl}/${job.id}/run`, { method: 'POST', headers: ADMIN_HEADER(businessId) })).json();
  assert.equal(runRes.alerts[0].status, 'skipped');
  assert.equal(runRes.alerts[0].skip_reason, 'suppressed');
});
