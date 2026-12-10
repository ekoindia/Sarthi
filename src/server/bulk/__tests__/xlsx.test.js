'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { parseXlsx } = require('../lib/xlsx');
const { readZipEntries } = require('../lib/zip');
const { buildStoredZip, buildTestXlsx } = require('./testZip');

test('readZipEntries reads a STORED entry back verbatim', () => {
  const zip = buildStoredZip({ 'hello.txt': 'hello world' });
  const entries = readZipEntries(zip);
  assert.equal(entries.get('hello.txt').toString('utf8'), 'hello world');
});

test('readZipEntries reads a DEFLATE-compressed entry', () => {
  const content = 'x'.repeat(500) + 'the quick brown fox';
  const compressed = zlib.deflateRawSync(Buffer.from(content, 'utf8'));
  const nameBuf = Buffer.from('data.xml', 'utf8');

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8); // deflate
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  const localEntry = Buffer.concat([localHeader, nameBuf, compressed]);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(8, 10); // deflate
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42);
  const centralEntry = Buffer.concat([centralHeader, nameBuf]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralEntry.length, 12);
  eocd.writeUInt32LE(localEntry.length, 16);

  const zip = Buffer.concat([localEntry, centralEntry, eocd]);
  const entries = readZipEntries(zip);
  assert.equal(entries.get('data.xml').toString('utf8'), content);
});

test('parseXlsx reads header + data rows from an inline-string worksheet', () => {
  const buf = buildTestXlsx(
    ['external_ref', 'name'],
    [
      ['AEPS', 'Eko Trading'],
      ['DMT', 'Eko DMT'],
    ]
  );
  const rows = parseXlsx(buf);
  assert.deepEqual(rows, [
    ['external_ref', 'name'],
    ['AEPS', 'Eko Trading'],
    ['DMT', 'Eko DMT'],
  ]);
});

test('parseXlsx resolves shared-string cells (t="s")', () => {
  const sharedStrings = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>external_ref</t></si><si><t>AEPS</t></si></sst>`;
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>`;
  const { buildStoredZip: build } = require('./testZip');
  const buf = build({ 'xl/sharedStrings.xml': sharedStrings, 'xl/worksheets/sheet1.xml': sheet });
  const rows = parseXlsx(buf);
  assert.deepEqual(rows, [['external_ref'], ['AEPS']]);
});
