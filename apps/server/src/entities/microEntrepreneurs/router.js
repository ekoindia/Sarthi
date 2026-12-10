'use strict';

// Zero-dependency HTTP adapter over handlers.js, using only Node built-ins (no Express
// is installed anywhere in this repo yet — see apps/server/src/bulk and apps/server/src/agent for
// the same zero-dep convention). Exposes a plain `(req, res) => {}` function compatible
// with `http.createServer`, so this track is runtime-testable standalone today and
// trivially wrappable by whatever app-shell/Express assembly lands later (mount at
// `/api/v1/micro-entrepreneurs`, or call `handleRequest` directly from middleware).

const auth = require('./auth');
const handlers = require('./handlers');

const DEFAULT_PREFIX = '/api/v1/micro-entrepreneurs';

function parseQuery(searchParams) {
  const query = {};
  for (const key of searchParams.keys()) {
    const values = searchParams.getAll(key);
    query[key] = values.length > 1 ? values : values[0];
  }
  return query;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid_json'));
      }
    });
    req.on('error', reject);
  });
}

function matchRoute(prefix, method, pathname) {
  if (pathname === prefix) {
    if (method === 'GET') return { handler: handlers.list, params: {} };
    if (method === 'POST') return { handler: handlers.create, params: {} };
    return null;
  }
  const byRefMatch = pathname.match(new RegExp(`^${prefix}/by-ref/([^/]+)$`));
  if (byRefMatch && method === 'GET') {
    return { handler: handlers.getByRef, params: { external_ref: decodeURIComponent(byRefMatch[1]) } };
  }
  const idMatch = pathname.match(new RegExp(`^${prefix}/([^/]+)$`));
  if (idMatch) {
    const params = { id: decodeURIComponent(idMatch[1]) };
    if (method === 'GET') return { handler: handlers.getOne, params };
    if (method === 'PATCH') return { handler: handlers.patch, params };
    if (method === 'DELETE') return { handler: handlers.remove, params };
    return null;
  }
  return null;
}

// db: a node:sqlite DatabaseSync (or better-sqlite3-compatible) instance from ./db.js.
// prefix: mount path, default '/api/v1/micro-entrepreneurs'.
function createRequestHandler(db, { prefix = DEFAULT_PREFIX } = {}) {
  return async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://internal');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'bad_request', message: 'Malformed request URL.' } }));
      return;
    }

    const route = matchRoute(prefix, req.method, url.pathname);
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'not_found', message: 'No such route.' } }));
      return;
    }

    let body;
    if (req.method === 'POST' || req.method === 'PATCH') {
      try {
        body = await readJsonBody(req);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'bad_request', message: 'Malformed JSON body.' } }));
        return;
      }
    }

    const ctx = {
      db,
      actor: auth.resolveActor(req),
      params: route.params,
      query: parseQuery(url.searchParams),
      body,
    };

    let result;
    try {
      result = route.handler(ctx);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'internal_error', message: err.message } }));
      return;
    }

    const headers = Object.assign({ 'Content-Type': 'application/json' }, result.headers || {});
    res.writeHead(result.status, headers);
    res.end(result.body === undefined ? '' : JSON.stringify(result.body));
  };
}

module.exports = { createRequestHandler, DEFAULT_PREFIX };
