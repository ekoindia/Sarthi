'use strict';

// Generates migrations/0099_on_delete_cascade.sql: rows that only exist as part of a parent (the steps of a run, the messages of a conversation, the days of a
// campaign, the calls of a call day, what an agent received) are deleted together with it, so no row is ever left pointing at nothing. This is the
// "ON DELETE CASCADE" of the textbook: used ONLY for owned detail rows. Anything that stands on its own (a CSP, a goal, a plan, a node of the hierarchy)
// keeps the default and cannot be deleted while others still point at it.
//   node scripts/gen_cascade_migration.js

const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/server/entities/jobs/db');

const FILE = path.join(__dirname, '..', 'migrations', '0099_on_delete_cascade.sql');
if (!process.argv.includes('--force')) { console.log('These migrations are already applied to the live database; this script is kept as the record of how they were made. Pass --force only to study the output in a scratch copy.'); process.exit(0); }

const CASCADE = [
  'workspace_artifact.session_id', 'workspace_attachment.session_id', 'workspace_attachment.message_id', 'workspace_guest_invite.session_id', 'workspace_invite_email.session_id',
  'workspace_member.session_id', 'workspace_message.session_id', 'workspace_proposal.session_id', 'workspace_proposal.run_id', 'workspace_run.session_id', 'workspace_step.run_id',
  'campaign_day.campaign_id', 'login_day_call.login_day_id', 'login_day_call_question.call_row_id',
  'agent_input.context_item_id', 'agent_input.node_id', 'product_agent_input.context_item_id',
  'source_sync_issue.run_id', 'job_run_alert.job_run_id', 'agent_insight_knowledge.insight_run_id', 'agent_feedback_applied_plan.agent_feedback_id', 'import_batch_row.import_batch_id',
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function withCascade(sql, col) {
  // a table-level clause:  FOREIGN KEY (col) REFERENCES parent (id)
  const table = new RegExp(`(FOREIGN KEY\\s*\\(\\s*"?${esc(col)}"?\\s*\\)\\s*REFERENCES\\s+"?\\w+"?\\s*\\(\\s*"?\\w+"?\\s*\\))(?!\\s*ON DELETE)`, 'i');
  if (table.test(sql)) return sql.replace(table, '$1 ON DELETE CASCADE');
  // an inline clause on the column:  col TYPE ... REFERENCES parent (id)
  const inline = new RegExp(`(\\b"?${esc(col)}"?\\s+[^,\\n]*?REFERENCES\\s+"?\\w+"?\\s*\\(\\s*"?\\w+"?\\s*\\))(?!\\s*ON DELETE)`, 'i');
  if (inline.test(sql)) return sql.replace(inline, '$1 ON DELETE CASCADE');
  throw new Error(`cannot find the foreign key of ${col}`);
}

function main() {
  const db = openDb(':memory:');
  const byTable = new Map();
  for (const k of CASCADE) { const [t, c] = k.split('.'); byTable.set(t, [...(byTable.get(t) || []), c]); }
  const parts = [];
  for (const [table, cols] of byTable) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    let sql = row.sql;
    for (const c of cols) sql = withCascade(sql, c);
    sql = sql.replace(new RegExp(`^CREATE TABLE\\s+"?${table}"?`), `CREATE TABLE ${table}__cc`);
    const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL").all(table).map((r) => `${r.sql};`);
    parts.push([`-- ${table}: ${cols.join(', ')}`, `${sql};`, `INSERT INTO ${table}__cc SELECT * FROM ${table};`, `DROP TABLE ${table};`, `ALTER TABLE ${table}__cc RENAME TO ${table};`, ...extras, ''].join('\n'));
  }
  fs.writeFileSync(FILE, `-- 0099 — rows that only exist as part of a parent now go with it (ON DELETE CASCADE): ${CASCADE.length} links in ${byTable.size} tables.
-- Used only for owned detail rows (the steps of a run, the messages of a conversation, the days of a campaign, the calls of a call day, what an agent received).
-- Things that stand on their own (a CSP, a goal, a plan, a node of the hierarchy) keep the default: they cannot be deleted while others still point at them.
-- foreign_keys: off
-- (the migration runner turns foreign key enforcement off for this file, rebuilds the tables, and checks every key before it commits)

${parts.join('\n')}`);

  // prove it: apply everything and read the rules back
  const check = openDb(':memory:');
  let bad = 0;
  for (const k of CASCADE) {
    const [t, c] = k.split('.');
    const fk = check.prepare(`PRAGMA foreign_key_list(${t})`).all().find((f) => f.from === c);
    if (!fk || fk.on_delete !== 'CASCADE') { bad += 1; console.log('NOT CASCADE:', k); }
  }
  console.log(`0099 written (${CASCADE.length} links, ${byTable.size} tables); read back: ${bad ? `${bad} wrong` : 'all CASCADE'}`);
}

main();
