'use strict';

// What the voice AI can know about the CSP it is phoning.
//
//  1. BEFORE the call: TARA prepares a briefing for each CSP (earnings, this month's transactions, scheme progress, logins, terminal) from
//     its own stored data, so a person can read exactly what the AI is working from, and an answer is instant.
//  2. DURING the call: the voice platform may ask TARA a question with the call's secret token. TARA answers from that ONE CSP's real
//     data only (the same engine the RM "Ask" uses, minus the RM-only parts) and logs the question and the answer. Nothing is guessed:
//     a question TARA cannot answer from data gets "I can share …", never an invented number.
//
// The token is the only credential: it resolves to one CSP, expires in 12 hours, and opens nothing else.

const crypto = require('node:crypto');
const ask = require('../entities/rmPortal/ask');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_QUESTIONS_PER_CALL = 60;
const MAX_QUESTION_CHARS = 300;

const newToken = () => crypto.randomBytes(24).toString('base64url');

function callRowByToken(db, token, nowMs = Date.now()) {
  if (!token || String(token).length < 20) return null;
  return db
    .prepare(
      `SELECT c.*, d.call_status AS day_status FROM campaign_call c JOIN campaign_day d ON d.id = c.day_id
        WHERE c.lookup_token = ? AND c.lookup_expires_at > ? AND d.call_status <> 'cancelled' AND c.status <> 'skipped'`,
    )
    .get(String(token), nowMs);
}

function cspOf(db, row) {
  return db.prepare('SELECT id, external_ref, full_name, phone_e164, rm_name FROM micro_entrepreneur WHERE id = ?').get(row.micro_entrepreneur_id);
}

const toText = (sections) => sections.map((s) => `${s.heading}: ${s.lines.join(' ')}`).join('\n');

// A question during a call. -> { status, body }
function answer(db, { token, question, openSource, nowMs = Date.now() }) {
  const row = callRowByToken(db, token, nowMs);
  if (!row) return { status: 404, body: { error: { code: 'not_found', message: 'This call link is unknown or has expired.' } } };
  const q = String(question || '').trim().slice(0, MAX_QUESTION_CHARS);
  if (!q) return { status: 422, body: { error: { code: 'validation_error', message: 'question is required.' } } };
  const asked = db.prepare('SELECT COUNT(*) AS n FROM campaign_call_question WHERE call_row_id = ?').get(row.id).n;
  if (asked >= MAX_QUESTIONS_PER_CALL) return { status: 429, body: { error: { code: 'too_many_questions', message: 'That is the most this call can ask.' } } };
  const csp = cspOf(db, row);
  if (!csp) return { status: 404, body: { error: { code: 'not_found', message: 'This call link is unknown or has expired.' } } };

  const { sourceDb } = openSource ? openSource(db, row.business_id) : { sourceDb: null };
  let out;
  try {
    out = ask.askAbout(db, sourceDb || null, { businessId: row.business_id, csp, rmName: csp.rm_name, question: q, nowMs });
  } finally {
    try { if (sourceDb) sourceDb.close(); } catch { /* already closed */ }
  }
  const text = toText(out.sections);
  db.prepare('INSERT INTO campaign_call_question (id, call_row_id, asked_at, question, understood, answer) VALUES (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), row.id, nowMs, q, out.understood ? 1 : 0, text.slice(0, 4000));
  return { status: 200, body: { csp: { name: csp.full_name }, answer: text, understood: out.understood, sections: out.sections } };
}

// The briefing for one call row: built once, kept (so a person reads exactly what the AI works from), rebuilt if older than 12 hours.
function ensureBriefing(db, row, { openSource, nowMs = Date.now(), projectionAll = null, force = false } = {}) {
  if (!force && row.briefing && row.briefing_at && nowMs - row.briefing_at < TOKEN_TTL_MS) return row.briefing;
  const csp = cspOf(db, row);
  if (!csp) return null;
  const { sourceDb } = openSource ? openSource(db, row.business_id) : { sourceDb: null };
  try {
    const text = ask.briefing(db, sourceDb || null, { businessId: row.business_id, csp, rmName: csp.rm_name, nowMs, projectionAll });
    // today's campaign target for this CSP and what it has done so far, so the AI asks for exactly that
    const camp = (() => { try { return require('../org/campaign').lineFor(db, row.micro_entrepreneur_id, { nowMs, channel: 'ai_call' }); } catch { return null; } })();
    const full = camp ? `${text}

CAMPAIGN TODAY: ${camp} Ask for today's target and say what the CSP has done so far.` : text;
    db.prepare('UPDATE campaign_call SET briefing = ?, briefing_at = ? WHERE id = ?').run(full, nowMs, row.id);
    return full;
  } finally {
    try { if (sourceDb) sourceDb.close(); } catch { /* already closed */ }
  }
}

// Prepares every briefing of the given login days in the background, a few at a time, so the server keeps answering requests.
async function warmBriefings(db, loginDayIds, { openSource, chunk = 5 } = {}) {
  if (!loginDayIds.length) return 0;
  let done = 0;
  try {
    const rows = db
      .prepare(`SELECT * FROM campaign_call WHERE day_id IN (${loginDayIds.map(() => '?').join(',')}) AND status IN ('planned','claimed','queued') AND briefing IS NULL`)
      .all(...loginDayIds);
    for (let i = 0; i < rows.length; i += chunk) {
      for (const r of rows.slice(i, i + chunk)) {
        try { if (ensureBriefing(db, r, { openSource })) done += 1; } catch { /* one CSP's briefing failing must not stop the others; it is built on demand later */ }
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  } catch {
    /* the database went away (shutdown / tests): nothing to prepare */
  }
  return done;
}

function questionsFor(db, rowId) {
  return db.prepare('SELECT asked_at, question, understood, answer FROM campaign_call_question WHERE call_row_id = ? ORDER BY asked_at').all(rowId);
}

module.exports = { newToken, TOKEN_TTL_MS, MAX_QUESTIONS_PER_CALL, callRowByToken, answer, ensureBriefing, warmBriefings, questionsFor };
