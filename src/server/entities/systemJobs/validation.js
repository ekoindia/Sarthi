'use strict';

const TIME_OF_DAY_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function fieldError(field, reason) {
  return { field, reason };
}

// Same JSON-merge-patch shape as every other entity's validatePatch: only
// keys present in `body` are validated/applied. `existing` is the current
// row (API-shaped), used only to check the daily-needs-a-time-of-day rule
// against values this patch doesn't itself touch.
function validatePatch(body, existing) {
  const fieldErrors = [];
  const value = {};

  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') {
      fieldErrors.push(fieldError('enabled', 'must be a boolean'));
    } else {
      value.enabled = body.enabled;
    }
  }

  if ('cadence' in body) {
    if (body.cadence !== 'daily' && body.cadence !== 'manual') {
      fieldErrors.push(fieldError('cadence', "must be 'daily' or 'manual'"));
    } else {
      value.cadence = body.cadence;
    }
  }

  if ('time_of_day' in body) {
    if (body.time_of_day !== null && !TIME_OF_DAY_RE.test(String(body.time_of_day))) {
      fieldErrors.push(fieldError('time_of_day', "must be 'HH:MM' (24h) or null"));
    } else {
      value.time_of_day = body.time_of_day;
    }
  }

  // A 'daily' cadence needs a time to run at — whether newly set in this
  // same patch or already present from before.
  const effectiveCadence = value.cadence ?? existing?.cadence;
  const effectiveTimeOfDay = 'time_of_day' in value ? value.time_of_day : existing?.time_of_day;
  if (effectiveCadence === 'daily' && !effectiveTimeOfDay) {
    fieldErrors.push(fieldError('time_of_day', "is required when cadence is 'daily'"));
  }

  return { fieldErrors: fieldErrors.length ? fieldErrors : null, value };
}

module.exports = { validatePatch };
