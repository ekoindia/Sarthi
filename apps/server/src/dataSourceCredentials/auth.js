'use strict';

// Same auth-scope shape as channelSettings/auth.js and entities/jobs/auth.js —
// a business_admin manages their own Business's credentials; an operator may
// manage any Business's.

function isOperator(auth) {
  return auth?.role === 'operator';
}

function isAdminOwn(auth) {
  return auth?.role === 'business_admin';
}

function resolveBusinessId(auth, bodyBusinessId) {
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

module.exports = { isOperator, isAdminOwn, resolveBusinessId };
