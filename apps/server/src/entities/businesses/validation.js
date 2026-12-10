'use strict';

// Field-level validation/normalization for the Business resource.
// Sources: docs/architecture/data-model.md §1.1/§4.1, docs/specs/functional-spec.md §1, docs/specs/api-contract.md §1/§0.7.

const { BusinessStatus, Channel } = require('./enums');

const EXTERNAL_REF_RE = /^[A-Za-z0-9_-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Fields a Business Admin (admin:own) is allowed to write via PATCH — everything
// else is an "identity field" and is 403 for that role (api-contract §1).
const ADMIN_PATCHABLE_FIELDS = new Set(['contact_email', 'notes']);

// All fields writable by a Platform Operator (api-contract §1 schema list; `id` and
// audit columns are never client-writable).
const WRITABLE_FIELDS = new Set([
  'external_ref',
  'name',
  'status',
  'default_currency',
  'default_timezone',
  'default_locale',
  'contact_email',
  'notes',
  'nudge_frequency_cap',
  'default_channels_allowed',
]);

// Fields that may be explicitly cleared (`null`) on PATCH per JSON Merge Patch
// (api-contract §0.7) — everything else is required-non-null once set.
const NULLABLE_FIELDS = new Set(['contact_email', 'notes', 'nudge_frequency_cap']);

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function isValidEmail(v) {
  return typeof v === 'string' && EMAIL_RE.test(v.trim()) && v.length <= 254;
}

function isValidCurrencyCode(v) {
  if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v)) return false;
  try {
    return Intl.supportedValuesOf('currency').includes(v);
  } catch {
    return true; // fall back to shape-only check if the runtime lacks the data
  }
}

function isValidIanaTimezone(v) {
  if (typeof v !== 'string' || isBlank(v)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

function fieldError(field, reason) {
  return { field, reason };
}

// Validates+normalizes a create body (`POST /businesses`). Returns
// { fieldErrors: [...] } or { value: {...normalized business fields...} }.
function validateCreate(body) {
  const fieldErrors = [];
  const value = {};

  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const unknown = Object.keys(body).filter((k) => !WRITABLE_FIELDS.has(k));
  // Unknown fields are ignored (round-tripping a GET response should not error, per
  // api-contract §4's stance on derived/read-only fields), never a hard error here.
  void unknown;

  const externalRef = typeof body.external_ref === 'string' ? body.external_ref.trim() : '';
  if (isBlank(externalRef)) {
    fieldErrors.push(fieldError('external_ref', 'is required'));
  } else if (!EXTERNAL_REF_RE.test(externalRef)) {
    fieldErrors.push(fieldError('external_ref', 'must be 3-32 alphanumeric/hyphen/underscore characters'));
  } else {
    value.external_ref = externalRef;
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (isBlank(name)) {
    fieldErrors.push(fieldError('name', 'is required'));
  } else if (name.length < 2 || name.length > 120) {
    fieldErrors.push(fieldError('name', 'must be 2-120 characters'));
  } else {
    value.name = name;
  }

  value.status = 'active';
  if (!isBlank(body.status)) {
    if (!BusinessStatus.includes(body.status)) {
      fieldErrors.push(fieldError('status', `must be one of ${BusinessStatus.join('/')}`));
    } else {
      value.status = body.status;
    }
  }

  value.default_currency = 'INR';
  if (!isBlank(body.default_currency)) {
    const v = String(body.default_currency).trim().toUpperCase();
    if (!isValidCurrencyCode(v)) {
      fieldErrors.push(fieldError('default_currency', 'must be a valid 3-letter ISO-4217 code'));
    } else {
      value.default_currency = v;
    }
  }

  value.default_timezone = 'Asia/Kolkata';
  if (!isBlank(body.default_timezone)) {
    const v = String(body.default_timezone).trim();
    if (!isValidIanaTimezone(v)) {
      fieldErrors.push(fieldError('default_timezone', 'must be a valid IANA timezone'));
    } else {
      value.default_timezone = v;
    }
  }

  value.default_locale = 'en-IN';
  if (!isBlank(body.default_locale)) {
    value.default_locale = String(body.default_locale).trim();
  }

  if (!isBlank(body.contact_email)) {
    if (!isValidEmail(body.contact_email)) {
      fieldErrors.push(fieldError('contact_email', 'must be a valid email'));
    } else {
      value.contact_email = body.contact_email.trim();
    }
  } else {
    value.contact_email = null;
  }

  if (!isBlank(body.notes)) {
    if (typeof body.notes !== 'string' || body.notes.length > 2000) {
      fieldErrors.push(fieldError('notes', 'must be a string of at most 2000 characters'));
    } else {
      value.notes = body.notes;
    }
  } else {
    value.notes = null;
  }

  if (!isBlank(body.nudge_frequency_cap)) {
    const n = Number(body.nudge_frequency_cap);
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      fieldErrors.push(fieldError('nudge_frequency_cap', 'must be an integer between 1 and 20'));
    } else {
      value.nudge_frequency_cap = n;
    }
  } else {
    value.nudge_frequency_cap = null;
  }

  value.default_channels_allowed = ['sms', 'whatsapp', 'email', 'call'];
  if (body.default_channels_allowed !== undefined && body.default_channels_allowed !== null) {
    const list = Array.isArray(body.default_channels_allowed) ? body.default_channels_allowed : null;
    if (!list || list.length === 0) {
      fieldErrors.push(fieldError('default_channels_allowed', 'must be a non-empty array of channels'));
    } else {
      const bad = list.filter((c) => !Channel.includes(c));
      if (bad.length) {
        fieldErrors.push(fieldError('default_channels_allowed', `unknown channel(s): ${bad.join(', ')}`));
      } else {
        value.default_channels_allowed = [...new Set(list)];
      }
    }
  }

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

// Validates+normalizes a PATCH body against an `existing` business row (already
// mapped to wire shape by repository.rowToBusiness). Applies JSON Merge Patch
// semantics (§0.7): omitted = unchanged, null = clear (nullable fields only), a
// present value = set. `allowedFields` restricts which keys may appear at all
// (used to enforce the admin:own "non-identity fields only" rule) — a body
// containing a field outside `allowedFields` is reported via `forbiddenFields`
// rather than merged, so the caller can return 403 instead of 422/200.
function validatePatch(body, existing, allowedFields) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const presentKeys = Object.keys(body).filter((k) => WRITABLE_FIELDS.has(k));
  const forbiddenFields = allowedFields
    ? presentKeys.filter((k) => !allowedFields.has(k))
    : [];
  if (forbiddenFields.length) {
    return { forbiddenFields };
  }

  const fieldErrors = [];
  const patch = {};

  const setOrClear = (field, hasValue, clearAllowed, validateFn) => {
    if (!(field in body)) return; // omitted: unchanged
    if (body[field] === null) {
      if (!clearAllowed) {
        fieldErrors.push(fieldError(field, 'cannot be cleared (not nullable)'));
        return;
      }
      patch[field] = null;
      return;
    }
    validateFn();
  };

  setOrClear('external_ref', true, false, () => {
    const v = typeof body.external_ref === 'string' ? body.external_ref.trim() : '';
    if (isBlank(v) || !EXTERNAL_REF_RE.test(v)) {
      fieldErrors.push(fieldError('external_ref', 'must be 3-32 alphanumeric/hyphen/underscore characters'));
    } else {
      patch.external_ref = v;
    }
  });

  setOrClear('name', true, false, () => {
    const v = typeof body.name === 'string' ? body.name.trim() : '';
    if (isBlank(v) || v.length < 2 || v.length > 120) {
      fieldErrors.push(fieldError('name', 'must be 2-120 characters'));
    } else {
      patch.name = v;
    }
  });

  setOrClear('status', true, false, () => {
    if (!BusinessStatus.includes(body.status)) {
      fieldErrors.push(fieldError('status', `must be one of ${BusinessStatus.join('/')}`));
    } else {
      patch.status = body.status;
    }
  });

  setOrClear('default_currency', true, false, () => {
    const v = typeof body.default_currency === 'string' ? body.default_currency.trim().toUpperCase() : '';
    if (!isValidCurrencyCode(v)) {
      fieldErrors.push(fieldError('default_currency', 'must be a valid 3-letter ISO-4217 code'));
    } else {
      patch.default_currency = v;
    }
  });

  setOrClear('default_timezone', true, false, () => {
    const v = typeof body.default_timezone === 'string' ? body.default_timezone.trim() : '';
    if (!isValidIanaTimezone(v)) {
      fieldErrors.push(fieldError('default_timezone', 'must be a valid IANA timezone'));
    } else {
      patch.default_timezone = v;
    }
  });

  setOrClear('default_locale', true, false, () => {
    const v = typeof body.default_locale === 'string' ? body.default_locale.trim() : '';
    if (isBlank(v)) {
      fieldErrors.push(fieldError('default_locale', 'must not be blank'));
    } else {
      patch.default_locale = v;
    }
  });

  setOrClear('contact_email', true, true, () => {
    if (!isValidEmail(body.contact_email)) {
      fieldErrors.push(fieldError('contact_email', 'must be a valid email'));
    } else {
      patch.contact_email = body.contact_email.trim();
    }
  });

  setOrClear('notes', true, true, () => {
    if (typeof body.notes !== 'string' || body.notes.length > 2000) {
      fieldErrors.push(fieldError('notes', 'must be a string of at most 2000 characters'));
    } else {
      patch.notes = body.notes;
    }
  });

  setOrClear('nudge_frequency_cap', true, true, () => {
    const n = Number(body.nudge_frequency_cap);
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      fieldErrors.push(fieldError('nudge_frequency_cap', 'must be an integer between 1 and 20'));
    } else {
      patch.nudge_frequency_cap = n;
    }
  });

  setOrClear('default_channels_allowed', true, false, () => {
    const list = Array.isArray(body.default_channels_allowed) ? body.default_channels_allowed : null;
    if (!list || list.length === 0) {
      fieldErrors.push(fieldError('default_channels_allowed', 'must be a non-empty array of channels'));
      return;
    }
    const bad = list.filter((c) => !Channel.includes(c));
    if (bad.length) {
      fieldErrors.push(fieldError('default_channels_allowed', `unknown channel(s): ${bad.join(', ')}`));
    } else {
      patch.default_channels_allowed = [...new Set(list)];
    }
  });

  if (fieldErrors.length) return { fieldErrors };
  return { value: patch };
}

module.exports = {
  EXTERNAL_REF_RE,
  ADMIN_PATCHABLE_FIELDS,
  WRITABLE_FIELDS,
  NULLABLE_FIELDS,
  isBlank,
  isValidEmail,
  isValidCurrencyCode,
  isValidIanaTimezone,
  validateCreate,
  validatePatch,
};
