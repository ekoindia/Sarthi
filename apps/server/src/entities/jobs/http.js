'use strict';

// Dependency-free HTTP adapter for the Job controller — same Node-native
// req/res style as entities/goals/http.js, extended with the run/runs/alerts
// sub-routes:
//   GET,POST   /api/v1/playbooks
//   POST       /api/v1/playbooks/draft        (reserved id, checked before {id} below)
//   GET,PATCH,DELETE /api/v1/playbooks/{id}
//   POST       /api/v1/playbooks/{id}/run
//   GET        /api/v1/playbooks/{id}/runs
//   GET        /api/v1/playbooks/{id}/runs/{runId}/alerts
//
// NOTE on the path: the resource is internally called "Job" (table `job`,
// module entities/jobs/) but is mounted at /api/v1/playbooks, NOT /api/v1/jobs —
// that path is already owned by apps/server/src/agent/plansRouter.js (PREFIX_JOBS,
// its "sweep job" review-queue records) and is mounted earlier in app.js's
// routing chain. Reusing /api/v1/jobs here would have every request silently
// swallowed by that unrelated router instead of ever reaching this module.

const controller = require('./controller');

const BASE_PATH = '/api/v1/playbooks';
const MAX_BODY_BYTES = 1024 * 1024;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const method = req.method;
    if (method !== 'POST' && method !== 'PATCH' && method !== 'PUT') {
      resolve(undefined);
      return;
    }
    let received = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 400 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

function queryToObject(searchParams) {
  const q = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    q[key] = values.length > 1 ? values : values[0];
  }
  return q;
}

function createHandler(db, deps = {}) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(BASE_PATH)) return false;

    const rest = url.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
    const segments = rest ? rest.split('/').map(decodeURIComponent) : [];
    const [id, action, runId, subAction] = segments;
    const ctx = { db, auth: req.auth, settings: deps.settings, secrets: deps.secrets };

    try {
      let result;
      if (!id) {
        if (req.method === 'GET') {
          result = controller.list(ctx, queryToObject(url.searchParams));
        } else if (req.method === 'POST') {
          const body = await readJsonBody(req);
          result = controller.create(ctx, body);
        } else {
          result = {
            status: 405,
            body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}` } },
          };
        }
      } else if (id === 'draft' && !action && req.method === 'POST') {
        const body = await readJsonBody(req);
        result = await controller.draft(ctx, body);
      } else if (!action) {
        if (req.method === 'GET') {
          result = controller.get(ctx, id);
        } else if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          result = controller.patch(ctx, id, body);
        } else if (req.method === 'DELETE') {
          result = controller.remove(ctx, id);
        } else {
          result = {
            status: 405,
            body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}/{id}` } },
          };
        }
      } else if (action === 'run' && !runId && req.method === 'POST') {
        result = await controller.run(ctx, id);
      } else if (action === 'runs' && !runId && req.method === 'GET') {
        result = controller.listRuns(ctx, id);
      } else if (action === 'runs' && runId && subAction === 'alerts' && req.method === 'GET') {
        result = controller.getRunAlerts(ctx, id, runId);
      } else {
        result = { status: 404, body: { error: { code: 'not_found', message: 'No such route.' } } };
      }

      sendJson(res, result.status, result.body);
    } catch (err) {
      const status = err.statusCode || 400;
      sendJson(res, status, { error: { code: 'bad_request', message: err.message } });
    }
    return true;
  };
}

module.exports = { createHandler, BASE_PATH };
