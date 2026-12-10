'use strict';

// Manual-CRUD payload validation for ProductActivity (docs/specs/api-contract.md §3,
// docs/architecture/data-model.md §1.3). Distinct from the bulk-upload row contract (owned by the
// bulk-io track, docs/architecture/data-model.md §4.3) — that one parses CSV/XLSX string cells;
// this one validates a JSON request body with real typed values.

const { ProductKind, Metric, Unit } = require('./enums');

const NAME_MIN = 2;
const NAME_MAX = 120;
const DESCRIPTION_MAX = 2000;

function fieldError(field, reason) {
  return { field, reason };
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

// Validates a manual `POST /products-activities` body. Returns { fieldErrors, normalized }.
// `fieldErrors` empty => normalized is the row ready to insert.
function validateCreate(body) {
  const fieldErrors = [];
  const b = body || {};
  const normalized = {};

  if (!isNonEmptyString(b.external_ref)) {
    fieldErrors.push(fieldError('external_ref', 'is required'));
  } else {
    normalized.external_ref = b.external_ref.trim();
  }

  if (!isNonEmptyString(b.name)) {
    fieldErrors.push(fieldError('name', 'is required'));
  } else {
    const name = b.name.trim();
    if (name.length < NAME_MIN || name.length > NAME_MAX) {
      fieldErrors.push(fieldError('name', `must be ${NAME_MIN}-${NAME_MAX} characters`));
    } else {
      normalized.name = name;
    }
  }

  if (b.kind === undefined || b.kind === null || b.kind === '') {
    fieldErrors.push(fieldError('kind', 'is required'));
  } else if (!ProductKind.includes(b.kind)) {
    fieldErrors.push(fieldError('kind', `must be one of ${ProductKind.join('/')}`));
  } else {
    normalized.kind = b.kind;
  }

  if (b.default_metric === undefined || b.default_metric === null || b.default_metric === '') {
    fieldErrors.push(fieldError('default_metric', 'is required'));
  } else if (!Metric.includes(b.default_metric)) {
    fieldErrors.push(fieldError('default_metric', `must be one of ${Metric.join('/')}`));
  } else {
    normalized.default_metric = b.default_metric;
  }

  if (b.default_unit === undefined || b.default_unit === null || b.default_unit === '') {
    fieldErrors.push(fieldError('default_unit', 'is required'));
  } else if (!Unit.includes(b.default_unit)) {
    fieldErrors.push(fieldError('default_unit', `must be one of ${Unit.join('/')}`));
  } else {
    normalized.default_unit = b.default_unit;
  }

  if (b.description !== undefined && b.description !== null) {
    if (typeof b.description !== 'string' || b.description.length > DESCRIPTION_MAX) {
      fieldErrors.push(fieldError('description', `must be a string ≤ ${DESCRIPTION_MAX} characters`));
    } else {
      normalized.description = b.description;
    }
  } else {
    normalized.description = null;
  }

  if (b.is_active !== undefined) {
    if (typeof b.is_active !== 'boolean') {
      fieldErrors.push(fieldError('is_active', 'must be a boolean'));
    } else {
      normalized.is_active = b.is_active;
    }
  } else {
    normalized.is_active = true;
  }

  return { fieldErrors, normalized };
}

// Validates a `PATCH /products-activities/{id}` body against JSON Merge Patch semantics
// (api-contract §0.7): an omitted field is unchanged; present+null clears a nullable
// field; present+value sets it. `kind` is immutable after create (api-contract §3;
// data-architecture §1.3) — present and different from `existing.kind` is a 422, not a
// silent no-op, so a client is told rather than misled.
function validatePatch(body, existing) {
  const fieldErrors = [];
  const b = body || {};
  const patch = {};

  if (Object.prototype.hasOwnProperty.call(b, 'kind')) {
    if (b.kind !== existing.kind) {
      fieldErrors.push(fieldError('kind', `is immutable after create — existing kind is '${existing.kind}'`));
    }
    // else: same value supplied, a harmless no-op — nothing to patch.
  }

  if (Object.prototype.hasOwnProperty.call(b, 'external_ref')) {
    if (!isNonEmptyString(b.external_ref)) {
      fieldErrors.push(fieldError('external_ref', 'cannot be cleared — it is required'));
    } else {
      patch.external_ref = b.external_ref.trim();
    }
  }

  if (Object.prototype.hasOwnProperty.call(b, 'name')) {
    if (!isNonEmptyString(b.name)) {
      fieldErrors.push(fieldError('name', 'cannot be cleared — it is required'));
    } else {
      const name = b.name.trim();
      if (name.length < NAME_MIN || name.length > NAME_MAX) {
        fieldErrors.push(fieldError('name', `must be ${NAME_MIN}-${NAME_MAX} characters`));
      } else {
        patch.name = name;
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(b, 'default_metric')) {
    if (b.default_metric === null || !Metric.includes(b.default_metric)) {
      fieldErrors.push(fieldError('default_metric', `must be one of ${Metric.join('/')}`));
    } else {
      patch.default_metric = b.default_metric;
    }
  }

  if (Object.prototype.hasOwnProperty.call(b, 'default_unit')) {
    if (b.default_unit === null || !Unit.includes(b.default_unit)) {
      fieldErrors.push(fieldError('default_unit', `must be one of ${Unit.join('/')}`));
    } else {
      patch.default_unit = b.default_unit;
    }
  }

  if (Object.prototype.hasOwnProperty.call(b, 'description')) {
    if (b.description === null) {
      patch.description = null; // explicit clear (nullable field)
    } else if (typeof b.description !== 'string' || b.description.length > DESCRIPTION_MAX) {
      fieldErrors.push(fieldError('description', `must be a string ≤ ${DESCRIPTION_MAX} characters`));
    } else {
      patch.description = b.description;
    }
  }

  if (Object.prototype.hasOwnProperty.call(b, 'is_active')) {
    if (typeof b.is_active !== 'boolean') {
      fieldErrors.push(fieldError('is_active', 'must be a boolean'));
    } else {
      patch.is_active = b.is_active;
    }
  }

  return { fieldErrors, patch };
}

module.exports = { validateCreate, validatePatch, NAME_MIN, NAME_MAX, DESCRIPTION_MAX };
