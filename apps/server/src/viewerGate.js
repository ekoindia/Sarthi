'use strict';

// A view-only login (role 'standard_user', shown as "Leader (view only)") may READ every page of its own business but change nothing.
// Many handlers scope by business id alone and do not look at the role, so this one gate in front of every /api/ handler is what makes the
// login view-only: any request that is not a read is refused, except writing an instruction to an agent (instructions/index.js).
// Login, session and logout are served before this gate. Credentials and the audit trail are not readable at all.

const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const WRITE_ALLOWED = ['/api/v1/instructions'];
const NEVER_READ_PREFIXES = ['/api/v1/data-source-credentials', '/api/v1/audit-log', '/api/v1/settings'];
// reads that change something: downloading an export marks the messages in it as handed over for sending
const SIDE_EFFECT_READS = ['/api/v1/agent/daily-export', '/api/v1/agent/whatsapp-export', '/api/v1/agent/email-export'];

function isBlockedForViewer(auth, method, pathname) {
  if (!auth || auth.role !== 'standard_user') return false;
  const p = String(pathname);
  if (NEVER_READ_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`))) return true;
  if (SIDE_EFFECT_READS.includes(p)) return true;
  if (READ_METHODS.includes(String(method).toUpperCase())) return false;
  return !WRITE_ALLOWED.includes(p);
}

// Most read APIs were written for operators and business admins only, so a leader got 403 on them and saw an empty dashboard. A read that
// passed the gate above is therefore served to the leader as a business admin of their own business: the gate has already refused every
// write, export and credential read, so this only widens what they can SEE. Their own pages keep their real role.
const OWN_ROLE_PATHS = ['/api/v1/me', '/api/v1/instructions', '/api/v1/welcome', '/api/v1/leaders', '/api/v1/users'];

function readerAuth(auth, method, pathname) {
  if (!auth || auth.role !== 'standard_user' || !auth.businessId) return auth;
  if (!READ_METHODS.includes(String(method).toUpperCase())) return auth;
  const p = String(pathname);
  if (OWN_ROLE_PATHS.some((x) => p === x || p.startsWith(`${x}/`))) return auth;
  return { ...auth, role: 'business_admin', viewOnly: true };
}

module.exports = { isBlockedForViewer, readerAuth, OWN_ROLE_PATHS, WRITE_ALLOWED, NEVER_READ_PREFIXES, SIDE_EFFECT_READS };
