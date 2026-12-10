'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRange, categoryRowRange, forwardFill, buildRecord } = require('../googleSheetSource');

test('parseRange reads sheet name, start row/col and end col out of A1 notation', () => {
  assert.deepEqual(parseRange("'Calling Sheet New'!A2:CK"), {
    sheetName: "'Calling Sheet New'",
    startCol: 'A',
    startRow: 2,
    endCol: 'CK',
  });
});

test('parseRange handles a range with no sheet name prefix', () => {
  assert.deepEqual(parseRange('A2:CK'), { sheetName: null, startCol: 'A', startRow: 2, endCol: 'CK' });
});

test('parseRange returns null for a shape it does not recognize, never throws', () => {
  assert.equal(parseRange('not a range'), null);
  assert.equal(parseRange(''), null);
  assert.equal(parseRange(undefined), null);
});

test('categoryRowRange points at the row directly above the header row', () => {
  const parsed = parseRange("'Calling Sheet New'!A2:CK");
  assert.equal(categoryRowRange(parsed), "'Calling Sheet New'!A1:CK1");
});

test('categoryRowRange is null when the header row IS row 1 — nothing above it', () => {
  const parsed = parseRange('A1:CK');
  assert.equal(categoryRowRange(parsed), null);
});

test('categoryRowRange is null for an unparseable range', () => {
  assert.equal(categoryRowRange(null), null);
});

test('forwardFill carries a merged cell\'s one real label across every blank cell it covers', () => {
  assert.deepEqual(
    forwardFill(['MTD Achievement July', '', '', '', 'MTD Achievement August', '', '']),
    ['MTD Achievement July', 'MTD Achievement July', 'MTD Achievement July', 'MTD Achievement July', 'MTD Achievement August', 'MTD Achievement August', 'MTD Achievement August']
  );
});

test('forwardFill leaves leading blanks (nothing to the left yet) as empty string', () => {
  assert.deepEqual(forwardFill(['', '', 'X']), ['', '', 'X']);
});

// The real bug: "PMJDY" (and APY/PMJJBY/PMSBY) repeats 5x across the real
// SBI Kiosk sheet — MTD Achievement for 3 months, FTD Achievement for 2 —
// disambiguated only by the category row above. Before this fix,
// `record['PMJDY']` silently resolved to the LAST occurrence (FTD Achievement
// September, always blank for the still-open current month) instead of the
// live MTD Achievement September figure.
test('buildRecord keeps the bare name resolving to the LAST occurrence — unchanged pre-existing behavior', () => {
  const headers = ['CSP Code', 'PMJDY', 'PMJDY', 'PMJDY'];
  const categoryRow = ['', 'MTD Achievement Jul', 'MTD Achievement Sep', 'FTD Achievement Sep'];
  const record = buildRecord(headers, categoryRow, ['CSP1', '2', '4', '']);
  assert.equal(record['PMJDY'], ''); // last occurrence — matches old behavior exactly
});

test('buildRecord additionally exposes every duplicate occurrence under a category-qualified key', () => {
  const headers = ['CSP Code', 'PMJDY', 'PMJDY', 'PMJDY'];
  const categoryRow = ['', 'MTD Achievement Jul', 'MTD Achievement Sep', 'FTD Achievement Sep'];
  const record = buildRecord(headers, categoryRow, ['CSP1', '2', '4', '']);
  assert.equal(record['CSP Code'], 'CSP1');
  assert.equal(record['MTD Achievement Jul :: PMJDY'], '2');
  assert.equal(record['MTD Achievement Sep :: PMJDY'], '4'); // the real, live figure the bug was losing
  assert.equal(record['FTD Achievement Sep :: PMJDY'], '');
});

test('buildRecord never qualifies a non-duplicate header — no behavior change for the vast majority of columns', () => {
  const headers = ['CSP Code', 'State'];
  const categoryRow = ['', ''];
  const record = buildRecord(headers, categoryRow, ['CSP1', 'Bihar']);
  assert.deepEqual(Object.keys(record).sort(), ['CSP Code', 'State']);
});

test('buildRecord with no category row (null) still writes the bare last-occurrence keys, nothing else', () => {
  const headers = ['PMJDY', 'PMJDY'];
  const record = buildRecord(headers, null, ['2', '4']);
  assert.deepEqual(record, { PMJDY: '4' });
});

test('buildRecord skips qualification for a duplicate column whose category label is blank (unfilled merge)', () => {
  const headers = ['PMJDY', 'PMJDY'];
  const categoryRow = ['', ''];
  const record = buildRecord(headers, categoryRow, ['2', '4']);
  assert.deepEqual(record, { PMJDY: '4' });
});

test('buildRecord treats a missing trailing cell the same as an explicit blank', () => {
  const headers = ['CSP Code', 'State'];
  const record = buildRecord(headers, null, ['CSP1']);
  assert.equal(record['State'], '');
});
