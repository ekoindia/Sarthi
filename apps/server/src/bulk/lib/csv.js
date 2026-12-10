'use strict';

// RFC4180-ish CSV parser/writer. No external dependencies (bulk-io track owns only
// apps/server/src/bulk/, so this avoids adding a root package.json/node_modules dependency
// another track would need to reconcile).

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function csvFieldNeedsQuoting(value) {
  return /[",\n\r]/.test(value);
}

function stringifyCsvField(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (csvFieldNeedsQuoting(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

// rows: array of objects; headers: array of column names (defines column order).
function stringifyCsv(headers, rows) {
  const lines = [headers.map(stringifyCsvField).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => stringifyCsvField(row[h])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

module.exports = { parseCsv, stringifyCsv };
