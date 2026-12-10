'use strict';

// "Reply to TARA": the way an answer to a TARA mail gets back into TARA. The mail platform can only send, so each mail carries a signed link to
// GET /api/v1/mail-reply?t=<token>  (a small page) and the page posts to POST /api/v1/mail-reply  { t, text, items }.
//
// The token is the only credential: it names ONE person, one kind of mail and one day, is signed with the server's secret so it cannot be forged
// or changed, expires after 3 days, and opens nothing except this page. A reply is stored in mail_reply (see migration 0110).

const crypto = require('node:crypto');
const { config } = require('../config');

const BASE_PATH = '/api/v1/mail-reply';
const TTL_MS = 3 * 86400e3;
const MAX_TEXT = 2000;
const MAX_ITEMS = 25;
const MAX_CALLS = 200;
const MAX_REPLIES_PER_TOKEN = 20;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const mac = (body) => crypto.createHmac('sha256', config.sessionSecret).update(`mail-reply.${body}`).digest('base64url').slice(0, 32);

// payload: { b: businessId, a: 'rm'|'leader', w: who, k: kind, d: day (IST), exp: ms }
function sign(payload, nowMs = Date.now()) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: nowMs + TTL_MS })).toString('base64url');
  return `${body}.${mac(body)}`;
}

function verify(token, nowMs = Date.now()) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const want = mac(body);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p && p.exp > nowMs && p.b && p.a && p.w && p.k && p.d ? p : null;
  } catch {
    return null;
  }
}

// What the page asks about: the things the mail asked the person to explain. Read from TARA's own data for that person and day.
// The RM's calls for the plan day this mail is about (all of them, in call order, with what is already recorded). Empty for anyone who is not an RM.
function callsFor(db, p) {
  if (p.a !== 'rm' || (p.k !== 'rm_noon' && p.k !== 'rm_morning')) return [];
  return db.prepare("SELECT id, csp_name, priority, status, note FROM rm_daily_plan WHERE business_id = ? AND plan_date = ? AND rm_name = ? ORDER BY rank LIMIT ?").all(p.b, p.d, p.w, MAX_CALLS);
}

function page(db, p, token, done = false) {
  const calls = callsFor(db, p);
  const title = p.k === 'rm_noon' ? `Yesterday's plan: ${esc(p.d)}` : p.k === 'rm_morning' ? `Today's plan: ${esc(p.d)}` : `Daily report: ${esc(p.d)}`;
  const ask = calls.length
    ? 'For each call, choose what happened and write a short remark. Only the calls you fill in are saved; you can come back to this page and add more.'
    : 'Write your reply. TARA records it and shows it to the leadership team.';
  const opt = (v, l, cur) => `<option value="${v}"${cur === v ? ' selected' : ''}>${l}</option>`;
  const rows = calls.map((c, i) => `<tr><td style="padding:4px 6px;border-bottom:1px solid #e5ebf2;font-size:13px">${i + 1}. <b>${esc(c.csp_name)}</b><br><span style="color:#6b7f93;font-size:11px">${esc(c.priority)}</span></td>
<td style="padding:4px 6px;border-bottom:1px solid #e5ebf2"><select data-id="${esc(c.id)}" data-f="s" style="padding:5px;border:1px solid #c4d0dc;border-radius:6px">${opt('open', '-', c.status)}${opt('done', 'Called, done', c.status)}${opt('promised', 'Promised', c.status)}${opt('unreachable', 'Not reachable', c.status)}</select></td>
<td style="padding:4px 6px;border-bottom:1px solid #e5ebf2"><input data-id="${esc(c.id)}" data-f="n" maxlength="300" value="${esc(c.note || '')}" placeholder="Remarks" style="width:100%;box-sizing:border-box;padding:6px;border:1px solid #c4d0dc;border-radius:6px"></td></tr>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reply to TARA</title>
<body style="font-family:Arial,sans-serif;background:#eef3f9;margin:0;padding:16px">
<div style="max-width:${calls.length ? 820 : 560}px;margin:0 auto;background:#fff;border-radius:14px;padding:22px;border:1px solid #dce5ee">
<div style="font:900 20px Arial;letter-spacing:.2em;color:#0a84c6">TARA</div>
<h3 style="margin:12px 0 4px">${title}</h3><p style="margin:0 0 12px;color:#3e5064;font-size:14px">Hello ${esc(p.w)}. ${ask}</p>
${done ? '<p style="color:#15803d;font-weight:bold">Thank you. It has reached TARA.</p>' : ''}
<form id="f">
${calls.length ? `<table style="width:100%;border-collapse:collapse"><tr><th style="text-align:left;font-size:12px;padding:4px 6px">Call</th><th style="text-align:left;font-size:12px;padding:4px 6px">What happened</th><th style="text-align:left;font-size:12px;padding:4px 6px">Remarks</th></tr>${rows}</table>` : ''}
<label style="display:block;font-size:13px;margin-top:14px"><b>${calls.length ? 'Anything else' : 'Your reply'}</b><textarea name="text" rows="${calls.length ? 3 : 5}" maxlength="${MAX_TEXT}" style="width:100%;box-sizing:border-box;padding:8px;margin-top:3px;border:1px solid #c4d0dc;border-radius:8px"></textarea></label>
<button type="submit" style="margin-top:14px;background:#0a84c6;color:#fff;border:0;border-radius:8px;padding:10px 20px;font-size:15px">Send to TARA</button><p id="m" style="font-size:13px"></p></form>
<script>document.getElementById('f').onsubmit=async function(e){e.preventDefault();var f=e.target,by={};
f.querySelectorAll('[data-id]').forEach(function(el){var id=el.dataset.id;by[id]=by[id]||{id:id};if(el.dataset.f==='s')by[id].status=el.value;else by[id].note=el.value.trim()});
var calls=Object.keys(by).map(function(k){return by[k]}).filter(function(c){return (c.status&&c.status!=='open')||c.note});
var r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({t:${JSON.stringify(token)},text:f.text.value,calls:calls})});
if(r.ok){location.href=location.pathname+'?t='+encodeURIComponent(${JSON.stringify(token)})+'&done=1'}else{var j=await r.json().catch(function(){return{}});document.getElementById('m').textContent=(j.error&&j.error.message)||'Could not send. Please try again.'}}</script>
</div></body>`;
}

function store(db, token, body, nowMs = Date.now()) {
  const p = verify(token, nowMs);
  if (!p) return { status: 403, body: { error: { code: 'bad_link', message: 'This link is not valid or has expired.' } } };
  const text = String((body && body.text) || '').trim().slice(0, MAX_TEXT);
  const items = (Array.isArray(body && body.items) ? body.items : []).slice(0, MAX_ITEMS).map((i) => ({ q: String(i.q || '').slice(0, 200), a: String(i.a || '').trim().slice(0, 300) })).filter((i) => i.a);
  const callUpdates = p.a === 'rm' && (p.k === 'rm_noon' || p.k === 'rm_morning') ? (Array.isArray(body && body.calls) ? body.calls : []).slice(0, MAX_CALLS) : [];
  if (!text && !items.length && !callUpdates.length) return { status: 422, body: { error: { code: 'empty', message: 'Please write something first.' } } };
  const mine = db.prepare('SELECT COUNT(*) AS n FROM mail_reply WHERE business_id = ? AND who = ? AND kind = ? AND day = ?').get(p.b, p.w, p.k, p.d).n;
  if (mine >= MAX_REPLIES_PER_TOKEN + MAX_CALLS) return { status: 429, body: { error: { code: 'too_many', message: 'Too many replies for this mail.' } } };
  const ins = db.prepare('INSERT INTO mail_reply (id, business_id, audience, who, kind, day, topic, text, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const rmPlan = callUpdates.length ? require('../jobs/rmPlan/runner') : null;
  let marked = 0;
  db.exec('BEGIN');
  try {
    for (const i of items) ins.run(crypto.randomUUID(), p.b, p.a, p.w, p.k, p.d, i.q, i.a, 'web', nowMs);
    for (const c of callUpdates) {
      const note = String((c && c.note) || '').trim().slice(0, 300);
      const status = ['done', 'promised', 'unreachable', 'open'].includes(c && c.status) ? c.status : 'open';
      if (status === 'open' && !note) continue;
      // recorded on the call itself (scoped to this RM's own plan day), so TARA learns from it; a call only the remark was written on stays open
      const r = rmPlan.recordOutcome(db, { businessId: p.b, rmName: p.w, id: String((c && c.id) || ''), status, note, nowMs });
      if (r.ok) {
        marked += 1;
        const row = db.prepare('SELECT csp_name FROM rm_daily_plan WHERE id = ?').get(c.id);
        if (note && row) ins.run(crypto.randomUUID(), p.b, p.a, p.w, p.k, p.d, row.csp_name, note, 'web', nowMs);
      }
    }
    if (text) ins.run(crypto.randomUUID(), p.b, p.a, p.w, p.k, p.d, null, text, 'web', nowMs);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { status: 200, body: { ok: true, saved: items.length + marked + (text ? 1 : 0), calls_recorded: marked } };
}

function recent(db, businessId, sinceMs) {
  return db.prepare('SELECT audience, who, kind, day, topic, text, created_at FROM mail_reply WHERE business_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 60').all(businessId, sinceMs);
}

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (url.pathname !== BASE_PATH) return false;
    const html = (status, s) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(s); };
    const json = (r) => { res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(r.body)); };
    try {
      if (req.method === 'GET') {
        const t = url.searchParams.get('t');
        const p = verify(t);
        if (!p) return html(403, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:Arial,sans-serif;padding:24px"><h3>TARA</h3><p>This link is not valid or has expired. Please use the link in the latest mail.</p></body>'), true;
        return html(200, page(db, p, t, url.searchParams.get('done') === '1')), true;
      }
      if (req.method === 'POST') {
        const chunks = [];
        for await (const c of req) { chunks.push(c); if (Buffer.concat(chunks).length > 120000) return json({ status: 413, body: { error: { code: 'too_large', message: 'Too long.' } } }), true; }
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return json({ status: 400, body: { error: { code: 'bad_request', message: 'Malformed JSON.' } } }), true; }
        return json(store(db, body.t, body)), true;
      }
      res.writeHead(405).end();
    } catch (e) {
      json({ status: 500, body: { error: { code: 'internal_error', message: 'Could not save that right now.' } } });
    }
    return true;
  };
}

module.exports = { createHandler, sign, verify, store, recent, BASE_PATH };
