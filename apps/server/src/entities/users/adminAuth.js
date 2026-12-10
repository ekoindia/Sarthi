'use strict';

// Auth-scope rules for the users-management (Team) resource — Change A, backend-only.
// Mirrors entities/businesses/auth.js exactly: a small, dedicated, unit-testable module
// the handlers call; no ad-hoc `if (role === …)` inline in a controller.
//
// This module does NOT authenticate — it assumes an upstream session layer
// (apps/server/src/auth.js#attachAuth) has already resolved the caller and attached the result
// as `req.auth = { role, businessId, userId }` before this resource's handlers run. A
// request with no `req.auth` at all is treated as unauthenticated (401) by the controller,
// not here (docs/specs/api-authz-users.md §2).

// The ONLY role permitted on this resource. `operator` and `standard_user` both get 403 —
// this change adds no operator-facing cross-business roster (roles-permissions-matrix.md
// row A11) and a standard_user has no user-management capability at all (rule 4).
function isBusinessAdmin(auth) {
  return auth?.role === 'business_admin';
}

// Tenancy anchor — ALWAYS the caller's own session business, never client input
// (body/query). A business_admin session is always pinned to exactly one business at
// mint time (auth.js#createSession), so there is no "unpinned business admin" state.
function scopeBusinessId(auth) {
  return auth && auth.businessId;
}

// Server-constructed allowlist for the `role` field on create. Never includes 'operator' —
// a business_admin can never cause any user to hold the operator role, from any payload
// shape (docs/product/prd-user-access-management.md §4.2).
function assignableRoles() {
  return ['business_admin', 'standard_user'];
}

module.exports = { isBusinessAdmin, scopeBusinessId, assignableRoles };
