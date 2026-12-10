'use strict';

// Data access for `whatsapp_template` (schema: db/migrations/0015). Same
// `db`-first-argument convention as every other entity module.

const crypto = require('node:crypto');

function rowToTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    business_id: row.business_id,
    name: row.name,
    template_id: row.template_id,
    variables: JSON.parse(row.variables),
    created_at: new Date(row.created_at).toISOString(),
    created_by: row.created_by,
    updated_at: new Date(row.updated_at).toISOString(),
    updated_by: row.updated_by,
  };
}

function findById(db, id) {
  return rowToTemplate(db.prepare('SELECT * FROM whatsapp_template WHERE id = ? AND deleted_at IS NULL').get(id));
}

function list(db, businessId) {
  return db
    .prepare('SELECT * FROM whatsapp_template WHERE business_id = ? AND deleted_at IS NULL ORDER BY name')
    .all(businessId)
    .map(rowToTemplate);
}

function findByName(db, businessId, name) {
  return rowToTemplate(
    db.prepare('SELECT * FROM whatsapp_template WHERE business_id = ? AND name = ? AND deleted_at IS NULL').get(businessId, name)
  );
}

function create(db, value, businessId, actorId) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO whatsapp_template (id, business_id, name, template_id, variables, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, businessId, value.name, value.template_id, JSON.stringify(value.variables), now, actorId, now, actorId);
  return findById(db, id);
}

const PATCHABLE_COLUMNS = ['name', 'template_id', 'variables'];

function update(db, id, patch, actorId) {
  const sets = [];
  const params = [];
  for (const col of PATCHABLE_COLUMNS) {
    if (!(col in patch)) continue;
    sets.push(`${col} = ?`);
    params.push(col === 'variables' ? JSON.stringify(patch[col]) : patch[col]);
  }
  if (sets.length === 0) return findById(db, id);
  sets.push('updated_at = ?', 'updated_by = ?');
  params.push(Date.now(), actorId, id);
  db.prepare(`UPDATE whatsapp_template SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return findById(db, id);
}

// Soft-delete. Deliberately bypasses findById's `deleted_at IS NULL` filter
// so the caller can still see the just-removed row in the response body
// (same convention as entities/goals/repository.js#cancel).
function remove(db, id, actorId) {
  const now = Date.now();
  db.prepare('UPDATE whatsapp_template SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(now, now, actorId, id);
  return rowToTemplate(db.prepare('SELECT * FROM whatsapp_template WHERE id = ?').get(id));
}

module.exports = { rowToTemplate, findById, list, findByName, create, update, remove };
