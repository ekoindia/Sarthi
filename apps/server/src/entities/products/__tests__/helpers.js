'use strict';

const crypto = require('node:crypto');
const { openDb } = require('../db');

function freshDb() {
  return openDb(':memory:');
}

function insertBusiness(db, overrides = {}) {
  const id = overrides.id || crypto.randomUUID();
  const now = overrides.now || 1_750_000_000_000;
  db.prepare(
    `INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 'test', ?, 'test')`
  ).run(id, overrides.external_ref || id, overrides.name || 'Test Business', now, now);
  return id;
}

module.exports = { freshDb, insertBusiness };
