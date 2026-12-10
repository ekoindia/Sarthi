'use strict';

// Leader (view only) logins, managed by an operator for a business they pick. The Team page is a business admin's; an operator signs in
// without a business, so it cannot see Team. This is the narrow operator path: it lists and creates ONLY standard_user ("Leader (view only)")
// accounts, never an admin or an operator. The first password is typed by the operator and must be changed by the leader at the first sign-in.
//   GET  /api/v1/leaders?businessId=                       -> { data: [{ id, email, status, created_at }] }
//   POST /api/v1/leaders?businessId=  { email, password }  -> 201 { data: { id, email } }

const crypto = require('node:crypto');
const repository = require('../entities/users/repository');
const password = require('../entities/users/password');
const passwordPolicy = require('../entities/users/passwordPolicy');

const BASE_PATH = '/api/v1/leaders';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function route(ctx, method, query, body) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (a.role !== 'operator') return err(403, 'forbidden', 'Only an operator uses this page; a business admin uses Team.');
  const businessId = String(query.businessId || '');
  if (!businessId) return err(400, 'bad_request', 'Choose the business.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');

  if (method === 'GET') {
    const rows = ctx.db.prepare("SELECT id, email, status, must_change_password, created_at FROM user WHERE business_id = ? AND role = 'standard_user' ORDER BY created_at").all(businessId);
    return { status: 200, body: { data: rows.map((r) => ({ id: r.id, email: r.email, status: r.status, first_sign_in_pending: r.must_change_password === 1, created_at: r.created_at })) } };
  }
  if (method !== 'POST') return err(405, 'method_not_allowed', 'GET or POST.');

  const email = String((body && body.email) || '').trim().toLowerCase();
  const pw = String((body && body.password) || '');
  if (!EMAIL_RE.test(email)) return err(422, 'bad_email', 'Write a proper email address.');
  if (!pw) return err(422, 'bad_password', 'Write a first password for them.');
  const problem = passwordPolicy.check(pw, { email });
  if (problem) return err(422, 'bad_password', `Password not accepted: ${problem}.`);
  if (repository.findByEmail(ctx.db, email)) return err(409, 'email_taken', "That email can't be used.");

  const row = repository.create(ctx.db, {
    id: crypto.randomUUID(), businessId, role: 'standard_user', email,
    passwordHash: password.hash(pw), actorId: a.userId, actorRole: 'operator',
  });
  ctx.db.prepare('UPDATE user SET must_change_password = 1 WHERE id = ?').run(row.id);
  try { require('../activity').record(ctx.db, a, { businessId, action: 'leader.create', summary: `Leader (view only) login made for ${email}` }, Date.now()); } catch { /* logging never blocks */ }
  return { status: 201, body: { data: { id: row.id, email } } };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => { chunks.push(c); if (Buffer.concat(chunks).length > 10000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    const body = req.method === 'POST' ? await readBody(req) : null;
    const r = route({ db, actor: req.auth }, req.method, Object.fromEntries(url.searchParams), body);
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, route, createHandler };
