'use strict';

// Login Day HTTP surface (/api/v1/login-day/...). Operator only: the operator tells TARA "circle X has its login day on D"; the rack
// sender (voxbot_login_day_send.py, signed in as the operator like the WhatsApp/email senders) picks the planned calls up and reports back.

const store = require('./store');
const activity = require('../activity');
const lookup = require('./lookup');
const { mappedSource } = require('../sourceSync/mapped');
const defaultOpenSource = (db, businessId) => mappedSource(db, businessId); // TARA's own copy of the daily database

const BASE_PATH = '/api/v1/login-day';
const DEFAULT_SCHEMES = 'PMJJBY aur PMSBY';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const ok = (body, status = 200) => ({ status, body });

const validDate = (s) => DATE_RE.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

function gate(actor) {
  if (!actor || !actor.userId) return err(401, 'unauthorized', 'No or invalid session.');
  if (actor.role !== 'operator') return err(403, 'forbidden', 'Login Day calls are managed by an operator.');
  return null;
}

function businessOf(db, id) {
  return id ? db.prepare("SELECT id, name FROM business WHERE id = ? AND deleted_at IS NULL AND status <> 'archived'").get(id) : null;
}

function circles(ctx, query) {
  const b = businessOf(ctx.db, query.businessId);
  if (!b) return err(400, 'bad_request', 'Name a businessId.');
  return ok({ data: store.listCircles(ctx.db, b.id), default_schemes: DEFAULT_SCHEMES });
}

function preview(ctx, body) {
  const b = businessOf(ctx.db, body.businessId);
  if (!b) return err(400, 'bad_request', 'Name a businessId.');
  const circle = String(body.circle || '').trim();
  if (!circle) return err(422, 'validation_error', 'Choose a circle.');
  const { contacts, skipped, total } = store.contactsFor(ctx.db, b.id, circle);
  return ok({ circle, total, callable: contacts.length, skipped: skipped.length, sample: contacts.slice(0, 5).map(({ name, mobile, csp_code, branch_name }) => ({ name, mobile: `${mobile.slice(0, 2)}xxxxxx${mobile.slice(-2)}`, csp_code, branch_name })), skipped_list: skipped.slice(0, 20) });
}

// When do the calls actually go out? The rack sender looks every 5 minutes, but only places calls between 9 am and 7 pm IST.
const CALL_HOURS = { start: '09:00', end: '19:00' };
function startNote(ms = Date.now()) {
  const hhmm = new Date(ms + 5.5 * 3600e3).toISOString().slice(11, 16);
  if (hhmm >= CALL_HOURS.start && hhmm < CALL_HOURS.end) return 'Calls start within about 5 minutes.';
  if (hhmm < CALL_HOURS.start) return 'It is before 9 am, so calls start at 9:00 this morning.';
  return 'It is after 7 pm, so calls start at 9:00 tomorrow morning.';
}

// Checks a login-day request. -> { error: {status, code, message} } or { value }.
function validateCreate(db, body) {
  const b = businessOf(db, body.businessId);
  if (!b) return { error: { status: 400, code: 'bad_request', message: 'Name a businessId.' } };
  const circle = String(body.circle || '').trim();
  const loginDate = String(body.loginDate || '');
  const callDate = String(body.callDate || loginDate);
  const schemeText = String(body.schemeText || '').trim().slice(0, 120) || DEFAULT_SCHEMES;
  const bad = (message, status = 422, code = 'validation_error') => ({ error: { status, code, message } });
  if (!circle) return bad('Choose a circle.');
  if (!validDate(loginDate) || !validDate(callDate)) return bad('Give the login day and the call day as dates.');
  if (callDate > loginDate) return bad('The calls must be placed on or before the login day.');
  if (callDate < store.istToday()) return bad('The call day cannot be in the past.');
  const known = store.listCircles(db, b.id).find((c) => c.circle === circle);
  if (!known) return bad(`There is no circle called “${circle}”.`);
  if (known.callable === 0) return bad(`No CSP in ${circle} has a usable phone number.`);
  const dup = db.prepare("SELECT 1 FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE cp.business_id = ? AND cp.circle = ? AND d.date = ? AND d.call_status IN ('scheduled','calling')").get(b.id, circle, callDate);
  if (dup) return bad(`${circle} already has calls planned for ${callDate}.`, 409, 'conflict');
  return { value: { businessId: b.id, circle, loginDate, callDate, schemeText, callable: known.callable } };
}

function create(ctx, body) {
  const v = validateCreate(ctx.db, body);
  if (v.error) return err(v.error.status, v.error.code, v.error.message);
  const ld = store.createLoginDay(ctx.db, { ...v.value, userId: ctx.actor.userId });
  activity.record(ctx.db, ctx.actor, { businessId: v.value.businessId, action: 'login_day.start', summary: `Started Login Day calls for ${v.value.circle} (${v.value.callable} CSPs, call day ${v.value.callDate})` });
  // a login day whose call day is today starts right away (the sender picks it up within minutes)
  return ok({ ...ld, callable: v.value.callable, starts: v.value.callDate <= store.istToday() ? startNote() : null }, 201);
}

function list(ctx, query) {
  const b = businessOf(ctx.db, query.businessId);
  if (!b) return err(400, 'bad_request', 'Name a businessId.');
  return ok({ data: store.listLoginDays(ctx.db, b.id) });
}

function calls(ctx, id) {
  const ld = store.getLoginDay(ctx.db, id);
  if (!ld) return err(404, 'not_found', 'No such login day.');
  return ok({ login_day: ld, calls: store.listCalls(ctx.db, id) });
}

function cancel(ctx, id) {
  const ld = store.getLoginDay(ctx.db, id);
  if (!ld) return err(404, 'not_found', 'No such login day.');
  if (!store.cancelLoginDay(ctx.db, id)) return err(409, 'conflict', `This login day is already ${ld.status}.`);
  activity.record(ctx.db, ctx.actor, { businessId: ld.business_id, action: 'login_day.cancel', summary: `Cancelled the Login Day list for ${ld.circle}` });
  return ok({ status: 'cancelled', note: 'Calls already handed to the voice platform cannot be recalled.' });
}

// "Place the calls again": whatever never reached the voice platform is queued for the sender's next run (within 5 minutes).
function retry(ctx, id) {
  const ld = store.getLoginDay(ctx.db, id);
  if (!ld) return err(404, 'not_found', 'No such login day.');
  if (ld.status === 'cancelled' || ld.status === 'scheduled') return err(409, 'conflict', `This login day is ${ld.status}.`);
  const n = store.retryUnplaced(ctx.db, id);
  activity.record(ctx.db, ctx.actor, { businessId: ld.business_id, action: 'login_day.retry', summary: `Queued ${n} unplaced call${n === 1 ? '' : 's'} again for ${ld.circle}` });
  return ok({ requeued: n, note: n ? 'They will be placed within 5 minutes (calling hours only).' : 'Every call has already reached the voice platform.' });
}

// The rack sender's two calls.
function pending(ctx, query) {
  const date = DATE_RE.test(String(query.date || '')) ? query.date : store.istToday();
  const peek = query.peek === '1' || query.peek === 'true';
  const open = ctx.openSource || defaultOpenSource;
  const rows = store.claimPending(ctx.db, { date, peek });
  if (!peek && rows.length) {
    const dayIds = store.dueDays(ctx.db, date).map((d) => d.id);
    // what the AI works from is prepared in the background, a few CSPs at a time (it is also built on demand if asked first)
    setImmediate(() => { lookup.warmBriefings(ctx.db, dayIds, { openSource: open }).catch(() => {}); });
    // the sender may ask for the briefing text itself (only when Voxbot is set up to receive it): built now for exactly these calls
    if (query.briefing === '1') {
      // Building a briefing takes time; the request must come back well inside the sender's 20-second wait (found 22 Oct: 511 briefings
      // built inline timed the sender out after everything was claimed). Build for as long as the budget allows; the rest are built in
      // the background above, and the voice AI can still ask TARA about any partner through its lookup link.
      const deadline = Date.now() + 8000;
      for (const r of rows) {
        const row = ctx.db.prepare('SELECT * FROM campaign_call WHERE id = ?').get(r.id);
        r.briefing = row.briefing || (Date.now() < deadline ? lookup.ensureBriefing(ctx.db, row, { openSource: open }) : null);
      }
    }
  }
  return ok({ data: rows });
}

// One call in full for an operator: the briefing the AI works from, and every question it asked with the answer given.
function callDetail(ctx, rowId) {
  const row = ctx.db.prepare('SELECT * FROM campaign_call WHERE id = ?').get(rowId);
  if (!row) return err(404, 'not_found', 'No such call.');
  const briefing = lookup.ensureBriefing(ctx.db, row, { openSource: ctx.openSource || defaultOpenSource });
  return ok({
    call: { id: row.id, name: row.name, csp_code: row.csp_code, branch_name: row.branch_name, status: row.status, detail: row.detail, call_id: row.call_id, batch_id: row.batch_id },
    briefing,
    questions: lookup.questionsFor(ctx.db, row.id).map((q) => ({ ...q, understood: Boolean(q.understood) })),
  });
}

function reportBack(ctx, body) {
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  if (!ids.length || !['queued', 'failed', 'planned'].includes(body.status)) return err(422, 'validation_error', 'ids and a status (queued / failed / planned) are required.');
  return ok({ updated: store.report(ctx.db, { ids, status: body.status, batchId: body.batch_id || null, detail: body.detail || null }) });
}

function route(ctx, method, rest, query, body) {
  const seg = rest.split('/').filter(Boolean);
  if (seg.length === 1 && seg[0] === 'circles' && method === 'GET') return circles(ctx, query);
  if (seg.length === 1 && seg[0] === 'preview' && method === 'POST') return preview(ctx, body);
  if (seg.length === 1 && seg[0] === 'pending' && method === 'GET') return pending(ctx, query);
  if (seg.length === 1 && seg[0] === 'report' && method === 'POST') return reportBack(ctx, body);
  if (seg.length === 0 && method === 'GET') return list(ctx, query);
  if (seg.length === 0 && method === 'POST') return create(ctx, body);
  if (seg.length === 2 && seg[0] === 'call' && method === 'GET') return callDetail(ctx, seg[1]);
  if (seg.length === 2 && seg[1] === 'calls' && method === 'GET') return calls(ctx, seg[0]);
  if (seg.length === 2 && seg[1] === 'cancel' && method === 'POST') return cancel(ctx, seg[0]);
  if (seg.length === 2 && seg[1] === 'retry' && method === 'POST') return retry(ctx, seg[0]);
  return err(404, 'not_found', 'No such Login Day route.');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function createHandler(db, { openSource } = {}) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH && !url.pathname.startsWith(`${BASE_PATH}/`)) return false;
    const send = (r) => {
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(r.body));
    };
    const denied = gate(req.auth);
    if (denied) return send(denied), true;
    try {
      const body = req.method === 'POST' ? await readJson(req) : {};
      send(route({ db, actor: req.auth, openSource }, req.method, url.pathname.slice(BASE_PATH.length), Object.fromEntries(url.searchParams), body));
    } catch (e) {
      send(err(e.statusCode || 500, 'internal_error', e.message));
    }
    return true;
  };
}

module.exports = { createHandler, route, gate, create, validateCreate, startNote, CALL_HOURS, BASE_PATH, DEFAULT_SCHEMES };
