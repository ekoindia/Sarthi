'use strict';

const passwordPolicy = require('./passwordPolicy');

// Credential-verified session controller: the logic behind POST /api/v1/login,
// GET /api/v1/session, POST /api/v1/logout (docs/auth-session-contract.md §2–§4,
// docs/server-auth-design.md §4–§5). Pure functions returning { status, body, cookie? } —
// the http adapter turns those into a response + Set-Cookie header.
//
// SECURITY INVARIANT (the whole point of this module): role and businessId come ONLY from
// the stored user row, NEVER from the request body. body.role / body.businessId / body.userId
// are not read at all — that is the client-trusting defect this replaces.

const crypto = require('node:crypto');
const auth = require('../../auth');
const password = require('./password');
const repository = require('./repository');

// One byte-identical 401 body for both unknown-email and wrong-password (contract §2) so the
// endpoint cannot be used to enumerate registered emails.
const INVALID_CREDENTIALS = {
  status: 401,
  body: { error: { code: 'invalid_credentials', message: 'Incorrect email or password.' } },
};

// A real scrypt hash of a throwaway value, computed once. login() always runs a verify —
// against this when no user row exists — so unknown-email and wrong-password take the same
// time and return the same response (no timing/response oracle).
const DUMMY_HASH = password.hash(crypto.randomBytes(16).toString('hex'));

// Guessing against ONE account is paused for a while after too many misses, whichever addresses the guesses come from (the per-address
// rate limit alone does not stop that). The count is by the name typed, known or not, and the pause answers the same way either way,
// so it reveals nothing about which accounts exist. A correct sign-in clears the count. The pause is short on purpose: it also lets
// someone lock a victim out briefly, which is the price of stopping slow guessing.
const LOCK_AFTER = 8;
const LOCK_WINDOW_MS = 15 * 60_000;
const TOO_MANY = {
  status: 429,
  body: { error: { code: 'too_many_attempts', message: 'Too many wrong attempts for this account. Please wait 15 minutes and try again.' } },
};

function recentFailures(db, account, now) {
  return db.prepare('SELECT COUNT(*) AS n FROM login_attempt WHERE account = ? AND at > ?').get(account, now - LOCK_WINDOW_MS).n;
}

// POST /api/v1/login
function login(ctx, body) {
  const email = body && body.email;
  const pw = body && body.password;
  if (typeof email !== 'string' || typeof pw !== 'string' || email === '' || pw === '') {
    return {
      status: 400,
      body: { error: { code: 'bad_request', message: 'email and password are required.' } },
    };
  }

  const account = email.trim().toLowerCase().slice(0, 200);
  const now = Date.now();
  if (recentFailures(ctx.db, account, now) >= LOCK_AFTER) return TOO_MANY;

  // An RM signs in with their name as username; anything containing '@' is an email.
  const row = repository.findByEmail(ctx.db, email.toLowerCase()) || (email.includes('@') ? undefined : repository.findRmByName(ctx.db, email));
  // Always verify (dummy when no row) — keeps the two failure cases indistinguishable.
  const ok = password.verify(pw, row ? row.password_hash : DUMMY_HASH);
  // A deactivated user's row exists and may verify — still rejected, with the SAME
  // 401 invalid_credentials as wrong-password/unknown-email (never a distinguishable
  // "disabled" error — docs/data-model-users.md §1.4, anti-enumeration). The real verify
  // above already ran regardless of status, so this adds no timing signal.
  if (!row || !ok || row.status !== 'active') {
    ctx.db.prepare('INSERT INTO login_attempt (account, at) VALUES (?, ?)').run(account, now);
    ctx.db.prepare('DELETE FROM login_attempt WHERE at < ?').run(now - 24 * 3600e3);
    return INVALID_CREDENTIALS;
  }
  ctx.db.prepare('DELETE FROM login_attempt WHERE account = ?').run(account);

  // role + businessId come from the STORED ROW only. A stored admin row with NULL business_id
  // is a seed/data-integrity bug: createSession throws → 500 via the http catch, never a
  // silently widened scope (contract §2 last paragraph).
  const { actor, cookie } = auth.createSession({
    role: row.role,
    businessId: row.business_id,
    userId: row.id,
  });
  return { status: 200, body: { actor }, cookie };
}

// GET /api/v1/session — always 200, never 401. Answers "who, if anyone, is logged in?".
// ctx.auth was resolved upstream by auth.attachAuth (verified signature + non-expired exp);
// absent/invalid/expired cookie => ctx.auth is undefined => { actor: null }.
function session(ctx) {
  if (!ctx.auth) return { status: 200, body: { actor: null } };
  // the flag is added only when it is set, so every other session reads exactly as before
  return { status: 200, body: { actor: mustChange(ctx.db, ctx.auth.userId) ? { ...ctx.auth, mustChangePassword: true } : ctx.auth } };
}

function mustChange(db, userId) {
  try { const r = db.prepare('SELECT must_change_password AS m FROM user WHERE id = ?').get(userId); return Boolean(r && r.m); } catch { return false; }
}

// POST /api/v1/password  { current, next } — the signed-in person changes their own password. Clears the first-sign-in flag.
function changePassword(ctx, body) {
  const a = ctx.auth;
  if (!a || !a.userId || String(a.userId).startsWith('guest:')) return { status: 401, body: { error: { code: 'unauthorized', message: 'Sign in first.' } } };
  const row = repository.findById(ctx.db, a.userId);
  const cur = body && typeof body.current === 'string' ? body.current : '';
  const next = body && typeof body.next === 'string' ? body.next : '';
  const full = row ? ctx.db.prepare('SELECT password_hash FROM user WHERE id = ?').get(a.userId) : null;
  if (!row || !full || !password.verify(cur, full.password_hash)) return { status: 403, body: { error: { code: 'wrong_password', message: 'The current password is not right.' } } };
  const problem = passwordPolicy.check(next, { email: row.email });
  if (problem) return { status: 422, body: { error: { code: 'weak_password', message: `The new password ${problem}.` } } };
  if (password.verify(next, full.password_hash)) return { status: 422, body: { error: { code: 'same_password', message: 'Choose a password different from the one you were given.' } } };
  ctx.db.prepare('UPDATE user SET password_hash = ?, must_change_password = 0, updated_at = ?, updated_by = ? WHERE id = ?').run(password.hash(next), Date.now(), a.userId, a.userId);
  return { status: 200, body: { ok: true } };
}

// POST /api/v1/logout — idempotent, no auth required, no error case. Clears the client cookie.
function logout() {
  return {
    status: 200,
    body: { ok: true },
    cookie: `${auth.COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0`,
  };
}

module.exports = { login, session, logout, changePassword, mustChange };
