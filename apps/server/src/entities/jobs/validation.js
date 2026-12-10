'use strict';

// Field-level validation/normalization for the Job resource — a structured
// automation rule (data source + conditions + recipients/channels + cadence).
// No code execution anywhere in this shape; every field is a plain string/number
// or a small enum, per the "structured rules, not a code sandbox" design choice.

const { Cadence, DataSourceType, InternalEntity, ConditionOp, Channel, FieldTransformParser } = require('./enums');

const WRITABLE_FIELDS = new Set([
  'name',
  'enabled',
  'data_source',
  'conditions',
  'recipients',
  'cadence',
  'time_of_day',
  'guardrails',
]);

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function fieldError(field, reason) {
  return { field, reason };
}

function validateDataSource(dataSource, fieldErrors) {
  if (dataSource == null || typeof dataSource !== 'object' || Array.isArray(dataSource)) {
    fieldErrors.push(fieldError('data_source', 'must be a JSON object'));
    return null;
  }
  if (!DataSourceType.includes(dataSource.type)) {
    fieldErrors.push(fieldError('data_source.type', `must be one of ${DataSourceType.join('/')}`));
    return null;
  }
  if (dataSource.type === 'internal') {
    if (!InternalEntity.includes(dataSource.entity)) {
      fieldErrors.push(fieldError('data_source.entity', `must be one of ${InternalEntity.join('/')}`));
      return null;
    }
    return { type: 'internal', entity: dataSource.entity };
  }
  // google_sheet
  const spreadsheetId = typeof dataSource.spreadsheetId === 'string' ? dataSource.spreadsheetId.trim() : '';
  const range = typeof dataSource.range === 'string' ? dataSource.range.trim() : '';
  const secretKey = typeof dataSource.secretKey === 'string' ? dataSource.secretKey.trim() : '';
  if (isBlank(spreadsheetId)) fieldErrors.push(fieldError('data_source.spreadsheetId', 'is required'));
  if (isBlank(range)) fieldErrors.push(fieldError('data_source.range', 'is required'));
  if (isBlank(secretKey)) {
    fieldErrors.push(
      fieldError('data_source.secretKey', 'is required (points at a saved service-account credential)')
    );
  }

  const fieldTransforms = validateFieldTransforms(dataSource.fieldTransforms, fieldErrors);

  if (isBlank(spreadsheetId) || isBlank(range) || isBlank(secretKey) || fieldErrors.length) return null;
  return { type: 'google_sheet', spreadsheetId, range, secretKey, ...(fieldTransforms ? { fieldTransforms } : {}) };
}

// Optional, google_sheet only: [{ sourceField, as, parser }] — a column that
// needs parsing before conditions can compare it (see
// jobs/playbooks/dataSources/fieldTransforms.js). Omitted entirely is valid —
// most sheets need no transform at all.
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
  return out;
}

// Optional top-level guardrail config — cooldown/cap/suppression state,
// keyed per row by `identityField`'s value (db/migrations/0013). Omitted
// entirely = no gating, today's exact behavior.
function validateGuardrails(guardrails, fieldErrors) {
  if (guardrails === undefined || guardrails === null) return { value: null };
  if (typeof guardrails !== 'object' || Array.isArray(guardrails)) {
    fieldErrors.push(fieldError('guardrails', 'must be a JSON object'));
    return { value: undefined };
  }
  const identityField = typeof guardrails.identityField === 'string' ? guardrails.identityField.trim() : '';
  if (isBlank(identityField)) {
    fieldErrors.push(fieldError('guardrails.identityField', 'is required when guardrails are set'));
  }
  const out = { identityField };
  if (guardrails.cooldownDays !== undefined) {
    const n = Number(guardrails.cooldownDays);
    if (!Number.isFinite(n) || n < 0) {
      fieldErrors.push(fieldError('guardrails.cooldownDays', 'must be a non-negative number'));
    } else {
      out.cooldownDays = n;
    }
  }
  if (guardrails.maxNudges !== undefined) {
    const n = Number(guardrails.maxNudges);
    if (!Number.isInteger(n) || n < 1) {
      fieldErrors.push(fieldError('guardrails.maxNudges', 'must be a positive integer'));
    } else {
      out.maxNudges = n;
    }
  }
  return { value: isBlank(identityField) ? undefined : out };
}

function validateConditions(conditions, fieldErrors) {
  if (!Array.isArray(conditions) || conditions.length === 0) {
    fieldErrors.push(fieldError('conditions', 'must be a non-empty array'));
    return null;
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
  return fieldErrors.length ? null : out;
}

function validateRecipients(recipients, fieldErrors) {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    fieldErrors.push(fieldError('recipients', 'must be a non-empty array'));
    return null;
  }
  const out = [];
  recipients.forEach((r, i) => {
    if (r == null || typeof r !== 'object' || Array.isArray(r)) {
      fieldErrors.push(fieldError(`recipients[${i}]`, 'must be a JSON object'));
      return;
    }
    const label = typeof r.label === 'string' ? r.label.trim() : '';
    if (isBlank(label)) {
      fieldErrors.push(fieldError(`recipients[${i}].label`, 'is required'));
      return;
    }
    if (!Array.isArray(r.channels) || r.channels.length === 0) {
      fieldErrors.push(fieldError(`recipients[${i}].channels`, 'must be a non-empty array'));
      return;
    }
    const channels = [];
    r.channels.forEach((c, j) => {
      if (c == null || typeof c !== 'object' || Array.isArray(c)) {
        fieldErrors.push(fieldError(`recipients[${i}].channels[${j}]`, 'must be a JSON object'));
        return;
      }
      if (!Channel.includes(c.type)) {
        fieldErrors.push(fieldError(`recipients[${i}].channels[${j}].type`, `must be one of ${Channel.join('/')}`));
        return;
      }
      const field = typeof c.field === 'string' ? c.field.trim() : '';
      const template = typeof c.template === 'string' ? c.template.trim() : '';
      if (isBlank(field)) {
        fieldErrors.push(fieldError(`recipients[${i}].channels[${j}].field`, 'is required'));
        return;
      }
      if (isBlank(template)) {
        fieldErrors.push(fieldError(`recipients[${i}].channels[${j}].template`, 'is required'));
        return;
      }
      channels.push({ type: c.type, field, template });
    });
    if (channels.length) out.push({ label, channels });
  });
  return fieldErrors.length ? null : out;
}

const TIME_OF_DAY_RE = /^([0-1]?\d|2[0-3]):([0-5]\d)$/;

// Validates+normalizes a create body (`POST /jobs`). Returns `{ fieldErrors }` or `{ value }`.
function validateCreate(body) {
  const fieldErrors = [];
  const value = {};

  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (isBlank(name)) {
    fieldErrors.push(fieldError('name', 'is required'));
  } else if (name.length > 200) {
    fieldErrors.push(fieldError('name', 'must be at most 200 characters'));
  } else {
    value.name = name;
  }

  value.enabled = body.enabled === undefined ? true : Boolean(body.enabled);

  const dataSource = validateDataSource(body.data_source, fieldErrors);
  if (dataSource) value.data_source = dataSource;

  const conditions = validateConditions(body.conditions, fieldErrors);
  if (conditions) value.conditions = conditions;

  const recipients = validateRecipients(body.recipients, fieldErrors);
  if (recipients) value.recipients = recipients;

  value.cadence = 'manual';
  if (!isBlank(body.cadence)) {
    if (!Cadence.includes(body.cadence)) {
      fieldErrors.push(fieldError('cadence', `must be one of ${Cadence.join('/')}`));
    } else {
      value.cadence = body.cadence;
    }
  }

  if (value.cadence === 'daily') {
    if (isBlank(body.time_of_day) || !TIME_OF_DAY_RE.test(body.time_of_day)) {
      fieldErrors.push(fieldError('time_of_day', 'must be HH:MM when cadence is daily'));
    } else {
      value.time_of_day = body.time_of_day;
    }
  } else {
    value.time_of_day = null;
  }

  const guardrails = validateGuardrails(body.guardrails, fieldErrors);
  value.guardrails = guardrails.value === undefined ? null : guardrails.value;

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

// Validates+normalizes a PATCH body. Any writable field may be supplied; only
// supplied fields are validated/returned.
function validatePatch(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const fieldErrors = [];
  const value = {};

  if ('name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (isBlank(name) || name.length > 200) {
      fieldErrors.push(fieldError('name', 'must be 1-200 characters'));
    } else {
      value.name = name;
    }
  }

  if ('enabled' in body) {
    value.enabled = Boolean(body.enabled);
  }

  if ('data_source' in body) {
    const dataSource = validateDataSource(body.data_source, fieldErrors);
    if (dataSource) value.data_source = dataSource;
  }

  if ('conditions' in body) {
    const conditions = validateConditions(body.conditions, fieldErrors);
    if (conditions) value.conditions = conditions;
  }

  if ('recipients' in body) {
    const recipients = validateRecipients(body.recipients, fieldErrors);
    if (recipients) value.recipients = recipients;
  }

  if ('cadence' in body) {
    if (!Cadence.includes(body.cadence)) {
      fieldErrors.push(fieldError('cadence', `must be one of ${Cadence.join('/')}`));
    } else {
      value.cadence = body.cadence;
    }
  }

  if ('time_of_day' in body) {
    if (body.time_of_day === null) {
      value.time_of_day = null;
    } else if (isBlank(body.time_of_day) || !TIME_OF_DAY_RE.test(body.time_of_day)) {
      fieldErrors.push(fieldError('time_of_day', 'must be HH:MM'));
    } else {
      value.time_of_day = body.time_of_day;
    }
  }

  if (value.cadence === 'daily' && value.time_of_day === undefined) {
    fieldErrors.push(fieldError('time_of_day', 'must be HH:MM when cadence is daily'));
  }

  if ('guardrails' in body) {
    const guardrails = validateGuardrails(body.guardrails, fieldErrors);
    value.guardrails = guardrails.value === undefined ? null : guardrails.value;
  }

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

module.exports = { WRITABLE_FIELDS, validateCreate, validatePatch };
