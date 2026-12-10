'use strict';

// Dependency-free HTTP adapter for the Settings → LLM Provider controller, mirroring
// apps/server/src/entities/businesses/http.js. No HTTP framework is installed in this
// workspace, so this speaks Node's native `http.IncomingMessage`/`ServerResponse`
// directly — a shape Express hands its middleware/route handlers too, so the
// `(req, res)` handler returned by `createHandler` can be mounted as-is once a
// shared app bootstrap exists (e.g. `app.use(handler)` before the 404, per
// docs/architecture/llm-provider-architecture.md §8.2).
//
// Auth: this module reads `req.auth` (already resolved by an upstream session
// middleware, out of this track's scope) and passes it straight to the controller.
//
// Routes (docs/architecture/llm-provider-architecture.md §6.3):
//   GET    /api/v1/settings/llm       -> controller.getSettings
//   PUT    /api/v1/settings/llm       -> controller.putSelection
//   PUT    /api/v1/settings/llm/key   -> controller.putKey
//   DELETE /api/v1/settings/llm/key   -> controller.deleteKey
//   POST   /api/v1/settings/llm/test  -> controller.testProvider

const controller = require('./controller');

const BASE_PATH = '/api/v1/settings/llm';
const MAX_BODY_BYTES = 64 * 1024; // generous for a provider selection + one API key

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (!BODY_METHODS.has(req.method)) {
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

function methodNotAllowed(method, path) {
  return {
    status: 405,
    body: { error: { code: 'method_not_allowed', message: `${method} not allowed on ${path}` } },
  };
}

// Builds a request handler bound to `db` and a secret store. Returns a function
// `(req, res) => Promise<boolean>` — the boolean reports whether the request matched
// `/api/v1/settings/llm[...]` (true) so a caller composing several routers' handlers
// can fall through to the next one / a 404 when false.
function createHandler(db, secretStore) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(BASE_PATH)) return false;

    const sub = url.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
    const ctx = { db, secrets: secretStore, auth: req.auth };

    try {
      let result;
      if (sub === '') {
        if (req.method === 'GET') {
          result = controller.getSettings(ctx);
        } else if (req.method === 'PUT') {
          result = controller.putSelection(ctx, await readJsonBody(req));
        } else {
          result = methodNotAllowed(req.method, BASE_PATH);
        }
      } else if (sub === 'key') {
        if (req.method === 'PUT') {
          result = controller.putKey(ctx, await readJsonBody(req));
        } else if (req.method === 'DELETE') {
          result = controller.deleteKey(ctx, await readJsonBody(req));
        } else {
          result = methodNotAllowed(req.method, `${BASE_PATH}/key`);
        }
      } else if (sub === 'test') {
        if (req.method === 'POST') {
          result = controller.testProvider(ctx, await readJsonBody(req));
        } else {
          result = methodNotAllowed(req.method, `${BASE_PATH}/test`);
        }
      } else {
        result = { status: 404, body: { error: { code: 'not_found', message: 'No such settings route.' } } };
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
