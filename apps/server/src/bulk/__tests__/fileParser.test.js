'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUploadFile, requireHeaders, FileLevelError } = require('../lib/fileParser');

function csvFile(text, filename = 'upload.csv') {
  return { filename, buffer: Buffer.from(text, 'utf8') };
}

test('parses headers case-insensitively and normalizes to snake_case', () => {
  const { headers, rows } = parseUploadFile(csvFile('External_Ref,Full Name\nAEPS,Rekha\n'));
  assert.deepEqual(headers, ['external_ref', 'full_name']);
  assert.deepEqual(rows[0], { rowNumber: 1, raw: { external_ref: 'AEPS', full_name: 'Rekha' } });
});

test('data row numbers start at 1 (first row after the header)', () => {
  const { rows } = parseUploadFile(csvFile('a,b\n1,2\n3,4\n5,6\n'));
  assert.deepEqual(rows.map((r) => r.rowNumber), [1, 2, 3]);
});

test('skips blank lines', () => {
  const { rows } = parseUploadFile(csvFile('a,b\n1,2\n\n3,4\n'));
  assert.equal(rows.length, 2);
});

test('throws FileLevelError on an empty file', () => {
  assert.throws(() => parseUploadFile(csvFile('')), (err) => err instanceof FileLevelError && err.code === 'empty_file');
});

test('throws FileLevelError on a header-only file with no data rows (still returns, not an error)', () => {
  const { rows } = parseUploadFile(csvFile('a,b\n'));
  assert.equal(rows.length, 0);
});

test('throws FileLevelError on duplicate column headers', () => {
  assert.throws(
    () => parseUploadFile(csvFile('a,a\n1,2\n')),
    (err) => err instanceof FileLevelError && err.code === 'duplicate_columns'
  );
});

test('requireHeaders throws FileLevelError listing missing required columns', () => {
  const { headers } = parseUploadFile(csvFile('a,b\n1,2\n'));
  assert.throws(
    () => requireHeaders(headers, ['a', 'c', 'd']),
    (err) => err instanceof FileLevelError && err.code === 'missing_columns' && err.details.missing.join(',') === 'c,d'
  );
});

test('detects xlsx by file extension', () => {
  const { buildTestXlsx } = require('./testZip');
  const buf = buildTestXlsx(['external_ref', 'name'], [['AEPS', 'Eko Trading']]);
  const { headers, rows, fileType } = parseUploadFile({ filename: 'upload.xlsx', buffer: buf });
  assert.equal(fileType, 'xlsx');
  assert.deepEqual(headers, ['external_ref', 'name']);
  assert.deepEqual(rows[0].raw, { external_ref: 'AEPS', name: 'Eko Trading' });
});
