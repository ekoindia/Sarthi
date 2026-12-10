'use strict';

// Dependency-free HTTP adapter, mirroring channelSettings/http.js:
//   GET    /api/v1/data-source-credentials              -> controller.list
//   PUT    /api/v1/data-source-credentials/{key}        -> controller.putCredential
//   DELETE /api/v1/data-source-credentials/{key}        -> controller.deleteCredential
//   POST   /api/v1/data-source-credentials/{key}/test   -> controller.testCredential

const controller = require('./controller');

const BASE_PATH = '/api/v1/data-source-credentials';
const MAX_BODY_BYTES = 256 * 1024; // generous — a service-account JSON key is a few KB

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

function queryToObject(searchParams) {
  const q = {};
  for (const key of new Set(searchParams.keys())) q[key] = searchParams.get(key);
  return q;
}

function methodNotAllowed(method, path) {
  return { status: 405, body: { error: { code: 'method_not_allowed', message: `${method} not allowed on ${path}` } } };
}

function createHandler(db, secretStore) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(BASE_PATH)) return false;

    const rest = url.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
    const [key, action] = rest ? rest.split('/').map(decodeURIComponent) : [];
    const ctx = { db, secrets: secretStore, auth: req.auth };

    try {
      let result;
      if (!key) {
        result = req.method === 'GET' ? controller.list(ctx, queryToObject(url.searchParams)) : methodNotAllowed(req.method, BASE_PATH);
      } else if (!action) {
        if (req.method === 'PUT') {
          result = controller.putCredential(ctx, key, await readJsonBody(req));
        } else if (req.method === 'DELETE') {
          result = controller.deleteCredential(ctx, key, queryToObject(url.searchParams));
        } else {
          result = methodNotAllowed(req.method, `${BASE_PATH}/{key}`);
        }
      } else if (action === 'test' && req.method === 'POST') {
        result = await controller.testCredential(ctx, key, await readJsonBody(req));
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
