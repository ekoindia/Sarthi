'use strict';

// Google Sheet data source: reads a spreadsheet range via a service-account
// credential, same read-only pattern E.Y.E.S. used (googleSheets.service.ts) — first
// row is headers, every subsequent row becomes an object keyed by header (case as
// written in the sheet). The service-account JSON itself is never stored on the job
// row; `config.secretKey` is the short `key` a user typed into Settings → Data
// sources (e.g. "sheets.calling") — the encrypted store's actual record lives under
// dataSourceCredentials' own namespaced key (`datasource.<businessId>.<key>`, see
// dataSourceCredentials/repository.js#secretKeyFor), never the short key directly,
// so every lookup here must resolve through the same helper to find it.
//
// `config.fieldTransforms` (optional): [{ sourceField, as, parser }] — for
// columns that hold text instead of a plain value (e.g. "3 Days inactive"),
// applied per row via ./fieldTransforms.js, adding a derived field alongside
// the original so conditions can reference the parsed value by name.
//
// Real bug found live 2026-09-04 auditing SBI Kiosk's "Calling Sheet New": its
// header row repeats the SAME literal column name across several distinct
// blocks — e.g. "PMJDY"/"APY"/"PMJJBY"/"PMSBY" each appear FIVE times (MTD
// Achievement for three months, FTD Achievement for two), disambiguated only
// by a merged category label one row ABOVE the header row (e.g. "MTD
// Achievement September'26" vs "FTD Achievement September'26"). A plain
// `record[header] = value` forEach silently keeps only the LAST matching
// column — which for the current, still-open month is always the (always
// blank) FTD block, not the live MTD figure. Confirmed against the real
// sheet: 347 real cases where a CSP's genuine this-month progress (MTD > 0)
// was being read as 0. See buildRecord() below for the fix.

const { google } = require('googleapis');
const { applyFieldTransforms } = require('./fieldTransforms');
const { secretKeyFor } = require('../../../dataSourceCredentials/repository');

// Parses an A1-notation range string ("'Sheet Name'!A2:CK" or "A2:CK10") into
// its parts. Returns null (never throws) for a shape it doesn't recognize —
// callers treat that as "no category row available," not a fatal error, since
// a data source without this exact convention should behave exactly as
// before.
function parseRange(range) {
  const str = String(range || '');
  const bangIndex = str.lastIndexOf('!');
  const sheetName = bangIndex >= 0 ? str.slice(0, bangIndex) : null;
  const cellPart = bangIndex >= 0 ? str.slice(bangIndex + 1) : str;
  const match = cellPart.match(/^([A-Za-z]+)(\d+):([A-Za-z]+)(\d*)$/);
  if (!match) return null;
  const [, startCol, startRow, endCol] = match;
  return { sheetName, startCol, startRow: Number(startRow), endCol };
}

// The range for the single row immediately above the configured range's own
// header row — where a real sheet like this one puts its merged category
// labels. Returns null when the header row IS row 1 (nothing above it).
function categoryRowRange(parsed) {
  if (!parsed || parsed.startRow <= 1) return null;
  const categoryRow = parsed.startRow - 1;
  const cells = `${parsed.startCol}${categoryRow}:${parsed.endCol}${categoryRow}`;
  return parsed.sheetName ? `${parsed.sheetName}!${cells}` : cells;
}

// Merged cells come back from the Sheets API as a value only in their
// top-left cell — every other cell the merge covers reads as blank. Forward-
// fills each blank with the nearest non-blank value to its left, so a whole
// merged block shares its one real label (exactly what a human reading the
// sheet sees).
function forwardFill(row) {
  const out = [];
  let last = '';
  for (const cell of row) {
    const trimmed = String(cell ?? '').trim();
    if (trimmed) last = trimmed;
    out.push(last);
  }
  return out;
}

// Builds one data row's record. `headers` (row2, or whatever row the
// configured range's own header row is) may repeat the same name more than
// once — real sheets do this (see header comment above). For every column:
//   - the BARE header name always gets the LAST matching column's value —
//     unchanged, pre-existing behavior, so every config written before this
//     fix keeps working exactly as it did.
//   - if `categoryRow` is available AND this header name is a duplicate,
//     ALSO write a qualified key `"<category label> :: <header>"` for EVERY
//     occurrence — letting a new fieldTransforms sourceField address one
//     specific occurrence precisely instead of colliding into the last one.
function buildRecord(headers, categoryRow, rowValues) {
  const counts = new Map();
  for (const h of headers) counts.set(h, (counts.get(h) || 0) + 1);

  const record = {};
  headers.forEach((header, i) => {
    const value = rowValues[i] !== undefined ? rowValues[i] : '';
    record[header] = value;
    if (categoryRow && counts.get(header) > 1) {
      const category = categoryRow[i];
      if (category) record[`${category} :: ${header}`] = value;
    }
  });
  return record;
}

async function fetch(config, ctx) {
  const storageKey = ctx.businessId ? secretKeyFor(ctx.businessId, config.secretKey) : config.secretKey;
  const raw = ctx.secrets && ctx.secrets.get(storageKey);
  if (!raw) {
    throw new Error(`googleSheetSource: no saved credential at secretKey '${config.secretKey}'`);
  }
  const credentials = JSON.parse(raw);

  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
  const sheets = google.sheets({ version: 'v4', auth });

  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: config.spreadsheetId,
    range: config.range,
  });

  const values = data.values || [];
  if (values.length === 0) return [];
  const [headerRow, ...dataRows] = values;
  const headers = headerRow.map((h) => String(h).trim());

  // Best-effort only: a sheet that doesn't follow the "merged category row
  // right above the header row" convention (or the extra fetch failing for
  // any reason) just means no duplicate-header qualification is available —
  // fetch() still returns every row via the pre-existing bare-name behavior.
  let categoryRow = null;
  const catRange = categoryRowRange(parseRange(config.range));
  if (catRange) {
    try {
      const { data: catData } = await sheets.spreadsheets.values.get({
        spreadsheetId: config.spreadsheetId,
        range: catRange,
      });
      const rawCategoryRow = (catData.values && catData.values[0]) || [];
      categoryRow = forwardFill(rawCategoryRow);
    } catch {
      categoryRow = null;
    }
  }

  // ctx.now is an epoch-ms number from callers (sheetSync/playbooks runners
  // pass their run's startedAt that way) — never a Date, so always wrap it.
  const now = new Date(ctx.now || Date.now());
  return dataRows.map((row) => {
    const record = buildRecord(headers, categoryRow, row);
    return applyFieldTransforms(record, config.fieldTransforms, now);
  });
}

module.exports = { fetch, parseRange, categoryRowRange, forwardFill, buildRecord };
