'use strict';

// Server-side auth/tenant-scoping for this entity's routes, per api-contract §0.2 and
// functional-spec §9. No login/SSO system exists yet in this repo (PRD §11.2 item 7,
// open question) — but per docs/architecture/security-review.md Finding 3 ("client Session must be
// treated as advisory only... enforce authorization and business-scoping server-side"),
// this module never trusts the client and never defaults to operator/all-access when no
// role is presented; an absent/unrecognized role is 401, full stop.
//
// Wiring in the real app (once S1/auth lands): have the real session middleware set
// `req.actor = { role, businessId }` before this router runs; that's read first, below.
// Until then, `x-role` / `x-business-id` headers are accepted as an explicit, opt-in
// dev/test shim (never a silent default) so this module is runtime-testable today.

const ROLES = ['operator', 'business_admin'];

function resolveActor(req) {
  if (req.actor && ROLES.includes(req.actor.role)) return req.actor;

  const headers = req.headers || {};
  const role = headers['x-role'];
  if (!role || !ROLES.includes(role)) return null;
  const userId = headers['x-user-id'] ? String(headers['x-user-id']) : 'unknown';
  if (role === 'business_admin') {
    const businessId = headers['x-business-id'];
    if (!businessId) return null; // an admin session must be pinned to a Business
    return { role, businessId: String(businessId), userId };
  }
  return { role, businessId: null, userId };
}

function unauthorized() {
  return { ok: false, status: 401, code: 'unauthorized', message: 'No/invalid/expired session.' };
}

function forbidden(message) {
  return { ok: false, status: 403, code: 'forbidden', message };
}

// query: { business_id?, business_ids? (array | 'all') }
function scopeForList(actor, query) {
  if (!actor) return unauthorized();

  if (actor.role === 'business_admin') {
    if (query.business_id && query.business_id !== actor.businessId) return forbidden('business_id does not match the caller\'s Business.');
    if (query.business_ids && query.business_ids.some((id) => id !== actor.businessId)) {
      return forbidden('business_ids may not include a Business other than the caller\'s own.');
    }
    return { ok: true, businessIds: [actor.businessId], all: false };
  }

  // operator
  if (query.business_ids && query.business_ids.length === 1 && query.business_ids[0] === 'all') {
    return { ok: true, businessIds: null, all: true };
  }
  if (query.business_ids && query.business_ids.length) return { ok: true, businessIds: query.business_ids, all: false };
  if (query.business_id) return { ok: true, businessIds: [query.business_id], all: false };
  return {
    ok: false,
    status: 422,
    code: 'validation_error',
    message: 'business_id or business_ids (or business_ids=all) is required for an Operator list.',
    field_errors: [{ field: 'business_id', reason: 'required' }],
  };
}

// bodyBusinessId: business_id present in a POST body (undefined if omitted).
function scopeForCreate(actor, bodyBusinessId) {
  if (!actor) return unauthorized();

  if (actor.role === 'business_admin') {
    if (bodyBusinessId && bodyBusinessId !== actor.businessId) return forbidden('business_id does not match the caller\'s Business.');
    return { ok: true, businessId: actor.businessId };
  }

  // operator
  if (!bodyBusinessId) {
    return {
      ok: false,
      status: 422,
      code: 'validation_error',
      message: 'business_id is required.',
      field_errors: [{ field: 'business_id', reason: 'required' }],
    };
  }
  return { ok: true, businessId: bodyBusinessId };
}

// row: an existing micro_entrepreneur row (or null if not found at all).
// Tenant existence is never confirmed to an out-of-scope Admin (api-contract §0.2) —
// a mismatched Business returns the same 404 as a genuinely missing id.
function scopeForRow(actor, row) {
  if (!actor) return unauthorized();
  if (!row) return { ok: false, status: 404, code: 'not_found', message: 'No such resource.' };
  if (actor.role === 'business_admin' && row.business_id !== actor.businessId) {
    return { ok: false, status: 404, code: 'not_found', message: 'No such resource.' };
  }
  return { ok: true };
}

module.exports = { resolveActor, scopeForList, scopeForCreate, scopeForRow };
