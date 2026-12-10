'use strict';

// Same auth-scope shape as entities/jobs/auth.js.

function isOperator(auth) {
  return auth?.role === 'operator';
}

function isAdminOwn(auth) {
  return auth?.role === 'business_admin';
}

function resolveWriteBusinessId(auth, bodyBusinessId) {
  if (isAdminOwn(auth)) {
    if (bodyBusinessId != null && bodyBusinessId !== auth.businessId) return { error: 'mismatch' };
    return { businessId: auth.businessId };
  }
  if (isOperator(auth)) {
    if (!bodyBusinessId) return { error: 'missing' };
    return { businessId: bodyBusinessId };
  }
  return { error: 'missing' };
}

function resolveListBusinessScope(auth, query) {
  if (isAdminOwn(auth)) return { businessIds: [auth.businessId] };
  if (isOperator(auth)) {
    if (query.business_id) return { businessIds: [query.business_id] };
    if (query.business_ids === 'all') return { all: true };
    return { all: true };
  }
  return { error: 'missing' };
}

function canAccess(auth, businessId) {
  if (!businessId) return false;
  if (isOperator(auth)) return true;
  return isAdminOwn(auth) && auth.businessId === businessId;
}

module.exports = { isOperator, isAdminOwn, resolveWriteBusinessId, resolveListBusinessScope, canAccess };
