'use strict';

// Field-level validation/normalization for the Goal resource.
// Sources: docs/architecture/data-model.md §1.4/§4.4, docs/specs/functional-spec.md §4, docs/specs/api-contract.md §4/§0.3/§0.7.

const {
  GoalType,
  GoalStatus,
  Metric,
  Unit,
  Direction,
  Cadence,
  Priority,
  METRIC_UNIT_COMPAT,
  TERMINAL_STATUSES,
} = require('./enums');

const EXTERNAL_REF_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Every field a client may send on create; `id`/derived rollup fields are never
// accepted on write (api-contract §4 — "present in a write body is ignored").
const WRITABLE_FIELDS = new Set([
  'external_ref',
  'business_id',
  'micro_entrepreneur_id',
  'micro_entrepreneur_ref',
  'product_activity_id',
  'product_activity_ref',
  'title',
  'goal_type',
  'metric',
  'target_value',
  'unit',
  'direction',
  'baseline_value',
  'baseline_as_of',
  'period',
  'period_anchor_day',
  'recurs_until',
  'due_date',
  'starts_on',
  'priority',
  'status',
]);

// Fields that are immutable once a Goal exists (functional-spec §4.4/§4.5 "Immutable
// on update"); a PATCH naming one of these with a different value is 422.
const IMMUTABLE_ON_PATCH = new Set([
  'goal_type',
  'micro_entrepreneur_id',
  'product_activity_id',
  'starts_on',
]);

const NULLABLE_FIELDS = new Set([
  'baseline_value',
  'baseline_as_of',
  'period',
  'period_anchor_day',
  'recurs_until',
  'due_date',
  'priority',
]);

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function isValidDate(v) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function fieldError(field, reason) {
  return { field, reason };
}

// Resolves an id-or-ref reference pair (api-contract §0.3): exactly one of
// `body[idField]` / `body[refField]` must be present. Looks the record up in
// `table` (scoped to `businessId`, excluding soft-deleted rows) via `refColumn`.
// Returns `{ fieldErrors }` or `{ row }`.
function resolveRef(db, businessId, body, { idField, refField, table, refColumn, label }) {
  const hasId = !isBlank(body[idField]);
  const hasRef = !isBlank(body[refField]);
  if (hasId === hasRef) {
    return {
      fieldErrors: [
        fieldError(idField, `exactly one of ${idField} or ${refField} must be present`),
      ],
    };
  }
  let row;
  if (hasId) {
    row = db
      .prepare(`SELECT * FROM ${table} WHERE id = ? AND business_id = ? AND deleted_at IS NULL`)
      .get(String(body[idField]), businessId);
  } else {
    row = db
      .prepare(
        `SELECT * FROM ${table} WHERE ${refColumn} = ? AND business_id = ? AND deleted_at IS NULL`
      )
      .get(String(body[refField]).trim(), businessId);
  }
  if (!row) {
    return {
      fieldErrors: [fieldError(hasId ? idField : refField, `${label} not found in this Business`)],
    };
  }
  return { row };
}

// Validates the goal_type-driven cross-field rules (data-model §4.4): monthly_recurring
// requires `period` and forbids `due_date`; one_time requires `due_date` and forbids
// `period`. Mutates `value`/pushes onto `fieldErrors`.
function applyGoalTypeFields(goalType, body, value, fieldErrors, { patchMode } = {}) {
  if (goalType === 'monthly_recurring') {
    if (patchMode ? 'period' in body : true) {
      const period = isBlank(body.period) ? 'monthly' : body.period;
      if (!Cadence.includes(period)) {
        fieldErrors.push(fieldError('period', `must be one of ${Cadence.join('/')}`));
      } else {
        value.period = period;
      }
    }
    if (!patchMode || 'due_date' in body) {
      if (!isBlank(body.due_date)) {
        fieldErrors.push(fieldError('due_date', 'must be empty when goal_type is monthly_recurring'));
      } else {
        value.due_date = null;
      }
    }
    if (!patchMode || 'period_anchor_day' in body) {
      if (isBlank(body.period_anchor_day)) {
        value.period_anchor_day = patchMode ? value.period_anchor_day : 1;
      } else {
        const n = Number(body.period_anchor_day);
        if (!Number.isInteger(n) || n < 1 || n > 28) {
          fieldErrors.push(fieldError('period_anchor_day', 'must be an integer between 1 and 28'));
        } else {
          value.period_anchor_day = n;
        }
      }
    }
    if (!patchMode || 'recurs_until' in body) {
      if (isBlank(body.recurs_until)) {
        value.recurs_until = null;
      } else if (!isValidDate(body.recurs_until)) {
        fieldErrors.push(fieldError('recurs_until', 'must be a valid ISO date'));
      } else {
        value.recurs_until = body.recurs_until;
      }
    }
  } else if (goalType === 'one_time') {
    if (!patchMode || 'due_date' in body) {
      if (isBlank(body.due_date)) {
        if (!patchMode) fieldErrors.push(fieldError('due_date', 'is required when goal_type is one_time'));
      } else if (!isValidDate(body.due_date)) {
        fieldErrors.push(fieldError('due_date', 'must be a valid ISO date'));
      } else if (!patchMode && body.due_date <= todayIsoDate()) {
        fieldErrors.push(fieldError('due_date', 'must be a future date'));
      } else {
        value.due_date = body.due_date;
      }
    }
    if (patchMode ? 'period' in body : true) {
      if (!isBlank(body.period)) {
        fieldErrors.push(fieldError('period', 'must be empty when goal_type is one_time'));
      } else {
        value.period = null;
      }
    }
    if (!patchMode) {
      value.period_anchor_day = null;
      value.recurs_until = null;
    } else {
      if ('period_anchor_day' in body && !isBlank(body.period_anchor_day)) {
        fieldErrors.push(fieldError('period_anchor_day', 'not applicable to one_time goals'));
      }
      if ('recurs_until' in body && !isBlank(body.recurs_until)) {
        fieldErrors.push(fieldError('recurs_until', 'not applicable to one_time goals'));
      }
    }
  }
}

// Validates+normalizes a create body (`POST /goals`). `ctx = { db, businessId }`.
// Returns `{ fieldErrors: [...] }` or `{ value: {...}, microEntrepreneur, productActivity }`.
function validateCreate(body, ctx) {
  const fieldErrors = [];
  const value = {};

  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const externalRef = typeof body.external_ref === 'string' ? body.external_ref.trim() : '';
  if (isBlank(externalRef)) {
    fieldErrors.push(fieldError('external_ref', 'is required'));
  } else if (!EXTERNAL_REF_RE.test(externalRef)) {
    fieldErrors.push(fieldError('external_ref', 'must be 1-64 alphanumeric/hyphen/underscore characters'));
  } else {
    value.external_ref = externalRef;
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (isBlank(title)) {
    fieldErrors.push(fieldError('title', 'is required'));
  } else if (title.length > 200) {
    fieldErrors.push(fieldError('title', 'must be at most 200 characters'));
  } else {
    value.title = title;
  }

  if (isBlank(body.goal_type)) {
    fieldErrors.push(fieldError('goal_type', 'is required'));
  } else if (!GoalType.includes(body.goal_type)) {
    fieldErrors.push(fieldError('goal_type', `must be one of ${GoalType.join('/')}`));
  } else {
    value.goal_type = body.goal_type;
  }

  if (isBlank(body.metric)) {
    fieldErrors.push(fieldError('metric', 'is required'));
  } else if (!Metric.includes(body.metric)) {
    fieldErrors.push(fieldError('metric', `must be one of ${Metric.join('/')}`));
  } else {
    value.metric = body.metric;
  }

  if (isBlank(body.target_value)) {
    fieldErrors.push(fieldError('target_value', 'is required'));
  } else {
    const n = Number(body.target_value);
    if (!Number.isInteger(n) || n <= 0) {
      fieldErrors.push(fieldError('target_value', 'must be a positive integer'));
    } else {
      value.target_value = n;
    }
  }

  if (isBlank(body.unit)) {
    fieldErrors.push(fieldError('unit', 'is required'));
  } else if (!Unit.includes(body.unit)) {
    fieldErrors.push(fieldError('unit', `must be one of ${Unit.join('/')}`));
  } else {
    value.unit = body.unit;
  }

  if (value.metric && value.unit) {
    const compat = METRIC_UNIT_COMPAT[value.metric] || Unit;
    if (!compat.includes(value.unit)) {
      fieldErrors.push(fieldError('unit', `not compatible with metric '${value.metric}' (expected ${compat.join('/')})`));
    }
  }

  value.direction = 'increase';
  if (!isBlank(body.direction)) {
    if (!Direction.includes(body.direction)) {
      fieldErrors.push(fieldError('direction', `must be one of ${Direction.join('/')}`));
    } else {
      value.direction = body.direction;
    }
  }

  if (isBlank(body.baseline_value)) {
    value.baseline_value = null;
  } else {
    const n = Number(body.baseline_value);
    if (!Number.isInteger(n) || n < 0) {
      fieldErrors.push(fieldError('baseline_value', 'must be a non-negative integer'));
    } else {
      value.baseline_value = n;
    }
  }

  if (isBlank(body.baseline_as_of)) {
    value.baseline_as_of = null;
  } else if (!isValidDate(body.baseline_as_of)) {
    fieldErrors.push(fieldError('baseline_as_of', 'must be a valid ISO date'));
  } else {
    value.baseline_as_of = body.baseline_as_of;
  }

  value.starts_on = todayIsoDate();
  if (!isBlank(body.starts_on)) {
    if (!isValidDate(body.starts_on)) {
      fieldErrors.push(fieldError('starts_on', 'must be a valid ISO date'));
    } else if (body.starts_on < todayIsoDate()) {
      fieldErrors.push(fieldError('starts_on', 'must not be before today'));
    } else {
      value.starts_on = body.starts_on;
    }
  }

  value.priority = 'normal';
  if (!isBlank(body.priority)) {
    if (!Priority.includes(body.priority)) {
      fieldErrors.push(fieldError('priority', `must be one of ${Priority.join('/')}`));
    } else {
      value.priority = body.priority;
    }
  }

  value.status = 'active';
  if (!isBlank(body.status)) {
    if (!GoalStatus.includes(body.status) || TERMINAL_STATUSES.includes(body.status)) {
      fieldErrors.push(fieldError('status', 'must be one of draft/active/paused on create'));
    } else {
      value.status = body.status;
    }
  }

  if (value.goal_type) {
    applyGoalTypeFields(value.goal_type, body, value, fieldErrors);
  }

  let microEntrepreneur = null;
  let productActivity = null;
  if (ctx && ctx.db) {
    const meResult = resolveRef(ctx.db, ctx.businessId, body, {
      idField: 'micro_entrepreneur_id',
      refField: 'micro_entrepreneur_ref',
      table: 'micro_entrepreneur',
      refColumn: 'external_ref',
      label: 'Micro-entrepreneur',
    });
    if (meResult.fieldErrors) {
      fieldErrors.push(...meResult.fieldErrors);
    } else {
      microEntrepreneur = meResult.row;
      if (microEntrepreneur.status !== 'active') {
        fieldErrors.push(fieldError('micro_entrepreneur_id', 'Micro-entrepreneur must be Active'));
      } else {
        value.micro_entrepreneur_id = microEntrepreneur.id;
      }
    }

    const paResult = resolveRef(ctx.db, ctx.businessId, body, {
      idField: 'product_activity_id',
      refField: 'product_activity_ref',
      table: 'product_activity',
      refColumn: 'external_ref',
      label: 'Product/Activity',
    });
    if (paResult.fieldErrors) {
      fieldErrors.push(...paResult.fieldErrors);
    } else {
      productActivity = paResult.row;
      if (!productActivity.is_active) {
        fieldErrors.push(fieldError('product_activity_id', 'Product/Activity must be Active to create a new Goal against it'));
      } else {
        value.product_activity_id = productActivity.id;
      }
    }
  }

  if (fieldErrors.length) return { fieldErrors };
  return { value, microEntrepreneur, productActivity };
}

// Validates+normalizes a PATCH body against an `existing` goal row (wire shape).
// `ctx = { db }` (businessId is implied by `existing.business_id`). Returns
// `{ fieldErrors }`, `{ immutableFields }`, or `{ value: {...changed fields...} }`.
function validatePatch(body, existing, ctx) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const presentKeys = Object.keys(body).filter((k) => WRITABLE_FIELDS.has(k));

  if (TERMINAL_STATUSES.includes(existing.status) && presentKeys.length > 0) {
    return { terminal: true };
  }

  const immutableFields = presentKeys.filter((k) => {
    if (!IMMUTABLE_ON_PATCH.has(k)) return false;
    if (k === 'micro_entrepreneur_id') return body[k] !== existing.micro_entrepreneur_id;
    if (k === 'product_activity_id') return body[k] !== existing.product_activity_id;
    return body[k] !== existing[k];
  });
  // micro_entrepreneur_ref / product_activity_ref count as immutable-field attempts too.
  if ('micro_entrepreneur_ref' in body) immutableFields.push('micro_entrepreneur_ref');
  if ('product_activity_ref' in body) immutableFields.push('product_activity_ref');
  if (immutableFields.length) return { immutableFields };

  const fieldErrors = [];
  const value = {};

  const setOrClear = (field, clearAllowed, validateFn) => {
    if (!(field in body)) return;
    if (body[field] === null) {
      if (!clearAllowed) {
        fieldErrors.push(fieldError(field, 'cannot be cleared (not nullable)'));
        return;
      }
      value[field] = null;
      return;
    }
    validateFn();
  };

  setOrClear('external_ref', false, () => {
    const v = typeof body.external_ref === 'string' ? body.external_ref.trim() : '';
    if (isBlank(v) || !EXTERNAL_REF_RE.test(v)) {
      fieldErrors.push(fieldError('external_ref', 'must be 1-64 alphanumeric/hyphen/underscore characters'));
    } else {
      value.external_ref = v;
    }
  });

  setOrClear('title', false, () => {
    const v = typeof body.title === 'string' ? body.title.trim() : '';
    if (isBlank(v) || v.length > 200) {
      fieldErrors.push(fieldError('title', 'must be 1-200 characters'));
    } else {
      value.title = v;
    }
  });

  setOrClear('metric', false, () => {
    if (!Metric.includes(body.metric)) {
      fieldErrors.push(fieldError('metric', `must be one of ${Metric.join('/')}`));
    } else {
      value.metric = body.metric;
    }
  });

  setOrClear('target_value', false, () => {
    const n = Number(body.target_value);
    if (!Number.isInteger(n) || n <= 0) {
      fieldErrors.push(fieldError('target_value', 'must be a positive integer'));
    } else {
      value.target_value = n;
    }
  });

  setOrClear('unit', false, () => {
    if (!Unit.includes(body.unit)) {
      fieldErrors.push(fieldError('unit', `must be one of ${Unit.join('/')}`));
    } else {
      value.unit = body.unit;
    }
  });

  const effectiveMetric = value.metric || existing.metric;
  const effectiveUnit = value.unit || existing.unit;
  if (('metric' in value || 'unit' in value)) {
    const compat = METRIC_UNIT_COMPAT[effectiveMetric] || Unit;
    if (!compat.includes(effectiveUnit)) {
      fieldErrors.push(fieldError('unit', `not compatible with metric '${effectiveMetric}' (expected ${compat.join('/')})`));
    }
  }

  setOrClear('direction', false, () => {
    if (!Direction.includes(body.direction)) {
      fieldErrors.push(fieldError('direction', `must be one of ${Direction.join('/')}`));
    } else {
      value.direction = body.direction;
    }
  });

  setOrClear('baseline_value', true, () => {
    const n = Number(body.baseline_value);
    if (!Number.isInteger(n) || n < 0) {
      fieldErrors.push(fieldError('baseline_value', 'must be a non-negative integer'));
    } else {
      value.baseline_value = n;
    }
  });

  setOrClear('baseline_as_of', true, () => {
    if (!isValidDate(body.baseline_as_of)) {
      fieldErrors.push(fieldError('baseline_as_of', 'must be a valid ISO date'));
    } else {
      value.baseline_as_of = body.baseline_as_of;
    }
  });

  setOrClear('priority', true, () => {
    if (!Priority.includes(body.priority)) {
      fieldErrors.push(fieldError('priority', `must be one of ${Priority.join('/')}`));
    } else {
      value.priority = body.priority;
    }
  });

  setOrClear('status', false, () => {
    if (!GoalStatus.includes(body.status)) {
      fieldErrors.push(fieldError('status', `must be one of ${GoalStatus.join('/')}`));
    } else {
      value.status = body.status;
    }
  });

  const goalType = existing.goal_type;
  applyGoalTypeFields(goalType, body, value, fieldErrors, { patchMode: true });

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

module.exports = {
  EXTERNAL_REF_RE,
  WRITABLE_FIELDS,
  IMMUTABLE_ON_PATCH,
  NULLABLE_FIELDS,
  isBlank,
  isValidDate,
  todayIsoDate,
  resolveRef,
  validateCreate,
  validatePatch,
};
