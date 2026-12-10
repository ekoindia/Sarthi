'use strict';

// Dependency-free HTTP adapter for the System Jobs controller — same
// Node-native req/res style as entities/sheetSyncs/http.js:
//   GET         /api/v1/system-jobs
//   GET,PATCH   /api/v1/system-jobs/{jobName}
//   POST        /api/v1/system-jobs/{jobName}/run
// No create/delete — 'agentSweep' and 'insights' always exist.

const controller = require('./controller');

const BASE_PATH = '/api/v1/system-jobs';
const MAX_BODY_BYTES = 1024 * 1024;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method !== 'PATCH' && req.method !== 'POST') {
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

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!url.pathname.startsWith(BASE_PATH)) return false;

    const rest = url.pathname.slice(BASE_PATH.length).replace(/^\/+/, '');
    const segments = rest ? rest.split('/').map(decodeURIComponent) : [];
    const [jobName, action] = segments;
    const ctx = { db, auth: req.auth };

    try {
      let result;
      if (!jobName) {
        result =
          req.method === 'GET'
            ? controller.list(ctx)
            : { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}` } } };
      } else if (!action) {
        if (req.method === 'GET') {
          result = controller.get(ctx, jobName);
        } else if (req.method === 'PATCH') {
          result = controller.patch(ctx, jobName, await readJsonBody(req));
        } else {
          result = { status: 405, body: { error: { code: 'method_not_allowed', message: `${req.method} not allowed on ${BASE_PATH}/{jobName}` } } };
        }
      } else if (action === 'run' && req.method === 'POST') {
        result = await controller.run(ctx, jobName);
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
