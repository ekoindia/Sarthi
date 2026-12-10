'use strict';

// Dependency-free HTTP adapter for the voice-call context handoff (see
// voiceCallContext.js for the full design/reasoning):
//   POST /api/v1/nudges/{id}/voice-call-token  — authenticated, issues a
//     short-lived token scoped to one real Nudge, for a TARA operator (or
//     an automated trigger acting as one) about to place a real call.
//   GET  /api/v1/voice-call-context?token=...  — DELIBERATELY unauthenticated
//     (the calling platform is not a logged-in TARA user) — the token
//     itself is the credential, and it can only ever resolve to the one
//     Nudge it was issued for.

const { issueVoiceCallToken, getVoiceCallContext } = require('./voiceCallContext');

const NUDGE_TOKEN_PREFIX = '/api/v1/nudges/';
const NUDGE_TOKEN_SUFFIX = '/voice-call-token';
const CONTEXT_PATH = '/api/v1/voice-call-context';

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(payload);
}

function requireAuth(req) {
  if (!req.auth || !req.auth.role || !req.auth.userId) {
    const err = new Error('No or invalid session.');
    err.statusCode = 401;
    throw err;
  }
  return req.auth;
}

// An operator's token issuance must still name a real business (same rule
// every other scoped write in this app already follows) — a business_admin
// is implicitly scoped to their own.
function resolveBusinessId(auth, bodyBusinessId) {
  if (auth.role === 'business_admin') return auth.businessId;
  if (bodyBusinessId) return bodyBusinessId;
  const err = new Error('business_id is required.');
  err.statusCode = 400;
  throw err;
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    const p = url.pathname;

    if (p === CONTEXT_PATH && req.method === 'GET') {
      const token = url.searchParams.get('token');
      const context = getVoiceCallContext(db, token);
      if (!context) {
        sendJson(res, 404, { error: { code: 'not_found', message: 'This call token is unknown or has expired.' } });
      } else {
        sendJson(res, 200, context);
      }
      return true;
    }

    if (p.startsWith(NUDGE_TOKEN_PREFIX) && p.endsWith(NUDGE_TOKEN_SUFFIX) && req.method === 'POST') {
      const nudgeId = p.slice(NUDGE_TOKEN_PREFIX.length, -NUDGE_TOKEN_SUFFIX.length);
      try {
        const auth = requireAuth(req);
        const body = await readJsonBody(req);
        const businessId = resolveBusinessId(auth, body && body.business_id);
        const result = issueVoiceCallToken(db, { businessId, nudgeId, actorId: auth.userId });
        sendJson(res, 201, result);
      } catch (err) {
        const status = err.statusCode || 400;
        sendJson(res, status, { error: { code: err.code || 'bad_request', message: err.message } });
      }
      return true;
    }

    return false;
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let received = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > 4096) {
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

module.exports = { createHandler, CONTEXT_PATH };
