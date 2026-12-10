'use strict';

const { parseCsv } = require('./csv');
const { parseXlsx } = require('./xlsx');

class FileLevelError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'FileLevelError';
    this.code = code;
    this.details = details || null;
  }
}

function detectFileType(filename, buffer) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.csv')) return 'csv';
  if (buffer && buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b) return 'xlsx';
  return 'csv';
}

function normalizeHeader(h) {
  return String(h == null ? '' : h)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

function isBlankRow(cells) {
  return cells.length === 0 || cells.every((c) => String(c == null ? '' : c).trim() === '');
}

// Accepted formats: CSV or XLSX, first row = header (data-model §4 / api-contract §6).
// Returns { headers, rows, fileType } where rows[i].raw is a header-keyed object of
// trimmed string cell values, and rows[i].rowNumber is the 1-based *data* row number
// (row 1 = first row after the header), matching the "row 14: ..." error convention
// used throughout functional-spec.md.
function parseUploadFile({ filename, buffer }) {
  if (!buffer || buffer.length === 0) {
    throw new FileLevelError('empty_file', 'Uploaded file is empty');
  }

  const fileType = detectFileType(filename, buffer);
  let rawRows;
  try {
    rawRows = fileType === 'xlsx' ? parseXlsx(buffer) : parseCsv(buffer.toString('utf8'));
  } catch (err) {
    throw new FileLevelError('unreadable_file', 'Could not parse file: ' + err.message);
  }

  rawRows = rawRows.filter((r) => !isBlankRow(r));
  if (rawRows.length === 0) {
    throw new FileLevelError('empty_file', 'Uploaded file has no rows');
  }

  const headers = rawRows[0].map(normalizeHeader);
  if (headers.some((h) => h === '')) {
    throw new FileLevelError('invalid_header', 'Header row contains an empty column name');
  }
  const seen = new Set();
  const dupHeaders = headers.filter((h) => (seen.has(h) ? true : (seen.add(h), false)));
  if (dupHeaders.length) {
    throw new FileLevelError(
      'duplicate_columns',
      'Header row contains duplicate column name(s): ' + [...new Set(dupHeaders)].join(', ')
    );
  }

  const rows = rawRows.slice(1).map((cells, idx) => {
    const raw = {};
    headers.forEach((h, i) => {
      const cell = cells[i];
      raw[h] = cell === undefined || cell === null ? '' : String(cell).trim();
    });
    return { rowNumber: idx + 1, raw };
  });

  return { headers, rows, fileType };
}

function requireHeaders(headers, required) {
  const missing = required.filter((r) => !headers.includes(r));
  if (missing.length) {
    throw new FileLevelError(
      'missing_columns',
      'Missing required column(s): ' + missing.join(', '),
      { missing }
    );
  }
}

module.exports = { parseUploadFile, requireHeaders, normalizeHeader, FileLevelError };
