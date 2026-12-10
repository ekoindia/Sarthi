'use strict';

// Activity log: a plain, append-only record of who did what. `record` never throws — a logging problem must not undo or block the
// action being logged — but it does report to the server log so a gap is noticed.
//   GET /api/v1/activity?businessId=&limit=&before=   (operator: any business; business admin: their own)

const { randomUUID } = require('node:crypto');

const BASE_PATH = '/api/v1/activity';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function record(db, actor, { businessId = null, action, summary, detail = null }, now = Date.now()) {
  try {
    db.prepare('INSERT INTO activity_log (id, business_id, actor_user_id, actor_role, action, summary, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      randomUUID(), businessId, String((actor && actor.userId) || 'system'), String((actor && actor.role) || 'system'), action, String(summary).slice(0, 300), detail === null ? null : JSON.stringify(detail), now,
    );
  } catch (e) {
    console.error('[activity] could not record', action, e.message); // eslint-disable-line no-console
  }
}

// a phone number or email in a log line is shown partly hidden: who it was is clear to the owner, but the log is not a contact list
function mask(contact) {
  const s = String(contact || '');
  if (s.includes('@')) { const [u, d] = s.split('@'); return `${u.slice(0, 2)}***@${d}`; }
  const digits = s.replace(/\D/g, '');
  return digits.length >= 10 ? `${digits.slice(-10, -8)}xxxxxx${digits.slice(-2)}` : '***';
}

function list(db, businessId, { limit = 50, before } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = before
    ? db.prepare('SELECT id, actor_user_id, actor_role, action, summary, created_at FROM activity_log WHERE business_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?').all(businessId, Number(before), lim)
    : db.prepare('SELECT id, actor_user_id, actor_role, action, summary, created_at FROM activity_log WHERE business_id = ? ORDER BY created_at DESC LIMIT ?').all(businessId, lim);
  return rows.map((r) => {
    const u = db.prepare('SELECT email FROM user WHERE id = ?').get(r.actor_user_id);
    return { id: r.id, who: (u && u.email) || r.actor_user_id, role: r.actor_role, action: r.action, summary: r.summary, at: r.created_at };
  });
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'The activity log is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  if (!ctx.db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return err(404, 'not_found', 'No such business.');
  return { status: 200, body: { data: list(ctx.db, businessId, query) } };
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    if (req.method !== 'GET') return res.writeHead(405).end(), true;
    const r = route({ db, actor: req.auth }, Object.fromEntries(url.searchParams));
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { BASE_PATH, record, list, route, mask, createHandler };
