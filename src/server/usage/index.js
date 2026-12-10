'use strict';

// Usage: what a business actually sent each month — WhatsApp messages, emails, phone calls — and, if the business has entered what each
// costs, the cost. The same message sources as the Messages log, counted instead of listed.   GET /api/v1/usage?businessId=&months=6
// Operator: any business. Business admin: their own. Everyone else: refused.

const settings = require('../businessSettings/store');
const sends = require('../sends');

const BASE_PATH = '/api/v1/usage';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const IST = 5.5 * 3600e3;
const MONTH_SQL = (col) => `strftime('%Y-%m', ${col} / 1000, 'unixepoch', '+5 hours', '+30 minutes')`;

const monthKeys = (nowMs, n) => {
  const d = new Date(nowMs + IST);
  const out = [];
  for (let i = n - 1; i >= 0; i -= 1) out.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
};

function build(db, businessId, nowMs = Date.now(), n = 6) {
  const business = db.prepare("SELECT id, name FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(businessId);
  if (!business) return null;
  const keys = monthKeys(nowMs, Math.min(12, Math.max(1, n)));
  const from = Date.parse(`${keys[0]}-01T00:00:00Z`) - IST;
  const rows = Object.fromEntries(keys.map((k) => [k, { month: k, whatsapp: 0, email: 0, call: 0 }]));
  const add = (sql, channelOf, ...params) => {
    for (const r of db.prepare(sql).all(...params)) if (rows[r.m]) rows[r.m][channelOf(r)] += r.n;
  };
  // messages sent: the senders' own reports plus the other agents' logs (see ../sends)
  const lastDay = new Date(Date.UTC(Number(keys[keys.length - 1].slice(0, 4)), Number(keys[keys.length - 1].slice(5, 7)), 0)).toISOString().slice(0, 10);
  for (const [date, v] of Object.entries(sends.sentByDay(db, businessId, `${keys[0]}-01`, lastDay))) {
    if (rows[date.slice(0, 7)]) { rows[date.slice(0, 7)].whatsapp += v.whatsapp; rows[date.slice(0, 7)].email += v.email; }
  }
  // invitation emails and phone calls
  add(`SELECT ${MONTH_SQL('COALESCE(m.finished_at, m.created_at)')} AS m, COUNT(*) AS n FROM workspace_invite_email m JOIN workspace_session s ON s.id = m.session_id WHERE s.business_id = ? AND m.status = 'sent' AND COALESCE(m.finished_at, m.created_at) >= ? GROUP BY m`, () => 'email', businessId, from);
  add(`SELECT ${MONTH_SQL('handed_at')} AS m, COUNT(*) AS n FROM campaign_call WHERE business_id = ? AND status = 'queued' AND handed_at >= ? GROUP BY m`, () => 'call', businessId, from);

  const cfg = settings.get(db, businessId);
  const priced = cfg.cost_whatsapp_inr > 0 || cfg.cost_email_inr > 0 || cfg.cost_call_inr > 0;
  const months = keys.map((k) => {
    const r = rows[k];
    const cost = priced ? Math.round((r.whatsapp * cfg.cost_whatsapp_inr + r.email * cfg.cost_email_inr + r.call * cfg.cost_call_inr) * 100) / 100 : null;
    return { ...r, total: r.whatsapp + r.email + r.call, cost_inr: cost };
  });
  const sum = (f) => months.reduce((s, m) => s + f(m), 0);
  const current = months[months.length - 1];
  const limit = cfg.monthly_message_limit;
  return {
    limit: { monthly: limit, used_this_month: current.total, pct: limit > 0 ? Math.round((current.total / limit) * 100) : null, state: limit > 0 ? (current.total >= limit ? 'over' : current.total >= limit * 0.8 ? 'near' : 'ok') : 'none' },
    business: { id: business.id, name: business.name },
    rates: { whatsapp: cfg.cost_whatsapp_inr, email: cfg.cost_email_inr, call: cfg.cost_call_inr, set: priced },
    months,
    totals: { whatsapp: sum((m) => m.whatsapp), email: sum((m) => m.email), call: sum((m) => m.call), total: sum((m) => m.total), cost_inr: priced ? Math.round(sum((m) => m.cost_inr || 0) * 100) / 100 : null },
  };
}

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  let businessId;
  if (a.role === 'operator') businessId = query.businessId;
  else if (a.role === 'business_admin') businessId = a.businessId;
  else return err(403, 'forbidden', 'Usage is for operators and business admins.');
  if (!businessId) return err(400, 'bad_request', 'Name a businessId.');
  const data = build(ctx.db, businessId, ctx.now, Number(query.months) || 6);
  return data ? { status: 200, body: data } : err(404, 'not_found', 'No such business.');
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

module.exports = { BASE_PATH, build, route, createHandler };
