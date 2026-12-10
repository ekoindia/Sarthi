'use strict';

// Generates the migrations that make the database "traditional": every link between tables is a declared foreign key, every table has a
// primary key, and every foreign key column has an index. It reads the real schema (all earlier migrations applied) so nothing is typed by hand.
//   node scripts/gen_key_migrations.js          writes migrations/0095_*.sql, 0096_*.sql, 0097_*.sql
// SQLite cannot add a foreign key to an existing table, so each table is rebuilt (create new, copy, drop old, rename), the usual way.

const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/server/entities/jobs/db');

const MIGRATIONS = path.join(__dirname, '..', 'migrations');
if (!process.argv.includes('--force')) { console.log('These migrations are already applied to the live database; this script is kept as the record of how they were made. Pass --force only to study the output in a scratch copy.'); process.exit(0); }

const FIRST = '0095_login_attempt_primary_key.sql';
const SECOND = '0096_declare_foreign_keys.sql';
const THIRD = '0097_index_foreign_keys.sql';

// column -> parent table, for the links that are plain and certain. Anything polymorphic or external (target_entity_id, call_id, batch_id, template_id...) is left alone.
const BY_COLUMN = { business_id: 'business', micro_entrepreneur_id: 'micro_entrepreneur', login_day_id: 'login_day', nudge_id: 'nudge', session_id: 'workspace_session', message_id: 'workspace_message', call_row_id: 'login_day_call' };
const BY_TABLE_COLUMN = { 'workspace_proposal.run_id': 'workspace_run', 'workspace_step.run_id': 'workspace_run', 'source_sync_issue.run_id': 'source_sync_run' };
// links that look like foreign keys but are not: a shared-agent chat is filed under a fixed marker instead of a CSP, and outbox rows are pruned while their alerts are kept
const NOT_LINKS = new Set(['agent_chat.micro_entrepreneur_id', 'job_run_alert.outbox_id']);
// append-only audit tables keep no foreign keys on purpose: a row must outlive the thing it mentions
const SKIP_TABLES = new Set(['activity_log', 'user_audit_log', 'login_attempt']);

// the index of the ')' that closes the first '(' of a CREATE TABLE, skipping strings and comments
function closingParen(sql) {
  let depth = 0;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") { i = sql.indexOf("'", i + 1); while (sql[i + 1] === "'") i = sql.indexOf("'", i + 2); continue; }
    if (ch === '-' && sql[i + 1] === '-') { i = sql.indexOf('\n', i); if (i < 0) break; continue; }
    if (ch === '(') depth += 1;
    if (ch === ')') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function rebuild(db, table, fks) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const end = closingParen(row.sql);
  if (end < 0) throw new Error(`cannot read the definition of ${table}`);
  const add = fks.map((f) => `\n  , FOREIGN KEY (${f.col}) REFERENCES ${f.parent} (id)`).join('');
  let sql = `${row.sql.slice(0, end)}${add}\n${row.sql.slice(end)}`;
  sql = sql.replace(new RegExp(`^CREATE TABLE\\s+"?${table}"?`), `CREATE TABLE ${table}__fk`);
  const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL").all(table).map((r) => `${r.sql};`);
  return [
    `-- ${table}: ${fks.map((f) => `${f.col} -> ${f.parent}`).join(', ')}`,
    `${sql};`,
    `INSERT INTO ${table}__fk SELECT * FROM ${table};`,
    `DROP TABLE ${table};`,
    `ALTER TABLE ${table}__fk RENAME TO ${table};`,
    ...extras,
    '',
  ].join('\n');
}

function plan(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const out = [];
  const skipped = [];
  for (const t of tables) {
    if (SKIP_TABLES.has(t) || t.endsWith('__fk')) continue;
    const have = new Set(db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.from));
    const fks = [];
    for (const c of db.prepare(`PRAGMA table_info(${t})`).all()) {
      if (c.name === 'id' || !/_id$/.test(c.name) || have.has(c.name)) continue;
      if (NOT_LINKS.has(`${t}.${c.name}`)) { skipped.push(`${t}.${c.name}`); continue; }
      const parent = BY_TABLE_COLUMN[`${t}.${c.name}`] || BY_COLUMN[c.name];
      if (!parent || !tables.includes(parent) || parent === t) { skipped.push(`${t}.${c.name}`); continue; }
      const pk = db.prepare(`PRAGMA table_info(${parent})`).all().find((p) => p.name === 'id' && p.pk);
      if (!pk) { skipped.push(`${t}.${c.name}`); continue; }
      fks.push({ col: c.name, parent });
    }
    if (fks.length) out.push({ table: t, fks });
  }
  return { out, skipped };
}

function main() {
  for (const f of [FIRST, SECOND, THIRD]) if (fs.existsSync(path.join(MIGRATIONS, f))) fs.unlinkSync(path.join(MIGRATIONS, f));

  fs.writeFileSync(path.join(MIGRATIONS, FIRST), `-- 0095 — login_attempt had no primary key (every table should have one). Rebuilt with an id; its rows and its index are kept.
CREATE TABLE login_attempt__pk (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  account TEXT NOT NULL,
  at      INTEGER NOT NULL
);
INSERT INTO login_attempt__pk (account, at) SELECT account, at FROM login_attempt;
DROP TABLE login_attempt;
ALTER TABLE login_attempt__pk RENAME TO login_attempt;
CREATE INDEX login_attempt_account_at ON login_attempt (account, at);
`);

  let db = openDb(':memory:'); // applies everything up to 0095
  const { out, skipped } = plan(db);
  fs.writeFileSync(process.env.FK_LIST || path.join(require('node:os').tmpdir(), 'fk_list.json'), JSON.stringify(out.flatMap((p) => p.fks.map((f) => ({ table: p.table, col: f.col, parent: f.parent })))));
  const body = out.map((p) => rebuild(db, p.table, p.fks)).join('\n');
  fs.writeFileSync(path.join(MIGRATIONS, SECOND), `-- 0096 — declare the links between tables as real foreign keys (${out.reduce((n, p) => n + p.fks.length, 0)} of them, in ${out.length} tables).
-- Until now many columns such as business_id or micro_entrepreneur_id were only a convention: nothing stopped a row from pointing at a business or a CSP that does not exist.
-- A table that is dropped and recreated while other tables point at it would trip the check halfway, so enforcement is off during the rebuild and checked once at the end.
-- Left out on purpose: audit logs (a row must outlive what it mentions), and columns that are not links to one table (target_entity_id, call_id, batch_id, template_id, owner_id, user_id, actor_user_id), the shared-agent chat (filed under a marker, not a CSP) and job alerts (their outbox row is pruned later).
-- foreign_keys: off
-- (the migration runner turns foreign key enforcement off for this file, rebuilds the tables, and checks every key before it commits; the checks are the point of the file)

-- the only rows in production that point at nothing: two leftovers of a manual test (session_id 'manual-test', no such session). Checked on the live data before this was written.
DELETE FROM workspace_invite_email WHERE session_id NOT IN (SELECT id FROM workspace_session);

${body}`);

  db = openDb(':memory:'); // applies 0095 and 0096
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const idx = [];
  for (const t of tables) {
    const indexed = new Set();
    for (const i of db.prepare(`PRAGMA index_list(${t})`).all()) for (const c of db.prepare(`PRAGMA index_info(${i.name})`).all()) if (c.seqno === 0) indexed.add(c.name);
    for (const f of db.prepare(`PRAGMA foreign_key_list(${t})`).all()) if (!indexed.has(f.from)) idx.push(`CREATE INDEX IF NOT EXISTS ix_fk_${t}_${f.from} ON ${t} (${f.from});`);
  }
  fs.writeFileSync(path.join(MIGRATIONS, THIRD), `-- 0097 — an index on every foreign key column that did not have one (${idx.length}). The parent-child joins (goal -> plan -> message) and "everything of this CSP" lookups use them.\n${idx.join('\n')}\n`);
  console.log(`0095 written; 0096: ${out.length} tables, ${out.reduce((n, p) => n + p.fks.length, 0)} foreign keys; 0097: ${idx.length} indexes`);
  console.log('left alone:', skipped.join(', '));
}

main();
