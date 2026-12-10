'use strict';

// Instructions to agents, written on the TARA screen. Any signed-in person of the business can write one (a view-only leader too: it is the
// one thing they can write). An instruction does not change an agent by itself; it waits as 'new' until a business admin or operator
// accepts it (and makes the change), marks it done, or declines it with an answer. The leader sees the status and the answer.
//   GET  /api/v1/instructions?businessId=            -> { data: [...], agents: [...] }
//   POST /api/v1/instructions?businessId=  {agent, text}                   -> write one
//   POST /api/v1/instructions?businessId=  {id, status, answer}           -> answer one (admin / operator only)

const { randomUUID } = require('node:crypto');

const BASE_PATH = '/api/v1/instructions';
const AGENTS = [
  { key: 'rm_planner', name: 'RM planner (daily call list and RM mails)' },
  { key: 'nudger', name: 'Nudger (WhatsApp and email to CSPs)' },
  { key: 'sara', name: 'SARA (weekly focus product message)' },
  { key: 'product_agents', name: 'Product agents (PMJJBY, PMSBY, APY, PMJDY)' },
  { key: 'monthly_plan', name: 'Monthly plan (targets for the month)' },
  { key: 'report', name: 'Daily leadership report' },
  { key: 'other', name: 'Something else' },
];
const MAX_TEXT = 2000;
const MAX_PER_DAY = 30;
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function scope(db, a, query) {
  if (!a || !a.userId) return { e: err(401, 'unauthorized', 'No or invalid session.') };
  const businessId = a.role === 'operator' ? query.businessId : a.businessId;
  if (!businessId) return { e: err(400, 'bad_request', 'Name a businessId.') };
  if (!['operator', 'business_admin', 'standard_user'].includes(a.role)) return { e: err(403, 'forbidden', 'This account cannot use instructions.') };
  if (!db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId)) return { e: err(404, 'not_found', 'No such business.') };
  return { businessId };
}

function list(db, businessId) {
  return db.prepare('SELECT id, author, agent, text, status, answer, answered_by, ai_status, ai_draft, created_at, updated_at FROM agent_instruction WHERE business_id = ? ORDER BY created_at DESC LIMIT 50').all(businessId)
    .map((r) => ({ ...r, agent_name: (AGENTS.find((x) => x.key === r.agent) || { name: r.agent }).name }));
}

function write(db, a, businessId, body, now) {
  const agent = String((body && body.agent) || '');
  const text = String((body && body.text) || '').trim().slice(0, MAX_TEXT);
  if (!AGENTS.some((x) => x.key === agent)) return err(422, 'bad_agent', 'Choose which agent this is for.');
  if (!text) return err(422, 'empty', 'Write the instruction first.');
  const today = db.prepare('SELECT COUNT(*) AS n FROM agent_instruction WHERE user_id = ? AND created_at > ?').get(a.userId, now - 86400e3).n;
  if (today >= MAX_PER_DAY) return err(429, 'too_many', 'Too many instructions today.');
  const u = db.prepare('SELECT email FROM user WHERE id = ?').get(a.userId);
  const id = randomUUID();
  db.prepare('INSERT INTO agent_instruction (id, business_id, user_id, author, agent, text, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, businessId, a.userId, (u && u.email) || a.userId, agent, text, 'new', now, now);
  try { require('../activity').record(db, a, { businessId, action: 'instruction.write', summary: `Instruction to ${agent}: ${text.slice(0, 120)}` }, now); } catch { /* logging never blocks */ }
  return { status: 201, body: { data: { id, status: 'new' } } };
}

function answer(db, a, businessId, body, now) {
  if (a.role !== 'operator' && a.role !== 'business_admin') return err(403, 'forbidden', 'Only an admin can answer an instruction.');
  const status = String((body && body.status) || '');
  if (!['accepted', 'done', 'declined', 'new'].includes(status)) return err(422, 'bad_status', 'Status must be accepted, done or declined.');
  const row = db.prepare('SELECT id FROM agent_instruction WHERE id = ? AND business_id = ?').get(String(body.id || ''), businessId);
  if (!row) return err(404, 'not_found', 'No such instruction.');
  const u = db.prepare('SELECT email FROM user WHERE id = ?').get(a.userId);
  db.prepare('UPDATE agent_instruction SET status = ?, answer = ?, answered_by = ?, updated_at = ? WHERE id = ?')
    .run(status, String((body && body.answer) || '').trim().slice(0, MAX_TEXT) || null, (u && u.email) || a.userId, now, row.id);
  return { status: 200, body: { data: { id: row.id, status } } };
}

function route(ctx, method, query, body) {
  const s = scope(ctx.db, ctx.actor, query);
  if (s.e) return s.e;
  const now = ctx.now || Date.now();
  if (method === 'GET') return { status: 200, body: { data: list(ctx.db, s.businessId), agents: AGENTS } };
  if (method === 'POST') return body && body.id ? answer(ctx.db, ctx.actor, s.businessId, body, now) : write(ctx.db, ctx.actor, s.businessId, body, now);
  return err(405, 'method_not_allowed', 'GET or POST.');
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => { chunks.push(c); if (Buffer.concat(chunks).length > 20000) req.destroy(); });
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

// open instructions for the leadership report's "Needs attention"
function openCount(db, businessId) {
  try { return db.prepare("SELECT COUNT(*) AS n FROM agent_instruction WHERE business_id = ? AND status IN ('new', 'accepted')").get(businessId).n; } catch { return 0; }
}

module.exports = { BASE_PATH, AGENTS, route, list, openCount, createHandler };
