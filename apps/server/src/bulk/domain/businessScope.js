'use strict';

// Every non-Business bulk upload is scoped to exactly one Business for the whole file
// (functional-spec §2.1 "Business is selected once for the whole file via the upload
// UI, not per-row"; api-contract §6 `business_id` is a single multipart field per
// upload). data-model §4's per-row `business_ref` column is honored as an optional
// consistency check against that single scope, not as a way to span Businesses in one
// file: if present, it must name the same Business the upload was scoped to.
//
// context: { businessId: string (required), businessExternalRef?: string }
function checkBusinessRefMatchesScope(raw, context) {
  const ref = (raw.business_ref || '').trim();
  if (!ref) return { ok: true };
  if (context.businessExternalRef && ref !== context.businessExternalRef) {
    return {
      ok: false,
      error: `business_ref '${ref}' does not match this upload's Business ('${context.businessExternalRef}')`,
    };
  }
  return { ok: true };
}

// Deny-by-default tenancy gate for every NON-Business bulk entity (goal,
// micro_entrepreneur, product_activity, progress_event): the upload MUST be pinned to a
// single Business before any row is validated or committed. An absent/blank scope is a
// hard failure — it never degrades to "all Businesses". This is the bulk-import mirror of
// the agent router's `resolveScopeBusinessId` deny-by-default rule
// (docs/architecture/security-scope-isolation.md §5 T2: "null must never mean all"), applied at the
// row-validation layer so no bulk surface can ever run unscoped, even if a caller forgets
// to resolve the scope first (defense-in-depth against the same class of bug CC4 forbids).
//
// context: { businessId: string (required), ... }
function requireBusinessScope(context) {
  const businessId = context && context.businessId;
  if (businessId === undefined || businessId === null || String(businessId).trim() === '') {
    return {
      ok: false,
      error: 'business scope is required for this upload — an unscoped bulk upload is rejected, never applied platform-wide',
    };
  }
  return { ok: true };
}

module.exports = { checkBusinessRefMatchesScope, requireBusinessScope };
