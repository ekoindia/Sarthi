'use strict';

// Dependency-free HTTP adapter for the session controller. Native
// http.IncomingMessage/ServerResponse (no framework installed), matching every other
// entity module's http.js so the app-bootstrap track mounts it the same way:
//
//   const users = require('./entities/users');
//   const handleUsers = users.createHandler(db);
//   if (await handleUsers(req, res)) return;   // before the app-level apiRoutes fallback
//
// It reads req.auth (already resolved by the upstream auth.attachAuth) for GET /session;
// it does not itself resolve the session cookie.

const controller = require('./controller');
const adminController = require('./adminController');

const ROUTES = {
  login: { method: 'POST', path: '/api/v1/login' },
  session: { method: 'GET', path: '/api/v1/session' },
  logout: { method: 'POST', path: '/api/v1/logout' },
  password: { method: 'POST', path: '/api/v1/password' },
};

// Users-management (Team) resource — Change A. `/api/v1/users` is otherwise unused today
// (session routes above are distinct paths), so there is no collision.
const ADMIN_BASE = '/api/v1/users';

const MAX_BODY_BYTES = 64 * 1024; // a login body is tiny; cap defensively.
const ADMIN_MAX_BODY_BYTES = 16 * 1024;

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let received = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 400 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function queryToObject(searchParams) {
  const q = {};
  for (const key of new Set(searchParams.keys())) q[key] = searchParams.get(key);
  return q;
}

function send(res, result) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (result.cookie) headers['Set-Cookie'] = result.cookie;
  res.writeHead(result.status, headers);
  res.end(JSON.stringify(result.body));
}

// Returns (req, res) => Promise<boolean>: true iff the request matched one of the three
// session routes or the users-management (Team) resource (so a composing caller stops),
// false to fall through to the next handler.
function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    const p = url.pathname;

    const isLogin = p === ROUTES.login.path;
    const isSession = p === ROUTES.session.path;
    const isLogout = p === ROUTES.logout.path;
    const isPassword = p === ROUTES.password.path;
    const isAdminUsers = p === ADMIN_BASE || p.startsWith(ADMIN_BASE + '/');
    if (!isLogin && !isSession && !isLogout && !isAdminUsers && !isPassword) return false;

    try {
      if (isSession) {
        if (req.method !== 'GET') {
          send(res, methodNotAllowed(req.method, p));
          return true;
        }
        send(res, controller.session({ db, auth: req.auth }));
        return true;
      }

      if (isLogout) {
        if (req.method !== 'POST') {
          send(res, methodNotAllowed(req.method, p));
          return true;
        }
        send(res, controller.logout());
        return true;
      }

      if (isPassword) {
        if (req.method !== 'POST') {
          send(res, methodNotAllowed(req.method, p));
          return true;
        }
        const body = await readJsonBody(req, ADMIN_MAX_BODY_BYTES);
        send(res, controller.changePassword({ db, auth: req.auth }, body));
        return true;
      }

      if (isAdminUsers) {
        const ctx = { db, auth: req.auth };
        const rest = p.slice(ADMIN_BASE.length).replace(/^\/+/, '');
        const id = rest ? decodeURIComponent(rest.split('/')[0]) : null;

        if (!id) {
          if (req.method === 'GET') {
            send(res, adminController.list(ctx, queryToObject(url.searchParams)));
          } else if (req.method === 'POST') {
            const body = await readJsonBody(req, ADMIN_MAX_BODY_BYTES);
            send(res, adminController.create(ctx, body));
          } else {
            send(res, methodNotAllowed(req.method, ADMIN_BASE));
          }
          return true;
        }

        if (req.method === 'PATCH') {
          const body = await readJsonBody(req, ADMIN_MAX_BODY_BYTES);
          send(res, adminController.patch(ctx, id, body));
        } else {
          send(res, methodNotAllowed(req.method, `${ADMIN_BASE}/{id}`));
        }
        return true;
      }

      // isLogin
      if (req.method !== 'POST') {
        send(res, methodNotAllowed(req.method, p));
        return true;
      }
      const body = await readJsonBody(req);
      send(res, controller.login({ db, auth: req.auth }, body));
      return true;
    } catch (err) {
      const status = err.statusCode || 500;
      const code = status === 500 ? 'internal_error' : 'bad_request';
      send(res, { status, body: { error: { code, message: err.message } } });
      return true;
    }
  };
}

function methodNotAllowed(method, path) {
  return {
    status: 405,
    body: { error: { code: 'method_not_allowed', message: `${method} not allowed on ${path}` } },
  };
}

module.exports = { createHandler, ROUTES, ADMIN_BASE };
