'use strict';

// GET /api/v1/leader-report?businessId=   the daily report to the leadership team, as ready-to-send HTML (operator only; read-only, sends nothing).
// The rack email sender (senders/daily_leader_report.py) fetches this each morning and mails it, unless the Watchdog's check held it (held: true), in which
// case only Sumit gets it, with the reasons. ?check=dry runs the check without recording it (for a preview).

const report = require('./dailyLeaderReport');
const reportCheck = require('./reportCheck');

const BASE_PATH = '/api/v1/leader-report';
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

function route(ctx, query) {
  const a = ctx.actor;
  if (!a || !a.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (a.role !== 'operator') return err(403, 'forbidden', 'Operators only.');
  if (!query.businessId) return err(400, 'bad_request', 'Name a businessId.');
  const r = report.build(ctx.db, query.businessId, ctx.now);
  if (!r) return err(404, 'not_found', 'No such business.');
  // the Watchdog checks the figures before the report can go: a held report is still returned (for Sumit), with held = true and the reasons
  const c = reportCheck.check(ctx.db, query.businessId, r, { nowMs: ctx.now, record: query.check !== 'dry' });
  if (c.ok) r.html = r.html.replace(/<p style="margin-top:18px">Regards,/, `${reportCheck.basisHtml(c)}<p style="margin-top:18px">Regards,`);
  return { status: 200, body: { ...r, held: !c.ok, check: { ok: c.ok, reasons: c.reasons, basis: c.basis, figures: c.figures } } };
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
