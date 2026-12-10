'use strict';

// node tools/prune_history.js [--apply] [--db /app/data/app.db] [--business <id>]
// Dry run by default: says what would be deleted and deletes nothing. --apply deletes. Take a backup first (VACUUM INTO) before --apply on production.

const { DatabaseSync } = require('node:sqlite');
const retention = require('../apps/server/src/retention');

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const file = arg('--db', process.env.DATABASE_FILE || 'data/app.db');
const apply = process.argv.includes('--apply');
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout = 30000');
db.exec('PRAGMA foreign_keys = ON');
const businesses = arg('--business') ? [{ id: arg('--business') }] : db.prepare("SELECT id FROM business WHERE deleted_at IS NULL AND status <> 'archived'").all();
for (const b of businesses) {
  const t0 = Date.now();
  const r = retention.run(db, { businessId: b.id, dryRun: !apply });
  console.log(JSON.stringify({ business: b.id, ...r, ms: Date.now() - t0 }));
}
