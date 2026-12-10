'use strict';

// Auth-scope rules for the Job resource — same shape as entities/goals/auth.js.
// A business_admin has full CRUD + trigger over Jobs within their own Business;
// an operator can act across every Business (matching the platform-operator role
// used throughout this codebase). Tenant scoping is enforced the same way as Goals:
// a business_id in the request that differs from the session's pin is a 403, never
// silently overridden.

function isOperator(auth) {
  return auth?.role === 'operator';
}

function isAdminOwn(auth) {
  return auth?.role === 'business_admin';
}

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
    return { all: true };
  }
  return { error: 'missing' };
}

function canAccess(auth, jobBusinessId) {
  if (!jobBusinessId) return false;
  if (isOperator(auth)) return true;
  return isAdminOwn(auth) && auth.businessId === jobBusinessId;
}

module.exports = {
  isOperator,
  isAdminOwn,
  resolveWriteBusinessId,
  resolveListBusinessScope,
  canAccess,
};
