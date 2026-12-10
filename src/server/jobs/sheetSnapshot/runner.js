'use strict';

// Reads the WHOLE Calling Sheet (every column, every CSP row) and stores one
// compact JSON snapshot per CSP — see migrations/0048_csp_sheet_snapshot.sql
// for why. The sheet to read is not configured separately: it is whatever
// spreadsheet the business's own existing Sheet Syncs already read (same
// spreadsheetId, tab and credential), with the column range widened from the
// per-product slice (e.g. A2:FI) to the full sheet (A2:ZZ). A separate
// config would only be a second place for the sheet id to drift out of date.

const crypto = require('node:crypto');
const { fetchRows } = require('../playbooks/dataSources');
const { createSecretStore } = require('../../settings/secrets');
const sheetSyncsRepo = require('../../entities/sheetSyncs/repository');

let _secretStore = null;
function getSecretStore() {
  if (!_secretStore) _secretStore = createSecretStore();
  return _secretStore;
}

const IDENTITY_HEADER = 'CSP ID';
const RM_HEADER = 'Relationship Manager';
const FULL_RANGE_END_COLUMN = 'ZZ';

// "'Calling Sheet New'!A2:FI" -> "'Calling Sheet New'!A2:ZZ". Anything that
// doesn't parse as <sheet>!<A1>:<COL> is left alone rather than guessed at.
function widenRange(range) {
  const m = /^(.*!)?([A-Za-z]+\d+):([A-Za-z]+)(\d*)$/.exec(String(range || ''));
  if (!m) return range;
  return `${m[1] || ''}${m[2]}:${FULL_RANGE_END_COLUMN}${m[4] || ''}`;
}

// The first enabled google_sheet Sheet Sync for the business is the source.
// Its fieldTransforms are dropped: the point here is the raw sheet, not one
// product's renamed slice of it.
function findSourceConfig(db, businessId) {
  const syncs = sheetSyncsRepo.list(db, { businessIds: [businessId] });
  const sync = syncs.find((s) => s.enabled && s.data_source && s.data_source.type === 'google_sheet');
  if (!sync) return null;
  const { fieldTransforms, ...rest } = sync.data_source;
  return { ...rest, range: widenRange(sync.data_source.range) };
}

// Only non-empty cells are kept — a CSP has ~445 columns, most of them empty
// day-columns in the calling log.
function compactRecord(record) {
  const out = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text !== '') out[key] = text;
  }
  return out;
}

async function runSheetSnapshot(db, { businessId, trigger = 'scheduled' }, fetchRowsFn = fetchRows) {
  const runId = crypto.randomUUID();
  const startedAt = Date.now();
  db.prepare(
    `INSERT INTO csp_sheet_snapshot_run (id, business_id, trigger, started_at, status) VALUES (?, ?, ?, ?, 'running')`
  ).run(runId, businessId, trigger, startedAt);

  const finish = (status, extra = {}) => {
    db.prepare(
      `UPDATE csp_sheet_snapshot_run SET status = ?, finished_at = ?, row_count = ?, column_count = ?, error = ? WHERE id = ?`
    ).run(status, Date.now(), extra.rowCount ?? null, extra.columnCount ?? null, extra.error ?? null, runId);
    return { run_id: runId, status, row_count: extra.rowCount ?? null, column_count: extra.columnCount ?? null, error: extra.error ?? null };
  };

  try {
    const source = findSourceConfig(db, businessId);
    if (!source) return finish('failed', { error: 'no enabled google_sheet Sheet Sync to take the sheet from' });

    const rows = await fetchRowsFn(source, { db, businessId, secrets: getSecretStore(), now: startedAt });

    const upsert = db.prepare(
      `INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (business_id, external_ref) DO UPDATE SET
         micro_entrepreneur_id = excluded.micro_entrepreneur_id,
         data = excluded.data,
         field_count = excluded.field_count,
         synced_at = excluded.synced_at`
    );
    const findMe = db.prepare('SELECT id, rm_name FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL');
    const setRm = db.prepare('UPDATE micro_entrepreneur SET rm_name = ?, updated_at = ?, updated_by = ? WHERE id = ?');
    let rmUpdated = 0;

    let rowCount = 0;
    let columnCount = 0;
    db.exec('BEGIN');
    try {
      for (const record of rows) {
        const externalRef = String(record[IDENTITY_HEADER] ?? '').trim();
        if (!externalRef) continue;
        const data = compactRecord(record);
        const me = findMe.get(businessId, externalRef);
        upsert.run(businessId, externalRef, me ? me.id : null, JSON.stringify(data), Object.keys(data).length, startedAt);
        // The Calling Sheet is the source of truth for who each CSP's RM is
        // ("Relationship Manager"). Some CSPs never got it through the
        // per-product Sheet Syncs (10 of 16 "unassigned" CSPs on 2026-10-06 had an
        // RM in the sheet), so the whole-sheet pass keeps TARA's rm_name in step.
        const sheetRm = String(data[RM_HEADER] || '').trim();
        if (me && sheetRm && sheetRm !== String(me.rm_name || '').trim()) {
          setRm.run(sheetRm, startedAt, 'system:sheet-snapshot', me.id);
          rmUpdated += 1;
        }
        rowCount += 1;
        columnCount = Math.max(columnCount, Object.keys(record).length);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    try { require('../../sourceSync/sheetMap').mapSheet(db, businessId); require('../../sourceSync/orgMap').orgMap(db, businessId); require('../../sourceSync/schemeReconcile').reconcileSchemeGoals(db, businessId); require('../../org/monthPlan').refresh(db, businessId); require('../../org/backfill').backfillNudges(db, businessId); require('../../org/contextRefresh').refreshContext(db, businessId); } catch { /* the snapshot itself is saved; the structured tables are rebuilt on the next sync */ }
    return { ...finish('completed', { rowCount, columnCount }), rm_updated: rmUpdated };
  } catch (err) {
    return finish('failed', { error: err.message });
  }
}

function getSnapshot(db, businessId, externalRef) {
  const row = db
    .prepare('SELECT * FROM csp_sheet_snapshot WHERE business_id = ? AND external_ref = ?')
    .get(businessId, externalRef);
  if (!row) return null;
  return { ...row, data: JSON.parse(row.data) };
}

module.exports = { runSheetSnapshot, getSnapshot, widenRange, findSourceConfig, compactRecord };
