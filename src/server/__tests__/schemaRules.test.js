'use strict';

// The rules of docs/DATABASE_SCHEMA.md, checked on every build: a database that follows the textbook layout stays that way.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../entities/jobs/db');

// links that are deliberately NOT foreign keys (see "Where links are deliberately not foreign keys" in the document)
const NOT_LINKS = new Set([
  'activity_log.actor_user_id', 'user_audit_log.actor_user_id', 'user_audit_log.target_entity_id', 'import_batch_row.target_entity_id',
  'agent_chat.micro_entrepreneur_id', 'job_run_alert.outbox_id', 'csp_focus_output.template_id', 'whatsapp_template.template_id',
  'campaign_call.call_id', 'campaign_call.batch_id', 'dashboard_segment.owner_id', 'orders.user_id', 'workspace_member.user_id', 'workspace_message.user_id',
]);

const db = openDb(':memory:');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations'").all().map((r) => r.name);

test('every table has a primary key', () => {
  const without = tables.filter((t) => !db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.pk));
  assert.deepEqual(without, []);
});

test('every column that links to another table is a declared foreign key (the few exceptions are listed and explained in the document)', () => {
  const undeclared = [];
  for (const t of tables) {
    const fks = new Set(db.prepare(`PRAGMA foreign_key_list(${t})`).all().map((f) => f.from));
    for (const c of db.prepare(`PRAGMA table_info(${t})`).all()) {
      if (c.name !== 'id' && /_id$/.test(c.name) && !fks.has(c.name) && !NOT_LINKS.has(`${t}.${c.name}`)) undeclared.push(`${t}.${c.name}`);
    }
  }
  assert.deepEqual(undeclared, []);
});

test('every foreign key column has an index that starts with it', () => {
  const missing = [];
  for (const t of tables) {
    const indexed = new Set();
    for (const i of db.prepare(`PRAGMA index_list(${t})`).all()) for (const c of db.prepare(`PRAGMA index_info(${i.name})`).all()) if (c.seqno === 0) indexed.add(c.name);
    for (const c of db.prepare(`PRAGMA table_info(${t})`).all()) if (c.pk === 1) indexed.add(c.name);
    for (const f of db.prepare(`PRAGMA foreign_key_list(${t})`).all()) if (!indexed.has(f.from)) missing.push(`${t}.${f.from}`);
  }
  assert.deepEqual(missing, []);
});

test('rows that only exist as part of their parent are deleted with it, and things that stand on their own are protected', () => {
  const rule = (t, c) => db.prepare(`PRAGMA foreign_key_list(${t})`).all().find((f) => f.from === c).on_delete;
  for (const [t, c] of [['workspace_step', 'run_id'], ['workspace_message', 'session_id'], ['campaign_day', 'campaign_id'], ['campaign_call', 'day_id'], ['agent_input', 'context_item_id']]) assert.equal(rule(t, c), 'CASCADE', `${t}.${c}`);
  for (const [t, c] of [['goal', 'micro_entrepreneur_id'], ['nudge', 'agent_plan_id'], ['micro_entrepreneur', 'business_id'], ['csp_org', 'circle_id']]) assert.equal(rule(t, c), 'NO ACTION', `${t}.${c}`);
});

test('a fresh database has no row pointing at nothing', () => {
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('deleting a campaign day parent removes its children and nothing else is left behind', () => {
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('bx', 'BX', 'B', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO campaign (id, business_id, name, circle, dates, created_by, created_at) VALUES ('cx', 'bx', 'c', 'Delhi', '[]', 'x', ?)").run(t);
  db.prepare("INSERT INTO campaign_day (id, campaign_id, date, csps, computed_at) VALUES ('dx', 'cx', '2026-11-01', 1, ?)").run(t);
  db.prepare("DELETE FROM campaign WHERE id = 'cx'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM campaign_day WHERE campaign_id = 'cx'").get().n, 0);
});
