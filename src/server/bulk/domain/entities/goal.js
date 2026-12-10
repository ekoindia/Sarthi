'use strict';

const {
  isBlank,
  parseDateStrict,
  parseDecimalStrict,
  parseIntStrict,
  normalizeEnumValue,
  resolveOptionalField,
} = require('../validationHelpers');
const {
  GoalType,
  Metric,
  Unit,
  Direction,
  Priority,
  Cadence,
  METRIC_ALLOWED_UNITS,
  GOAL_ALLOWED_STATUSES_BY_TYPE,
  GOAL_TERMINAL_STATUSES,
} = require('../enums');
const { computeDiff } = require('../diff');
const { checkBusinessRefMatchesScope, requireBusinessScope } = require('../businessScope');

// functional-spec §4.2 growth_pct cap ("> 0 and ≤ configured cap"). No config column is
// wired for it, so the domain applies a conservative platform default here; a Business
// override would layer in above this without changing the reject/fallback rule below.
const GROWTH_PCT_CAP = 500;

// docs/architecture/data-model.md §4.4.
const ENTITY_TYPE = 'goal';
const REQUIRED_HEADERS = [
  'external_ref',
  'micro_entrepreneur_ref',
  'product_activity_ref',
  'title',
  'goal_type',
  'metric',
  'target_value',
  'unit',
];

function todayIso(today) {
  const d = today || new Date();
  return d.toISOString().slice(0, 10);
}

// context: { businessId, businessExternalRef, today?: Date }
// resolver: {
//   findExisting(businessId, externalRef) => existingGoal | null
//   findMicroEntrepreneur(businessId, ref) => { id, status } | null
//   findProductActivity(businessId, ref) => { id, status, is_active } | null
//   findActiveGoalTriple(businessId, meId, productActivityId, metric, excludeExternalRef) => { external_ref } | null
// }
function validateRow({ raw, rowNumber, context, resolver }) {
  const errors = [];
  const today = todayIso(context.today);

  const scopeGate = requireBusinessScope(context);
  if (!scopeGate.ok) errors.push(scopeGate.error);

  const scopeCheck = checkBusinessRefMatchesScope(raw, context);
  if (!scopeCheck.ok) errors.push(scopeCheck.error);

  const externalRef = (raw.external_ref || '').trim();
  if (isBlank(externalRef)) errors.push('external_ref is required');

  const title = (raw.title || '').trim();
  if (isBlank(title)) errors.push('title is required');

  const existing = externalRef && resolver ? resolver.findExisting(context.businessId, externalRef) : null;
  const isUpdate = !!existing;

  let goalType;
  if (isBlank(raw.goal_type)) {
    errors.push('goal_type is required');
  } else {
    goalType = normalizeEnumValue(raw.goal_type);
    if (!GoalType.includes(goalType)) errors.push(`goal_type must be one of ${GoalType.join('/')}`);
    else if (isUpdate && existing.goal_type !== goalType) {
      errors.push(`goal_type is immutable after create — existing is '${existing.goal_type}', row has '${goalType}'`);
    }
  }

  const meRef = (raw.micro_entrepreneur_ref || '').trim();
  let me = null;
  if (isBlank(meRef)) {
    errors.push('micro_entrepreneur_ref is required');
  } else {
    me = resolver.findMicroEntrepreneur(context.businessId, meRef);
    if (!me) errors.push(`micro_entrepreneur_ref '${meRef}' not found in this Business`);
    else if (me.status !== 'active') errors.push(`micro_entrepreneur_ref '${meRef}' is not Active`);
    else if (isUpdate && existing.micro_entrepreneur_id !== me.id) {
      errors.push('micro_entrepreneur_ref is immutable after create');
    }
  }

  const productRef = (raw.product_activity_ref || '').trim();
  let product = null;
  if (isBlank(productRef)) {
    errors.push('product_activity_ref is required');
  } else {
    product = resolver.findProductActivity(context.businessId, productRef);
    if (!product) errors.push(`product_activity_ref '${productRef}' not found in this Business`);
    else if (isUpdate && existing.product_activity_id !== product.id) {
      errors.push('product_activity_ref is immutable after create');
    } else if (!isUpdate && !product.is_active) {
      errors.push(`product_activity_ref '${productRef}' is inactive — inactive Products/Activities cannot be selected for new Goals`);
    }
  }

  let metric;
  if (isBlank(raw.metric)) {
    errors.push('metric is required');
  } else {
    metric = normalizeEnumValue(raw.metric);
    if (!Metric.includes(metric)) errors.push(`metric must be one of ${Metric.join('/')}`);
  }

  let targetValue;
  if (isBlank(raw.target_value)) {
    errors.push('target_value is required');
  } else {
    const parsed = parseDecimalStrict(raw.target_value);
    if (!parsed.ok) errors.push('target_value ' + parsed.error);
    else if (parsed.value <= 0) errors.push('target_value must be > 0');
    else targetValue = parsed.value;
  }

  let unit;
  if (isBlank(raw.unit)) {
    errors.push('unit is required');
  } else {
    unit = normalizeEnumValue(raw.unit);
    if (!Unit.includes(unit)) errors.push(`unit must be one of ${Unit.join('/')}`);
    else if (metric && METRIC_ALLOWED_UNITS[metric] && !METRIC_ALLOWED_UNITS[metric].includes(unit)) {
      errors.push(`unit '${unit}' is not compatible with metric '${metric}' (allowed: ${METRIC_ALLOWED_UNITS[metric].join('/')})`);
    }
  }

  const normalized = {};

  const directionResult = resolveOptionalField(raw.direction, (v) => {
    const d = normalizeEnumValue(v);
    return Direction.includes(d) ? { ok: true, value: d } : { ok: false, error: `direction must be one of ${Direction.join('/')}` };
  });
  if (directionResult.error) errors.push(directionResult.error);
  else if (!directionResult.skip) normalized.direction = directionResult.value;
  else if (!isUpdate) normalized.direction = 'increase';

  const baselineValueResult = resolveOptionalField(raw.baseline_value, (v) => {
    const parsed = parseDecimalStrict(v);
    if (!parsed.ok) return parsed;
    return parsed.value >= 0 ? parsed : { ok: false, error: 'baseline_value must be ≥ 0' };
  });
  if (baselineValueResult.error) errors.push('baseline_value ' + baselineValueResult.error);
  else if (!baselineValueResult.skip) normalized.baseline_value = baselineValueResult.value;

  const baselineAsOfResult = resolveOptionalField(raw.baseline_as_of, parseDateStrict);
  if (baselineAsOfResult.error) errors.push('baseline_as_of ' + baselineAsOfResult.error);
  else if (!baselineAsOfResult.skip) normalized.baseline_as_of = baselineAsOfResult.value;

  // ── baseline_mode / growth_pct (functional-spec §4.2, §4.7 AC1) ──────────────────────
  // A Monthly goal may target growth relative to the prior period instead of an absolute
  // number. `growth_pct` is an INPUT convenience that resolves into the physical
  // `target_value` column at validation time (baseline_mode / growth_pct have no column of
  // their own), so no schema change is needed and the agent/dashboard read a concrete
  // target as they do today. AC1: a growth_pct goal with NO prior-period baseline must not
  // silently compute a target off a null baseline — it falls back to Absolute mode using
  // the provided target, with an explicit warning. These fields only engage when supplied,
  // so pre-existing Absolute rows validate exactly as before.
  let growthWarning = null;
  if (!isBlank(raw.baseline_mode) || !isBlank(raw.growth_pct)) {
    let baselineMode;
    if (!isBlank(raw.baseline_mode)) {
      baselineMode = normalizeEnumValue(raw.baseline_mode);
      if (baselineMode !== 'absolute' && baselineMode !== 'growth_pct') {
        errors.push("baseline_mode must be 'absolute' or 'growth_pct'");
        baselineMode = undefined;
      } else if (baselineMode === 'growth_pct' && goalType && goalType !== 'monthly_recurring') {
        errors.push('baseline_mode=growth_pct only applies to monthly_recurring goals');
      }
    }

    if (!isBlank(raw.growth_pct) && baselineMode !== 'growth_pct') {
      errors.push('growth_pct is only valid when baseline_mode=growth_pct');
    }

    if (baselineMode === 'growth_pct' && goalType === 'monthly_recurring') {
      let growthPct;
      if (isBlank(raw.growth_pct)) {
        errors.push('growth_pct is required when baseline_mode=growth_pct');
      } else {
        const gp = parseDecimalStrict(raw.growth_pct);
        if (!gp.ok) errors.push('growth_pct ' + gp.error);
        else if (gp.value <= 0) errors.push('growth_pct must be > 0');
        else if (gp.value > GROWTH_PCT_CAP) errors.push(`growth_pct must be ≤ ${GROWTH_PCT_CAP} (configured cap)`);
        else growthPct = gp.value;
      }

      if (growthPct != null) {
        // Prior-period baseline: this row's baseline_value, else the existing goal's
        // (on update). This is the figure growth is measured against.
        const prior =
          normalized.baseline_value != null
            ? Number(normalized.baseline_value)
            : isUpdate && existing && existing.baseline_value != null
            ? Number(existing.baseline_value)
            : null;
        if (prior == null) {
          // AC1: no prior-period baseline → fall back to Absolute, keep the literal target.
          growthWarning =
            'baseline_mode=growth_pct has no prior-period baseline_value — fell back to Absolute mode using the provided target rather than computing off a null baseline';
        } else if (targetValue != null) {
          const derived = Math.round(prior * (1 + growthPct / 100) * 100) / 100;
          if (derived <= 0) {
            errors.push('growth_pct-derived target_value must be > 0');
          } else {
            growthWarning = `target derived from growth_pct: baseline ${prior} × (1 + ${growthPct}%) = ${derived}`;
            targetValue = derived;
          }
        }
      }
    }
  }

  // Monthly vs one-time field groups (data-model §4.4 cross-field rule).
  if (goalType === 'monthly_recurring') {
    if (isBlank(raw.period)) {
      errors.push('period is required when goal_type=monthly_recurring');
    } else {
      const period = normalizeEnumValue(raw.period);
      if (!Cadence.includes(period)) errors.push(`period must be one of ${Cadence.join('/')}`);
      else normalized.period = period;
    }
    if (!isBlank(raw.due_date)) {
      errors.push('due_date must be empty when goal_type=monthly_recurring');
    }
  } else if (goalType === 'one_time') {
    if (!isBlank(raw.period)) {
      errors.push('period must be empty when goal_type=one_time');
    }
    if (isBlank(raw.due_date)) {
      errors.push('due_date is required when goal_type=one_time');
    } else {
      const parsed = parseDateStrict(raw.due_date);
      if (!parsed.ok) errors.push('due_date ' + parsed.error);
      else {
        const floor = isUpdate ? today : today;
        if (parsed.value < floor) {
          errors.push(isUpdate ? 'due_date cannot be moved earlier than today' : 'due_date must be a future date');
        } else if (!isUpdate && parsed.value === today) {
          errors.push('due_date must be a future date');
        } else {
          normalized.due_date = parsed.value;
        }
      }
    }
  }

  const anchorResult = resolveOptionalField(raw.period_anchor_day, (v) => {
    const parsed = parseIntStrict(v);
    if (!parsed.ok) return parsed;
    return parsed.value >= 1 && parsed.value <= 28 ? parsed : { ok: false, error: 'period_anchor_day must be 1-28' };
  });
  if (anchorResult.error) errors.push(anchorResult.error);
  else if (!anchorResult.skip) normalized.period_anchor_day = anchorResult.value;
  else if (!isUpdate && goalType === 'monthly_recurring') normalized.period_anchor_day = 1;

  const recursUntilResult = resolveOptionalField(raw.recurs_until, parseDateStrict);
  if (recursUntilResult.error) errors.push('recurs_until ' + recursUntilResult.error);
  else if (!recursUntilResult.skip) normalized.recurs_until = recursUntilResult.value;

  if (isBlank(raw.starts_on)) {
    if (!isUpdate) normalized.starts_on = today;
  } else {
    const parsed = parseDateStrict(raw.starts_on);
    if (!parsed.ok) errors.push('starts_on ' + parsed.error);
    else if (isUpdate) {
      if (existing.starts_on !== parsed.value) errors.push('starts_on is immutable after create');
    } else if (parsed.value < today) {
      errors.push('starts_on must not be before today for a new goal');
    } else {
      normalized.starts_on = parsed.value;
    }
  }

  const priorityResult = resolveOptionalField(raw.priority, (v) => {
    const p = normalizeEnumValue(v);
    return Priority.includes(p) ? { ok: true, value: p } : { ok: false, error: `priority must be one of ${Priority.join('/')}` };
  });
  if (priorityResult.error) errors.push(priorityResult.error);
  else if (!priorityResult.skip) normalized.priority = priorityResult.value;

  let effectiveStatus = isUpdate ? existing.status : 'active';
  if (!isBlank(raw.status)) {
    const s = normalizeEnumValue(raw.status);
    const allowed = goalType ? GOAL_ALLOWED_STATUSES_BY_TYPE[goalType] : null;
    if (allowed && !allowed.includes(s)) {
      errors.push(`status '${s}' is not valid for goal_type '${goalType}' (allowed: ${allowed.join('/')})`);
    } else {
      normalized.status = s;
      effectiveStatus = s;
    }
  } else if (!isUpdate) {
    normalized.status = 'active';
    effectiveStatus = 'active';
  }

  // Required fields must be folded into `normalized` before the terminal-goal check
  // below, or a change to one of them (e.g. target_value) would go undetected.
  if (!errors.length) {
    normalized.external_ref = externalRef;
    normalized.title = title;
    normalized.goal_type = goalType;
    normalized.micro_entrepreneur_id = me.id;
    normalized.product_activity_id = product.id;
    normalized.metric = metric;
    normalized.target_value = targetValue;
    normalized.unit = unit;
  }

  if (isUpdate && GOAL_TERMINAL_STATUSES.includes(existing.status)) {
    const wouldChangeSomething = Object.keys(normalized).some(
      (k) => normalized[k] !== undefined && !isEqualToExisting(existing, k, normalized[k])
    );
    if (wouldChangeSomething) {
      errors.push(`goal is terminal (status '${existing.status}') and is read-only via bulk upload`);
    }
  }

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
      meta: null,
    };
  }

  let warning = null;
  if (effectiveStatus === 'active') {
    const conflict = resolver.findActiveGoalTriple
      ? resolver.findActiveGoalTriple(context.businessId, me.id, product.id, metric, externalRef)
      : null;
    if (conflict) {
      return {
        row_number: rowNumber,
        raw_row: raw,
        row_status: 'invalid',
        error_reason: `would create a second active Goal for this (micro_entrepreneur, product_activity, metric) — conflicts with existing Goal '${conflict.external_ref}'`,
        warning: null,
        is_update: isUpdate,
        target_external_ref: externalRef,
        normalized: null,
        diff_preview: null,
        meta: null,
      };
    }
  }

  const diffPreview = isUpdate ? computeDiff(existing, normalized) : null;
  if (
    isUpdate &&
    goalType === 'monthly_recurring' &&
    diffPreview &&
    diffPreview.target_value &&
    existing.status === 'active'
  ) {
    warning = 'target_value change applies from the next period start, not the current period';
  }

  if (growthWarning) warning = warning ? `${growthWarning}; ${warning}` : growthWarning;

  return {
    row_number: rowNumber,
    raw_row: raw,
    row_status: 'valid',
    error_reason: null,
    warning,
    is_update: isUpdate,
    target_external_ref: externalRef,
    normalized,
    diff_preview: diffPreview,
    meta: { micro_entrepreneur_id: me.id, product_activity_id: product.id, metric, effective_status: effectiveStatus },
  };
}

function isEqualToExisting(existing, key, value) {
  const existingValue = existing ? existing[key] : undefined;
  return existingValue === value;
}

module.exports = { ENTITY_TYPE, REQUIRED_HEADERS, validateRow };
