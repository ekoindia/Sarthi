'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, stringifyCsv } = require('../lib/csv');

test('parses a simple CSV with header + data rows', () => {
  const rows = parseCsv('a,b,c\n1,2,3\n4,5,6\n');
  assert.deepEqual(rows, [
    ['a', 'b', 'c'],
    ['1', '2', '3'],
    ['4', '5', '6'],
  ]);
});

test('handles quoted fields with embedded commas, quotes, and newlines', () => {
  const rows = parseCsv('name,note\n"Sharma, Rekha","She said ""hi""\nline2"\n');
  assert.deepEqual(rows, [
    ['name', 'note'],
    ['Sharma, Rekha', 'She said "hi"\nline2'],
  ]);
});

test('handles CRLF line endings and a file with no trailing newline', () => {
  const rows = parseCsv('a,b\r\n1,2');
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['1', '2'],
  ]);
});

test('stringifyCsv quotes fields that need it and round-trips through parseCsv', () => {
  const csv = stringifyCsv(['name', 'note'], [{ name: 'Sharma, Rekha', note: 'has "quotes"' }]);
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed[1], ['Sharma, Rekha', 'has "quotes"']);
});
