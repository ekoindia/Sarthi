'use strict';

// Dependency-free HTTP adapter for the Achievement controller.
//
// No HTTP framework (Express or otherwise) is installed in this workspace yet — there
// is no root package.json for this scoped track to add one to — so this speaks Node's
// native `http.IncomingMessage`/`ServerResponse` directly, the same pattern used by
// src/server/entities/businesses/http.js. Because those are exactly what Express hands
// its middleware/route handlers too, the `(req, res)` handler returned by
// `createHandler` can be mounted as-is once a shared app bootstrap exists (e.g.
// `app.use('/api/v1/achievements', handler)`).
//
// Auth: this module reads `req.auth` (already resolved by an upstream session
// middleware, out of this track's scope) and passes it straight to the controller — it
// does not itself authenticate.
//
// Routes (api-contract §5 — no DELETE, no bulk-upload; those are owned elsewhere,
// bulk-upload staging by src/server/bulk/**):
//   GET    /api/v1/achievements
//   GET    /api/v1/achievements/summary  (product-wise / CSP-wise rollups)
//   GET    /api/v1/achievements/summary/{productActivityId}  (which CSPs did this product)
//   GET    /api/v1/achievements/{id}
//   POST   /api/v1/achievements
//   PATCH  /api/v1/achievements/{id}
//   POST   /api/v1/achievements/{id}/corrections

const controller = require('./controller');

const BASE_PATH = '/api/v1/achievements';
const MAX_BODY_BYTES = 1024 * 1024; // 1MB — generous for a single Achievement record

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

// Builds a request handler bound to `db`. Returns a function `(req, res) =>
// Promise<boolean>` — the boolean reports whether the request matched
// `/api/v1/achievements[...]` (true) so a caller composing several entities' handlers
// can fall through to the next one / a 404 when false.
function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(BASE_PATH)) return false;

    const rest = url.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
    const segments = rest ? rest.split('/').map(decodeURIComponent) : [];
    const id = segments[0] || null;
    const subResource = segments[1] || null;
    const ctx = { db, auth: req.auth };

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
      } else if (id === 'summary' && !subResource && req.method === 'GET') {
        result = controller.summary(ctx, queryToObject(url.searchParams));
      } else if (id === 'summary' && subResource && req.method === 'GET') {
        result = controller.productCsps(ctx, subResource, queryToObject(url.searchParams));
      } else if (subResource === 'corrections' && req.method === 'POST') {
        const body = await readJsonBody(req);
        result = controller.correct(ctx, id, body);
      } else if (!subResource && req.method === 'GET') {
        result = controller.get(ctx, id);
      } else if (!subResource && req.method === 'PATCH') {
        const body = await readJsonBody(req);
        result = controller.patch(ctx, id, body);
      } else {
        result = {
          status: 405,
          body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on this route` } },
        };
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
