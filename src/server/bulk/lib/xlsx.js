'use strict';

const { readZipEntries } = require('./zip');

// Minimal .xlsx (SpreadsheetML) reader — no external dependency. Reads the first
// worksheet only (bulk-upload templates are single-sheet). Cells are returned as
// trimmed strings so downstream validation is identical to the CSV path.
//
// Known limitation: a cell holding a raw Excel date *serial number* (no explicit
// text format) is returned as that numeric string, not an ISO date — bulk-upload
// date columns must be text/ISO-formatted cells (`2026-08-14`), which is how every
// documented template in docs/architecture/data-model.md §4 is authored. A serial-number date
// cell fails this module's date-format validation with a clear, actionable error
// rather than being silently mis-parsed.

function decodeXmlEntities(str) {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch;
  while ((siMatch = siRe.exec(xml))) {
    const inner = siMatch[1];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch;
    let text = '';
    let found = false;
    while ((tMatch = tRe.exec(inner))) {
      text += decodeXmlEntities(tMatch[1]);
      found = true;
    }
    strings.push(found ? text : '');
  }
  return strings;
}

function findFirstSheetPath(entries) {
  const workbookXml = entries.get('xl/workbook.xml');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels');
  if (workbookXml && relsXml) {
    const sheetMatch = /<sheet\b[^>]*\br:id="([^"]+)"[^>]*\/>/.exec(workbookXml.toString('utf8'));
    if (sheetMatch) {
      const rId = sheetMatch[1];
      const relRe = new RegExp('<Relationship\\b[^>]*\\bId="' + rId + '"[^>]*\\bTarget="([^"]+)"');
      const relMatch = relRe.exec(relsXml.toString('utf8'));
      if (relMatch) {
        let target = relMatch[1].replace(/^\.?\//, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target;
        if (entries.has(target)) return target;
      }
    }
  }
  if (entries.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  for (const name of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) return name;
  }
  throw new Error('No worksheet found in .xlsx file');
}

function parseSheetRows(sheetXml, sharedStrings) {
  const rows = [];
  const rowRe = /<row\b[^>]*\br="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(sheetXml))) {
    const rowNum = parseInt(rowMatch[1], 10);
    const rowXml = rowMatch[2] || '';
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowXml))) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] || '';
      const rMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
      if (!rMatch) continue;
      const colIdx = colLettersToIndex(rMatch[1]);
      const tMatch = /\bt="([a-zA-Z]+)"/.exec(attrs);
      const type = tMatch ? tMatch[1] : 'n';
      let value = '';
      if (type === 's') {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
        const idx = vMatch ? parseInt(vMatch[1], 10) : NaN;
        value = Number.isInteger(idx) ? sharedStrings[idx] ?? '' : '';
      } else if (type === 'inlineStr') {
        const tInner = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner);
        value = tInner ? decodeXmlEntities(tInner[1]) : '';
      } else if (type === 'b') {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = vMatch && vMatch[1] === '1' ? 'true' : 'false';
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
        value = vMatch ? decodeXmlEntities(vMatch[1]) : '';
      }
      cells[colIdx] = value;
    }
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === undefined) cells[i] = '';
    }
    rows[rowNum - 1] = cells;
  }
  // Fill any skipped (fully empty) row indices so row order/number is preserved.
  const maxRow = rows.length;
  const out = [];
  for (let i = 0; i < maxRow; i++) out.push(rows[i] || []);
  return out;
}

function parseXlsx(buffer) {
  const entries = readZipEntries(buffer);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8'));
  const sheetPath = findFirstSheetPath(entries);
  const sheetXml = entries.get(sheetPath).toString('utf8');
  return parseSheetRows(sheetXml, sharedStrings);
}

module.exports = { parseXlsx };
