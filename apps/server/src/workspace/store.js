'use strict';

// Data access for the Workspace tables (db/migrations/0063_workspace.sql). The only place that reads or writes them.

const crypto = require('node:crypto');

const now = () => Date.now();
const newId = () => crypto.randomUUID();

function createSession(db, { businessId, title, userId }) {
  const id = newId();
  const t = now();
  db.prepare('INSERT INTO workspace_session (id, business_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, businessId || null, title, userId, t, t,
  );
  return getSession(db, id);
}

function getSession(db, id) {
  return db.prepare('SELECT * FROM workspace_session WHERE id = ?').get(id) || null;
}

function touchSession(db, id) {
  db.prepare('UPDATE workspace_session SET updated_at = ? WHERE id = ?').run(now(), id);
}

function listSessions(db, { businessId, userId, isOperator }) {
  const rows = db
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM workspace_message m WHERE m.session_id = s.id) AS message_count,
              (SELECT COUNT(*) FROM workspace_run r WHERE r.session_id = s.id AND r.status = 'running') AS running,
              (SELECT COUNT(*) FROM workspace_proposal p WHERE p.session_id = s.id AND p.status = 'pending') AS pending
         FROM workspace_session s
        WHERE (? IS NULL OR s.business_id = ?)
        ORDER BY s.updated_at DESC LIMIT 100`,
    )
    .all(businessId ?? null, businessId ?? null);
  return rows.filter((s) => isOperator || s.created_by === userId || isMember(db, s.id, userId));
}

function isMember(db, sessionId, userId) {
  return Boolean(db.prepare('SELECT 1 FROM workspace_member WHERE session_id = ? AND user_id = ?').get(sessionId, userId));
}

function addMember(db, sessionId, userId, addedBy, access = 'full') {
  db.prepare('INSERT OR IGNORE INTO workspace_member (session_id, user_id, added_by, added_at, access) VALUES (?, ?, ?, ?, ?)').run(sessionId, userId, addedBy, now(), access);
}

function memberAccess(db, sessionId, userId) {
  const r = db.prepare('SELECT access FROM workspace_member WHERE session_id = ? AND user_id = ?').get(sessionId, userId);
  return r ? r.access : null;
}

function setMemberAccess(db, sessionId, userId, access) {
  return db.prepare('UPDATE workspace_member SET access = ? WHERE session_id = ? AND user_id = ?').run(access, sessionId, userId).changes;
}

function removeMember(db, sessionId, userId) {
  return db.prepare('DELETE FROM workspace_member WHERE session_id = ? AND user_id = ?').run(sessionId, userId).changes;
}

function listMembers(db, sessionId) {
  return db
    .prepare('SELECT u.id, u.email, u.role, m.access FROM workspace_member m JOIN user u ON u.id = m.user_id WHERE m.session_id = ? ORDER BY m.added_at')
    .all(sessionId);
}

function addMessage(db, { sessionId, role, userId, text }) {
  const id = newId();
  db.prepare('INSERT INTO workspace_message (id, session_id, role, user_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, sessionId, role, userId || null, text, now());
  touchSession(db, sessionId);
  return id;
}

function addAttachments(db, { sessionId, messageId, files, userId }) {
  const ins = db.prepare('INSERT INTO workspace_attachment (id, session_id, message_id, name, mime, size, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const t = now();
  return files.map((f) => {
    const id = newId();
    ins.run(id, sessionId, messageId, f.name, f.mime, f.size, f.data, userId || null, t);
    return id;
  });
}

// what each message carries, without the bytes: { messageId: [{ id, name, mime, size }] }
function attachmentMeta(db, sessionId) {
  const out = {};
  for (const r of db.prepare('SELECT id, message_id, name, mime, size FROM workspace_attachment WHERE session_id = ? ORDER BY created_at, rowid').all(sessionId)) {
    (out[r.message_id] ||= []).push({ id: r.id, name: r.name, mime: r.mime, size: r.size });
  }
  return out;
}

// the bytes, for the agent: { messageId: [{ name, mime, data }] }
function attachmentData(db, messageIds) {
  const out = {};
  if (!messageIds.length) return out;
  const q = `SELECT message_id, name, mime, data FROM workspace_attachment WHERE message_id IN (${messageIds.map(() => '?').join(',')}) ORDER BY created_at, rowid`;
  for (const r of db.prepare(q).all(...messageIds)) (out[r.message_id] ||= []).push({ name: r.name, mime: r.mime, data: r.data });
  return out;
}

function getAttachment(db, id) {
  return db.prepare('SELECT * FROM workspace_attachment WHERE id = ?').get(id) || null;
}

function listMessages(db, sessionId) {
  return db.prepare('SELECT id, role, user_id, text, created_at FROM workspace_message WHERE session_id = ? ORDER BY created_at, rowid').all(sessionId);
}

function startRun(db, { sessionId, userId }) {
  const id = newId();
  db.prepare("INSERT INTO workspace_run (id, session_id, status, started_by, started_at) VALUES (?, ?, 'running', ?, ?)").run(id, sessionId, userId, now());
  return id;
}

function finishRun(db, runId, { status, error }) {
  db.prepare('UPDATE workspace_run SET status = ?, finished_at = ?, error = ? WHERE id = ?').run(status, now(), error || null, runId);
}

function failStaleRuns(db) {
  return db.prepare("UPDATE workspace_run SET status = 'failed', finished_at = ?, error = 'Stopped because the server restarted' WHERE status = 'running'").run(now()).changes;
}

function addStep(db, runId, { kind, title, detail, status = 'running' }) {
  const id = newId();
  const seq = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM workspace_step WHERE run_id = ?').get(runId).n;
  db.prepare('INSERT INTO workspace_step (id, run_id, seq, kind, title, detail, status, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, runId, seq, kind, title, detail == null ? null : String(detail), status, now(), status === 'running' ? null : now(),
  );
  return id;
}

function endStep(db, stepId, { status = 'done', detail }) {
  if (detail === undefined) {
    db.prepare('UPDATE workspace_step SET status = ?, ended_at = ? WHERE id = ?').run(status, now(), stepId);
  } else {
    db.prepare('UPDATE workspace_step SET status = ?, ended_at = ?, detail = ? WHERE id = ?').run(status, now(), detail == null ? null : String(detail), stepId);
  }
}

function listRuns(db, sessionId) {
  const runs = db.prepare('SELECT * FROM workspace_run WHERE session_id = ? ORDER BY started_at, rowid').all(sessionId);
  const steps = db.prepare('SELECT * FROM workspace_step WHERE run_id = ? ORDER BY seq');
  return runs.map((r) => ({ ...r, steps: steps.all(r.id) }));
}

function addProposal(db, { sessionId, runId, action, args, summary }) {
  const id = newId();
  db.prepare("INSERT INTO workspace_proposal (id, session_id, run_id, action, args, summary, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)").run(
    id, sessionId, runId || null, action, JSON.stringify(args), summary, now(),
  );
  return id;
}

function getProposal(db, id) {
  const r = db.prepare('SELECT * FROM workspace_proposal WHERE id = ?').get(id);
  return r ? { ...r, args: JSON.parse(r.args) } : null;
}

function listProposals(db, sessionId) {
  return db.prepare('SELECT * FROM workspace_proposal WHERE session_id = ? ORDER BY created_at, rowid').all(sessionId).map((r) => ({ ...r, args: JSON.parse(r.args) }));
}

function decideProposal(db, id, { status, userId, result }) {
  db.prepare('UPDATE workspace_proposal SET status = ?, decided_by = ?, decided_at = ?, result = ? WHERE id = ? AND status = ?').run(
    status, userId, now(), result == null ? null : String(result), id, 'pending',
  );
}

function addArtifact(db, { sessionId, businessId, title, kind, content, userId }) {
  const id = newId();
  db.prepare('INSERT INTO workspace_artifact (id, session_id, business_id, title, kind, content, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, sessionId, businessId || null, title, kind, content, userId, now(),
  );
  return id;
}

function listArtifacts(db, sessionId) {
  return db.prepare('SELECT id, title, kind, created_by, created_at FROM workspace_artifact WHERE session_id = ? ORDER BY created_at, rowid').all(sessionId);
}

function getArtifact(db, id) {
  return db.prepare('SELECT * FROM workspace_artifact WHERE id = ?').get(id) || null;
}

// ---- invite emails: queued here, sent by the separate rack sender ----
const STALE_SENDING_MS = 30 * 60 * 1000;

function enqueueInviteEmail(db, { sessionId, toEmail, name, subject, message, ctaUrl, ctaText, createdBy }) {
  const id = newId();
  db.prepare("INSERT INTO workspace_invite_email (id, session_id, to_email, name, subject, message, cta_url, cta_text, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)").run(
    id, sessionId, toEmail, name, subject, message, ctaUrl || null, ctaText || null, createdBy, now(),
  );
  return id;
}

// The sender asks for work. Rows are CLAIMED (pending -> sending) so a second run can never send the same email.
// A row stuck in 'sending' (the sender died mid-run) is never resent — it may have gone — it is marked failed so a person sees it.
function claimPendingInviteEmails(db, { limit = 50, peek = false } = {}) {
  const t = now();
  db.prepare("UPDATE workspace_invite_email SET status = 'failed', detail = 'The sender did not report back, so it may or may not have been sent', finished_at = ? WHERE status = 'sending' AND claimed_at < ?").run(t, t - STALE_SENDING_MS);
  const rows = db.prepare("SELECT id, to_email AS email, name, subject, message, cta_url, cta_text FROM workspace_invite_email WHERE status = 'pending' ORDER BY created_at LIMIT ?").all(limit);
  if (!peek) {
    const claim = db.prepare("UPDATE workspace_invite_email SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'pending'");
    return rows.filter((r) => claim.run(t, r.id).changes === 1);
  }
  return rows;
}

// status: 'sent' | 'failed' | 'pending' (pending = the sender could not reach the platform at all, so nothing was sent: try again later)
function reportInviteEmail(db, id, { status, detail }) {
  const t = now();
  const row = db.prepare('SELECT status FROM workspace_invite_email WHERE id = ?').get(id);
  if (!row) return false;
  if (status === 'pending') {
    db.prepare("UPDATE workspace_invite_email SET status = 'pending', claimed_at = NULL, detail = ? WHERE id = ? AND status = 'sending'").run(detail ? String(detail).slice(0, 300) : null, id);
  } else {
    db.prepare('UPDATE workspace_invite_email SET status = ?, detail = ?, finished_at = ? WHERE id = ? AND status IN (\'sending\', \'failed\')').run(status === 'sent' ? 'sent' : 'failed', detail ? String(detail).slice(0, 300) : null, t, id);
  }
  return true;
}

function listInviteEmails(db, sessionId) {
  return db.prepare('SELECT id, to_email, status, detail, created_at, finished_at FROM workspace_invite_email WHERE session_id = ? ORDER BY created_at').all(sessionId);
}

// ---- guests: people invited by email, with no TARA login ----
const GUEST_LINK_TTL_MS = 7 * 24 * 3600 * 1000;
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const normEmail = (email) => String(email).trim().toLowerCase();

// Issues a link for (conversation, person). Any earlier link for the same pair stops working: only the newest one is valid.
// Only the hash of the secret is stored; the secret itself goes into the email and nowhere else.
function createGuestInvite(db, { sessionId, businessId, email, createdBy, access = 'ask' }) {
  const t = now();
  const e = normEmail(email);
  db.prepare('UPDATE workspace_guest_invite SET revoked_at = ? WHERE session_id = ? AND email = ? AND revoked_at IS NULL').run(t, sessionId, e);
  const token = crypto.randomBytes(32).toString('base64url');
  const id = newId();
  db.prepare('INSERT INTO workspace_guest_invite (id, session_id, business_id, email, access, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, sessionId, businessId, e, access, hashToken(token), createdBy, t, t + GUEST_LINK_TTL_MS,
  );
  return { id, token };
}

// Opening the link: returns the invite when the secret is right, not revoked and not expired; otherwise null.
function useGuestToken(db, token) {
  if (!token || String(token).length < 20) return null;
  const row = db.prepare('SELECT * FROM workspace_guest_invite WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?').get(hashToken(token), now());
  if (!row) return null;
  db.prepare('UPDATE workspace_guest_invite SET last_used_at = ? WHERE id = ?').run(now(), row.id);
  return row;
}

// the guest's level in this conversation ('view' | 'ask' | 'suggest'), or null when they have no access
function guestAccess(db, email, sessionId) {
  const r = db.prepare('SELECT access FROM workspace_guest_invite WHERE session_id = ? AND email = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1').get(sessionId, normEmail(email));
  return r ? r.access : null;
}

function setGuestAccess(db, sessionId, email, access) {
  return db.prepare('UPDATE workspace_guest_invite SET access = ? WHERE session_id = ? AND email = ? AND revoked_at IS NULL').run(access, sessionId, normEmail(email)).changes;
}

function guestSessionIds(db, email) {
  return db.prepare('SELECT DISTINCT session_id FROM workspace_guest_invite WHERE email = ? AND revoked_at IS NULL').all(normEmail(email)).map((r) => r.session_id);
}

function listGuests(db, sessionId) {
  return db.prepare('SELECT email, access, created_at AS invited_at, last_used_at FROM workspace_guest_invite WHERE session_id = ? AND revoked_at IS NULL ORDER BY created_at').all(sessionId);
}

function revokeGuest(db, sessionId, email) {
  return db.prepare('UPDATE workspace_guest_invite SET revoked_at = ? WHERE session_id = ? AND email = ? AND revoked_at IS NULL').run(now(), sessionId, normEmail(email)).changes;
}

function listSessionsByIds(db, ids) {
  if (!ids.length) return [];
  return db
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM workspace_message m WHERE m.session_id = s.id) AS message_count,
              (SELECT COUNT(*) FROM workspace_run r WHERE r.session_id = s.id AND r.status = 'running') AS running,
              (SELECT COUNT(*) FROM workspace_proposal p WHERE p.session_id = s.id AND p.status = 'pending') AS pending
         FROM workspace_session s WHERE s.id IN (${ids.map(() => '?').join(',')}) ORDER BY s.updated_at DESC`,
    )
    .all(...ids);
}

module.exports = {
  addAttachments,
  attachmentMeta,
  attachmentData,
  getAttachment,
  createGuestInvite, useGuestToken, guestAccess, setGuestAccess, guestSessionIds, listGuests, revokeGuest, listSessionsByIds,
  memberAccess, setMemberAccess, removeMember,
  enqueueInviteEmail, claimPendingInviteEmails, reportInviteEmail, listInviteEmails,
  createSession, getSession, touchSession, listSessions, isMember, addMember, listMembers,
  addMessage, listMessages, startRun, finishRun, failStaleRuns, addStep, endStep, listRuns,
  addProposal, getProposal, listProposals, decideProposal, addArtifact, listArtifacts, getArtifact,
};
