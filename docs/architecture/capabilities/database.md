# Database — migration system (Factory capability pack)

This app's schema is managed by **numbered SQL migrations**, applied automatically
on server startup. This makes schema changes safe and prevents the "schema drift"
class of bug (e.g. a query referencing a column the running DB doesn't have).

## The rules
1. Every table / column / index lives in a numbered file in `db/migrations/`:
   `0001_init.sql`, `0002_add_orders.sql`, …
2. On startup, the runner applies pending migrations **in order**, each in a
   transaction, and records them in a `_migrations` table. Already-applied files
   are skipped.
3. **Never** write `CREATE TABLE` / `ALTER TABLE` anywhere except a migrations file.
4. To change the schema, **add a new numbered migration** — never edit an applied one.
5. Seed/dev data goes in its own migration or a separate seed step, never mixed with
   schema.

## The runner to implement (adapt paths to this app's structure)
```ts
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'

// Resolve the DB file from config; keep it under the app's data dir.
const DB_FILE = process.env.DATABASE_FILE ?? path.join(process.cwd(), 'data', 'app.db')
const MIGRATIONS_DIR = path.join(process.cwd(), 'migrations')

let _db: Database.Database | null = null

export function getDb(): Database.Database {
  if (_db) return _db
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true })
  const db = new Database(DB_FILE)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  migrate(db)
  _db = db
  return db
}

// Apply every pending migration, in filename order, each in its own transaction.
// Idempotent: already-applied files are skipped. NEVER edit an applied migration —
// add a new numbered one instead.
function migrate(db: Database.Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)')
  const done = new Set<string>(
    db.prepare('SELECT name FROM _migrations').all().map((r: { name: string }) => r.name)
  )
  const files = fs.existsSync(MIGRATIONS_DIR)
    ? fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()
    : []
  const record = db.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
  for (const file of files) {
    if (done.has(file)) continue
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
    db.transaction(() => {
      db.exec(sql)
      record.run(file, Date.now())
    })()
  }
}
```

Call `getDb()` (which runs `migrate()`) once on boot, before serving requests.
