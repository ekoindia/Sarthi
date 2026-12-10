'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inactivityDaysText, passthrough, applyFieldTransforms, resolveSourceField, substituteDateTokens } = require('../fieldTransforms');

test('inactivityDaysText extracts the leading number from normal text', () => {
  assert.equal(inactivityDaysText('3 Days inactive'), 3);
  assert.equal(inactivityDaysText('15 days inactive'), 15);
  assert.equal(inactivityDaysText('120'), 120);
});

test('inactivityDaysText returns null (never 0) for "No transaction data" or anything with no number', () => {
  assert.equal(inactivityDaysText('No transaction data'), null);
  assert.equal(inactivityDaysText(''), null);
  assert.equal(inactivityDaysText(undefined), null);
  assert.equal(inactivityDaysText('N/A'), null);
});

test('applyFieldTransforms adds the derived field without mutating the input row', () => {
  const row = { 'Inactivity Days (RM Level)': '3 Days inactive' };
  const out = applyFieldTransforms(row, [{ sourceField: 'Inactivity Days (RM Level)', as: 'inactivityDays', parser: 'inactivity_days_text' }]);
  assert.equal(out.inactivityDays, 3);
  assert.equal(row.inactivityDays, undefined); // original untouched
});

test('applyFieldTransforms resolves the source column by case/whitespace-insensitive prefix when no exact match exists', () => {
  // Real sheet: the header carries a month suffix that changes over time.
  const row = { "Inactivity Days Aug'26": '12 Days inactive' };
  const out = applyFieldTransforms(row, [{ sourceField: 'Inactivity Days', as: 'inactivityDays', parser: 'inactivity_days_text' }]);
  assert.equal(out.inactivityDays, 12);
});

test('applyFieldTransforms prefers an exact (normalized) match over a prefix match when both exist', () => {
  const row = { 'Inactivity Days': '3 Days inactive', 'Inactivity Days Extra': '99 Days inactive' };
  const out = applyFieldTransforms(row, [{ sourceField: 'inactivity days', as: 'inactivityDays', parser: 'inactivity_days_text' }]);
  assert.equal(out.inactivityDays, 3);
});

test('passthrough aliases a raw column to a clean field name, tolerating a stray trailing space in the real header', () => {
  const row = { 'CSP Code ': '1A850247' };
  const out = applyFieldTransforms(row, [{ sourceField: 'CSP Code', as: 'cspCode', parser: 'passthrough' }]);
  assert.equal(out.cspCode, '1A850247');
  assert.equal(passthrough('x'), 'x');
});

test('applyFieldTransforms is a no-op for an unknown parser or a missing sourceField/as', () => {
  const row = { a: '3 days' };
  assert.deepEqual(applyFieldTransforms(row, [{ sourceField: 'a', as: 'x', parser: 'not_a_real_parser' }]), row);
  assert.deepEqual(applyFieldTransforms(row, [{ as: 'x', parser: 'inactivity_days_text' }]), row);
  assert.deepEqual(applyFieldTransforms(row, undefined), row);
});

test("substituteDateTokens renders {{MMMM'YY}} (full month) and {{MMM'YY}} (abbreviated) against a real UTC date", () => {
  const now = new Date(Date.UTC(2026, 7, 27)); // August 2026
  assert.equal(substituteDateTokens("Total Transaction Count {{MMMM'YY}}", now), 'Total Transaction Count August\'26');
  assert.equal(substituteDateTokens("{{MMM'YY}} Target", now), "Aug'26 Target");
  assert.equal(substituteDateTokens('Total Login Day', now), 'Total Login Day'); // no token, untouched
});

test('resolveSourceField: a bare stable prefix would be genuinely AMBIGUOUS when the sheet keeps last month\'s column alongside this month\'s — the real bug this token feature fixes', () => {
  // Real "Calling Sheet New" shape: BOTH months' columns coexist at once.
  // Object.keys() iteration order puts July before August, so a naive
  // prefix match on "Total Transaction Count" would silently resolve to
  // July's stale value, not August's live one.
  const row = {
    "Total Transaction Count July'26": '400',
    "Total Transaction Count August'26": '650',
  };
  const now = new Date(Date.UTC(2026, 7, 27));
  // The vulnerable bare-prefix config would get the WRONG (July) value:
  assert.equal(resolveSourceField(row, 'Total Transaction Count', now), '400');
  // The token-based config correctly resolves to the CURRENT month's real column:
  assert.equal(resolveSourceField(row, "Total Transaction Count {{MMMM'YY}}", now), '650');
});

test("resolveSourceField: a month-PREFIXED header (\"Aug'26 Target\") — unreachable by plain prefix matching — resolves correctly via {{MMM'YY}}", () => {
  const row = { "Aug'26 Target": '1200', 'DFS Slab\n Target': '999' };
  const now = new Date(Date.UTC(2026, 7, 27));
  assert.equal(resolveSourceField(row, "{{MMM'YY}} Target", now), '1200');
});

test('resolveSourceField: next month, the SAME token-based config resolves to the new column with no config change', () => {
  const row = {
    "Total Transaction Count August'26": '650',
    "Total Transaction Count September'26": '80',
  };
  const september = new Date(Date.UTC(2026, 8, 5));
  assert.equal(resolveSourceField(row, "Total Transaction Count {{MMMM'YY}}", september), '80');
});

test('resolveSourceField defaults `now` to the real current time when the caller omits it', () => {
  const row = { plain: 'value' };
  assert.equal(resolveSourceField(row, 'plain'), 'value'); // untouched by token substitution, still works
});

// {{PREV_MMMM'YY}}/{{PREV_MMM'YY}} — added for a real case (SBI Kiosk's
// "Total Transactions"): the sheet has no per-CSP target column for this
// metric at all, so the business's own real fallback is "last month's
// actual reading becomes this month's target."
test("substituteDateTokens renders {{PREV_MMMM'YY}}/{{PREV_MMM'YY}} as the PRECEDING calendar month", () => {
  const now = new Date(Date.UTC(2026, 8, 4)); // September 2026
  assert.equal(substituteDateTokens("Total Transaction Count {{PREV_MMMM'YY}}", now), "Total Transaction Count August'26");
  assert.equal(substituteDateTokens("{{PREV_MMM'YY}} reading", now), "Aug'26 reading");
});

test("substituteDateTokens rolls the PREV token's year back across a January boundary", () => {
  const now = new Date(Date.UTC(2027, 0, 15)); // January 2027
  assert.equal(substituteDateTokens("Total Transaction Count {{PREV_MMMM'YY}}", now), "Total Transaction Count December'26");
});

test('resolveSourceField: last month\'s real reading becomes this month\'s target via {{PREV_MMMM\'YY}} — no per-CSP target column needed', () => {
  const row = {
    "Total Transaction Count July'26": '400',
    "Total Transaction Count August'26": '650',
    "Total Transaction Count September'26": '80',
  };
  const september = new Date(Date.UTC(2026, 8, 5));
  assert.equal(resolveSourceField(row, "Total Transaction Count {{PREV_MMMM'YY}}", september), '650');
});
