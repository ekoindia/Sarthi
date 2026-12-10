'use strict';

// Auth-scope rules for the Business resource, per docs/specs/api-contract.md §0.2/§1.
//
// This module does NOT authenticate — it assumes an upstream session layer (owned
// by another track) has already resolved the caller and attached the result as
// `req.auth = { role: 'operator' | 'business_admin', businessId: string|null, userId }`
// before delegating to this entity's router. A request with no `req.auth` at all is
// treated as unauthenticated (401) by the http layer, not here.

const { ADMIN_PATCHABLE_FIELDS } = require('./validation');

function isOperator(auth) {
  return auth?.role === 'operator';
}

function isAdminOwn(auth) {
  return auth?.role === 'business_admin';
}

// GET /businesses: operator sees everything (optionally filtered); admin:own's list
// is always pinned to their own Business (a 0-or-1-item list, api-contract §1).
function listScopeBusinessId(auth) {
  return isAdminOwn(auth) ? auth.businessId : undefined;
}

// GET/PATCH/DELETE /businesses/{id}: an admin naming any id other than their own is
// treated as "not found" (existence not confirmed outside tenant scope, §0.2).
function canReadId(auth, id) {
  if (isOperator(auth)) return true;
  return isAdminOwn(auth) && auth.businessId === id;
}

// PATCH field allow-list: operator may set any writable field; admin:own is
// restricted to non-identity fields only. Returns `null` to mean "no restriction".
function patchFieldAllowList(auth) {
  if (isOperator(auth)) return null;
  return ADMIN_PATCHABLE_FIELDS;
}

module.exports = { isOperator, isAdminOwn, listScopeBusinessId, canReadId, patchFieldAllowList };
