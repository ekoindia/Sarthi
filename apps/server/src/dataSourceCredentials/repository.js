'use strict';

// Data access for `data_source_credential` (schema: db/migrations/0014). The
// credential value (a Google service-account JSON key, today) never lives in
// a column here — only `secret_key`, a pointer into settings/secrets.js's
// encrypted store. Same shape as channelSettings/repository.js.

function rowToCredential(row) {
  if (!row) return null;
  return {
    businessId: row.business_id,
    key: row.key,
    label: row.label,
    secretKey: row.secret_key,
    updatedAt: new Date(row.updated_at).toISOString(),
    updatedBy: row.updated_by,
  };
}

function get(db, businessId, key) {
  return rowToCredential(
    db.prepare('SELECT * FROM data_source_credential WHERE business_id = ? AND key = ?').get(businessId, key)
  );
}

function list(db, businessId) {
  return db
    .prepare('SELECT * FROM data_source_credential WHERE business_id = ? ORDER BY key')
    .all(businessId)
    .map(rowToCredential);
}

function secretKeyFor(businessId, key) {
  return `datasource.${businessId}.${key}`;
}

function upsert(db, businessId, key, label, actorId) {
  const now = Date.now();
  const secretKey = secretKeyFor(businessId, key);
  db.prepare(
    `INSERT INTO data_source_credential (business_id, key, label, secret_key, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(business_id, key) DO UPDATE SET
       label = excluded.label,
       secret_key = excluded.secret_key,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`
  ).run(businessId, key, label, secretKey, now, actorId);
  return get(db, businessId, key);
}

function remove(db, businessId, key) {
  db.prepare('DELETE FROM data_source_credential WHERE business_id = ? AND key = ?').run(businessId, key);
}

module.exports = { get, list, upsert, remove, secretKeyFor };
