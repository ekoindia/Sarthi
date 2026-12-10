'use strict';

// POST /api/v1/demo/seed — creates or refreshes the sample business ("Demo Network"). Operator only. See seed.js for why it is safe.

const { seedDemo, BUSINESS_ID } = require('./seed');

const BASE_PATH = '/api/v1/demo/seed';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function route(ctx) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (a.role !== 'operator') return err(403, 'forbidden', 'Only an operator can create the sample business.');
  try {
    return { status: 200, body: seedDemo(ctx.db, { now: ctx.now, actor: a }) };
  } catch (e) {
    return err(500, 'internal_error', `The sample business could not be created: ${e.message}`);
  }
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'POST') return res.writeHead(405).end(), true;
    req.resume(); // nothing is read from the body
    const r = route({ db, actor: req.auth, now: Date.now() });
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, BUSINESS_ID, route, createHandler };
