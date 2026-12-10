'use strict';

const {
  isBlank,
  isValidEmail,
  isValidE164,
  parseDateStrict,
  parseDelimitedList,
  normalizeEnumValue,
  resolveOptionalField,
} = require('../validationHelpers');
const { MEStatus, Channel } = require('../enums');
const { computeDiff } = require('../diff');
const { checkBusinessRefMatchesScope, requireBusinessScope } = require('../businessScope');

// docs/architecture/data-model.md §4.2.
const ENTITY_TYPE = 'micro_entrepreneur';
const REQUIRED_HEADERS = ['external_ref', 'full_name'];
const BOOL_FIELDS = ['sms_opt_in', 'whatsapp_opt_in', 'email_opt_in', 'call_opt_in'];

function parseOptInBool(raw, key, errors) {
  const result = resolveOptionalField(raw[key], (v) => {
    const s = v.toLowerCase();
    if (s === 'true') return { ok: true, value: true };
    if (s === 'false') return { ok: true, value: false };
    return { ok: false, error: `${key} must be literal 'true' or 'false', got '${v}'` };
  });
  if (result.error) errors.push(result.error);
  return result;
}

// context: { businessId, businessExternalRef }
// resolver: { findExisting(businessId, externalRef) => existingME | null }
function validateRow({ raw, rowNumber, context, resolver }) {
  const errors = [];

  const scopeGate = requireBusinessScope(context);
  if (!scopeGate.ok) errors.push(scopeGate.error);

  const scopeCheck = checkBusinessRefMatchesScope(raw, context);
  if (!scopeCheck.ok) errors.push(scopeCheck.error);

  const externalRef = (raw.external_ref || '').trim();
  if (isBlank(externalRef)) errors.push('external_ref is required');

  const fullName = (raw.full_name || '').trim();
  if (isBlank(fullName)) errors.push('full_name is required');
  else if (fullName.length < 2 || fullName.length > 120) errors.push('full_name must be 2-120 characters');

  const existing =
    externalRef && resolver ? resolver.findExisting(context.businessId, externalRef) : null;
  const isUpdate = !!existing;

  const normalized = {};

  const optIns = {};
  for (const key of BOOL_FIELDS) {
    const result = parseOptInBool(raw, key, errors);
    if (!result.error && !result.skip) normalized[key] = result.value;
    optIns[key] = result.skip ? existing?.[key] ?? false : result.value;
  }

  const phoneResult = resolveOptionalField(raw.phone_e164, (v) =>
    isValidE164(v) ? { ok: true, value: v } : { ok: false, error: `phone_e164 is not a valid E.164 number: '${v}'` }
  );
  if (phoneResult.error) errors.push(phoneResult.error);
  else if (!phoneResult.skip) normalized.phone_e164 = phoneResult.value;
  const effectivePhone = phoneResult.skip ? existing?.phone_e164 ?? null : phoneResult.value;

  const emailResult = resolveOptionalField(raw.email, (v) =>
    isValidEmail(v) ? { ok: true, value: v } : { ok: false, error: `email is not a valid email: '${v}'` }
  );
  if (emailResult.error) errors.push(emailResult.error);
  else if (!emailResult.skip) normalized.email = emailResult.value;
  const effectiveEmail = emailResult.skip ? existing?.email ?? null : emailResult.value;

  if ((optIns.sms_opt_in || optIns.whatsapp_opt_in || optIns.call_opt_in) && !effectivePhone) {
    errors.push('a phone opt-in channel (sms/whatsapp/call) is enabled but no valid phone_e164 is set');
  }
  if (optIns.email_opt_in && !effectiveEmail) {
    errors.push('email_opt_in is true but no valid email is set');
  }

  const channelResult = resolveOptionalField(raw.preferred_channel, (v) => {
    const c = normalizeEnumValue(v);
    return Channel.includes(c) ? { ok: true, value: c } : { ok: false, error: `preferred_channel must be one of ${Channel.join('/')}` };
  });
  if (channelResult.error) errors.push(channelResult.error);
  else if (!channelResult.skip) normalized.preferred_channel = channelResult.value;

  const langResult = resolveOptionalField(raw.preferred_language, (v) => ({ ok: true, value: v }));
  if (!langResult.skip) normalized.preferred_language = langResult.value;

  if (!isBlank(raw.status)) {
    const v = normalizeEnumValue(raw.status);
    if (!MEStatus.includes(v)) errors.push(`status must be one of ${MEStatus.join('/')}`);
    else normalized.status = v;
  } else if (!isUpdate) {
    normalized.status = 'active';
  }

  const tenureResult = resolveOptionalField(raw.tenure_start, parseDateStrict);
  if (tenureResult.error) errors.push('tenure_start ' + tenureResult.error);
  else if (!tenureResult.skip) normalized.tenure_start = tenureResult.value;

  const geoStateResult = resolveOptionalField(raw.geo_state, (v) => ({ ok: true, value: v }));
  if (!geoStateResult.skip) normalized.geo_state = geoStateResult.value;

  const geoCityResult = resolveOptionalField(raw.geo_city, (v) => ({ ok: true, value: v }));
  if (!geoCityResult.skip) normalized.geo_city = geoCityResult.value;

  const tierResult = resolveOptionalField(raw.tier, (v) => ({ ok: true, value: v }));
  if (!tierResult.skip) normalized.tier = tierResult.value;

  const tagsResult = resolveOptionalField(raw.tags, (v) => ({ ok: true, value: [...new Set(parseDelimitedList(v, ';'))] }));
  if (!tagsResult.skip) normalized.tags = tagsResult.value === null ? [] : tagsResult.value;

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
  normalized.full_name = fullName;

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
