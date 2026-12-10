'use strict';

const { isBlank, normalizeEnumValue, resolveOptionalField } = require('../validationHelpers');
const { ProductKind, Metric, Unit } = require('../enums');
const { computeDiff } = require('../diff');
const { checkBusinessRefMatchesScope, requireBusinessScope } = require('../businessScope');

// docs/architecture/data-model.md §4.3. `kind` is immutable after create (data-architecture §1.3).
const ENTITY_TYPE = 'product_activity';
const REQUIRED_HEADERS = ['external_ref', 'name', 'kind', 'default_metric', 'default_unit'];

// context: { businessId, businessExternalRef }
// resolver: { findExisting(businessId, externalRef) => existingProductActivity | null }
function validateRow({ raw, rowNumber, context, resolver }) {
  const errors = [];

  const scopeGate = requireBusinessScope(context);
  if (!scopeGate.ok) errors.push(scopeGate.error);

  const scopeCheck = checkBusinessRefMatchesScope(raw, context);
  if (!scopeCheck.ok) errors.push(scopeCheck.error);

  const externalRef = (raw.external_ref || '').trim();
  if (isBlank(externalRef)) errors.push('external_ref is required');

  const name = (raw.name || '').trim();
  if (isBlank(name)) errors.push('name is required');
  else if (name.length < 2 || name.length > 120) errors.push('name must be 2-120 characters');

  const existing = externalRef && resolver ? resolver.findExisting(context.businessId, externalRef) : null;
  const isUpdate = !!existing;

  let kind;
  if (isBlank(raw.kind)) {
    errors.push('kind is required');
  } else {
    kind = normalizeEnumValue(raw.kind);
    if (!ProductKind.includes(kind)) errors.push(`kind must be one of ${ProductKind.join('/')}`);
    else if (isUpdate && existing.kind !== kind) {
      errors.push(`kind is immutable after create — existing kind is '${existing.kind}', row has '${kind}'`);
    }
  }

  let defaultMetric;
  if (isBlank(raw.default_metric)) {
    errors.push('default_metric is required');
  } else {
    defaultMetric = normalizeEnumValue(raw.default_metric);
    if (!Metric.includes(defaultMetric)) errors.push(`default_metric must be one of ${Metric.join('/')}`);
  }

  let defaultUnit;
  if (isBlank(raw.default_unit)) {
    errors.push('default_unit is required');
  } else {
    defaultUnit = normalizeEnumValue(raw.default_unit);
    if (!Unit.includes(defaultUnit)) errors.push(`default_unit must be one of ${Unit.join('/')}`);
  }

  const normalized = {};

  const descResult = resolveOptionalField(raw.description, (v) =>
    v.length <= 2000 ? { ok: true, value: v } : { ok: false, error: 'description must be ≤ 2000 characters' }
  );
  if (descResult.error) errors.push(descResult.error);
  else if (!descResult.skip) normalized.description = descResult.value;

  const isActiveResult = resolveOptionalField(raw.is_active, (v) => {
    const s = v.toLowerCase();
    if (s === 'true') return { ok: true, value: true };
    if (s === 'false') return { ok: true, value: false };
    return { ok: false, error: `is_active must be literal 'true' or 'false', got '${v}'` };
  });
  if (isActiveResult.error) errors.push(isActiveResult.error);
  else if (!isActiveResult.skip) normalized.is_active = isActiveResult.value;
  else if (!isUpdate) normalized.is_active = true;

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
  normalized.kind = kind;
  normalized.default_metric = defaultMetric;
  normalized.default_unit = defaultUnit;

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
