'use strict';

// functional-spec §1.4 (applies to all bulk uploads): "The uploader may optionally
// re-download a 'failed rows only' CSV, fix, and re-upload." — CC2's per-row failure
// reporting is only actionable if the re-download is byte-for-byte fixable and
// re-uploadable; this proves the exported CSV keeps each failed row's original columns
// intact (plus an appended reason) and never includes a row that already committed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { exportFailedRowsCsv } = require('../failedRowsExport');
const { parseCsv } = require('../lib/csv');

function row(overrides) {
  return {
    row_status: 'invalid',
    raw_row: { external_ref: 'AEPS-1', name: 'Partner One', default_timezone: 'IST' },
    error_reason: "row: default_timezone invalid value 'IST'",
    ...overrides,
  };
}

test('only invalid rows are included; valid/committed rows are excluded entirely', () => {
  const csv = exportFailedRowsCsv([
    row({ row_status: 'valid', raw_row: { external_ref: 'AEPS-2', name: 'Partner Two' }, error_reason: null }),
    row(),
  ]);
  const parsed = parseCsv(csv);
  const [header, ...dataRows] = parsed.filter((r) => r.length && r.some((c) => c !== ''));
  assert.deepEqual(header, ['external_ref', 'name', 'default_timezone', 'error_reason']);
  assert.equal(dataRows.length, 1);
  assert.deepEqual(dataRows[0], ['AEPS-1', 'Partner One', 'IST', "row: default_timezone invalid value 'IST'"]);
});

test('an empty/all-valid batch exports a header-only CSV, not an error', () => {
  const csv = exportFailedRowsCsv([row({ row_status: 'valid', error_reason: null })]);
  const parsed = parseCsv(csv).filter((r) => r.length && r.some((c) => c !== ''));
  assert.deepEqual(parsed, [['error_reason']]);
});

test('multiple failed rows each keep their own original column values and reason, re-uploadable as-is', () => {
  const csv = exportFailedRowsCsv([
    row({ raw_row: { external_ref: 'AEPS-1', name: 'Partner One', default_timezone: 'IST' }, error_reason: 'bad tz' }),
    row({ raw_row: { external_ref: 'AEPS-3', name: 'Partner Three', default_timezone: '' }, error_reason: 'tz required' }),
  ]);
  const [header, ...dataRows] = parseCsv(csv).filter((r) => r.length && r.some((c) => c !== ''));
  assert.deepEqual(header, ['external_ref', 'name', 'default_timezone', 'error_reason']);
  assert.deepEqual(dataRows, [
    ['AEPS-1', 'Partner One', 'IST', 'bad tz'],
    ['AEPS-3', 'Partner Three', '', 'tz required'],
  ]);
  // Re-uploadable as-is: stripping the appended error_reason column reproduces valid
  // upload columns for every failed row (functional-spec §1.4's "fix, and re-upload").
  const headerForReupload = header.slice(0, -1);
  assert.deepEqual(headerForReupload, ['external_ref', 'name', 'default_timezone']);
});

test('a row missing its error_reason still exports with an empty (not "undefined"/"null") cell', () => {
  const csv = exportFailedRowsCsv([row({ error_reason: undefined })]);
  const [, dataRow] = parseCsv(csv).filter((r) => r.length && r.some((c) => c !== ''));
  assert.equal(dataRow[dataRow.length - 1], '');
});

test('CSV special characters in a raw column value are quoted/escaped so the round trip is lossless', () => {
  const csv = exportFailedRowsCsv([
    row({ raw_row: { external_ref: 'AEPS-1', name: 'Partner, "One"', default_timezone: 'IST' } }),
  ]);
  const [, dataRow] = parseCsv(csv).filter((r) => r.length && r.some((c) => c !== ''));
  assert.equal(dataRow[1], 'Partner, "One"');
});
