'use strict';

function valuesEqual(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }
  return a === b;
}

// Computes the per-row diff preview for an update (api-contract §6 `diff_preview`):
// only fields present (non-undefined) in `normalized` are considered — a field left
// `undefined` means "unchanged" (blank cell) and is never reported as a diff, even if
// it differs from some other representation of the existing record.
function computeDiff(existing, normalized) {
  const diff = {};
  for (const [key, newValue] of Object.entries(normalized)) {
    if (newValue === undefined) continue;
    const oldValue = existing ? existing[key] : undefined;
    if (!valuesEqual(oldValue ?? null, newValue)) {
      diff[key] = { old: oldValue ?? null, new: newValue };
    }
  }
  return Object.keys(diff).length ? diff : null;
}

module.exports = { computeDiff };
