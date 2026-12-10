'use strict';

// Transport-agnostic handlers for the users-management (Team) resource — Change A:
// a business admin can create/list/deactivate/reactivate users in their own business.
// No role-change endpoint, no hard delete (out of scope for this change — see
// docs/api-authz-users.md §7). Each function takes `ctx = { db, auth }` and returns a
// plain `{ status, body }`, matching every other entity controller in this codebase
// (e.g. entities/businesses/controller.js) so http.js is the only place touching req/res.
//
// Every handler runs capability-before-tenancy (docs/api-authz-users.md §2.2):
//   1. no req.auth                          -> 401
//   2. req.auth.role !== 'business_admin'   -> 403   (standard_user AND operator land here)
//   3. businessId = req.auth.businessId always (never client input)
//   4. a client-named business_id that differs from it -> 403
//   5. the query/write is scoped by that businessId — structurally, not by an
//      afterthought filter.

const crypto = require('node:crypto');
const repository = require('./repository');
const password = require('./password');
const adminAuth = require('./adminAuth');

const passwordPolicy = require('./passwordPolicy');
const MIN_PASSWORD_LENGTH = passwordPolicy.MIN_LENGTH;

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

// Capability check — denies BEFORE any tenancy resolution, so "it's my own business" is
// never a workaround for a standard_user or an operator (docs/api-authz-users.md §2.2/§3).
function requireBusinessAdmin(ctx) {
  if (!adminAuth.isBusinessAdmin(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Business Admin may manage users.');
  }
  return null;
}

// A client-named business_id (body field or query param) that differs from the caller's
// own session business is refused outright — never silently ignored, never redirected to
// the caller's own business (docs/api-authz-users.md §3 Guard 2).
function rejectForeignBusinessId(callerBusinessId, requested) {
  if (requested !== undefined && requested !== null && requested !== '' && requested !== callerBusinessId) {
    return errorResponse(403, 'forbidden', "business_id must match the caller's own Business.");
  }
  return null;
}

// Never includes password/password_hash — not stripped after the fact, never selected
// (repository.listByBusiness/findById never fetch the column either).
function serializeUser(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    role: row.role,
    email: row.email,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// GET /api/v1/users — list every user (any status) in the caller's own business.
function list(ctx, query = {}) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireBusinessAdmin(ctx);
  if (capErr) return capErr;

  const businessId = adminAuth.scopeBusinessId(ctx.auth);
  if (!businessId) return errorResponse(403, 'business_scope_required', 'No business scope on this session.');

  const foreignErr = rejectForeignBusinessId(businessId, query.business_id);
  if (foreignErr) return foreignErr;

  const rows = repository.listByBusiness(ctx.db, businessId);
  return { status: 200, body: { users: rows.map(serializeUser) } };
}

// POST /api/v1/users — create a user (email, role, initial password) in the caller's
// own business. role is restricted to {business_admin, standard_user} — 'operator' (or
// any other value) is rejected server-side, never silently downgraded or accepted.
function create(ctx, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireBusinessAdmin(ctx);
  if (capErr) return capErr;

  const businessId = adminAuth.scopeBusinessId(ctx.auth);
  if (!businessId) return errorResponse(403, 'business_scope_required', 'No business scope on this session.');

  const foreignErr = rejectForeignBusinessId(businessId, body && body.business_id);
  if (foreignErr) return foreignErr;

  const email = body && typeof body.email === 'string' ? body.email.trim() : '';
  const pw = body && typeof body.password === 'string' ? body.password : '';
  const role = body && body.role;

  const fieldErrors = [];
  if (!email) fieldErrors.push({ field: 'email', reason: 'required' });
  if (!pw) {
    fieldErrors.push({ field: 'password', reason: 'required' });
  } else {
    const problem = passwordPolicy.check(pw, { email });
    if (problem) fieldErrors.push({ field: 'password', reason: problem });
  }
  // Server-constructed allowlist — 'operator' (or any bogus/array/case-variant value)
  // can never pass, regardless of payload shape (docs/api-authz-users.md §3 Guard 1).
  if (!adminAuth.assignableRoles().includes(role)) {
    fieldErrors.push({ field: 'role', reason: `must be one of: ${adminAuth.assignableRoles().join(', ')}` });
  }
  if (fieldErrors.length) {
    return errorResponse(422, 'invalid_role_or_field', 'One or more fields are invalid.', fieldErrors);
  }

  // Platform-wide unique email (idx_user_email, unchanged) — a non-enumerating message,
  // never distinguishing "taken by this business" vs "taken by another" (docs/data-model-users.md §1.3).
  if (repository.findByEmail(ctx.db, email)) {
    return errorResponse(409, 'email_taken', "That email can't be used.");
  }

  const row = repository.create(ctx.db, {
    id: crypto.randomUUID(),
    businessId,
    role,
    email,
    passwordHash: password.hash(pw),
    actorId: ctx.auth.userId,
    // Actor role drives audit capture (M1) inside the same transaction as the INSERT.
    actorRole: ctx.auth.role,
  });
  // the person, not the admin, chooses the password they will keep: they must set their own at the first sign-in
  ctx.db.prepare('UPDATE user SET must_change_password = 1 WHERE id = ?').run(row.id);
  return { status: 201, body: { user: serializeUser(row) } };
}

// Shared by deactivate/reactivate — both are `PATCH /api/v1/users/:id { status }`.
function applyStatusChange(ctx, id, targetStatus) {
  const businessId = adminAuth.scopeBusinessId(ctx.auth);
  if (!businessId) return errorResponse(403, 'business_scope_required', 'No business scope on this session.');
  if (!id) return errorResponse(404, 'not_found', 'No such user.');

  const requiredCurrent = targetStatus === 'deactivated' ? 'active' : 'deactivated';
  const result = repository.changeStatus(ctx.db, {
    id,
    businessId,
    actorId: ctx.auth.userId,
    // Actor role drives audit capture (M2/M3) inside the status-change transaction.
    actorRole: ctx.auth.role,
    targetStatus,
    requiredCurrent,
  });

  if (result.outcome === 'last_admin') {
    return errorResponse(409, 'last_admin', 'A business must keep at least one active admin — activate or add another admin first.');
  }
  // A foreign-business id, an unknown id, or an id already in the target state all land
  // here as one indistinguishable 404 — existence is never confirmed cross-tenant
  // (mirrors entities/businesses/auth.js#canReadId).
  if (result.outcome === 'not_found') {
    return errorResponse(404, 'not_found', 'No such user.');
  }
  return { status: 200, body: { user: serializeUser(result.row) } };
}

// PATCH /api/v1/users/:id { status: 'deactivated' | 'active' } — deactivate/reactivate.
// No other field is accepted on this route (no role-change, no hard delete — §7).
function patch(ctx, id, body) {
  const authErr = requireAuth(ctx);
  if (authErr) return authErr;
  const capErr = requireBusinessAdmin(ctx);
  if (capErr) return capErr;

  const status = body && body.status;
  if (status !== 'active' && status !== 'deactivated') {
    return errorResponse(422, 'validation_error', 'status must be "active" or "deactivated".');
  }
  return applyStatusChange(ctx, id, status);
}

module.exports = { list, create, patch };
