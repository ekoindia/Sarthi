'use strict';

// Dependency-free HTTP adapter for the audit-trail read resource, mirroring
// entities/businesses/http.js. Speaks Node's native http.IncomingMessage/ServerResponse
// directly (no framework is installed), so the `(req, res)` handler returned by
// createHandler(db) can be mounted as-is by the app-bootstrap track beside handleUsers /
// handleBusinesses in apps/server/src/app.js.
//
// This resource is read-only BY CONSTRUCTION (docs/specs/audit-api-contract.md §1/§6): only GET is
// wired. Any other verb on /api/v1/audit-log returns 405 method_not_allowed — not 403 (the
// path exists and is reachable; only the verb is wrong). There is no create/update/delete
// handler here to wire a write verb to, even by mistake.
//
// Auth: reads `req.auth` (already resolved by the upstream session middleware, out of this
// track's scope) and passes it to the controller — it does not itself authenticate.

const controller = require('./controller');

const BASE_PATH = '/api/v1/audit-log';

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

// Builds a request handler bound to `db`. Returns `(req, res) => Promise<boolean>` — the
// boolean reports whether the request matched /api/v1/audit-log (true) so a composing caller
// can fall through to the next handler / a 404 when false.
function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;

    const ctx = { db, auth: req.auth };
    try {
      let result;
      if (req.method === 'GET') {
        result = controller.list(ctx, queryToObject(url.searchParams));
      } else {
        result = {
          status: 405,
          body: {
            error: {
              code: 'method_not_allowed',
              message: `${req.method} not allowed on ${BASE_PATH}`,
            },
          },
        };
      }
      sendJson(res, result.status, result.body);
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: { code: 'internal_error', message: err.message } });
    }
    return true;
  };
}

module.exports = { createHandler, BASE_PATH };
