'use strict';

// Auth-scope rules for the Achievement resource, per docs/specs/api-contract.md §0.2/§5.
//
// This module does NOT authenticate — it assumes an upstream session layer (owned by
// another track) has already resolved the caller and attached the result as
// `req.auth = { role: 'operator' | 'business_admin', businessId: string|null, userId }`
// before delegating to this entity's router. A request with no `req.auth` at all is
// treated as unauthenticated (401) by the controller, not here.

function isOperator(auth) {
  return auth?.role === 'operator';
}

function isAdminOwn(auth) {
  return auth?.role === 'business_admin';
}

// GET /achievements: operator may pass business_id/business_ids (or 'all'); admin:own
// is always pinned to their own Business, and a business_id in the request that
// differs from the pin is rejected by the controller before this is consulted.
function listScopeBusinessId(auth) {
  return isAdminOwn(auth) ? auth.businessId : undefined;
}

// Whether `auth` may act on a resource/Goal that belongs to `businessId`. Operators
// may act on any Business; an admin:own may only act within their own pinned Business.
function canAccessBusiness(auth, businessId) {
  if (isOperator(auth)) return true;
  return isAdminOwn(auth) && auth.businessId === businessId;
}

// Historical Correction (`POST /achievements/{id}/corrections`) is Operator-only
// (functional-spec §5.6 AC5, api-contract §5).
function canCorrect(auth) {
  return isOperator(auth);
}

module.exports = { isOperator, isAdminOwn, listScopeBusinessId, canAccessBusiness, canCorrect };
