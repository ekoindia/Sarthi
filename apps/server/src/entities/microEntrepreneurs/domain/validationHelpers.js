'use strict';

// Small, local validation primitives. Deliberately not required from apps/server/src/bulk
// (a separately-owned track) — duplicated minimally here so this track has no
// cross-track file dependency that could break under a concurrent, independent change.

function isBlank(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(v) {
  const s = String(v).trim();
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(v) {
  return EMAIL_RE.test(String(v).trim());
}

const E164_RE = /^\+[1-9]\d{6,14}$/;

function isValidE164(v) {
  return E164_RE.test(String(v).trim());
}

function normalizeEnumValue(v) {
  return String(v).trim().toLowerCase();
}

module.exports = { isBlank, isValidDate, isValidEmail, isValidE164, normalizeEnumValue };
