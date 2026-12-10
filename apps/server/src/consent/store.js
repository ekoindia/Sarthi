'use strict';

// Do-not-contact list. Anyone who asked not to be contacted (or was marked so by an operator) is never planned, exported or called
// on that channel. Every outgoing path asks `isBlocked` first.

const CHANNELS = ['whatsapp', 'email', 'call', 'sms', 'all'];

// emails compare in lower case; phones by their last 10 digits, so +91 98xxxxxxxx, 0098xxxxxxxx and 98xxxxxxxx are the same person
function normalise(contact) {
  const s = String(contact || '').trim();
  if (s.includes('@')) return s.toLowerCase();
  const digits = s.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

function isBlocked(db, businessId, channel, contact) {
  const c = normalise(contact);
  if (!c) return false;
  const row = db
    .prepare("SELECT 1 FROM contact_consent WHERE business_id = ? AND contact = ? AND status = 'opted_out' AND channel IN (?, 'all') LIMIT 1")
    .get(businessId, c, channel);
  return Boolean(row);
}

function set(db, { businessId, channel, contact, status, reason, source, by }, now = Date.now()) {
  if (!CHANNELS.includes(channel)) throw Object.assign(new Error(`channel must be one of ${CHANNELS.join(', ')}`), { code: 'validation_error' });
  if (!['opted_out', 'opted_in'].includes(status)) throw Object.assign(new Error('status must be opted_out or opted_in'), { code: 'validation_error' });
  const c = normalise(contact);
  if (!c) throw Object.assign(new Error('give an email address or a 10-digit phone number'), { code: 'validation_error' });
  db.prepare(
    `INSERT INTO contact_consent (business_id, channel, contact, status, reason, source, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (business_id, channel, contact) DO UPDATE SET status = excluded.status, reason = excluded.reason, source = excluded.source, created_at = excluded.created_at, created_by = excluded.created_by`,
  ).run(businessId, channel, c, status, reason ? String(reason).slice(0, 200) : null, String(source || 'operator').slice(0, 40), now, String(by || 'system'));
  return { channel, contact: c, status };
}

function list(db, businessId, { limit = 200 } = {}) {
  return db
    .prepare("SELECT channel, contact, status, reason, source, created_at, created_by FROM contact_consent WHERE business_id = ? AND status = 'opted_out' ORDER BY created_at DESC LIMIT ?")
    .all(businessId, limit)
    .map((r) => ({ ...r }));
}

module.exports = { CHANNELS, normalise, isBlocked, set, list };
