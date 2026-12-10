'use strict';

// TARA's own inbox (tara@eko.co.in). The rack's inbox watcher (senders/inbox_watch.py) reads it every two hours through the mail server and hands the
// mails here; this module keeps them (inbox_mail), decides what to answer, and is told what was sent.
//
//   POST /api/v1/inbox/ingest?businessId=  { mails: [{ id, thread_id, from, to, cc, subject, date, body }] }  (operator)
//        -> { stored, todo: [{ id, action: 'ack' | 'answer', to_sender_only, reply, flagged, from, subject }] }
//   POST /api/v1/inbox/result?businessId=  { id, status: 'acknowledged' | 'answered' | 'failed', reply, detail }  (operator)
//   GET  /api/v1/inbox?businessId=                                                                             (operator, business admin)
//
// Who is answered: only a leader (LEADERS below, a leader login in TARA, or someone at Eko writing through kiosk@). Anyone else's mail is kept
// and shown to Sumit, never answered by itself. Delivery failures, alerts and no-reply senders are kept as 'system' and never answered.
// While TARA's AI writer is off, a leader's mail gets a reply to everyone on it with TARA's latest figures, each first checked by the Watchdog's
// recount (reports/reportCheck); if the check fails, no figure is sent. Once the AI writer is on, TARA writes the full answer from checked
// figures only (the Calling Sheet and the dashboard database, as TARA holds them) and it goes to everyone on the mail. A mail acknowledged while
// the AI was off is answered fully once it is on, if it is under three days old.

const BASE = '/api/v1/inbox';
const SELF = 'tara@eko.co.in';
// Only the leaders get an answer from TARA (the user, 7 Dec 2026): Ganesh, Abhishek, Vimal Khabya, Biswajit, Abhinav, Kavya, anyone with a leader
// (view-only) login in TARA, and the kiosk team: a mail from someone at Eko that comes through kiosk@eko.co.in (the team list that holds them all).
// Everyone else's mail is kept and shown to Sumit in his digest, never answered by itself.
const LEADERS = ['ganesh.kumar@eko.co.in', 'abhishek@eko.co.in', 'abhinav@eko.co.in', 'vimal.khabya@eko.co.in', 'kavya.shukla@eko.co.in', 'biswajit@eko.co.in', 'kiosk@eko.co.in'];
const TEAM_LIST = 'kiosk@eko.co.in';
function leaderSet(db, businessId) {
  const set = new Set(LEADERS);
  for (const r of safe(() => db.prepare("SELECT email FROM user WHERE business_id = ? AND role = 'standard_user'").all(businessId), [])) if (r.email) set.add(String(r.email).toLowerCase());
  return set;
}
function isLeaderMail(leaders, row) {
  const from = addrOf(row.from_addr);
  if (leaders.has(from)) return true;
  return /@eko\.co\.in$/i.test(from) && `${row.to_addrs || ''},${row.cc_addrs || ''}`.toLowerCase().includes(TEAM_LIST);
}
const SYSTEM_SENDER = /mailer-daemon|no-?reply|noreply|postmaster|accounts\.google\.com|notifications?@|calendar-notification/i;
const FLAG = /\bwrong\b|incorrect|mismatch|not (?:correct|right|true)|review|error|mistake|complain|why is|why does|doesn'?t match|only \d+(?:\.\d+)?\s*%/i;
const ANSWER_WITHIN_MS = 3 * 86400e3;
const MAX_BODY = 20000;
const err = (status, code, message) => ({ status, body: { error: { code, message } } });
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };

const addrOf = (s) => { const m = String(s || '').match(/<([^>]+)>/); return (m ? m[1] : String(s || '')).trim().toLowerCase(); };
const nameOf = (s) => { const m = String(s || '').match(/^\s*"?([^"<]+?)"?\s*</); const n = m ? m[1] : addrOf(s).split('@')[0].split(/[._-]/)[0]; return n ? n.trim().split(/\s+/)[0].replace(/^./, (c) => c.toUpperCase()) : 'there'; };

function classify(mail) {
  const from = addrOf(mail.from);
  if (!from || from === SELF || SYSTEM_SENDER.test(from)) return 'system';
  return 'person';
}

const lakhs = (inr) => `Rs ${(inr / 1e5).toFixed(1)} lakh`;
const num = (n) => Math.round(Number(n) || 0).toLocaleString('en-IN');

/**
 * The reply a leader gets while the AI writer is off: thanks, and TARA's latest figures, each one first checked by the Watchdog's recount from the
 * Calling Sheet and the dashboard database. If the recount does not match, no figure is sent: the mail says the figures are being rechecked.
 */
function dataReply(db, businessId, mail, nowMs) {
  const f = facts(db, businessId, nowMs);
  const day = f.last_days && f.last_days[0];
  const c = safe(() => require('../reports/reportCheck').check(db, businessId, { report_day: day && day.date }, { nowMs, record: false }), null);
  const about = mail.subject ? ` about "${String(mail.subject).replace(/^((re|fwd?):\s*)+/gi, '').slice(0, 120)}"` : '';
  const head = `Hi ${nameOf(mail.from)},

Thank you for your mail${about}. I have received it.`;
  const tail = '\n\nRegards,\nTARA';
  if (!c || !c.ok) {
    return { text: `${head}

I am rechecking my figures against the Calling Sheet and the dashboard database before I send any, so that nothing wrong reaches you. You will get the checked figures and a full answer soon.${tail}`, checked: false, reasons: c ? c.reasons : ['the check could not run'] };
  }
  const lines = [];
  if (f.csps_counted !== null) lines.push(`- CSPs: ${num(f.csps_counted)} (every CSP on the Calling Sheet, plus any CSP transacting in the dashboard database in the last 30 days).`);
  const i = f.inactivity;
  if (i && i.of) lines.push(`- No transaction for over 30 days: ${num(i.inactive_over_30_days)} of ${num(i.of)} CSPs (${i.pct}%); over 7 days: ${num(i.over_7_days)}. ${num(i.new_csps_not_counted)} CSPs that joined in the last 30 days are not counted.`);
  if (day) lines.push(`- ${day.date}, the latest day in the dashboard database: ${num(day.txns)} transactions by ${num(day.active)} CSPs; PMJDY ${num(day.pmjdy)}, APY ${num(day.apy)}, PMJJBY ${num(day.pmjjby)}, PMSBY ${num(day.pmsby)}.`);
  const fc = f.month_forecast;
  if (fc) lines.push(`- This month: ${lakhs(fc.earned_so_far_inr)} earned so far, heading for about ${lakhs(fc.projected_inr)} against the Rs 1 crore goal (estimate as of ${fc.as_of}).`);
  const text = `${head}

Here are my latest figures. Before sending them, my Watchdog agent recalculated each one from the Calling Sheet and the dashboard database (data up to ${(i && i.data_through) || (day && day.date)}), and they matched:
${lines.join('\n')}

If your mail asks for something these figures do not cover, I will come back with a full answer; Sumit sees your mail too.${tail}`;
  return { text, checked: true, reasons: [] };
}

function ackText(mail) {
  return `Hi ${nameOf(mail.from)},

Thank you for your mail. I have received it, and you will get a full answer soon.

Regards,
TARA`;
}

/** the facts TARA may use in an answer: only what it holds, read from the Calling Sheet and the dashboard database copies */
function facts(db, businessId, nowMs) {
  const sbi = safe(() => require('../org/sbi'), null);
  const live = sbi ? safe(() => { const l = sbi.liveInactivity(db, businessId, nowMs); delete l.lastBy; return l; }, null) : null;
  const fc = safe(() => db.prepare("SELECT as_of, projected_inr, accrued_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId), null);
  const csps = safe(() => db.prepare("SELECT COUNT(*) AS n FROM micro_entrepreneur WHERE business_id = ? AND status = 'active' AND deleted_at IS NULL").get(businessId).n, null);
  const sheet = safe(() => db.prepare('SELECT COUNT(*) AS n FROM sheet_csp WHERE business_id = ?').get(businessId).n, null);
  const days = safe(() => db.prepare('SELECT date, COUNT(*) AS csps, SUM(txn_count) AS txns, SUM(pmjdy) AS pmjdy, SUM(apy) AS apy, SUM(pmjjby) AS pmjjby, SUM(pmsby) AS pmsby, SUM(CASE WHEN txn_count > 0 THEN 1 ELSE 0 END) AS active FROM src_daily WHERE business_id = ? GROUP BY date ORDER BY date DESC LIMIT 7').all(businessId), []);
  const b = safe(() => require('../today/briefing').build(db, businessId, nowMs), null);
  return {
    sources: 'Calling Sheet (sheet_csp) and the dashboard database (src_daily, SBI daily data), as synced into TARA',
    csps_counted: csps, calling_sheet_rows: sheet,
    inactivity: live && { inactive_over_30_days: live.over30, of: live.total, pct: live.pct30, over_7_days: live.over7, new_csps_not_counted: live.new_csps, data_through: live.data_through },
    month_forecast: fc && { as_of: fc.as_of, projected_inr: Math.round(fc.projected_inr), earned_so_far_inr: Math.round(fc.accrued_inr) },
    last_days: days,
    stuck: b ? b.stuck.slice(0, 5) : [], growth: b ? b.growth.slice(0, 5) : [],
  };
}

const SYSTEM_PROMPT = `You are TARA, the agent platform of Eko's SBI Kiosk business (CSPs are small banking points in India; goal Rs 1 crore commission a month).
Someone at Eko wrote to you, usually replying to a report you sent. Write your reply to them.
Rules:
- Use ONLY the facts given. Never invent a number. If the facts do not answer the question, say plainly what you checked and that Sumit will follow up.
- Say which sources you checked: the Calling Sheet and the dashboard database.
- If they say a number of yours is wrong and the facts show they are right, say sorry plainly, give the corrected figure, and what was wrong.
- If your figure differs from theirs and both can be right (different period, different total), explain the difference and offer the list.
- Plain words, short paragraphs, no jargon. Start "Hi <first name>," and end "Regards,\\nTARA".
Reply with ONLY the mail text.`;

function llmFor(db) {
  try {
    const settings = require('../settings');
    const get = (k) => settings.appSettings.get(db, k);
    if (get('inbox.llm') !== 'claude_cli' && get('instructions.llm') !== 'claude_cli' && get('insights.llm') !== 'claude_cli') return null;
    return require('../workspace/cliLlm').createCliLlm({ settings: { get } });
  } catch { return null; }
}

async function draftAnswer(db, businessId, mail, llm, nowMs) {
  const user = JSON.stringify({ mail: { from: mail.from_addr, subject: mail.subject, body: String(mail.body || '').slice(0, 8000) }, facts: facts(db, businessId, nowMs) });
  const reply = await llm({ system: SYSTEM_PROMPT, messages: [{ role: 'user', content: user }], max_tokens: 1200 });
  const text = (reply && reply.content || []).map((c) => c.text || '').join('').trim();
  return text.length > 40 ? text : null;
}

async function ingest(db, businessId, body, { nowMs = Date.now(), llm = llmFor(db) } = {}) {
  const mails = Array.isArray(body && body.mails) ? body.mails.slice(0, 200) : [];
  const ins = db.prepare(`INSERT OR IGNORE INTO inbox_mail (id, business_id, gmail_thread, from_addr, to_addrs, cc_addrs, subject, sent_date, body, kind, flagged, status, received_at, updated_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let stored = 0;
  for (const m of mails) {
    if (!m || !m.id || !m.from) continue;
    const kind = classify(m);
    const flagged = kind === 'person' && FLAG.test(`${m.subject || ''}\n${m.body || ''}`) ? 1 : 0;
    const r = ins.run(String(m.id), businessId, m.thread_id || null, String(m.from).slice(0, 500), String(m.to || '').slice(0, 2000), String(m.cc || '').slice(0, 2000),
      String(m.subject || '').slice(0, 500), String(m.date || '').slice(0, 100), String(m.body || '').slice(0, MAX_BODY), kind, flagged, kind === 'system' ? 'ignored' : 'new', nowMs, nowMs);
    stored += Number(r.changes);
  }
  // what to answer now: new mails from people at Eko; and, once the AI is on, the ones only acknowledged so far (under three days old)
  const rows = db.prepare(`SELECT * FROM inbox_mail WHERE business_id = ? AND kind = 'person' AND (status = 'new' OR (status = 'acknowledged' AND received_at > ?)) ORDER BY flagged DESC, received_at`).all(businessId, nowMs - ANSWER_WITHIN_MS);
  const todo = [];
  const leaders = leaderSet(db, businessId);
  for (const r of rows) {
    if (!isLeaderMail(leaders, r)) { if (r.status === 'new') todo.push({ id: r.id, action: 'tell_sumit', from: r.from_addr, subject: r.subject, flagged: !!r.flagged }); continue; }
    let answer = null;
    if (llm) { try { answer = await draftAnswer(db, businessId, r, llm, nowMs); } catch { answer = null; } }
    if (answer) todo.push({ id: r.id, action: 'answer', to_sender_only: false, reply: answer, from: r.from_addr, subject: r.subject, flagged: !!r.flagged });
    else if (r.status === 'new') {
      // AI writer off: everyone on the mail gets the checked figures at once (or, if they did not pass the check, word that they are being rechecked)
      const d = dataReply(db, businessId, { from: r.from_addr, subject: r.subject }, nowMs);
      todo.push({ id: r.id, action: 'ack', to_sender_only: false, reply: d.text, checked: d.checked, check_reasons: d.reasons, from: r.from_addr, subject: r.subject, flagged: !!r.flagged || !d.checked });
    }
  }
  // the checked figures go with the work, so Sumit's digest can carry them while the AI writer is off
  return { stored, ai: !!llm, todo, facts: todo.length ? facts(db, businessId, nowMs) : null };
}

function result(db, businessId, body, nowMs = Date.now()) {
  const id = String((body && body.id) || '');
  const status = String((body && body.status) || '');
  if (!['acknowledged', 'answered', 'failed', 'ignored'].includes(status)) return err(422, 'bad_status', 'status must be acknowledged, answered, failed or ignored');
  const row = db.prepare('SELECT id FROM inbox_mail WHERE id = ? AND business_id = ?').get(id, businessId);
  if (!row) return err(404, 'not_found', 'No such mail.');
  const reply = body.reply ? String(body.reply).slice(0, MAX_BODY) : null;
  if (status === 'acknowledged') db.prepare('UPDATE inbox_mail SET status = ?, ack_at = ?, detail = ?, updated_at = ? WHERE id = ?').run(status, nowMs, body.detail || null, nowMs, id);
  else if (status === 'answered') db.prepare('UPDATE inbox_mail SET status = ?, answer = ?, answered_at = ?, detail = ?, updated_at = ? WHERE id = ?').run(status, reply, nowMs, body.detail || null, nowMs, id);
  else db.prepare('UPDATE inbox_mail SET status = ?, detail = ?, updated_at = ? WHERE id = ?').run(status, String(body.detail || '').slice(0, 500) || null, nowMs, id);
  return { status: 200, body: { data: { id, status } } };
}

function list(db, businessId) {
  return db.prepare('SELECT id, gmail_thread AS thread_id, from_addr, subject, sent_date, kind, flagged, status, ack_at, answered_at, substr(body, 1, 600) AS preview, answer FROM inbox_mail WHERE business_id = ? ORDER BY received_at DESC LIMIT 100').all(businessId);
}

function scope(db, a, query) {
  if (!a || !a.userId) return { e: err(401, 'unauthorized', 'No or invalid session.') };
  const businessId = a.role === 'operator' ? query.businessId : a.businessId;
  if (!businessId) return { e: err(400, 'bad_request', 'Name a businessId.') };
  if (!db.prepare("SELECT 1 FROM business WHERE id = ? AND deleted_at IS NULL").get(businessId)) return { e: err(404, 'not_found', 'No such business.') };
  return { businessId };
}

async function route(ctx, method, pathname, query, body) {
  const a = ctx.actor;
  const s = scope(ctx.db, a, query);
  if (s.e) return s.e;
  if (method === 'GET' && pathname === BASE) {
    if (a.role !== 'operator' && a.role !== 'business_admin') return err(403, 'forbidden', 'Operators and business admins only.');
    return { status: 200, body: { data: list(ctx.db, s.businessId) } };
  }
  if (a.role !== 'operator') return err(403, 'forbidden', 'Only the operator (the inbox watcher) writes here.');
  if (method === 'POST' && pathname === `${BASE}/ingest`) return { status: 200, body: await ingest(ctx.db, s.businessId, body, { nowMs: ctx.now || Date.now(), ...(ctx.llm !== undefined ? { llm: ctx.llm } : {}) }) };
  if (method === 'POST' && pathname === `${BASE}/result`) return result(ctx.db, s.businessId, body, ctx.now || Date.now());
  return err(404, 'not_found', 'No such inbox route.');
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 5e6) { req.destroy(); return; } chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

const matches = (p) => p === BASE || p === `${BASE}/ingest` || p === `${BASE}/result`;

function createHandler(db) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://internal');
    if (!matches(url.pathname)) return false;
    const body = req.method === 'POST' ? await readBody(req) : null;
    const r = await route({ db, actor: req.auth }, req.method, url.pathname, Object.fromEntries(url.searchParams), body);
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(r.body));
    return true;
  };
}

module.exports = { LEADERS, leaderSet, isLeaderMail, dataReply, BASE, matches, route, ingest, result, list, classify, ackText, facts, createHandler, FLAG };
