'use strict';

// domain/completeness.js — docs/product/changes/JOB-PIPELINE-CHANGE.md §3.1. A pure function of a
// `me_context_snapshot` row plus the owning `micro_entrepreneur` row, over the
// `RequiredContextField` enum (docs/product/changes/API-CONTRACT-CHANGE.md §1.3). Called from two places
// once wired: at refresh time (result persisted on the snapshot) and at gate time (read
// from the snapshot the planner already loaded, so a blocked plan costs zero tokens) —
// both call sites get the identical object back, so the meter, the gate, and the
// dashboard "Blocked" count can never disagree.

const { DEFAULT_REQUIRED_FIELDS, DEFAULT_HARD_REQUIRED_FIELDS } = require('./config');

function isPresent(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

// One field key -> "is it populated" over (snapshot, me). Kept as a single switch so the
// enum's storage mapping lives in exactly one place (mirrors docs/product/changes/DATA-MODEL-CHANGE.md §4's
// "no further reconciliation needed at build time" intent).
function fieldPresent(field, snapshot, me) {
  switch (field) {
    case 'contactable_channel':
      return !!(me && (me.whatsapp_opt_in || me.sms_opt_in || me.email_opt_in || me.call_opt_in));
    case 'location':
      return isPresent(me && (me.geo_state || me.geo_city));
    case 'tier':
      return isPresent(me && me.tier);
    case 'tenure_start':
      return isPresent(me && me.tenure_start);
    case 'current_progress_reading':
      return snapshot && snapshot.current_progress_reading != null;
    case 'prior_progress_reading':
      return snapshot && snapshot.prior_progress_reading != null;
    case 'achievement_state':
      // NULL = not yet determined by any refresh (missing). An explicit `[]` ("checked,
      // zero awards found") counts as present — docs/product/changes/DATA-MODEL-CHANGE.md §1.
      return !!snapshot && Array.isArray(snapshot.awards);
    case 'channel_preference_or_quiet_hours':
      return isPresent(me && (me.preferred_channel || me.quiet_hours));
    default:
      return false;
  }
}

/**
 * check(snapshot, me, opts?) -> { complete, score, total, missing: string[] }
 *
 * - snapshot: a me_context_snapshot-shaped object (or null — treated as "nothing present")
 * - me:       the owning micro_entrepreneur row (or null)
 * - opts.requiredFields:     ordered field list (default: the 8-field enum, config.js)
 * - opts.hardRequiredFields: subset that must be present regardless of the count
 * - opts.threshold:          minimum populated count to pass (default 6)
 *
 * `missing` is ordered exactly as `requiredFields` (stable order for the UI's expandable
 * list — docs/product/changes/API-CONTRACT-CHANGE.md §1.4).
 */
function check(snapshot, me, opts = {}) {
  const requiredFields = opts.requiredFields || DEFAULT_REQUIRED_FIELDS;
  const hardRequiredFields = opts.hardRequiredFields || DEFAULT_HARD_REQUIRED_FIELDS;
  const threshold = opts.threshold != null ? opts.threshold : 6;

  const missing = requiredFields.filter((f) => !fieldPresent(f, snapshot, me));
  const score = requiredFields.length - missing.length;
  const total = requiredFields.length;
  const hardOk = hardRequiredFields.every((f) => !missing.includes(f));
  const complete = score >= threshold && hardOk;

  return { complete, score, total, missing };
}

module.exports = { check, fieldPresent };
