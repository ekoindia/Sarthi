'use strict';

// Closes the real gap the business-to-nudge pipeline had: there was no path
// for an operator (platform Super Admin) to create BOTH a new Business AND
// its first business_admin login in one step — a business_admin could only
// ever create MORE logins inside their own already-existing Business
// (entities/users/adminController.js). This is that missing first step,
// reusing every existing validated write path rather than re-implementing
// any of them: businesses.controller.create for the Business itself,
// products.service.createProduct per named product, and users.repository's
// raw create() for the admin login (the SAME primitive
// entities/users/adminController.js calls, just invoked by an operator on
// behalf of a Business that doesn't have an admin yet — that's exactly
// the privilege gap this module exists to cross, not a security hole).

const crypto = require('node:crypto');
const businesses = require('../entities/businesses');
const products = require('../entities/products');
const usersRepository = require('../entities/users/repository');
const password = require('../entities/users/password');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function errorResponse(status, code, message, fieldErrors) {
  return { status, body: { error: { code, message, ...(fieldErrors ? { field_errors: fieldErrors } : {}) } } };
}

function slugify(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const padded = base.length >= 3 ? base : `${base || 'biz'}-co`;
  return padded.slice(0, 32);
}

// Appends a short random suffix until external_ref is free — same idea as any
// "slug already taken" flow; bounded retries so a pathological collision run
// can't loop forever.
function uniqueExternalRef(db, baseSlug, existsFn) {
  if (!existsFn(db, baseSlug)) return baseSlug;
  for (let i = 0; i < 20; i += 1) {
    const suffix = `-${crypto.randomBytes(2).toString('hex')}`;
    const candidate = baseSlug.slice(0, 32 - suffix.length) + suffix;
    if (!existsFn(db, candidate)) return candidate;
  }
  throw new Error('could not derive a unique external_ref');
}

function generatePassword() {
  // 16 random bytes -> a URL-safe string, comfortably over the 8-char
  // minimum entities/users/adminController.js enforces, shown to the
  // caller exactly once (never stored anywhere but the hash).
  return crypto.randomBytes(12).toString('base64url');
}

// create(ctx, body) — body: { name, contact_email, products?: string[] }
// `products`, when given, is a plain list of product/activity names to seed
// as a starting point (kind: 'product', generic count-based metric/unit) —
// editable afterward like any other Product via the normal Entities UI.
function create(ctx, body) {
  if (!ctx.auth) return errorResponse(401, 'unauthorized', 'Authentication required.');
  if (!businesses.auth.isOperator(ctx.auth)) {
    return errorResponse(403, 'forbidden', 'Only a Platform Operator may onboard a new Business.');
  }

  const b = body || {};
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  const contactEmail = typeof b.contact_email === 'string' ? b.contact_email.trim() : '';
  const productNames = Array.isArray(b.products) ? b.products.map((p) => String(p || '').trim()).filter(Boolean) : [];

  const fieldErrors = [];
  if (name.length < 2 || name.length > 120) fieldErrors.push({ field: 'name', reason: 'must be 2-120 characters' });
  if (!EMAIL_RE.test(contactEmail) || contactEmail.length > 254) {
    fieldErrors.push({ field: 'contact_email', reason: 'must be a valid email address' });
  }
  if (fieldErrors.length) return errorResponse(422, 'validation_error', 'One or more fields are invalid.', fieldErrors);

  // Checked BEFORE creating the Business so a taken email never leaves a
  // Business behind with no admin able to log into it.
  if (usersRepository.findByEmail(ctx.db, contactEmail)) {
    return errorResponse(409, 'conflict', `A login for '${contactEmail}' already exists.`, [
      { field: 'contact_email', reason: 'already in use' },
    ]);
  }

  const externalRef = uniqueExternalRef(ctx.db, slugify(name), (db, ref) => businesses.repository.findByExternalRef(db, ref));

  const businessResult = businesses.controller.create(ctx, { external_ref: externalRef, name, contact_email: contactEmail });
  if (businessResult.status !== 201) return businessResult; // bubble whatever the real validation said
  const business = businessResult.body;

  const plainPassword = generatePassword();
  const adminUser = usersRepository.create(ctx.db, {
    id: crypto.randomUUID(),
    businessId: business.id,
    role: 'business_admin',
    email: contactEmail,
    passwordHash: password.hash(plainPassword),
    actorId: ctx.auth.userId,
    actorRole: ctx.auth.role,
  });

  const productsCreated = [];
  const productErrors = [];
  for (const productName of productNames) {
    try {
      const created = products.service.createProduct(ctx.db, ctx.auth, {
        business_id: business.id,
        external_ref: slugify(productName),
        name: productName,
        kind: 'product',
        default_metric: 'txn_count',
        default_unit: 'count',
      });
      productsCreated.push(created);
    } catch (err) {
      productErrors.push({ name: productName, error: err.message });
    }
  }

  return {
    status: 201,
    body: {
      business,
      admin: { id: adminUser.id, email: adminUser.email },
      temporary_password: plainPassword,
      products_created: productsCreated,
      product_errors: productErrors,
    },
  };
}

module.exports = { create };
