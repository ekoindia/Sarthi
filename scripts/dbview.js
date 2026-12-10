'use strict';
// Look at the TARA database from a command prompt. Read-only: the file is opened read-only and only the commands below (or a single SELECT) are accepted.
//
//   node scripts/dbview.js tables                 every table with its row count
//   node scripts/dbview.js describe <table>       the columns of one table, and what they link to
//   node scripts/dbview.js table <table> [n]      the latest n rows (default 10) of one table
//   node scripts/dbview.js sql "select ..."       one SELECT statement (local copy only; see the server note in docs)
//
// The database file is repo/data/app.db, or the path in the DB environment variable (on the server it is /app/data/app.db).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const file = process.env.DB || (fs.existsSync('/app/data/app.db') ? '/app/data/app.db' : path.join(__dirname, '..', 'data', 'app.db'));
const [cmd, arg, extra] = process.argv.slice(2);
const db = new DatabaseSync(file, { readOnly: true });
const names = () => db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all().map((r) => r.name);
const need = (t) => { if (!t || !names().includes(t)) { console.error(`No such table: ${t || '(none given)'}. Run "tables" to list them.`); process.exit(1); } return t; };

if (cmd === 'tables') {
  const rows = names().map((n) => ({ table: n, rows: db.prepare(`select count(*) as n from "${n}"`).get().n }));
  console.table(rows);
  console.log(`${rows.length} tables in ${file}`);
} else if (cmd === 'describe') {
  const t = need(arg);
  const fks = new Map(db.prepare(`PRAGMA foreign_key_list("${t}")`).all().map((f) => [f.from, `${f.table}.${f.to}`]));
  console.table(db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => ({ column: c.name, type: c.type, key: c.pk ? 'primary' : '', required: c.notnull ? 'yes' : '', links_to: fks.get(c.name) || '' })));
} else if (cmd === 'table') {
  const t = need(arg);
  const n = Math.min(200, Math.max(1, Number(extra) || 10));
  console.table(db.prepare(`select * from "${t}" order by rowid desc limit ${n}`).all());
} else if (cmd === 'sql') {
  const q = String(arg || '').trim().replace(/;+\s*$/, '');
  if (!/^select\s/i.test(q) || q.includes(';')) { console.error('Only a single SELECT statement is accepted.'); process.exit(1); }
  console.table(db.prepare(q).all());
} else {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 9).join('\n').replace(/^\/\/ ?/gm, ''));
}
