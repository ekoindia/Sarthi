'use strict';

// Auth-scope rules for the Goal resource, per docs/specs/api-contract.md §0.2/§4.
//
// This module does NOT authenticate — it assumes an upstream session layer (owned by
// another track) has already resolved the caller and attached the result as
// `req.auth = { role: 'operator' | 'business_admin', businessId: string|null, userId }`
// before delegating to this entity's router. A request with no `req.auth` at all is
// treated as unauthenticated (401) by the http layer, not here.
//
// Unlike Business (whose admin:own is restricted to a handful of non-identity
// fields), a Business Admin has full read/write CRUD over Goals within their own
// Business (api-contract §4's Auth scope column is `operator, admin:own` on every
// route, no field restriction) — the only admin:own constraint is tenant scoping:
// a `business_id` in the request that differs from the session's pin is rejected
// `403`, never silently overridden or ignored (§0.2).

function isOperator(auth) {
  return auth?.role === 'operator';
}

function isAdminOwn(auth) {
  return auth?.role === 'business_admin';
}

// Resolves the effective `business_id` a write (create) must be scoped to. Returns
// `{ businessId }` on success or `{ error: 'missing' | 'mismatch' }`:
// - operator: must supply `business_id` explicitly (no implicit "all" for a write).
// - admin:own: business_id is implicit; a supplied value that differs is a mismatch.
function resolveWriteBusinessId(auth, bodyBusinessId) {
  if (isAdminOwn(auth)) {
    if (bodyBusinessId != null && bodyBusinessId !== auth.businessId) {
      return { error: 'mismatch' };
    }
    return { businessId: auth.businessId };
  }
  if (isOperator(auth)) {
    if (!bodyBusinessId) return { error: 'missing' };
    return { businessId: bodyBusinessId };
  }
  return { error: 'missing' };
}

// GET /goals: operator must pass business_id/business_ids (or the literal
// business_ids=all, expanded server-side, api-contract §0.2); admin:own is always
// pinned to their own Business regardless of what's in the query.
function resolveListBusinessScope(auth, query) {
  if (isAdminOwn(auth)) {
    return { businessIds: [auth.businessId] };
  }
  if (isOperator(auth)) {
    if (query.business_id) return { businessIds: [query.business_id] };
    if (query.business_ids === 'all') return { all: true };
    if (query.business_ids) {
      const list = Array.isArray(query.business_ids) ? query.business_ids : [query.business_ids];
      return { businessIds: list };
    }
    return { error: 'missing' };
  }
  return { error: 'missing' };
}

// A caller may read/act on a Goal iff it's in their tenant scope: operator always;
// admin:own only when the Goal's own business_id matches their pin. `goalBusinessId`
// is `null`/`undefined` when the Goal doesn't exist, in which case this is false too
// (existence outside scope must not be confirmed, §0.2).
function canAccess(auth, goalBusinessId) {
  if (!goalBusinessId) return false;
  if (isOperator(auth)) return true;
  return isAdminOwn(auth) && auth.businessId === goalBusinessId;
}

module.exports = {
  isOperator,
  isAdminOwn,
  resolveWriteBusinessId,
  resolveListBusinessScope,
  canAccess,
};
