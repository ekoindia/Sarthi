'use strict';

// An RM (Relationship Manager) account is a narrow, non-admin login: it may use ONLY
// the RM portal routes (/api/v1/rm/*) — plus login/session/logout, which are served
// before this gate. Many admin endpoints (WhatsApp export with CSP phone numbers, the
// agent/dashboard/settings routers...) scope by the caller's business id alone, and an
// RM's login carries one, so without this single gate an RM who typed an admin URL
// could read or trigger things. Applied once, in front of every other /api/ handler.

const RM_PREFIX = '/api/v1/rm/';

function isBlockedForRm(auth, pathname) {
  if (!auth || auth.role !== 'rm') return false;
  return !String(pathname).startsWith(RM_PREFIX);
}

module.exports = { isBlockedForRm, RM_PREFIX };
