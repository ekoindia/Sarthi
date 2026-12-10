'use strict';

// Reads a commission sheet (Excel .xlsx or .csv) into rows { code, product, commission }. SBI's layout can change, so the columns are found by their headings, and what was found is
// shown to the person before anything is saved. Nothing is guessed silently: if the CSP code or the commission column cannot be found, it says which headings it saw.

const ExcelJS = require('exceljs');

const MAX_ROWS = 300_000;
const norm = (s) => String(s === null || s === undefined ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

// the headings each field may have, best match first
const SYNONYMS = {
  code: ['cspcode', 'bccode', 'agentcode', 'kioskcode', 'bcagentcode', 'code', 'cspid', 'bcid', 'userid', 'terminalid', 'csp'],
  product: ['product', 'productname', 'producttype', 'transactiontype', 'transactiontypewise', 'commissiontype', 'commissionhead', 'servicename', 'service', 'head', 'particulars'],
  commission: ['commissionamount', 'netcommission', 'totalcommission', 'commissioninr', 'commissionrs', 'commission', 'payout', 'grosscommission', 'amount'],
  month: ['commissionmonth', 'month', 'period', 'billingmonth'],
};

function pick(headers, field) {
  const normed = headers.map(norm);
  for (const want of SYNONYMS[field]) { const i = normed.indexOf(want); if (i >= 0) return i; }
  for (const want of SYNONYMS[field]) { const i = normed.findIndex((h) => h && h.includes(want) && !(field === 'code' && h.includes('name'))); if (i >= 0) return i; }
  return -1;
}

/** the number in a cell: "1,234.50", "₹ 1234", "(120)" for a negative */
function toNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'object' && v !== null) { if (typeof v.result === 'number') return v.result; if (v.text !== undefined) return toNumber(v.text); return null; }
  let t = String(v).trim();
  if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || t.startsWith('-');
  t = t.replace(/[₹,\s()-]/g, '').replace(/^rs\.?/i, '');
  const n = Number(t);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

const cellText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? (v.text !== undefined ? String(v.text) : v.result !== undefined ? String(v.result) : v instanceof Date ? v.toISOString() : '') : String(v)).trim();

/** a month in the sheet as "Oct-26" style label, from "Oct-26", "October 2026", "2026-10", a date, or null */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function monthLabel(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${MONTHS[v.getUTCMonth()][0].toUpperCase()}${MONTHS[v.getUTCMonth()].slice(1)}-${String(v.getUTCFullYear()).slice(2)}`;
  const t = cellText(v).toLowerCase();
  let m = t.match(/^(\d{4})-(\d{2})/);
  if (m) return `${MONTHS[Number(m[2]) - 1][0].toUpperCase()}${MONTHS[Number(m[2]) - 1].slice(1)}-${m[1].slice(2)}`;
  m = t.match(/([a-z]{3})[a-z]*[\s\-/']*(\d{2,4})/);
  if (m && MONTHS.includes(m[1])) return `${m[1][0].toUpperCase()}${m[1].slice(1)}-${m[2].slice(-2)}`;
  return null;
}

function parseCsv(text) {
  const rows = [];
  let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i += 1; row.push(cur); cur = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** the grid of the first sheet that looks like a commission table: [[cell, ...], ...] */
async function grids(buffer, filename) {
  if (/\.csv$/i.test(filename || '')) return [{ name: 'csv', grid: parseCsv(buffer.toString('utf8').replace(/^﻿/, '')) }];
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb.worksheets.map((ws) => {
    const grid = [];
    ws.eachRow({ includeEmpty: false }, (row) => { const cells = []; row.eachCell({ includeEmpty: true }, (c, n) => { cells[n - 1] = c.value; }); grid.push(cells); });
    return { name: ws.name, grid };
  });
}

/**
 * -> { ok, rows, mapping, sheet, skipped, total_inr, csps, months, products } or { ok: false, error, headings }
 * The heading row is the first of the top 15 rows that has both a CSP-code and a commission heading.
 */
async function parseSheet(buffer, filename) {
  let found = [];
  for (const { name, grid } of await grids(buffer, filename)) {
    for (let r = 0; r < Math.min(15, grid.length); r += 1) {
      const headers = (grid[r] || []).map(cellText);
      if (!headers.some(Boolean)) continue;
      const iCode = pick(headers, 'code'); const iCom = pick(headers, 'commission');
      found = headers.filter(Boolean).length > found.length ? headers.filter(Boolean) : found;
      if (iCode < 0 || iCom < 0 || iCode === iCom) continue;
      const iProd = pick(headers, 'product'); const iMonth = pick(headers, 'month');
      const rows = []; let skipped = 0;
      for (let k = r + 1; k < grid.length && rows.length < MAX_ROWS; k += 1) {
        const g = grid[k] || [];
        const code = cellText(g[iCode]); const amount = toNumber(g[iCom]);
        if (!code || amount === null || /^total/i.test(code)) { if (code || g.some((x) => x !== undefined && x !== null && x !== '')) skipped += 1; continue; }
        rows.push({ code, product: iProd >= 0 ? (cellText(g[iProd]) || 'ALL').toUpperCase() : 'ALL', commission: amount, month: iMonth >= 0 ? monthLabel(g[iMonth]) : null });
      }
      if (!rows.length) continue;
      const byProduct = new Map();
      for (const x of rows) byProduct.set(x.product, (byProduct.get(x.product) || 0) + x.commission);
      return {
        ok: true, rows, skipped, sheet: name,
        mapping: { code: headers[iCode], commission: headers[iCom], product: iProd >= 0 ? headers[iProd] : null, month: iMonth >= 0 ? headers[iMonth] : null },
        total_inr: Math.round(rows.reduce((a, x) => a + x.commission, 0) * 100) / 100, csps: new Set(rows.map((x) => x.code)).size,
        months: [...new Set(rows.map((x) => x.month).filter(Boolean))],
        products: [...byProduct].map(([product, inr]) => ({ product, inr: Math.round(inr) })).sort((a, b) => b.inr - a.inr),
      };
    }
  }
  return { ok: false, error: 'Could not find a CSP code column and a commission column in the first rows of the sheet.', headings: found.slice(0, 20) };
}

module.exports = { parseSheet, toNumber, monthLabel, norm };
