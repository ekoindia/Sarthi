'use strict';

const { stringifyCsv } = require('./lib/csv');

// functional-spec §1.4: "The uploader may optionally re-download a 'failed rows only'
// CSV, fix, and re-upload." Re-emits each invalid row's original columns plus an
// appended `error_reason`, so the file can be corrected and re-uploaded as-is.
function exportFailedRowsCsv(importBatchRows) {
  const failed = importBatchRows.filter((r) => r.row_status === 'invalid');
  if (failed.length === 0) {
    return stringifyCsv(['error_reason'], []);
  }
  const headers = Object.keys(failed[0].raw_row);
  const outHeaders = [...headers, 'error_reason'];
  const outRows = failed.map((r) => ({ ...r.raw_row, error_reason: r.error_reason || '' }));
  return stringifyCsv(outHeaders, outRows);
}

module.exports = { exportFailedRowsCsv };
