'use strict';

// /api/v1/consent — the do-not-contact list. Operators (any business) and business admins (their own) can read and change it.
//   GET  /api/v1/consent?businessId=      -> { data: [ {channel, contact, reason, source, created_at} ] }
//   POST /api/v1/consent                  -> { businessId, channel, contact, status: 'opted_out'|'opted_in', reason? }

const store = require('./store');
const activity = require('../activity');

const BASE_PATH = '/api/v1/consent';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function scopeBusiness(actor, requested) {
  if (!actor || !actor.userId) return { error: err(401, 'unauthorized', 'No or invalid session.') };
  if (actor.role === 'operator') return requested ? { businessId: requested } : { error: err(400, 'bad_request', 'Name a businessId.') };
  if (actor.role === 'business_admin') return { businessId: actor.businessId }; // a client-supplied business is never trusted for a scoped role
  return { error: err(403, 'forbidden', 'Only an operator or business admin can manage the do-not-contact list.') };
}

function route(ctx, method, query, body) {
  const s = scopeBusiness(ctx.actor, method === 'GET' ? query.businessId : body.businessId);
  if (s.error) return s.error;
  const exists = ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(s.businessId);
  if (!exists) return err(404, 'not_found', 'No such business.');
  if (method === 'GET') return { status: 200, body: { data: store.list(ctx.db, s.businessId) } };
  if (method === 'POST') {
    try {
      const r = store.set(ctx.db, { businessId: s.businessId, channel: body.channel || 'all', contact: body.contact, status: body.status || 'opted_out', reason: body.reason, source: 'operator', by: ctx.actor.userId });
      activity.record(ctx.db, ctx.actor, { businessId: s.businessId, action: `consent.${r.status}`, summary: `${r.status === 'opted_out' ? 'Added' : 'Removed'} ${activity.mask(r.contact)} ${r.status === 'opted_out' ? 'to' : 'from'} the do-not-contact list (${r.channel})` });
      return { status: 200, body: r };
    } catch (e) {
      return err(422, e.code || 'validation_error', e.message);
    }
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
      send(route({ db, actor: req.auth }, req.method, Object.fromEntries(url.searchParams), body));
    } catch (e) {
      send(err(e.statusCode || 500, 'internal_error', e.message));
    }
    return true;
  };
}

module.exports = { createHandler, route, BASE_PATH, ...store };
