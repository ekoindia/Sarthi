'use strict';

const consent = require('../consent/store');

// Login Day planning (migrations/0068, reshaped in 0100: a calling day is a day of a campaign). A login day says: "circle X has its login day on D; phone every CSP of that circle on call
// date C and tell them". TARA plans who to call; the rack sender (voxbot_login_day_send.py) hands the contacts to the Voxbot voice-AI
// platform over its API and reports what happened. TARA never places a call and never holds the Voxbot credentials.

const crypto = require('node:crypto');

const now = () => Date.now();
const newId = () => crypto.randomUUID();
const STALE_CLAIM_MS = 30 * 60 * 1000;
const LOOKUP_TTL_MS = 12 * 60 * 60 * 1000; // how long the voice AI may ask about this CSP (migration 0070)
const newLookupToken = () => crypto.randomBytes(24).toString('base64url');
const PENDING_LIMIT = 500;

// "today" in IST, as YYYY-MM-DD (the call date is an Indian calendar day)
const istToday = (ms = Date.now()) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10);

// A 10-digit Indian mobile from whatever is on file (+91XXXXXXXXXX, 91XXXXXXXXXX, 0XXXXXXXXXX, XXXXXXXXXX), or null when it is not one.
function tenDigitMobile(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  const ten = digits.length === 10 ? digits : digits.length === 11 && digits[0] === '0' ? digits.slice(1) : digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : null;
  return ten && /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

// ---- circles (the Calling Sheet's "Circle (LHO)") -------------------------------------------------------------------------------
function listCircles(db, businessId) {
  return db
    .prepare(
      `SELECT b.lho AS circle, COUNT(*) AS csps
         FROM micro_entrepreneur m JOIN csp_branch b ON b.external_ref = m.external_ref
        WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active' AND b.lho IS NOT NULL AND trim(b.lho) <> ''
        GROUP BY b.lho ORDER BY csps DESC`,
    )
    .all(businessId)
    .map((r) => ({ ...r, callable: contactsFor(db, businessId, r.circle).contacts.length }));
}

// Who would be phoned for a circle: active CSPs of that circle with a usable mobile. Everyone else is listed with the reason.
function contactsFor(db, businessId, circle) {
  const rows = db
    .prepare(
      `SELECT m.id AS me_id, m.external_ref AS csp_code, m.full_name AS name, m.phone_e164 AS phone, b.branch_name AS branch_name
         FROM micro_entrepreneur m JOIN csp_branch b ON b.external_ref = m.external_ref
        WHERE m.business_id = ? AND m.deleted_at IS NULL AND m.status = 'active' AND b.lho = ?
        ORDER BY m.external_ref`,
    )
    .all(businessId, circle);
  const contacts = [];
  const skipped = [];
  for (const r of rows) {
    const mobile = tenDigitMobile(r.phone);
    if (!mobile) skipped.push({ csp_code: r.csp_code, name: r.name, reason: r.phone ? 'the phone number on file is not a valid mobile' : 'no phone number on file' });
    else if (consent.isBlocked(db, businessId, 'call', mobile)) skipped.push({ csp_code: r.csp_code, name: r.name, reason: 'on the do-not-contact list' });
    else contacts.push({ me_id: r.me_id, csp_code: r.csp_code, name: r.name, mobile, branch_name: r.branch_name || '' });
  }
  return { contacts, skipped, total: rows.length };
}

// ---- login days ------------------------------------------------------------------------------------------------------------------
// A login day (an AI-calling day) is a DAY OF A CAMPAIGN: the row is campaign_day, and its calls are campaign_call. A scheme campaign passes its own id;
// a day made on its own gets a small campaign of kind 'login_day' with this one day. These names are the ones the screens and the rack sender know.
const DAY = `SELECT d.id, cp.business_id, cp.circle, d.login_date, d.date AS call_date, d.call_text AS scheme_text, d.call_status AS status, d.call_created_by AS created_by,
                    d.call_created_at AS created_at, d.call_updated_at AS updated_at, d.call_cancelled_at AS cancelled_at, d.campaign_id
               FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id`;

function createLoginDay(db, { businessId, circle, loginDate, callDate, schemeText, userId, campaignId = null }) {
  const t = now();
  let campaign = campaignId;
  if (!campaign) {
    campaign = `ld-${newId()}`;
    db.prepare(`INSERT INTO campaign (id, business_id, name, circle, dates, channels, status, note, created_by, created_at, activated_at, kind)
                VALUES (?, ?, ?, ?, ?, '["ai_call"]', 'active', ?, ?, ?, ?, 'login_day')`).run(campaign, businessId, `Login Day - ${circle} ${callDate}`, circle, JSON.stringify([callDate]), `Made from a Login Day: ${schemeText}`, userId, t, t);
  }
  const have = db.prepare('SELECT id FROM campaign_day WHERE campaign_id = ? AND date = ?').get(campaign, callDate);
  const id = have ? have.id : newId();
  if (have) {
    db.prepare("UPDATE campaign_day SET call_status = 'scheduled', call_text = ?, login_date = ?, call_created_by = ?, call_created_at = ?, call_updated_at = ?, call_cancelled_at = NULL WHERE id = ?").run(schemeText, loginDate, userId, t, t, id);
  } else {
    db.prepare("INSERT INTO campaign_day (id, campaign_id, date, call_status, call_text, login_date, call_created_by, call_created_at, call_updated_at) VALUES (?, ?, ?, 'scheduled', ?, ?, ?, ?, ?)").run(id, campaign, callDate, schemeText, loginDate, userId, t, t);
  }
  return getLoginDay(db, id);
}

// a campaign of kind 'login_day' is exactly one call day: its status follows the day (a scheme campaign has its own life, set by the campaign)
function syncOwnCampaign(db, t = now()) {
  db.prepare("UPDATE campaign SET status = 'done' WHERE kind = 'login_day' AND status = 'active' AND id IN (SELECT campaign_id FROM campaign_day WHERE call_status = 'done')").run();
  db.prepare("UPDATE campaign SET status = 'cancelled', cancelled_at = ? WHERE kind = 'login_day' AND status IN ('active','draft') AND id IN (SELECT campaign_id FROM campaign_day WHERE call_status = 'cancelled')").run(t);
}

function getLoginDay(db, id) {
  return db.prepare(`${DAY} WHERE d.id = ? AND d.call_status IS NOT NULL`).get(id) || null;
}

function listLoginDays(db, businessId) {
  const days = db.prepare(`${DAY} WHERE cp.business_id = ? AND d.call_status IS NOT NULL ORDER BY d.date DESC, d.call_created_at DESC LIMIT 100`).all(businessId);
  const counts = db.prepare('SELECT status, COUNT(*) n FROM campaign_call WHERE day_id = ? GROUP BY status');
  return days.map((d) => ({ ...d, calls: Object.fromEntries(counts.all(d.id).map((r) => [r.status, r.n])) }));
}

// Cancelling before anything was handed over stops it; calls already queued at Voxbot cannot be recalled (the screen says so).
function cancelLoginDay(db, id) {
  const t = now();
  db.prepare("UPDATE campaign_call SET status = 'skipped', detail = 'the login day was cancelled' WHERE day_id = ? AND status IN ('planned')").run(id);
  const changes = db.prepare("UPDATE campaign_day SET call_status = 'cancelled', call_cancelled_at = ?, call_updated_at = ? WHERE id = ? AND call_status IN ('scheduled','calling')").run(t, t, id).changes;
  syncOwnCampaign(db, t);
  return changes;
}

// ---- turning a login day into calls (done once, on the call date) -----------------------------------------------------------------
const circleCode = (circle) => String(circle).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'CIRC';
// A login day created again for the same circle and call date (after the first was cancelled) must not reuse the first one's
// call ids: they are unique, so every new call row would be silently dropped and nothing would ever be placed (found 22 Oct, Lucknow).
// The first login day keeps the plain id; a later one carries its revision: LD-20261022-LUCK-R2-0001.
const callIdFor = (ld, seq, rev = 0) => `LD-${ld.call_date.replace(/-/g, '')}-${circleCode(ld.circle)}${rev > 0 ? `-R${rev + 1}` : ''}-${String(seq).padStart(4, '0')}`;
const revisionFor = (db, ld) => db.prepare('SELECT COUNT(*) AS n FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE cp.business_id = ? AND cp.circle = ? AND d.date = ? AND d.call_status IS NOT NULL AND (d.call_created_at < ? OR (d.call_created_at = ? AND d.id < ?))').get(ld.business_id, ld.circle, ld.call_date, ld.created_at, ld.created_at, ld.id).n;

function materialize(db, ld) {
  const { contacts, skipped } = contactsFor(db, ld.business_id, ld.circle);
  const t = now();
  const ins = db.prepare(
    `INSERT OR IGNORE INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, branch_name, scheme_name, call_id, status, detail, planned_at, lookup_token, lookup_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let seq = 0;
  const rev = revisionFor(db, ld);
  db.exec('BEGIN');
  try {
    for (const c of contacts) {
      seq += 1;
      ins.run(newId(), ld.id, ld.business_id, c.me_id, c.csp_code, c.name, c.mobile, c.branch_name, ld.scheme_text, callIdFor(ld, seq, rev), 'planned', null, t, newLookupToken(), t + LOOKUP_TTL_MS);
    }
    for (const sk of skipped) {
      const me = db.prepare('SELECT id FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ?').get(ld.business_id, sk.csp_code);
      seq += 1;
      ins.run(newId(), ld.id, ld.business_id, me.id, sk.csp_code, sk.name, null, null, ld.scheme_text, callIdFor(ld, seq, rev), 'skipped', sk.reason, t, null, null);
    }
    db.prepare("UPDATE campaign_day SET call_status = 'calling', call_updated_at = ? WHERE id = ?").run(t, ld.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const dueDays = (db, date) => db.prepare(`${DAY} WHERE d.call_status IN ('scheduled','calling') AND d.date <= ? ORDER BY d.date, d.call_created_at`).all(date);

// What the rack sender asks for. Normal call: plans any login day that is due (once), then CLAIMS the planned calls (planned ->
// claimed) so two runs can never hand the same CSP over twice. A claim the sender never reported on for 30 minutes is marked failed
// ("may have been placed") and is NEVER put back. `peek` shows what a normal call would return and changes nothing.
function claimPending(db, { date = istToday(), peek = false } = {}) {
  const days = dueDays(db, date);
  if (peek) {
    const out = [];
    for (const ld of days) {
      if (ld.status === 'scheduled') {
        const { contacts } = contactsFor(db, ld.business_id, ld.circle);
        contacts.forEach((c, i) => out.push({ id: null, call_id: callIdFor(ld, i + 1, revisionFor(db, ld)), name: c.name, mobile: c.mobile, csp_code: c.csp_code, branch_name: c.branch_name, scheme_name: ld.scheme_text, lookup_token: null }));
      } else {
        out.push(...db.prepare("SELECT id, call_id, name, mobile, csp_code, branch_name, scheme_name, lookup_token FROM campaign_call WHERE day_id = ? AND status = 'planned'").all(ld.id));
      }
    }
    return out;
  }
  const t = now();
  db.prepare("UPDATE campaign_call SET status = 'failed', detail = 'The sender did not report back, so the call may or may not have been placed' WHERE status = 'claimed' AND claimed_at < ?").run(t - STALE_CLAIM_MS);
  // a due day is planned once; a day marked 'calling' that somehow has no call rows at all is planned again
  for (const ld of days) if (ld.status === 'scheduled' || (ld.status === 'calling' && !db.prepare('SELECT 1 FROM campaign_call WHERE day_id = ? LIMIT 1').get(ld.id))) materialize(db, ld);
  const ids = days.map((d) => d.id);
  if (!ids.length) return [];
  const rows = db
    .prepare(`SELECT id, call_id, name, mobile, csp_code, branch_name, scheme_name, lookup_token FROM campaign_call WHERE status = 'planned' AND day_id IN (${ids.map(() => '?').join(',')}) ORDER BY call_id LIMIT ${PENDING_LIMIT}`)
    .all(...ids);
  const claim = db.prepare("UPDATE campaign_call SET status = 'claimed', claimed_at = ?, lookup_expires_at = ? WHERE id = ? AND status = 'planned'");
  // the voice AI may ask about this CSP for 12 hours from the moment the call is handed over
  return rows.filter((r) => claim.run(t, t + LOOKUP_TTL_MS, r.id).changes === 1);
}

// The sender reports a batch: 'queued' (Voxbot accepted it; batch_id given), 'failed' (not placed / unknown — never retried), or
// 'planned' (could not reach Voxbot at all, so nothing was placed: back in the queue for the next run).
function report(db, { ids, status, batchId = null, detail = null }) {
  const t = now();
  let n = 0;
  const q = {
    queued: db.prepare("UPDATE campaign_call SET status = 'queued', batch_id = ?, handed_at = ?, detail = ? WHERE id = ? AND status = 'claimed'"),
    failed: db.prepare("UPDATE campaign_call SET status = 'failed', detail = ? WHERE id = ? AND status IN ('claimed','failed')"),
    planned: db.prepare("UPDATE campaign_call SET status = 'planned', claimed_at = NULL, detail = ? WHERE id = ? AND status = 'claimed'"),
  };
  for (const id of ids) {
    if (status === 'queued') n += q.queued.run(batchId, t, detail ? String(detail).slice(0, 300) : null, id).changes;
    else if (status === 'failed') n += q.failed.run(detail ? String(detail).slice(0, 300) : null, id).changes;
    else n += q.planned.run(detail ? String(detail).slice(0, 300) : null, id).changes;
  }
  // a login day is done when nothing is waiting any more
  db.prepare(
    `UPDATE campaign_day SET call_status = 'done', call_updated_at = ? WHERE call_status = 'calling'
       AND NOT EXISTS (SELECT 1 FROM campaign_call c WHERE c.day_id = campaign_day.id AND c.status IN ('planned','claimed'))`,
  ).run(t);
  syncOwnCampaign(db, t);
  return n;
}

// Calls that were claimed (or marked failed) but never handed to the voice platform (no batch id) go back to 'planned'
// so the sender picks them up again on its next run. Calls Voxbot already accepted are never touched, so nobody is called twice.
function retryUnplaced(db, loginDayId) {
  const t = now();
  const n = db.prepare("UPDATE campaign_call SET status = 'planned', claimed_at = NULL, detail = NULL WHERE day_id = ? AND status IN ('claimed','failed') AND batch_id IS NULL AND handed_at IS NULL").run(loginDayId).changes;
  if (n) db.prepare("UPDATE campaign_day SET call_status = 'calling', call_updated_at = ? WHERE id = ? AND call_status IN ('calling','done')").run(t, loginDayId);
  return n;
}

function listCalls(db, loginDayId) {
  return db.prepare('SELECT c.id, c.csp_code, c.name, c.mobile, c.branch_name, c.call_id, c.status, c.detail, c.batch_id, c.result, (c.briefing IS NOT NULL) AS has_briefing, (SELECT COUNT(*) FROM campaign_call_question q WHERE q.call_row_id = c.id) AS questions FROM campaign_call c WHERE c.day_id = ? ORDER BY c.call_id').all(loginDayId);
}

module.exports = {
  DAY, istToday, tenDigitMobile, listCircles, contactsFor, createLoginDay, getLoginDay, listLoginDays, cancelLoginDay,
  materialize, claimPending, report, retryUnplaced, listCalls, callIdFor, dueDays,
};
