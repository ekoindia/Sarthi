'use strict';

// Signed-cookie session for the assembled app. This is the session layer the entity
// modules assume exists: it resolves the caller and attaches `req.auth`/`req.actor`
// (the same object) as `{ role, businessId, userId }` before any entity router runs.
//
// Per docs/security-review.md Finding 3, the server NEVER defaults to operator/all-
// access: a request with no valid session cookie gets no auth attached, so entity
// routers return 401. A session is only established by POST /api/login, which mints
// an HMAC-signed cookie (SESSION_SECRET) that the client cannot forge.

const crypto = require('node:crypto');
const { config } = require('./config');

const COOKIE_NAME = 'session';
// 'workspace_guest': invited into one Workspace conversation by email, with no TARA login (see workspace/ + guestGate.js).
const ROLES = ['operator', 'business_admin', 'standard_user', 'rm', 'workspace_guest'];
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000; // 604800s — matches the cookie Max-Age below.

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sign(payloadStr) {
  return crypto.createHmac('sha256', config.sessionSecret).update(payloadStr).digest('base64url');
}

// Returns a Set-Cookie value carrying a signed session, or throws on invalid input.
function createSession({ role, businessId, userId }) {
  if (!ROLES.includes(role)) throw new Error('invalid role');
  // Every business-scoped role (business_admin, standard_user) must be pinned to a
  // business at session-mint — only 'operator' is ever exempt from this (docs/data-model-users.md
  // §1.2's (role, business_id) invariant, mirrored here at the session layer).
  if (role !== 'operator' && !businessId) throw new Error(`${role} requires businessId`);
  // iat/exp bound the token's lifetime SERVER-SIDE. Without them a correctly-signed cookie
  // is valid forever (Max-Age is only a client hint); resolveActor rejects an expired/absent
  // exp so a leaked cookie stops resolving after the TTL (docs/auth-session-contract.md §5).
  const iat = Date.now();
  const payload = {
    role,
    businessId: role === 'operator' ? null : String(businessId),
    userId: String(userId || 'u_' + role),
    iat,
    exp: iat + SESSION_TTL_MS,
  };
  const encoded = b64url(JSON.stringify(payload));
  const token = encoded + '.' + sign(encoded);
  // The cookie payload carries iat/exp, but the ACTOR surface is exactly the three fields
  // every downstream reader consumes (docs/auth-session-contract.md §6) — never iat/exp.
  const actor = { role: payload.role, businessId: payload.businessId, userId: payload.userId };
  return { actor, cookie: `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` };
}

function parseCookies(req) {
  const header = req.headers && req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

// Verifies the session cookie and returns the actor, or null if absent/tampered.
function resolveActor(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = sign(encoded);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (!ROLES.includes(payload.role)) return null;
    // Expiry: a token with no numeric `exp`, or an `exp` in the past, is rejected exactly
    // like a tampered one (returns null → 401 on protected routes, {actor:null} on /session).
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    // Return the clean actor surface only — iat/exp stay inside the signed cookie and never
    // reach req.auth or any /session response (contract §6).
    return { role: payload.role, businessId: payload.businessId, userId: payload.userId };
  } catch {
    return null;
  }
}

// Middleware: attach the resolved session to both names the entity modules read.
//
// `db` is optional so existing callers/tests that only exercise the signed-cookie mechanics
// (no live-session revocation) keep working unchanged; the assembled app (app.js) always
// passes it. When present, this re-reads the backing `user` row on every request and drops
// the session (treats the caller as unauthenticated) if the row is missing or
// `status !== 'active'` — this is what makes a deactivated user's *existing* cookie stop
// working promptly instead of remaining valid for up to its 7-day TTL
// (docs/api-authz-users.md §6, docs/security-users-change.md R3). Role/businessId are
// re-derived from the row too, so a role change also takes effect on the next request
// rather than only at re-login.
function attachAuth(req, db) {
  const actor = resolveActor(req);
  if (!actor) return;

  // A guest has no user row. Their session counts only while at least one of their invitations is still in force, so removing
  // a guest ends their access at once even though their cookie has not expired.
  if (actor.role === 'workspace_guest') {
    const email = String(actor.userId).startsWith('guest:') ? String(actor.userId).slice(6) : '';
    const stillInvited = db && email && db.prepare('SELECT 1 FROM workspace_guest_invite WHERE email = ? AND revoked_at IS NULL LIMIT 1').get(email);
    if (!stillInvited) return;
    req.auth = actor;
    req.actor = actor;
    return;
  }

  if (db) {
    const row = db
      .prepare('SELECT role, business_id, status FROM user WHERE id = ?')
      .get(actor.userId);
    if (!row || row.status !== 'active') return; // dropped: 401 downstream, {actor:null} on /session
    req.auth = { role: row.role, businessId: row.business_id, userId: actor.userId };
    req.actor = req.auth;
    return;
  }

  req.auth = actor;
  req.actor = actor;
}

module.exports = { createSession, resolveActor, attachAuth, COOKIE_NAME, ROLES };
