'use strict';

// A Workspace guest (someone invited by email, with no TARA login) may use ONLY the Workspace routes — plus session/logout, which are
// served before this gate, and the health check. Everything else (dashboards, agents, exports, settings...) scopes by business id
// alone, and a guest's session carries one, so without this single gate a guest who typed another URL could read it. Applied once,
// in front of every other /api/ handler — the same idea as rmGate.js for RM accounts.

const ALLOWED_PREFIXES = ['/api/v1/workspace/'];
const ALLOWED_EXACT = ['/api/v1/session', '/api/v1/logout', '/api/health'];

function isBlockedForGuest(auth, pathname) {
  if (!auth || auth.role !== 'workspace_guest') return false;
  const p = String(pathname);
  return !(ALLOWED_EXACT.includes(p) || ALLOWED_PREFIXES.some((prefix) => p.startsWith(prefix)));
}

module.exports = { isBlockedForGuest, ALLOWED_PREFIXES, ALLOWED_EXACT };
