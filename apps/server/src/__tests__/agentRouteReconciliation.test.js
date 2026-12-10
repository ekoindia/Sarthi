'use strict';

// Tests mapped to the requirement's fix #1: "Reconcile the agent routes... Either add
// the read routes the frontend needs (backed by persisted plans) or point the frontend
// clients at the real routes, so the Plans UI and Dashboard actually load (verify with
// the server running: no 404s)." Documented gap: docs/architecture/api-review.md Finding 1, README
// "Known limitations". Frontend clients call these exact paths — apps/web/src/features/
// plans/api.ts (/agent-plans, /agent-feedback) and apps/web/src/features/dashboard/api/
// dashboard.ts (/dashboard/summary|goals|plans|trends).
//
// This boots the REAL assembled app (createApp) over a real HTTP server against a
// freshly migrated + seeded temp DB, logs in as the seeded business_admin exactly like
// a browser would, generates a real persisted AgentPlan via the existing planning route,
// then proves every frontend-called route responds (not 404) and reflects that
// persisted data — not a stub.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { openDb } = require('../db');
const { createApp } = require('../app');
const { seedSampleData } = require('../../../../tools/lib/seedData');

async function startServer() {
  const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-routes-test-')), 'app.db');
  const db = openDb(dbFile);
  const seed = seedSampleData(db);
  const handler = createApp(db);
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)), seed };
}

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie');
  assert.ok(raw, 'expected a Set-Cookie header from login');
  return raw.split(';')[0];
}

async function loginAsAdmin(base, seed) {
  const res = await fetch(`${base}/api/v1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(seed.credentials.admin),
  });
  assert.equal(res.status, 200, 'seeded admin login must succeed');
  return cookieFrom(res);
}

test('AC1: no-404 regression — the old, pre-fix agent surface stays reachable', async (t) => {
  const { base, close, seed } = await startServer();
  t.after(close);
  const cookie = await loginAsAdmin(base, seed);

  const res = await fetch(`${base}/api/v1/agent/daily-export?businessId=${seed.business.id}`, {
    headers: { Cookie: cookie },
  });
  assert.notEqual(res.status, 404, 'the original planning route must not regress');
});

test('AC1: GET /api/v1/agent-plans (Plans UI list call) does not 404 and reflects a real persisted plan', async (t) => {
  const { base, close, seed } = await startServer();
  t.after(close);
  const cookie = await loginAsAdmin(base, seed);

  // Generate at least one real AgentPlan through the existing, already-working
  // planning route, exactly like the app's own daily sweep would.
  const sweepRes = await fetch(`${base}/api/v1/agent/sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ businessId: seed.business.id }),
  });
  assert.equal(sweepRes.status, 200);
  const sweepBody = await sweepRes.json();
  assert.ok(sweepBody.plans.length > 0, 'seeded goals must produce at least one plan to test against');
  const plannedPlan = sweepBody.plans[0];

  const listRes = await fetch(`${base}/api/v1/agent-plans?business_id=${seed.business.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(listRes.status, 200, 'GET /agent-plans must not 404 — this is the exact gap the fix closes');
  const listBody = await listRes.json();
  assert.ok(Array.isArray(listBody.data) && listBody.data.length > 0, 'list must be backed by persisted plans, not a stub');
  assert.ok(
    listBody.data.some((p) => p.id === plannedPlan.id),
    'the plan just produced by the real planning engine must be readable back through the list route'
  );

  const detailRes = await fetch(`${base}/api/v1/agent-plans/${plannedPlan.id}`, { headers: { Cookie: cookie } });
  assert.equal(detailRes.status, 200, 'GET /agent-plans/{id} must not 404');
  const detailBody = await detailRes.json();
  assert.equal(detailBody.id, plannedPlan.id);
  assert.ok(Array.isArray(detailBody.nudges));

  const versionsRes = await fetch(`${base}/api/v1/agent-plans/${plannedPlan.id}/versions`, { headers: { Cookie: cookie } });
  assert.equal(versionsRes.status, 200, 'GET /agent-plans/{id}/versions must not 404');
});

test('AC1: agent-feedback list/create routes do not 404 (Plans UI "nudge the agent" surface)', async (t) => {
  const { base, close, seed } = await startServer();
  t.after(close);
  const cookie = await loginAsAdmin(base, seed);

  const listRes = await fetch(`${base}/api/v1/agent-feedback?business_id=${seed.business.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(listRes.status, 200, 'GET /agent-feedback must not 404');
  const listBody = await listRes.json();
  assert.ok(Array.isArray(listBody.data));

  const createRes = await fetch(`${base}/api/v1/agent-feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      business_id: seed.business.id,
      scope: 'global',
      instruction: 'Prefer WhatsApp over SMS for this business.',
      directive_type: 'tone',
      effective_from: '2026-07-01',
    }),
  });
  assert.notEqual(createRes.status, 404, 'POST /agent-feedback must not 404');
  assert.ok([200, 202].includes(createRes.status), `expected a real write result, got ${createRes.status}`);
  const createBody = await createRes.json();
  assert.ok(createBody.feedback && createBody.feedback.id, 'feedback must actually be persisted and returned');
});

test('AC1: dashboard summary/goals/plans/trends routes do not 404 and reflect real seeded data', async (t) => {
  const { base, close, seed } = await startServer();
  t.after(close);
  const cookie = await loginAsAdmin(base, seed);

  // Ensure at least one plan exists so the dashboard has non-trivial data to report.
  await fetch(`${base}/api/v1/agent/sweep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ businessId: seed.business.id }),
  });

  const summaryRes = await fetch(`${base}/api/v1/dashboard/summary?business_id=${seed.business.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(summaryRes.status, 200, 'GET /dashboard/summary must not 404');
  const summary = await summaryRes.json();
  assert.ok(summary.plans_generated_count >= 1, 'summary must reflect the real plan just generated, not a stub zero');

  const goalsRes = await fetch(`${base}/api/v1/dashboard/goals?business_id=${seed.business.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(goalsRes.status, 200, 'GET /dashboard/goals must not 404');
  const goals = await goalsRes.json();
  assert.ok(Array.isArray(goals.data) && goals.data.length > 0, 'dashboard goals must reflect seeded goal rows');

  const plansRes = await fetch(`${base}/api/v1/dashboard/plans?business_id=${seed.business.id}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(plansRes.status, 200, 'GET /dashboard/plans must not 404');

  const trendsRes = await fetch(
    `${base}/api/v1/dashboard/trends?business_id=${seed.business.id}&metric=earnings_mom`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(trendsRes.status, 200, 'GET /dashboard/trends must not 404');

  const segmentsRes = await fetch(`${base}/api/v1/dashboard-segments`, { headers: { Cookie: cookie } });
  assert.equal(segmentsRes.status, 200, 'GET /dashboard-segments must not 404');
});
