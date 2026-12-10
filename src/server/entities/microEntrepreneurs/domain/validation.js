'use strict';

// Field validation/normalization for POST/PATCH /micro-entrepreneurs, per
// docs/data-model.md §1.2, docs/api-contract.md §2/§0.7 (JSON Merge Patch), and the
// cross-field rule in api-contract §2 ("422 if phone_e164 is cleared while an opt-in
// channel that needs it stays true").

const { isBlank, isValidDate, isValidEmail, isValidE164, normalizeEnumValue } = require('./validationHelpers');
const { MEStatus, Channel } = require('./enums');

const SKIP = Symbol('skip'); // PATCH: field omitted from the body -> leave unchanged.

// Boolean opt-in columns are `NOT NULL DEFAULT 0` in migrations/0002 (a real SQL NULL
// is never stored) — a JSON `null` on one of these is honored as "reset to false" (the
// column default), which is how api-contract §2's `call_opt_in: null` example clears an
// opt-in while data-model §1.2 still types the column as a non-nullable Bool.
const BOOL_OPT_IN_FIELDS = ['whatsapp_opt_in', 'sms_opt_in', 'email_opt_in', 'call_opt_in'];
// Truly nullable columns (schema allows SQL NULL) — JSON `null` clears to NULL.
const NULLABLE_STRING_FIELDS = ['phone_e164', 'email', 'preferred_channel', 'preferred_language', 'tenure_start', 'geo_state', 'geo_city', 'tier', 'rm_name', 'dc_name', 'latest_achievement_summary', 'latest_achievement_at', 'awards'];

function fieldError(errors, field, reason) {
  errors.push({ field, reason });
}

function resolveField(body, field, { isCreate, nullable, parse, errors }) {
  const has = Object.prototype.hasOwnProperty.call(body, field);
  if (!has) return SKIP; // omitted: create -> DB default; patch -> unchanged
  const raw = body[field];
  if (raw === null) {
    if (!nullable) {
      fieldError(errors, field, isCreate ? 'must not be null' : 'cannot be cleared (not a nullable field)');
      return SKIP;
    }
    return null;
  }
  const result = parse(raw);
  if (!result.ok) {
    fieldError(errors, field, result.reason);
    return SKIP;
  }
  return result.value;
}

function parseBool(field) {
  return (raw) => (typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, reason: `${field} must be a boolean` });
}

function parseNonEmptyString(field, { min, max } = {}) {
  return (raw) => {
    if (typeof raw !== 'string') return { ok: false, reason: `${field} must be a string` };
    const s = raw.trim();
    if (isBlank(s)) return { ok: false, reason: `${field} must not be blank` };
    if (min && s.length < min) return { ok: false, reason: `${field} must be at least ${min} characters` };
    if (max && s.length > max) return { ok: false, reason: `${field} must be at most ${max} characters` };
    return { ok: true, value: s };
  };
}

function parseAnyString(max) {
  return (raw) => {
    if (typeof raw !== 'string') return { ok: false, reason: 'must be a string' };
    if (max && raw.length > max) return { ok: false, reason: `must be at most ${max} characters` };
    return { ok: true, value: raw };
  };
}

const parsePhone = (raw) => (isValidE164(raw) ? { ok: true, value: String(raw).trim() } : { ok: false, reason: `phone_e164 is not a valid E.164 number: '${raw}'` });
const parseEmail = (raw) => (isValidEmail(raw) ? { ok: true, value: String(raw).trim() } : { ok: false, reason: `email is not a valid email: '${raw}'` });
const parseDate = (raw) => (isValidDate(raw) ? { ok: true, value: String(raw).trim() } : { ok: false, reason: `must be an ISO date YYYY-MM-DD, got '${raw}'` });
const parseChannel = (raw) => {
  const v = normalizeEnumValue(raw);
  return Channel.includes(v) ? { ok: true, value: v } : { ok: false, reason: `preferred_channel must be one of ${Channel.join('/')}` };
};
const parseStatus = (raw) => {
  const v = normalizeEnumValue(raw);
  return MEStatus.includes(v) ? { ok: true, value: v } : { ok: false, reason: `status must be one of ${MEStatus.join('/')}` };
};
const parseTags = (raw) => {
  if (!Array.isArray(raw) || !raw.every((t) => typeof t === 'string')) return { ok: false, reason: 'tags must be an array of strings' };
  return { ok: true, value: [...new Set(raw.map((t) => t.trim()).filter((t) => t.length > 0))] };
};
const parseQuietHours = (raw) => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'quiet_hours must be an object' };
  const { start, end, tz } = raw;
  if (typeof start !== 'string' || typeof end !== 'string' || typeof tz !== 'string') {
    return { ok: false, reason: 'quiet_hours must have string start/end/tz fields' };
  }
  return { ok: true, value: { start, end, tz } };
};

// Runs the JSON-Merge-Patch-aware resolution for every optional field, shared by
// create (isCreate=true, no `existing`) and patch (isCreate=false, `existing` supplied).
function resolveOptionalFields(body, { isCreate, errors }) {
  const out = {};

  for (const field of BOOL_OPT_IN_FIELDS) {
    const v = resolveField(body, field, { isCreate, nullable: true, parse: parseBool(field), errors });
    if (v === null) out[field] = false; // null => reset to column default (false)
    else if (v === SKIP) out[field] = isCreate ? false : SKIP; // create: default false; patch: unchanged
    else out[field] = v;
  }

  // Nullable fields: on create, an omitted field resolves to its DB default (NULL);
  // on patch, an omitted field stays SKIP (JSON Merge Patch "leave unchanged").
  function nullableField(field, parse) {
    const v = resolveField(body, field, { isCreate, nullable: true, parse, errors });
    return v === SKIP && isCreate ? null : v;
  }

  out.phone_e164 = nullableField('phone_e164', parsePhone);
  out.email = nullableField('email', parseEmail);
  out.preferred_channel = nullableField('preferred_channel', parseChannel);
  out.preferred_language = nullableField('preferred_language', parseAnyString(64));
  out.tenure_start = nullableField('tenure_start', parseDate);
  out.geo_state = nullableField('geo_state', parseAnyString(120));
  out.geo_city = nullableField('geo_city', parseAnyString(120));
  out.tier = nullableField('tier', parseAnyString(60));
  // Real assignment, per the business's own Calling Sheet ("Relationship
  // Manager" / "District Coordinator" columns) — added 2026-09-17 so the
  // real RM/DC structure the business already runs is reflected here
  // instead of the app inventing its own org chart against real partners.
  out.rm_name = nullableField('rm_name', parseAnyString(120));
  out.dc_name = nullableField('dc_name', parseAnyString(120));
  // Background context (migration 0010). An explicit "none yet" is a MEANINGFUL value here —
  // it records that the achievement/award state was checked and is empty, which satisfies the
  // `achievement_state` completeness field (PRD §1.1) without ever producing an award chip.
  out.latest_achievement_summary = nullableField('latest_achievement_summary', parseAnyString(280));
  out.latest_achievement_at = nullableField('latest_achievement_at', parseDate);
  out.awards = nullableField('awards', parseAnyString(280));
  out.quiet_hours = nullableField('quiet_hours', parseQuietHours);
  out.tags = nullableField('tags', parseTags);
  if (out.tags === null) out.tags = [];

  const status = resolveField(body, 'status', { isCreate, nullable: false, parse: parseStatus, errors });
  if (status !== SKIP) out.status = status;
  else if (isCreate) out.status = 'active';

  return out;
}

// `effective`: the field's value after this write is applied (existing value where the
// write skips/leaves it unchanged) — used for the cross-field consent/contact check.
function effectiveValue(existing, resolved, field) {
  if (resolved[field] === SKIP) return existing ? existing[field] : undefined;
  return resolved[field];
}

function crossFieldChecks(existing, resolved, errors) {
  const phone = effectiveValue(existing, resolved, 'phone_e164');
  const email = effectiveValue(existing, resolved, 'email');
  const smsOptIn = effectiveValue(existing, resolved, 'sms_opt_in');
  const whatsappOptIn = effectiveValue(existing, resolved, 'whatsapp_opt_in');
  const callOptIn = effectiveValue(existing, resolved, 'call_opt_in');
  const emailOptIn = effectiveValue(existing, resolved, 'email_opt_in');

  if ((smsOptIn || whatsappOptIn || callOptIn) && !phone) {
    errors.push({ field: 'phone_e164', reason: 'a phone opt-in channel (sms/whatsapp/call) is enabled but no valid phone_e164 is set' });
  }
  if (emailOptIn && !email) {
    errors.push({ field: 'email', reason: 'email_opt_in is true but no valid email is set' });
  }
}

// body: parsed JSON request body (strict create). Returns { errors, normalized }.
// `normalized` carries every column this row will be created with (defaults applied).
function validateCreate(body) {
  const errors = [];
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { errors: [{ field: null, reason: 'body must be a JSON object' }], normalized: null };
  }

  const externalRef = parseNonEmptyString('external_ref')(body.external_ref);
  if (!externalRef.ok) fieldError(errors, 'external_ref', externalRef.reason);

  const fullName = parseNonEmptyString('full_name', { min: 2, max: 120 })(body.full_name);
  if (!fullName.ok) fieldError(errors, 'full_name', fullName.reason);

  const optional = resolveOptionalFields(body, { isCreate: true, errors });
  crossFieldChecks(null, optional, errors);

  if (errors.length) return { errors, normalized: null };

  return {
    errors: [],
    normalized: {
      external_ref: externalRef.value,
      full_name: fullName.value,
      ...optional,
    },
  };
}

// existing: current DB row (already business-scope-checked by the caller).
// body: JSON Merge Patch body. Returns { errors, patch } where `patch` only contains
// columns that actually change (SKIP-resolved fields are omitted entirely).
function validatePatch(existing, body) {
  const errors = [];
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { errors: [{ field: null, reason: 'body must be a JSON object' }], patch: null };
  }

  if (Object.prototype.hasOwnProperty.call(body, 'external_ref')) {
    const incoming = body.external_ref === null ? null : String(body.external_ref).trim();
    if (incoming !== existing.external_ref) {
      fieldError(errors, 'external_ref', 'external_ref is immutable after create');
    }
  }

  let fullName = SKIP;
  if (Object.prototype.hasOwnProperty.call(body, 'full_name')) {
    if (body.full_name === null) {
      fieldError(errors, 'full_name', 'cannot be cleared (not a nullable field)');
    } else {
      const parsed = parseNonEmptyString('full_name', { min: 2, max: 120 })(body.full_name);
      if (!parsed.ok) fieldError(errors, 'full_name', parsed.reason);
      else fullName = parsed.value;
    }
  }

  const optional = resolveOptionalFields(body, { isCreate: false, errors });
  crossFieldChecks(existing, optional, errors);

  if (errors.length) return { errors, patch: null };

  const patch = {};
  if (fullName !== SKIP) patch.full_name = fullName;
  for (const [field, value] of Object.entries(optional)) {
    if (value !== SKIP) patch[field] = value;
  }

  return { errors: [], patch };
}

module.exports = { validateCreate, validatePatch, SKIP };
