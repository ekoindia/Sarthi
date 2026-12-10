'use strict';

const { isBlank, parseDateStrict, parseDecimalStrict, normalizeEnumValue, resolveOptionalField } = require('../validationHelpers');
const { ValueKind } = require('../enums');
const { computeDiff } = require('../diff');
const { checkBusinessRefMatchesScope, requireBusinessScope } = require('../businessScope');

// docs/architecture/data-model.md §4.5. Upsert/natural key is (goal_ref, occurred_on) at day
// granularity (data-architecture §1.5, `ux_progress_event_natural_key`) — NOT
// `external_ref`, which is optional here and only unique-if-supplied.
const ENTITY_TYPE = 'progress_event';
const REQUIRED_HEADERS = ['goal_ref', 'occurred_on', 'value'];
const OPEN_GOAL_STATUSES = ['active', 'paused'];

function todayIso(today) {
  const d = today || new Date();
  return d.toISOString().slice(0, 10);
}

// context: { businessId, businessExternalRef, today?: Date }
// resolver: {
//   findGoal(businessId, goalRef) => { id, status, goal_type, unit, starts_on, current_period_start } | null
//   findExistingEvent(businessId, goalId, occurredOn) => { id, value, note, value_kind, unit } | null
//   isPeriodClosed?(goal, occurredOn) => boolean
//   findLaterValue?(goalId, occurredOn) => { occurred_on, value } | null
//   findByExternalRef?(businessId, externalRef) => { goal_id, occurred_on } | null
// }
function validateRow({ raw, rowNumber, context, resolver }) {
  const errors = [];
  const today = todayIso(context.today);

  const scopeGate = requireBusinessScope(context);
  if (!scopeGate.ok) errors.push(scopeGate.error);

  const scopeCheck = checkBusinessRefMatchesScope(raw, context);
  if (!scopeCheck.ok) errors.push(scopeCheck.error);

  const goalRef = (raw.goal_ref || '').trim();
  let goal = null;
  if (isBlank(goalRef)) {
    errors.push('goal_ref is required');
  } else {
    goal = resolver.findGoal(context.businessId, goalRef);
    if (!goal) errors.push(`goal_ref '${goalRef}' not found in this Business`);
    else if (!OPEN_GOAL_STATUSES.includes(goal.status)) {
      errors.push(`goal_ref '${goalRef}' is '${goal.status}' — Achievements can only be added to an Active or Paused Goal`);
    }
  }

  let occurredOn;
  if (isBlank(raw.occurred_on)) {
    errors.push('occurred_on is required');
  } else {
    const parsed = parseDateStrict(raw.occurred_on);
    if (!parsed.ok) errors.push('occurred_on ' + parsed.error);
    else if (parsed.value > today) {
      errors.push('occurred_on cannot be in the future');
    } else {
      const floor = goal ? goal.current_period_start || goal.starts_on : null;
      if (floor && parsed.value < floor) {
        errors.push(`occurred_on cannot pre-date the Goal's ${goal.current_period_start ? 'current period start' : 'start date'} (${floor})`);
      } else {
        occurredOn = parsed.value;
      }
    }
  }

  let value;
  if (isBlank(raw.value)) {
    errors.push('value is required');
  } else {
    const parsed = parseDecimalStrict(raw.value);
    if (!parsed.ok) errors.push('value ' + parsed.error);
    else if (parsed.value < 0) errors.push('value must be ≥ 0');
    else value = parsed.value;
  }

  if (goal && occurredOn && resolver.isPeriodClosed && resolver.isPeriodClosed(goal, occurredOn)) {
    return {
      row_number: rowNumber,
      raw_row: raw,
      row_status: 'invalid',
      error_reason: `goal_ref '${goalRef}' period containing ${occurredOn} is already closed — use the Historical Correction flow (/achievements/{id}/corrections), not bulk upload`,
      warning: null,
      is_update: false,
      target_external_ref: `${goalRef}@${occurredOn}`,
      normalized: null,
      diff_preview: null,
    };
  }

  const existing =
    goal && occurredOn && resolver.findExistingEvent
      ? resolver.findExistingEvent(context.businessId, goal.id, occurredOn)
      : null;
  const isUpdate = !!existing;

  const normalized = {};

  const valueKindResult = resolveOptionalField(raw.value_kind, (v) => {
    const k = normalizeEnumValue(v);
    return ValueKind.includes(k) ? { ok: true, value: k } : { ok: false, error: `value_kind must be one of ${ValueKind.join('/')}` };
  });
  if (valueKindResult.error) errors.push(valueKindResult.error);
  else if (!valueKindResult.skip) normalized.value_kind = valueKindResult.value;
  else if (!isUpdate) normalized.value_kind = 'delta';

  const unitResult = resolveOptionalField(raw.unit, (v) => ({ ok: true, value: normalizeEnumValue(v) }));
  if (!unitResult.skip) {
    if (goal && goal.unit && unitResult.value !== goal.unit) {
      errors.push(`unit '${unitResult.value}' is not compatible with Goal's unit '${goal.unit}'`);
    } else {
      normalized.unit = unitResult.value;
    }
  } else if (!isUpdate && goal) {
    normalized.unit = goal.unit;
  }

  const externalRef = (raw.external_ref || '').trim();
  if (externalRef && resolver.findByExternalRef) {
    const dupe = resolver.findByExternalRef(context.businessId, externalRef);
    if (dupe && !(goal && dupe.goal_id === goal.id && dupe.occurred_on === occurredOn)) {
      errors.push(`external_ref '${externalRef}' is already used by another Achievement in this Business`);
    }
  }

  const noteResult = resolveOptionalField(raw.note, (v) =>
    v.length <= 500 ? { ok: true, value: v } : { ok: false, error: 'note must be ≤ 500 characters' }
  );
  if (noteResult.error) errors.push(noteResult.error);
  else if (!noteResult.skip) normalized.note = noteResult.value;

  if (errors.length) {
    return {
      row_number: rowNumber,
      raw_row: raw,
      row_status: 'invalid',
      error_reason: errors.join('; '),
      warning: null,
      is_update: isUpdate,
      target_external_ref: goalRef && occurredOn ? `${goalRef}@${occurredOn}` : externalRef || null,
      normalized: null,
      diff_preview: null,
    };
  }

  normalized.goal_id = goal.id;
  normalized.occurred_on = occurredOn;
  normalized.value = value;
  normalized.micro_entrepreneur_id = goal.micro_entrepreneur_id;
  normalized.source = 'bulk_upload';
  if (externalRef) normalized.external_ref = externalRef;

  let warning = null;
  let requiresConfirmation = false;
  if (resolver.findLaterValue) {
    const later = resolver.findLaterValue(goal.id, occurredOn);
    if (later && later.value < value) {
      warning = `value ${value} is higher than the later-dated record on ${later.occurred_on} (${later.value}) — progress appears to have gone backward for that later date`;
      requiresConfirmation = true;
    }
  }

  const diff = isUpdate
    ? computeDiff(existing, { value: normalized.value, note: normalized.note, unit: normalized.unit, value_kind: normalized.value_kind })
    : null;

  return {
    row_number: rowNumber,
    raw_row: raw,
    row_status: 'valid',
    error_reason: null,
    warning,
    requires_confirmation: requiresConfirmation,
    is_update: isUpdate,
    target_external_ref: `${goalRef}@${occurredOn}`,
    normalized,
    diff_preview: diff,
  };
}

module.exports = { ENTITY_TYPE, REQUIRED_HEADERS, validateRow };
