'use strict';

// Multi-tenant scoping per docs/specs/api-contract.md §0.2. Auth/session establishment itself
// is out of this track's scope (a separate auth track's job); this module only encodes
// the scoping RULES against whatever the caller's resolved session looks like:
//   auth = { role: 'operator' | 'business_admin', businessId: string|null, userId: string }
// A business_admin's businessId is the pin from session creation and is never taken from
// request input.

const { badRequest, forbidden, notFound } = require('./errors');

function isOperator(auth) {
  return auth && auth.role === 'operator';
}

// GET list: resolves which business_id(s) to filter by.
// query: { business_id, business_ids } as provided on the request.
// Returns businessIds: string[] | null (null = operator explicitly asked for "all").
function resolveListScope(auth, query) {
  if (!auth) throw forbidden('No session');

  if (!isOperator(auth)) {
    if (query.business_id && query.business_id !== auth.businessId) {
      throw forbidden(`business_id '${query.business_id}' is outside your Business scope`);
    }
    return { businessIds: [auth.businessId] };
  }

  const raw = query.business_ids !== undefined ? query.business_ids : query.business_id;
  if (raw === undefined || raw === null || raw === '') {
    throw badRequest(
      'business_id or business_ids is required for an operator list request (pass business_ids=all for a platform-wide view)'
    );
  }
  if (raw === 'all') return { businessIds: null };
  const ids = Array.isArray(raw) ? raw : String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  return { businessIds: ids };
}

// POST/PATCH: resolves the single business_id a write is scoped to.
function resolveWriteBusinessId(auth, body) {
  if (!auth) throw forbidden('No session');

  if (!isOperator(auth)) {
    if (body && body.business_id !== undefined && body.business_id !== null && body.business_id !== auth.businessId) {
      throw forbidden(`business_id '${body.business_id}' is outside your Business scope`);
    }
    return auth.businessId;
  }

  if (!body || !isNonEmptyString(body.business_id)) {
    throw badRequest('business_id is required');
  }
  return body.business_id;
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

// Applies the tenant-hiding rule (api-contract §0.2): a row outside the caller's scope
// does not exist as far as the caller can tell — 404, never 403.
function assertRowInScope(auth, row) {
  if (!row) throw notFound();
  if (!isOperator(auth) && row.business_id !== auth.businessId) {
    throw notFound();
  }
  return row;
}

module.exports = { isOperator, resolveListScope, resolveWriteBusinessId, assertRowInScope };
