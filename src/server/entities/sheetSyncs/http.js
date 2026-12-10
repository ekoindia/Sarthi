'use strict';

// Dependency-free HTTP adapter for the Sheet Sync controller — same
// Node-native req/res style as entities/jobs/http.js:
//   GET,POST   /api/v1/sheet-syncs
//   GET,PATCH,DELETE /api/v1/sheet-syncs/{id}
//   POST       /api/v1/sheet-syncs/{id}/run
//   GET        /api/v1/sheet-syncs/{id}/runs
//   GET        /api/v1/sheet-syncs/{id}/runs/{runId}/details

const controller = require('./controller');

const BASE_PATH = '/api/v1/sheet-syncs';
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

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(BASE_PATH)) return false;

    const rest = url.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
    const segments = rest ? rest.split('/').map(decodeURIComponent) : [];
    const [id, action, runId, subAction] = segments;
    const ctx = { db, auth: req.auth };

    try {
      let result;
      if (!id) {
        if (req.method === 'GET') {
          result = controller.list(ctx, queryToObject(url.searchParams));
        } else if (req.method === 'POST') {
          result = controller.create(ctx, await readJsonBody(req));
        } else {
          result = { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}` } } };
        }
      } else if (!action) {
        if (req.method === 'GET') {
          result = controller.get(ctx, id);
        } else if (req.method === 'PATCH') {
          result = controller.patch(ctx, id, await readJsonBody(req));
        } else if (req.method === 'DELETE') {
          result = controller.remove(ctx, id);
        } else {
          result = { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}/{id}` } } };
        }
      } else if (action === 'run' && !runId && req.method === 'POST') {
        result = await controller.run(ctx, id);
      } else if (action === 'runs' && !runId && req.method === 'GET') {
        result = controller.listRuns(ctx, id);
      } else if (action === 'runs' && runId && subAction === 'details' && req.method === 'GET') {
        result = controller.getRunDetails(ctx, id, runId);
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
