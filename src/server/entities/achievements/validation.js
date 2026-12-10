'use strict';

// Field-level validation/normalization for the Achievement (`progress_event`)
// resource. Sources: docs/architecture/data-model.md §1.5/§4.5, docs/specs/functional-spec.md §5,
// docs/specs/api-contract.md §5/§0.7.

const { ValueKind, Unit, EventSource } = require('./enums');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function fieldError(field, reason) {
  return { field, reason };
}

function isValidDate(v) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function todayIso(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

// Resolves the exactly-one-of-{goal_id, goal_ref} addressing rule (api-contract §0.3).
// Returns { fieldErrors } or { goalId, goalRef }.
function resolveGoalRef(body) {
  const hasId = !isBlank(body.goal_id);
  const hasRef = !isBlank(body.goal_ref);
  if (hasId === hasRef) {
    return {
      fieldErrors: [
        fieldError('goal_id', 'exactly one of goal_id or goal_ref must be given, never both or neither'),
      ],
    };
  }
  return hasId ? { goalId: String(body.goal_id).trim() } : { goalRef: String(body.goal_ref).trim() };
}

// Validates+normalizes a create body (`POST /achievements`) against an already-resolved
// `goal` row (business/status checks happen in the controller, which owns the 403/404/
// 409/422 status-code decisions). Returns { fieldErrors } or { value }.
function validateCreate(body, goal, now = Date.now()) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const fieldErrors = [];
  const value = {};
  const today = todayIso(now);

  if (isBlank(body.occurred_on)) {
    fieldErrors.push(fieldError('occurred_on', 'is required'));
  } else if (!isValidDate(body.occurred_on)) {
    fieldErrors.push(fieldError('occurred_on', 'must be a valid ISO-8601 date (YYYY-MM-DD)'));
  } else if (body.occurred_on > today) {
    fieldErrors.push(fieldError('occurred_on', 'cannot be in the future'));
  } else {
    const floor = goal ? goal.current_period_start || goal.starts_on : null;
    if (floor && body.occurred_on < floor) {
      fieldErrors.push(
        fieldError('occurred_on', `cannot pre-date the Goal's ${goal.current_period_start ? 'current period start' : 'start date'} (${floor})`)
      );
    } else {
      value.occurred_on = body.occurred_on;
    }
  }

  if (isBlank(body.value)) {
    fieldErrors.push(fieldError('value', 'is required'));
  } else {
    const n = Number(body.value);
    if (!Number.isFinite(n) || n < 0) {
      fieldErrors.push(fieldError('value', 'must be a decimal ≥ 0'));
    } else {
      value.value = n;
    }
  }

  value.value_kind = 'delta';
  if (!isBlank(body.value_kind)) {
    if (!ValueKind.includes(body.value_kind)) {
      fieldErrors.push(fieldError('value_kind', `must be one of ${ValueKind.join('/')}`));
    } else {
      value.value_kind = body.value_kind;
    }
  }

  value.unit = goal ? goal.unit : undefined;
  if (!isBlank(body.unit)) {
    if (!Unit.includes(body.unit)) {
      fieldErrors.push(fieldError('unit', `must be one of ${Unit.join('/')}`));
    } else if (goal && body.unit !== goal.unit) {
      fieldErrors.push(fieldError('unit', `must be compatible with the Goal's unit '${goal.unit}'`));
    } else {
      value.unit = body.unit;
    }
  }

  if (!isBlank(body.external_ref)) {
    if (typeof body.external_ref !== 'string' || body.external_ref.length > 64) {
      fieldErrors.push(fieldError('external_ref', 'must be a string of at most 64 characters'));
    } else {
      value.external_ref = body.external_ref.trim();
    }
  }

  if (!isBlank(body.note)) {
    if (typeof body.note !== 'string' || body.note.length > 500) {
      fieldErrors.push(fieldError('note', 'must be a string of at most 500 characters'));
    } else {
      value.note = body.note;
    }
  } else {
    value.note = null;
  }

  value.source = 'manual';

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

const PATCHABLE_FIELDS = new Set(['value', 'value_kind', 'unit', 'note', 'external_ref']);
const NULLABLE_FIELDS = new Set(['note', 'external_ref']);

// Validates+normalizes a PATCH body (`PATCH /achievements/{id}`) against the existing
// row and its Goal (for unit-compatibility checks). JSON Merge Patch semantics
// (api-contract §0.7): omitted = unchanged, null = clear (nullable fields only), a
// present value = set. `goal_id`/`occurred_on` are immutable via PATCH (they are the
// record's identity/natural key) — present in the body is a 422, not silently ignored.
function validatePatch(body, existing, goal) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }

  const fieldErrors = [];
  for (const immutable of ['goal_id', 'goal_ref', 'occurred_on', 'micro_entrepreneur_id', 'period_key', 'source']) {
    if (immutable in body) {
      fieldErrors.push(fieldError(immutable, 'is immutable after create — it is part of the record identity'));
    }
  }

  const patch = {};

  if ('value' in body) {
    const n = Number(body.value);
    if (body.value === null || !Number.isFinite(n) || n < 0) {
      fieldErrors.push(fieldError('value', 'must be a decimal ≥ 0'));
    } else {
      patch.value = n;
    }
  }

  if ('value_kind' in body) {
    if (body.value_kind === null || !ValueKind.includes(body.value_kind)) {
      fieldErrors.push(fieldError('value_kind', `must be one of ${ValueKind.join('/')}`));
    } else {
      patch.value_kind = body.value_kind;
    }
  }

  if ('unit' in body) {
    if (body.unit === null || !Unit.includes(body.unit)) {
      fieldErrors.push(fieldError('unit', `must be one of ${Unit.join('/')}`));
    } else if (goal && body.unit !== goal.unit) {
      fieldErrors.push(fieldError('unit', `must be compatible with the Goal's unit '${goal.unit}'`));
    } else {
      patch.unit = body.unit;
    }
  }

  if ('note' in body) {
    if (body.note === null) {
      patch.note = null;
    } else if (typeof body.note !== 'string' || body.note.length > 500) {
      fieldErrors.push(fieldError('note', 'must be a string of at most 500 characters'));
    } else {
      patch.note = body.note;
    }
  }

  if ('external_ref' in body) {
    if (body.external_ref === null) {
      patch.external_ref = null;
    } else if (typeof body.external_ref !== 'string' || body.external_ref.length > 64) {
      fieldErrors.push(fieldError('external_ref', 'must be a string of at most 64 characters'));
    } else {
      patch.external_ref = body.external_ref.trim();
    }
  }

  if (fieldErrors.length) return { fieldErrors };
  return { value: patch };
}

// Validates `POST /achievements/{id}/corrections` (functional-spec §5.6).
function validateCorrection(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { fieldErrors: [fieldError('body', 'must be a JSON object')] };
  }
  const fieldErrors = [];
  const value = {};

  if (isBlank(body.value)) {
    fieldErrors.push(fieldError('value', 'is required'));
  } else {
    const n = Number(body.value);
    if (!Number.isFinite(n) || n < 0) {
      fieldErrors.push(fieldError('value', 'must be a decimal ≥ 0'));
    } else {
      value.value = n;
    }
  }

  if (isBlank(body.reason)) {
    fieldErrors.push(fieldError('reason', 'is required'));
  } else if (typeof body.reason !== 'string' || body.reason.length > 500) {
    fieldErrors.push(fieldError('reason', 'must be a string of at most 500 characters'));
  } else {
    value.reason = body.reason;
  }

  if (fieldErrors.length) return { fieldErrors };
  return { value };
}

module.exports = {
  isBlank,
  isValidDate,
  todayIso,
  resolveGoalRef,
  validateCreate,
  validatePatch,
  validateCorrection,
  PATCHABLE_FIELDS,
  NULLABLE_FIELDS,
  EventSource,
};
