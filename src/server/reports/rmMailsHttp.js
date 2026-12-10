'use strict';

// GET /api/v1/rm-mails?businessId=&kind=morning|noon   the day's mails to the RMs, ready to send (operator only; read-only, sends nothing).
// The rack email sender (senders/daily_rm_mails.py) fetches this and mails each RM.

const rmMails = require('./rmMails');

const BASE_PATH = '/api/v1/rm-mails';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

// owners=email|Name;email|Name : people who get the passbook printer and MATM mail (kept in the sender's own file and passed in by it)
function parseOwners(v) {
  return String(v || '').split(';').map((x) => x.split('|')).filter((x) => /^[^@\s]+@[^@\s]+$/.test((x[0] || '').trim())).map((x) => ({ email: x[0].trim(), name: (x[1] || x[0].split('@')[0]).trim() })).slice(0, 5);
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (a.role !== 'operator') return err(403, 'forbidden', 'Operators only.');
  if (!query.businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (!['morning', 'noon'].includes(query.kind)) return err(400, 'bad_request', "kind must be 'morning' or 'noon'.");
  const exists = ctx.db.prepare('SELECT 1 FROM business WHERE id = ?').get(query.businessId);
  if (!exists) return err(404, 'not_found', 'No such business.');
  return { status: 200, body: rmMails.build(ctx.db, query.businessId, ctx.now, { kind: query.kind, baseUrl: process.env.REPLY_BASE_URL || 'https://indev.eko.in/orchestrator', owners: parseOwners(query.owners) }) };
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth, now: Date.now() }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { createHandler, route, BASE_PATH };
