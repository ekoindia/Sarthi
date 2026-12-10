'use strict';

// /api/v1/business-settings — a business's own settings.
//   GET /api/v1/business-settings?businessId=            -> { settings, fields: [{key,label,default}] }
//   PUT /api/v1/business-settings  { businessId, settings: { monthly_goal_inr: 20000000, partner_label: 'agent' } }
// Operator: any business. Business admin: their own only (a client-supplied business is ignored). Everyone else: refused.

const store = require('./store');
const activity = require('../activity');

const BASE_PATH = '/api/v1/business-settings';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function route(ctx, method, query, body) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  const requested = method === 'GET' ? query.businessId : body.businessId;
  if (a.role === 'operator') businessId = requested;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'Business settings are for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');

  if (method === 'GET') return { status: 200, body: { settings: store.get(ctx.db, businessId), fields: store.describe() } };
  if (method === 'PUT') {
    const before = store.get(ctx.db, businessId);
    try {
      const r = store.set(ctx.db, businessId, body.settings, a.userId);
      const changed = r.changed.filter((k) => before[k] !== r.settings[k]);
      if (changed.length) activity.record(ctx.db, a, { businessId, action: 'settings.change', summary: `Changed settings: ${changed.map((k) => `${store.SPEC[k].label} → ${r.settings[k]}`).join('; ')}` });
      return { status: 200, body: { settings: r.settings, fields: store.describe() } };
    } catch (e) {
      return err(422, e.code || 'validation_error', e.message);
    }
  }
  return err(405, 'method_not_allowed', 'GET or PUT only.');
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
      const body = req.method === 'PUT' ? await readJson(req) : {};
      send(route({ db, actor: req.auth }, req.method, Object.fromEntries(url.searchParams), body));
    } catch (e) {
      send(err(e.statusCode || 500, 'internal_error', e.message));
    }
    return true;
  };
}

module.exports = { BASE_PATH, route, createHandler, ...store };
