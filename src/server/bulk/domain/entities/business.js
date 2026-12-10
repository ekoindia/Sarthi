'use strict';

const {
  isBlank,
  isValidEmail,
  isValidIanaTimezone,
  isValidCurrencyCode,
  parseIntStrict,
  parseDelimitedList,
  normalizeEnumValue,
  resolveOptionalField,
} = require('../validationHelpers');
const { BusinessStatus, Channel } = require('../enums');
const { computeDiff } = require('../diff');

// docs/architecture/data-model.md §4.1. Platform-Operator-only entity (enforced by the caller's
// auth layer, not here — this module only knows about row shape/content).
const ENTITY_TYPE = 'business';
const REQUIRED_HEADERS = ['external_ref', 'name'];
const EXTERNAL_REF_RE = /^[A-Za-z0-9_-]{3,32}$/;

// resolver: { findByExternalRef(externalRef) => existingBusiness | null }
function validateRow({ raw, rowNumber, resolver }) {
  const errors = [];

  const externalRef = (raw.external_ref || '').trim();
  if (isBlank(externalRef)) {
    errors.push('external_ref is required');
  } else if (!EXTERNAL_REF_RE.test(externalRef)) {
    errors.push('external_ref must be 3-32 alphanumeric/hyphen/underscore characters');
  }

  const name = (raw.name || '').trim();
  if (isBlank(name)) {
    errors.push('name is required');
  } else if (name.length < 2 || name.length > 120) {
    errors.push('name must be 2-120 characters');
  }

  const existing =
    externalRef && EXTERNAL_REF_RE.test(externalRef) && resolver
      ? resolver.findByExternalRef(externalRef)
      : null;
  const isUpdate = !!existing;

  const normalized = {};

  if (!isBlank(raw.status)) {
    const v = normalizeEnumValue(raw.status);
    if (!BusinessStatus.includes(v)) errors.push(`status must be one of ${BusinessStatus.join('/')}`);
    else normalized.status = v;
  } else if (!isUpdate) {
    normalized.status = 'active';
  }

  if (!isBlank(raw.default_currency)) {
    const v = raw.default_currency.trim().toUpperCase();
    if (!isValidCurrencyCode(v)) errors.push(`default_currency must be a 3-letter ISO-4217 code, got '${raw.default_currency}'`);
    else normalized.default_currency = v;
  } else if (!isUpdate) {
    normalized.default_currency = 'INR';
  }

  if (!isBlank(raw.default_timezone)) {
    const v = raw.default_timezone.trim();
    if (!isValidIanaTimezone(v)) errors.push(`default_timezone must be a valid IANA timezone, got '${raw.default_timezone}'`);
    else normalized.default_timezone = v;
  } else if (!isUpdate) {
    normalized.default_timezone = 'Asia/Kolkata';
  }

  if (!isBlank(raw.default_locale)) {
    normalized.default_locale = raw.default_locale.trim();
  } else if (!isUpdate) {
    normalized.default_locale = 'en-IN';
  }

  const contactEmailResult = resolveOptionalField(raw.contact_email, (v) =>
    isValidEmail(v) ? { ok: true, value: v } : { ok: false, error: `contact_email is not a valid email: '${v}'` }
  );
  if (contactEmailResult.error) errors.push(contactEmailResult.error);
  else if (!contactEmailResult.skip) normalized.contact_email = contactEmailResult.value;

  const notesResult = resolveOptionalField(raw.notes, (v) =>
    v.length <= 2000 ? { ok: true, value: v } : { ok: false, error: 'notes must be ≤ 2000 characters' }
  );
  if (notesResult.error) errors.push(notesResult.error);
  else if (!notesResult.skip) normalized.notes = notesResult.value;

  const channelsResult = resolveOptionalField(raw.default_channels_allowed, (v) => {
    const list = parseDelimitedList(v, '|').map(normalizeEnumValue);
    if (list.length === 0) return { ok: false, error: 'default_channels_allowed must include at least one channel' };
    const bad = list.filter((c) => !Channel.includes(c));
    if (bad.length) return { ok: false, error: `default_channels_allowed has unknown channel(s): ${bad.join(', ')}` };
    return { ok: true, value: [...new Set(list)] };
  });
  if (channelsResult.error) errors.push(channelsResult.error);
  else if (!channelsResult.skip) normalized.default_channels_allowed = channelsResult.value;

  const capResult = resolveOptionalField(raw.nudge_frequency_cap, (v) => {
    const parsed = parseIntStrict(v);
    if (!parsed.ok) return parsed;
    if (parsed.value < 1 || parsed.value > 20) return { ok: false, error: 'nudge_frequency_cap must be between 1 and 20' };
    return parsed;
  });
  if (capResult.error) errors.push(capResult.error);
  else if (!capResult.skip) normalized.nudge_frequency_cap = capResult.value;

  if (errors.length) {
    return {
      row_number: rowNumber,
      raw_row: raw,
      row_status: 'invalid',
      error_reason: errors.join('; '),
      warning: null,
      is_update: isUpdate,
      target_external_ref: externalRef || null,
      normalized: null,
      diff_preview: null,
    };
  }

  normalized.external_ref = externalRef;
  normalized.name = name;

  return {
    row_number: rowNumber,
    raw_row: raw,
    row_status: 'valid',
    error_reason: null,
    warning: null,
    is_update: isUpdate,
    target_external_ref: externalRef,
    normalized,
    diff_preview: isUpdate ? computeDiff(existing, normalized) : null,
  };
}

module.exports = { ENTITY_TYPE, REQUIRED_HEADERS, validateRow };
