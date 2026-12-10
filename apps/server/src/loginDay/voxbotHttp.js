'use strict';

// The one PUBLIC door of the Login Day feature: GET/POST /api/v1/voxbot/lookup?token=…&question=… — the voice platform asks TARA a question
// about the CSP it is phoning. No login: the per-call token is the credential (see lookup.js / migration 0070). It resolves to ONE CSP,
// expires in 12 hours, and nothing else is reachable through it.

const lookup = require('./lookup');

const PATH = '/api/v1/voxbot/lookup';

function createHandler(db, { openSource } = {}) {
  const open = openSource || ((d, businessId) => require('../sourceSync/mapped').mappedSource(d, businessId));
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== PATH) return false;
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET' && req.method !== 'POST') return send(405, { error: { code: 'method_not_allowed', message: 'Use GET or POST.' } }), true;
    try {
      let token = url.searchParams.get('token');
      let question = url.searchParams.get('question') || url.searchParams.get('q');
      if (req.method === 'POST') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = {};
        if (raw.trim()) {
          try { body = JSON.parse(raw); } catch { return send(400, { error: { code: 'bad_request', message: 'Malformed JSON body' } }), true; }
        }
        token = token || body.token;
        question = question || body.question || body.q;
      }
      const r = lookup.answer(db, { token, question, openSource: open });
      send(r.status, r.body);
    } catch (e) {
      send(500, { error: { code: 'internal_error', message: 'Could not answer that right now.' } });
    }
    return true;
  };
}

module.exports = { createHandler, PATH };
