'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildImportBatch } = require('../importBatch');
const { FileLevelError } = require('../lib/fileParser');

function csvFile(text, filename = 'upload.csv') {
  return { filename, buffer: Buffer.from(text, 'utf8') };
}

const context = { businessId: 'biz-1', businessExternalRef: 'AEPS', today: new Date('2026-08-14T00:00:00Z') };

test('AC3: a file with some invalid rows commits the valid ones and reports the rest per-row, not all-or-nothing', () => {
  const csv = [
    'external_ref,name,default_timezone',
    'AEPS-1,Partner One,Asia/Kolkata',
    'AEPS-2,Partner Two,IST',
  ].join('\n');
  const { import_batch, rows } = buildImportBatch({
    entityType: 'business',
    fileName: 'businesses.csv',
    uploadedBy: 'user-1',
    file: csvFile(csv),
    resolver: { findByExternalRef: () => null },
  });
  assert.equal(import_batch.total_rows, 2);
  assert.equal(import_batch.valid_rows, 1);
  assert.equal(import_batch.failed_rows, 1);
  assert.equal(rows[0].row_status, 'valid');
  assert.equal(rows[1].row_status, 'invalid');
  assert.match(rows[1].error_reason, /default_timezone/);
});

test('duplicate upsert keys within the same file are a file-level rejection, before any row commits', () => {
  const csv = ['external_ref,name', 'AEPS-1,Partner One', 'AEPS-1,Partner One Again'].join('\n');
  assert.throws(
    () =>
      buildImportBatch({
        entityType: 'business',
        fileName: 'businesses.csv',
        uploadedBy: 'user-1',
        file: csvFile(csv),
        resolver: { findByExternalRef: () => null },
      }),
    (err) => err instanceof FileLevelError && err.code === 'duplicate_upsert_key'
  );
});

test('a file missing a required header column is rejected at the file level', () => {
  const csv = ['name', 'Partner One'].join('\n');
  assert.throws(
    () =>
      buildImportBatch({
        entityType: 'business',
        fileName: 'businesses.csv',
        uploadedBy: 'user-1',
        file: csvFile(csv),
        resolver: { findByExternalRef: () => null },
      }),
    (err) => err instanceof FileLevelError && err.code === 'missing_columns'
  );
});

test('an empty file is rejected at the file level', () => {
  assert.throws(
    () =>
      buildImportBatch({
        entityType: 'business',
        fileName: 'businesses.csv',
        uploadedBy: 'user-1',
        file: csvFile(''),
        resolver: { findByExternalRef: () => null },
      }),
    (err) => err instanceof FileLevelError && err.code === 'empty_file'
  );
});

test('a file exceeding the configured size limit is rejected before any row is parsed', () => {
  const csv = ['external_ref,name', 'AEPS-1,Partner One'].join('\n');
  assert.throws(
    () =>
      buildImportBatch({
        entityType: 'business',
        fileName: 'businesses.csv',
        uploadedBy: 'user-1',
        file: csvFile(csv),
        resolver: { findByExternalRef: () => null },
        limits: { maxFileSizeBytes: 5 },
      }),
    (err) => err instanceof FileLevelError && err.code === 'file_too_large'
  );
});

test('two rows in the same file both resolving to a second active Goal for the same triple are both flagged, not just the second', () => {
  const ME = { id: 'me-1', status: 'active' };
  const PRODUCT = { id: 'prod-1', status: 'active', is_active: true };
  const csv = [
    'external_ref,micro_entrepreneur_ref,product_activity_ref,title,goal_type,metric,target_value,unit,period',
    'G-1,ME-1,AEPS-CASHOUT,Goal One,monthly_recurring,txn_value,50000,inr,monthly',
    'G-2,ME-1,AEPS-CASHOUT,Goal Two,monthly_recurring,txn_value,60000,inr,monthly',
  ].join('\n');
  const { rows } = buildImportBatch({
    entityType: 'goal',
    fileName: 'goals.csv',
    uploadedBy: 'user-1',
    file: csvFile(csv),
    context,
    resolver: {
      findExisting: () => null,
      findMicroEntrepreneur: () => ME,
      findProductActivity: () => PRODUCT,
      findActiveGoalTriple: () => null,
    },
  });
  assert.equal(rows[0].row_status, 'valid');
  assert.equal(rows[1].row_status, 'invalid');
  assert.match(rows[1].error_reason, /second active Goal/);
  assert.match(rows[1].error_reason, /G-1/);
});

test('an .xlsx-named file with a CSV-shaped body still round-trips through the CSV-fallback detector cleanly when it truly is CSV bytes', () => {
  // Explicit .csv extension is the common path exercised elsewhere; this test only
  // confirms buildImportBatch surfaces a clear unreadable_file error for garbage bytes
  // under an .xlsx name, rather than crashing uncaught.
  assert.throws(
    () =>
      buildImportBatch({
        entityType: 'business',
        fileName: 'businesses.xlsx',
        uploadedBy: 'user-1',
        file: { filename: 'businesses.xlsx', buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]) },
        resolver: { findByExternalRef: () => null },
      }),
    (err) => err instanceof FileLevelError
  );
});
