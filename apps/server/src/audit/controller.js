'use strict';

// Transport-agnostic handler for the audit-trail read resource. `list(ctx, query)` takes
// `ctx = { db, auth }` plus the parsed query object and returns a plain `{ status, body }` —
// http.js is the only place that touches Node's req/res, matching every other entity
// controller in this codebase (e.g. entities/businesses/controller.js).
//
// Auth gate runs capability-before-tenancy, identical structure to
// entities/users/adminController.js and docs/specs/audit-api-contract.md §2.4:
//   1. no ctx.auth                 -> 401 unauthorized
//   2. not an audit reader         -> 403 forbidden   (standard_user lands here)
//   3. tenancy:
//        operator      -> platform-wide, optionally narrowed by business_id(s) filter
//        business_admin -> forced WHERE business_id = own; a foreign business_id(s) -> 403
//   4. remaining filters validated + AND-combined onto the resolved scope.
//
// This module exports a single read function — no create/update/delete exists here, so the
// resource is read-only at the module surface, not just at the route (docs/specs/audit-api-contract.md §6).

const repository = require('./repository');
const auth = require('./auth');
const { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES } = require('./enums');

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

function errorResponse(status, code, message, fieldErrors) {
  return {
    status,
    body: {
      error: {
        code,
        message,
        ...(fieldErrors && fieldErrors.length ? { field_errors: fieldErrors } : {}),
      },
    },
  };
}

function requireAuth(ctx) {
  if (!ctx.auth || !ctx.auth.role || !ctx.auth.userId) {
    return errorResponse(401, 'unauthorized', 'No or invalid session.');
  }
  return null;
}

function parseLimit(rawLimit) {
  if (rawLimit === undefined) return DEFAULT_LIMIT;
  const n = Number(rawLimit);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) return null;
  return n;
}

// Accepts an epoch-ms integer (as a number or an all-digits string) or an ISO-8601 string,
// normalizing either to an epoch-ms integer (docs/specs/audit-api-contract.md §3). Returns
// { value } on success or { error: true } if unparseable.
function parseTimestamp(raw) {
  if (raw === undefined || raw === null || raw === '') return { value: undefined };
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { value: Math.trunc(raw) } : { error: true };
  }
  if (typeof raw === 'string') {
    if (/^-?\d+$/.test(raw.trim())) return { value: parseInt(raw.trim(), 10) };
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? { error: true } : { value: ms };
  }
  return { error: true };
}

// Normalizes the business_id / business_ids params into a flat array of requested ids.
// business_ids may arrive as a single value or an array (repeated query param).
function requestedBusinessIds(query) {
  const ids = [];
  if (query.business_id !== undefined && query.business_id !== null && query.business_id !== '') {
    ids.push(query.business_id);
  }
  if (query.business_ids !== undefined && query.business_ids !== null && query.business_ids !== '') {
    if (Array.isArray(query.business_ids)) ids.push(...query.business_ids.filter((v) => v !== ''));
    else ids.push(query.business_ids);
  }
  return ids;
}

// GET /api/v1/audit-log — the only route on this resource.
function list(ctx, query = {}) {
  // 1. authentication
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;

  // 2. capability — standard_user (and any non-reader) is denied before any tenancy work.
  if (!auth.isAuditReader(ctx.auth)) {
    return errorResponse(
      403,
      'forbidden',
      'Only a Business Admin or Platform Operator may view the audit trail.'
    );
  }

  // 3. tenancy — resolve the business scope from the session, never from client input.
  const requestedIds = requestedBusinessIds(query);
  const scope = {}; // { businessId } | { businessIds } | {} (operator, platform-wide)
  if (auth.isOperator(ctx.auth)) {
    // An operator naming any business_id(s) is always in-scope — narrow to them.
    if (requestedIds.length === 1) scope.businessId = requestedIds[0];
    else if (requestedIds.length > 1) scope.businessIds = requestedIds;
  } else {
    // business_admin: pinned to their own business. Any named id other than their own -> 403.
    const own = auth.scopeBusinessId(ctx.auth);
    if (!own) {
      return errorResponse(403, 'business_scope_required', 'No business scope on this session.');
    }
    for (const requested of requestedIds) {
      if (requested !== own) {
        return errorResponse(403, 'forbidden', "business_id must match the caller's own Business.");
      }
    }
    scope.businessId = own;
  }

  // 4. remaining filter validation (400 for limit bounds, 422 for the rest).
  const limit = parseLimit(query.limit);
  if (limit === null) {
    return errorResponse(400, 'validation_error', 'limit must be an integer between 1 and 200.');
  }

  const fieldErrors = [];
  if (query.entity_type !== undefined && !AUDIT_ENTITY_TYPES.includes(query.entity_type)) {
    fieldErrors.push({
      field: 'entity_type',
      reason: `must be one of: ${AUDIT_ENTITY_TYPES.join(', ')}`,
    });
  }
  if (query.action !== undefined && !AUDIT_ACTIONS.includes(query.action)) {
    fieldErrors.push({ field: 'action', reason: `must be one of: ${AUDIT_ACTIONS.join(', ')}` });
  }

  const fromParsed = parseTimestamp(query.from);
  if (fromParsed.error) fieldErrors.push({ field: 'from', reason: 'must be epoch-ms or ISO-8601' });
  const toParsed = parseTimestamp(query.to);
  if (toParsed.error) fieldErrors.push({ field: 'to', reason: 'must be epoch-ms or ISO-8601' });

  if (
    !fromParsed.error &&
    !toParsed.error &&
    fromParsed.value !== undefined &&
    toParsed.value !== undefined &&
    toParsed.value < fromParsed.value
  ) {
    fieldErrors.push({ field: 'to', reason: 'must not be earlier than from' });
  }

  let cursor;
  if (query.cursor !== undefined && query.cursor !== '') {
    if (repository.decodeCursor(query.cursor) === null) {
      fieldErrors.push({ field: 'cursor', reason: 'malformed or tampered cursor' });
    } else {
      cursor = query.cursor;
    }
  }

  if (fieldErrors.length) {
    return errorResponse(422, 'validation_error', 'One or more filters are invalid.', fieldErrors);
  }

  const { data, totalCount, nextCursor } = repository.list(ctx.db, {
    ...scope,
    actorUserId: query.actor_user_id,
    entityId: query.entity_id,
    entityType: query.entity_type,
    action: query.action,
    from: fromParsed.value,
    to: toParsed.value,
    limit,
    cursor,
  });

  return {
    status: 200,
    body: { data, page: { limit, next_cursor: nextCursor, total_count: totalCount } },
  };
}

module.exports = { list, errorResponse };
