'use strict';

const CLEAR_TOKEN = '__CLEAR__';

function isBlank(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

function isClearToken(v) {
  return !isBlank(v) && String(v).trim() === CLEAR_TOKEN;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDateStrict(v) {
  const s = String(v).trim();
  if (!DATE_RE.test(s)) return { ok: false, error: `must be an ISO date YYYY-MM-DD, got '${s}'` };
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: `'${s}' is not a valid calendar date` };
  }
  return { ok: true, value: s };
}

function parseBoolStrict(v) {
  const s = String(v).trim().toLowerCase();
  if (s === 'true') return { ok: true, value: true };
  if (s === 'false') return { ok: true, value: false };
  return { ok: false, error: `must be literal 'true' or 'false', got '${v}'` };
}

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

function parseDecimalStrict(v) {
  const s = String(v).trim();
  if (!DECIMAL_RE.test(s)) return { ok: false, error: `must be a decimal number, got '${v}'` };
  const num = Number(s);
  if (!Number.isFinite(num)) return { ok: false, error: `must be a finite decimal number, got '${v}'` };
  return { ok: true, value: num };
}

const INT_RE = /^-?\d+$/;

function parseIntStrict(v) {
  const s = String(v).trim();
  if (!INT_RE.test(s)) return { ok: false, error: `must be an integer, got '${v}'` };
  return { ok: true, value: parseInt(s, 10) };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(v) {
  return EMAIL_RE.test(String(v).trim());
}

const E164_RE = /^\+[1-9]\d{6,14}$/;

function isValidE164(v) {
  return E164_RE.test(String(v).trim());
}

// `Intl.supportedValuesOf('timeZone')` only lists ICU's *canonical* zone names, which
// on some ICU tzdata versions excludes long-standing IANA aliases still in everyday
// use (e.g. `Asia/Kolkata`, canonical-linked to `Asia/Calcutta`) — checking against
// that list alone would reject the very value this platform defaults to
// (docs/architecture/data-model.md §1.1). Instead, accept any string `Intl` resolves to a real zone
// (which follows IANA's alias table) *and* looks like an Area/Location identifier (or
// the bare `UTC`/`GMT` zones) — this still rejects legacy 2-4 letter abbreviations
// like `IST`/`EST`/`PST`, which some ICU builds otherwise silently accept as aliases
// even though they are not valid IANA timezone identifiers (functional-spec §1.4's
// worked example: `IST` must be rejected in favor of `Asia/Kolkata`).
function isValidIanaTimezone(v) {
  const s = String(v).trim();
  if (!s) return false;
  if (!s.includes('/') && s !== 'UTC' && s !== 'GMT') return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: s });
    return true;
  } catch {
    return false;
  }
}

const CURRENCY_RE = /^[A-Z]{3}$/;

function isValidCurrencyCode(v) {
  return CURRENCY_RE.test(String(v).trim());
}

function parseDelimitedList(v, delimiter) {
  return String(v)
    .split(delimiter)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function normalizeEnumValue(v) {
  return String(v).trim().toLowerCase();
}

// Uniformly resolves the "blank on update = unchanged" / "__CLEAR__ = clear" rule
// (functional-spec §2.4 general rule) for an OPTIONAL field. A blank cell resolves the
// same way on create (skip => let the DB default apply) and on update (skip => leave
// existing value unchanged), which is why callers don't need separate create/update
// branches for optional fields.
//
// parse: (rawTrimmedString) => { ok, value, error }
// Returns one of:
//   { skip: true }                      -- leave unset
//   { skip: false, value: null }        -- explicit clear (__CLEAR__)
//   { skip: false, value }              -- parsed value
//   { skip: false, error }              -- validation failed
function resolveOptionalField(rawValue, parse) {
  if (isBlank(rawValue)) return { skip: true };
  if (isClearToken(rawValue)) return { skip: false, value: null };
  const parsed = parse(String(rawValue).trim());
  if (!parsed.ok) return { skip: false, error: parsed.error };
  return { skip: false, value: parsed.value };
}

module.exports = {
  CLEAR_TOKEN,
  isBlank,
  isClearToken,
  parseDateStrict,
  parseBoolStrict,
  parseDecimalStrict,
  parseIntStrict,
  isValidEmail,
  isValidE164,
  isValidIanaTimezone,
  isValidCurrencyCode,
  parseDelimitedList,
  normalizeEnumValue,
  resolveOptionalField,
};
