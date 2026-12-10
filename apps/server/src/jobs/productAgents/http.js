'use strict';

// GET  /api/v1/agent-decisions?businessId=&day=   what the product agents decided (operator: any business; business admin: their own)
// POST /api/v1/agent-decisions  { id, action: 'approve' | 'reject' }
// Approving records the owner's yes; it does not send a message or place a call.

const runner = require('./runner');
const activity = require('../../activity');

const BASE_PATH = '/api/v1/agent-decisions';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function route(ctx, method, query, body) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId || body.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'This screen is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (method === 'GET') return { status: 200, body: runner.listDecisions(ctx.db, businessId, query.day) };
  if (method === 'POST') {
    const r = runner.decide(ctx.db, { businessId, id: body.id, action: body.action, nowMs: ctx.now });
    if (r.status === 200) activity.record(ctx.db, a, { businessId, action: `agent_decision.${r.body.status}`, summary: `Owner ${r.body.status} an agent decision`, detail: { id: body.id } }, ctx.now);
    return r;
  }
  return err(405, 'method_not_allowed', 'GET or POST only.');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    const send = (r) => { res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(r.body)); };
    try {
      const body = req.method === 'POST' ? await readJson(req) : {};
      send(route({ db, actor: req.auth, now: Date.now() }, req.method, Object.fromEntries(url.searchParams), body));
    } catch (e) {
      send(err(e.statusCode || 500, 'internal_error', e.message));
    }
    return true;
  };
}

module.exports = { createHandler, route, BASE_PATH };
