'use strict';

// Auth-scope rules for the audit-trail read resource (docs/specs/audit-api-contract.md §2.2).
// Mirrors entities/users/adminAuth.js and settings/auth.js exactly: a small, dedicated,
// unit-testable module the controller calls — no ad-hoc `if (role === …)` inline.
//
// This module does NOT authenticate. It assumes the upstream session layer
// (apps/server/src/auth.js#attachAuth, owned by another track) has already resolved the caller
// and attached `req.auth = { role, businessId, userId }` before this resource's controller
// runs. A request with no `req.auth` is treated as unauthenticated (401) by the controller,
// not here.

// The two roles permitted to read the audit trail. `standard_user` is excluded entirely —
// docs/product/audit-trail-prd.md §4.2 FR7 ("at minimum this must exclude standard_user"). An
// operator reads platform-wide; a business_admin is pinned to their own business (see
// scopeBusinessId + the controller's tenancy gate).
function isAuditReader(auth) {
  return auth?.role === 'operator' || auth?.role === 'business_admin';
}

function isOperator(auth) {
  return auth?.role === 'operator';
}

// Tenancy anchor for a business_admin caller — ALWAYS their own session business, never
// client input. Meaningless (unused) for an operator caller, whose scope is platform-wide.
function scopeBusinessId(auth) {
  return auth && auth.businessId;
}

module.exports = { isAuditReader, isOperator, scopeBusinessId };
