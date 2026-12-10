'use strict';

// Field-level validation/normalization for the Sheet Sync resource. Same
// "structured config, no code execution" design as entities/jobs/validation.js
// — the data_source/conditions/fieldTransforms shapes are validated
// identically to Jobs' own (this module intentionally does not import
// entities/jobs/validation.js — same independent-module rationale as
// entities/jobs/enums.js gives for not importing goals/products enums).

const { Cadence, ConditionOp, FieldTransformParser, GoalType, Metric, ProductKind, Unit } = require('./enums');

const WRITABLE_FIELDS = new Set([
  'name',
  'enabled',
  'data_source',
  'conditions',
  'identity_field',
  'full_name_field',
  'phone_field',
  'email_field',
  'tier_field',
  'geo_state_field',
  'rm_name_field',
  'dc_name_field',
  'product_external_ref',
  'product_name',
  'product_kind',
  'metric',
  'unit',
  'goal_type',
  'period',
  'target_value',
  'target_field',
  'value_field',
  'cadence',
  'time_of_day',
]);

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function fieldError(field, reason) {
  return { field, reason };
}

function validateFieldTransforms(fieldTransforms, fieldErrors) {
  if (fieldTransforms === undefined) return null;
  if (!Array.isArray(fieldTransforms)) {
    fieldErrors.push(fieldError('data_source.fieldTransforms', 'must be an array'));
    return null;
  }
  const out = [];
  fieldTransforms.forEach((t, i) => {
    if (t == null || typeof t !== 'object' || Array.isArray(t)) {
      fieldErrors.push(fieldError(`data_source.fieldTransforms[${i}]`, 'must be a JSON object'));
      return;
    }
    const sourceField = typeof t.sourceField === 'string' ? t.sourceField.trim() : '';
    const as = typeof t.as === 'string' ? t.as.trim() : '';
    if (isBlank(sourceField)) fieldErrors.push(fieldError(`data_source.fieldTransforms[${i}].sourceField`, 'is required'));
    if (isBlank(as)) fieldErrors.push(fieldError(`data_source.fieldTransforms[${i}].as`, 'is required'));
    if (!FieldTransformParser.includes(t.parser)) {
      fieldErrors.push(fieldError(`data_source.fieldTransforms[${i}].parser`, `must be one of ${FieldTransformParser.join('/')}`));
    }
    if (!isBlank(sourceField) && !isBlank(as) && FieldTransformParser.includes(t.parser)) {
      out.push({ sourceField, as, parser: t.parser });
    }
  });
  return fieldErrors.length ? null : out;
}

// Only `google_sheet` — a Sheet Sync's whole purpose is syncing FROM a
// sheet; `internal` (the app's own tables) would just be copying data back
// onto itself.
function validateDataSource(dataSource, fieldErrors) {
  if (dataSource == null || typeof dataSource !== 'object' || Array.isArray(dataSource)) {
    fieldErrors.push(fieldError('data_source', 'must be a JSON object'));
    return null;
  }
  if (dataSource.type !== 'google_sheet') {
    fieldErrors.push(fieldError('data_source.type', "must be 'google_sheet'"));
    return null;
  }
  const spreadsheetId = typeof dataSource.spreadsheetId === 'string' ? dataSource.spreadsheetId.trim() : '';
  const range = typeof dataSource.range === 'string' ? dataSource.range.trim() : '';
  const secretKey = typeof dataSource.secretKey === 'string' ? dataSource.secretKey.trim() : '';
  if (isBlank(spreadsheetId)) fieldErrors.push(fieldError('data_source.spreadsheetId', 'is required'));
  if (isBlank(range)) fieldErrors.push(fieldError('data_source.range', 'is required'));
  if (isBlank(secretKey)) {
    fieldErrors.push(fieldError('data_source.secretKey', 'is required (points at a saved service-account credential)'));
  }
  const fieldTransforms = validateFieldTransforms(dataSource.fieldTransforms, fieldErrors);
  if (isBlank(spreadsheetId) || isBlank(range) || isBlank(secretKey) || fieldErrors.length) return null;
  return { type: 'google_sheet', spreadsheetId, range, secretKey, ...(fieldTransforms ? { fieldTransforms } : {}) };
}

function validateConditions(conditions, fieldErrors) {
  if (conditions === undefined || conditions === null) return { value: null };
  if (!Array.isArray(conditions)) {
    fieldErrors.push(fieldError('conditions', 'must be an array'));
    return { value: undefined };
  }
  const out = [];
  conditions.forEach((cond, i) => {
    if (cond == null || typeof cond !== 'object' || Array.isArray(cond)) {
      fieldErrors.push(fieldError(`conditions[${i}]`, 'must be a JSON object'));
      return;
    }
    const field = typeof cond.field === 'string' ? cond.field.trim() : '';
    if (isBlank(field)) {
      fieldErrors.push(fieldError(`conditions[${i}].field`, 'is required'));
      return;
    }
    if (!ConditionOp.includes(cond.op)) {
      fieldErrors.push(fieldError(`conditions[${i}].op`, `must be one of ${ConditionOp.join('/')}`));
      return;
    }
    if (cond.value === undefined) {
      fieldErrors.push(fieldError(`conditions[${i}].value`, 'is required'));
      return;
    }
    out.push({ field, op: cond.op, value: cond.value });
  });
  return { value: out.length || conditions.length === 0 ? out : undefined };
}

function validateCore(body, fieldErrors, { patchMode, existing } = {}) {
  const value = {};

  if (!patchMode || 'name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (isBlank(name) || name.length > 200) {
      fieldErrors.push(fieldError('name', patchMode ? 'must be 1-200 characters' : 'is required'));
    } else {
      value.name = name;
    }
  }

  if (!patchMode || 'enabled' in body) value.enabled = body.enabled === undefined ? true : Boolean(body.enabled);

  if (!patchMode || 'data_source' in body) {
    const dataSource = validateDataSource(body.data_source, fieldErrors);
    if (dataSource) value.data_source = dataSource;
  }

  if (!patchMode || 'conditions' in body) {
    const conditions = validateConditions(body.conditions, fieldErrors);
    if (conditions.value !== undefined) value.conditions = conditions.value;
  }

  for (const [field, key] of [
    ['identity_field', 'identity_field'],
    ['full_name_field', 'full_name_field'],
    ['phone_field', 'phone_field'],
    ['email_field', 'email_field'],
    ['tier_field', 'tier_field'],
    ['geo_state_field', 'geo_state_field'],
    ['rm_name_field', 'rm_name_field'],
    ['dc_name_field', 'dc_name_field'],
    ['product_external_ref', 'product_external_ref'],
    ['product_name', 'product_name'],
    ['value_field', 'value_field'],
  ]) {
    if (patchMode && !(field in body)) continue;
    const raw = typeof body[field] === 'string' ? body[field].trim() : '';
    const required = ['identity_field', 'product_external_ref', 'product_name', 'value_field'].includes(field);
    if (required && isBlank(raw)) {
      fieldErrors.push(fieldError(field, 'is required'));
    } else {
      value[key] = isBlank(raw) ? null : raw;
    }
  }

  if (!patchMode || 'product_kind' in body) {
    const productKind = isBlank(body.product_kind) ? 'activity' : body.product_kind;
    if (!ProductKind.includes(productKind)) fieldErrors.push(fieldError('product_kind', `must be one of ${ProductKind.join('/')}`));
    else value.product_kind = productKind;
  }

  if (!patchMode || 'metric' in body) {
    if (!Metric.includes(body.metric)) fieldErrors.push(fieldError('metric', `must be one of ${Metric.join('/')}`));
    else value.metric = body.metric;
  }

  if (!patchMode || 'unit' in body) {
    if (!Unit.includes(body.unit)) fieldErrors.push(fieldError('unit', `must be one of ${Unit.join('/')}`));
    else value.unit = body.unit;
  }

  if (!patchMode || 'goal_type' in body) {
    const goalType = isBlank(body.goal_type) ? 'monthly_recurring' : body.goal_type;
    if (!GoalType.includes(goalType)) fieldErrors.push(fieldError('goal_type', `must be one of ${GoalType.join('/')}`));
    else value.goal_type = goalType;
  }

  if (!patchMode || 'period' in body) {
    value.period = isBlank(body.period) ? (patchMode ? existing.period : 'monthly') : body.period;
  }

  // Exactly one of target_value (one fixed number for every Micro-entrepreneur)
  // or target_field (a per-row target read from the sheet itself, e.g. a
  // per-CSP "Aug'26 Target" column that varies row to row — target_value
  // alone can't express that) must end up set.
  if (!patchMode || 'target_value' in body) {
    if (!isBlank(body.target_value)) {
      const n = Number(body.target_value);
      if (!Number.isInteger(n) || n <= 0) fieldErrors.push(fieldError('target_value', 'must be a positive integer'));
      else value.target_value = n;
    } else {
      value.target_value = null;
    }
  }
  if (!patchMode || 'target_field' in body) {
    const targetField = typeof body.target_field === 'string' ? body.target_field.trim() : '';
    value.target_field = isBlank(targetField) ? null : targetField;
  }
  const effectiveTargetValue = 'target_value' in value ? value.target_value : existing?.target_value ?? null;
  const effectiveTargetField = 'target_field' in value ? value.target_field : existing?.target_field ?? null;
  if (!effectiveTargetValue && !effectiveTargetField) {
    fieldErrors.push(fieldError('target_value', 'either target_value or target_field is required'));
  }
  if (effectiveTargetValue && effectiveTargetField) {
    fieldErrors.push(fieldError('target_field', 'set either target_value or target_field, not both'));
  }

  const cadence = !patchMode || 'cadence' in body ? (isBlank(body.cadence) ? 'manual' : body.cadence) : existing.cadence;
  if (!patchMode || 'cadence' in body) {
    if (!Cadence.includes(cadence)) fieldErrors.push(fieldError('cadence', `must be one of ${Cadence.join('/')}`));
    else value.cadence = cadence;
  }

  const TIME_OF_DAY_RE = /^([0-1]?\d|2[0-3]):([0-5]\d)$/;
  const effectiveCadence = value.cadence ?? existing?.cadence;
  if (!patchMode || 'time_of_day' in body) {
    if (effectiveCadence === 'daily') {
      if (isBlank(body.time_of_day) || !TIME_OF_DAY_RE.test(body.time_of_day)) {
        fieldErrors.push(fieldError('time_of_day', 'must be HH:MM when cadence is daily'));
      } else {
        value.time_of_day = body.time_of_day;
      }
    } else {
      value.time_of_day = null;
    }
  } else if (effectiveCadence === 'daily' && (patchMode ? existing.time_of_day : null) == null) {
    fieldErrors.push(fieldError('time_of_day', 'must be HH:MM when cadence is daily'));
  }

  return value;
}

function validateCreate(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }
  const fieldErrors = [];
  const value = validateCore(body, fieldErrors, { patchMode: false });
  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

function validatePatch(body, existing) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }
  const fieldErrors = [];
  const value = validateCore(body, fieldErrors, { patchMode: true, existing });
  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

module.exports = { WRITABLE_FIELDS, validateCreate, validatePatch };
