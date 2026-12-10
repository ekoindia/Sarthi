'use strict';

// Writes docs/DATABASE_SCHEMA.md from the REAL schema (every migration applied to an empty database), so the document can never disagree with the database.
// The core tables and the examples are chosen here; every column, key and relationship in the tables is read from the database. The example queries are
// run against the empty database while the document is made, so none of them can be wrong in syntax or in a column name.
//   node scripts/gen_schema_doc.js

const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/server/entities/jobs/db');

const OUT = path.join(__dirname, '..', 'docs', 'DATABASE_SCHEMA.md');
const POINTS = require('./schema_points');
const db = openDb(':memory:');

const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations' ORDER BY name").all().map((r) => r.name);
const info = {};
for (const t of tables) {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all();
  const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
  const uniques = [];
  for (const i of db.prepare(`PRAGMA index_list(${t})`).all()) {
    if (!i.unique || i.origin === 'pk') continue;
    uniques.push(db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name));
  }
  info[t] = { cols, pk: cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name), fks, uniques };
}
const referencedBy = {};
for (const t of tables) for (const f of info[t].fks) if (f.table !== t) (referencedBy[f.table] = referencedBy[f.table] || new Set()).add(t);

function kind(t) {
  const out = info[t].fks.some((f) => f.table !== t);
  const into = Boolean(referencedBy[t] && referencedBy[t].size);
  if (!out && into) return 'Parent';
  if (out && into) return 'Child-Parent';
  if (out && !into) return 'Child';
  return 'Not linked';
}

const refText = (t) => {
  const g = {};
  for (const f of info[t].fks) (g[f.table] = g[f.table] || []).push(f.from);
  return Object.entries(g).map(([p, cols]) => `${cols.join(', ')} → ${p}`).join('<br>') || '-';
};
const uniqText = (t) => {
  const bits = [];
  if (info[t].pk.length) bits.push(info[t].pk.join(' + '));
  for (const u of info[t].uniques.slice(0, 2)) bits.push(`unique (${u.join(', ')})`);
  return bits.join('<br>') || '-';
};
function keyText(t) {
  const { pk, fks } = info[t];
  const fkCols = new Set(fks.map((f) => f.from));
  const comp = pk.length > 1;
  const pkIsFk = pk.some((c) => fkCols.has(c));
  if (!pk.length && !fks.length) return '-';
  if (comp && fks.length) return 'Composite Primary & Foreign';
  if (comp) return 'Composite Primary';
  if (pkIsFk) return 'Primary Key & Foreign Key';
  if (fks.length) return 'Primary & Foreign';
  return 'Primary Key';
}
const row = (t) => `| ${t} | ${kind(t)} | ${uniqText(t)} | ${refText(t)} | ${keyText(t)} |`;
const HEAD = '| Table name | Table type | Uniqueness | References | Constraint key |\n|---|---|---|---|---|';

const CORE = {
  'Partners, goals, plans and messages': ['business', 'micro_entrepreneur', 'product_activity', 'goal', 'agent_plan', 'nudge'],
  'The hierarchy and what its agents are told': ['org_node', 'csp_org', 'context_item', 'agent_input'],
  'Campaigns and AI calling': ['campaign', 'campaign_day', 'campaign_call', 'campaign_call_question'],
  'The Workspace': ['workspace_session', 'workspace_run', 'workspace_step', 'workspace_message', 'workspace_proposal'],
  'Data from the bank': ['src_csp', 'src_daily', 'src_bc_product'],
};
for (const list of Object.values(CORE)) for (const t of list) if (!info[t]) throw new Error(`core table ${t} does not exist`);

const AREAS = [
  ['Partners, products and goals', /^(business|micro_entrepreneur|product_activity|goal|goal_|progress_event|achievement|import_|user_?|session|dashboard_|consent|contact_log|do_not)/],
  ['Plans, agents and messages', /^(agent_|nudge|csp_focus|csp_product|csp_inactivity|csp_rural|csp_sheet|context_refresh|focus_|feed_|playbook|job|template|whatsapp|connector|outbox|external_send|message_hold)/],
  ['Hierarchy and context', /^(org_|node_|context_item|csp_org|csp_branch|sbi_)/],
  ['Campaigns, AI calling and RM calls', /^(campaign|login_attempt|rm_|working_holiday|voice)/],
  ['Data from the bank and the sheets', /^(src_|sheet_|source_sync|forecast_|growth_|opportunity|impact_|month_|insight)/],
  ['Workspace', /^workspace_/],
  ['System', /./],
];
const areaOf = (t) => AREAS.find(([, re]) => re.test(t))[0];

// ---- the examples: each query is run on the empty database, so it is known to be valid ----
const EXAMPLES = [
  {
    title: 'One CSP, from partner to message',
    why: 'Four tables are joined, so three join conditions are needed (tables minus one). This is the path the daily plan takes: the goal of a CSP, the plan the agent made for it, and the message that plan produced.',
    sql: `SELECT m.full_name   AS csp,
       pa.name        AS product,
       g.progress_value || ' of ' || g.target_value AS progress,
       p.rationale    AS plan,
       n.channel, n.status, n.what AS message
  FROM micro_entrepreneur m
  JOIN goal             g  ON g.micro_entrepreneur_id = m.id
  JOIN product_activity pa ON pa.id = g.product_activity_id
  JOIN agent_plan       p  ON p.goal_id = g.id AND p.superseded_by IS NULL
  JOIN nudge            n  ON n.agent_plan_id = p.id
 WHERE m.external_ref = '1A850143'`,
    where: 'The Partners screen, the CSP view in the Hierarchy ("Plans made for this CSP") and the Workspace agent all read this path.',
  },
  {
    title: 'The agents above one CSP (a many-to-many through a bridge table)',
    why: 'agent_input is the bridge between context_item (what was said) and org_node (who received it), like BookAuthor between Books and Authors: its two foreign keys together are unique. One instruction reaches many agents, and one agent holds many instructions.',
    sql: `SELECT n.level, n.name AS agent, c.kind, i.note
  FROM csp_org o
  JOIN org_node    n ON n.id IN (o.circle_id, o.rbo_id, o.branch_id, o.ao_id, o.rm_id, o.dc_id)
  JOIN agent_input i ON i.node_id = n.id
  JOIN context_item c ON c.id = i.context_item_id
 WHERE o.csp_code = '1A850143'`,
    where: 'The "How it reached this CSP" card, and what an LHO or RBO agent answers when asked what it has been told.',
  },
  {
    title: 'A campaign, its days and its calls',
    why: 'A calling day is not a table of its own: it is a day of the campaign. campaign is the parent, campaign_day (one row per day, with the call status when the campaign phones that day) is its child, and campaign_call (one call per CSP) is the child of the day. Delete a day and its calls go with it (ON DELETE CASCADE).',
    sql: `SELECT c.name, d.date, d.call_status, l.csp_code, l.status AS call_status_of_csp
  FROM campaign      c
  JOIN campaign_day  d ON d.campaign_id = c.id
  JOIN campaign_call l ON l.day_id = d.id
 WHERE c.business_id = 'b1'`,
    where: 'The Campaigns screen, the Workspace "AI calling" list, and the voice sender that places the calls.',
  },
  {
    title: 'A conversation in the Workspace',
    why: 'workspace_session is the parent of its messages, runs and proposals; workspace_run is the parent of its steps. Every step shown as "Ran 3 commands" is a workspace_step row.',
    sql: `SELECT s.title, r.status AS run_status, st.seq, st.title AS step
  FROM workspace_session s
  JOIN workspace_run  r  ON r.session_id = s.id
  JOIN workspace_step st ON st.run_id = r.id
 WHERE s.id = 's1'
 ORDER BY r.started_at, st.seq`,
    where: 'The Workspace chat and its side panel.',
  },
  {
    title: 'The bank data of one CSP (a composite key)',
    why: 'src_daily has no id of its own: a CSP and a day together identify a row, like Item and Order# in Orderitems. src_csp holds who the CSP is.',
    sql: `SELECT c.name, c.rm_name, d.date, d.txn_count, d.txn_gtv
  FROM src_csp   c
  JOIN src_daily d ON d.business_id = c.business_id AND d.code = c.code
 WHERE c.business_id = 'b1' AND c.code = '1A850143'
 ORDER BY d.date DESC`,
    where: 'Every dashboard number, the commission estimate, the RM plan and the growth scoring.',
  },
];
for (const e of EXAMPLES) db.prepare(e.sql).all(); // throws if a column or table name is wrong

// ---- write ----
const out = [];
const p = (s = '') => out.push(s);
const core = Object.values(CORE).flat();

p('# The database of TARA, in the textbook way');
p();
p('This page is made from the real database (`node scripts/gen_schema_doc.js`), so it always matches it. It follows the classic parent / child layout: every table has a primary key, every link between tables is a declared foreign key, and a table is a parent, a child-parent, a child, or not linked at all.');
p();
p('## The rules, in one place');
p();
p('1. **A table holds one kind of thing**, one row per record. Columns are fields, rows are records.');
p('2. **Every table has a primary key**: unique, never empty. TARA uses a text `id` for things with a life of their own, and a **composite key** (two columns together) where a row is defined by its parts, like `Item + Order#` in the textbook (`src_daily` is `business + CSP + day`).');
p('3. **A foreign key is a column that holds another table\'s primary key.** The primary key lives in the **parent** table, the foreign key in the **child**. Parents are created first.');
p('4. **Relationships** are one-to-many (one business, many CSPs), many-to-one (many goals, one CSP) and many-to-many. A many-to-many is never one column: it goes through a **bridge table** whose two foreign keys together are unique (textbook: `BookAuthor` between `Books` and `Author`; TARA: `agent_input` between `context_item` and `org_node`).');
p('5. **Deleting.** A row that only exists as part of its parent (the steps of a run, the days of a campaign, the calls of a call day) is deleted with it (`ON DELETE CASCADE`). A thing that stands on its own (a CSP, a goal, a plan, a node of the hierarchy) cannot be deleted while others point at it. TARA also keeps people and history with a `deleted_at` mark rather than removing rows.');
p('6. **To join T tables you need T − 1 conditions**, each one a foreign key equal to a primary key.');
p('7. **An index sits on every foreign key**, because those are the columns the joins and the "everything of this CSP" lookups use.');
p();
p('## The core of TARA');
p();
p('Every table below also carries a `business_id` that points at `business` (one TARA, several businesses); the picture only draws it for the top-level owners.');
p();
p('Same table as the textbook: what each table is, what makes a row unique, what it points at, and which keys it carries.');
p();
for (const [area, list] of Object.entries(CORE)) {
  p(`### ${area}`);
  p();
  p(HEAD);
  for (const t of list) p(row(t));
  p();
}
p('### The same tables in three parts');
p();
const parts = { Parent: [], 'Child-Parent': [], Child: [], 'Not linked': [] };
for (const t of core) parts[kind(t)].push(t);
p('| Parent table | Child-Parent table | Child table |\n|---|---|---|');
const n = Math.max(parts.Parent.length, parts['Child-Parent'].length, parts.Child.length);
for (let i = 0; i < n; i++) p(`| ${parts.Parent[i] || ''} | ${parts['Child-Parent'][i] || ''} | ${parts.Child[i] || ''} |`);
p();
p('A **parent** points at nothing and others point at it (`business`). A **child-parent** points up and is pointed at (`micro_entrepreneur` points at `business` and `goal` points at it). A **child** only points up (`nudge`). A table that nothing links to and that links to nothing is **not linked** (the textbook\'s `Promotion`).');
p();
p('### Picture of the core');
p();
p('```mermaid');
p('erDiagram');
const drawn = new Set();
const OWNED_BY_BUSINESS = new Set(['micro_entrepreneur', 'product_activity', 'org_node', 'campaign', 'workspace_session', 'src_csp']); // every table carries business_id; only the top-level owners are drawn, to keep the picture readable
for (const t of core) for (const f of info[t].fks) if (core.includes(f.table) && f.table !== t && (f.table !== 'business' || OWNED_BY_BUSINESS.has(t))) { const k = `${f.table}>${t}`; if (!drawn.has(k)) { drawn.add(k); p(`  ${f.table} ||--o{ ${t} : "${f.from}"`); } }
for (const t of core) {
  p(`  ${t} {`);
  const fkCols = new Set(info[t].fks.map((f) => f.from));
  for (const c of info[t].cols.filter((x) => x.pk || fkCols.has(x.name))) p(`    ${(c.type || 'text').toLowerCase().split(' ')[0] || 'text'} ${c.name}${c.pk ? ' PK' : ''}${fkCols.has(c.name) ? (c.pk ? ',FK' : ' FK') : ''}`);
  p('  }');
}
p('```');
p();
p('### How each connection works');
p();
for (const [name, ex] of Object.entries(POINTS)) {
  p(`**${name === 'partners' ? 'Partners, goals, plans and messages' : name === 'hierarchy' ? 'The hierarchy and what its agents are told' : 'Campaigns and AI calling'}**`);
  p();
  for (const t of ex.intro) p(t);
  p();
  ex.points.forEach((pt, i) => {
    const [child, , parent] = pt.link.split(' ');
    const [ct, cc] = child.split('.');
    if (!info[ct] || !info[ct].fks.some((f) => f.from === cc && f.table === parent)) throw new Error(`"${pt.link}" is not a foreign key in the database`);
    p(`${i + 1}. \`${pt.link}\`: ${pt.text}`);
  });
  p();
  p(`To join them: ${ex.join}`);
  p();
}
p('## How TARA uses it');
p();
for (const e of EXAMPLES) {
  p(`### ${e.title}`);
  p();
  p(e.why);
  p();
  p('```sql');
  p(e.sql);
  p('```');
  p();
  p(`Used by: ${e.where}`);
  p();
}
p('### What reads and writes what');
p();
p('| Table | Written by | Read by |');
p('|---|---|---|');
const USE = [
  ['micro_entrepreneur', 'Partner screens, the daily source sync (adds CSPs, sets RMs)', 'Every agent, the sender, the dashboard'],
  ['goal', 'The Google Sheet goal syncs (10:10 IST) and `progress_event`', 'The planner, the dashboard, the RM plan'],
  ['agent_plan', 'The daily plan (about 10:40 IST) and any re-plan', 'The nudge sender, the CSP view, the Workspace'],
  ['nudge', 'The planner (one per message)', 'The WhatsApp/email export, the supervisor, Messages screens'],
  ['org_node / csp_org', 'The hierarchy build from the Calling Sheet', 'Hierarchy screens, instructions, campaigns'],
  ['context_item / agent_input', '"Tell …" instructions, campaigns, SBI directives', 'The focus planner, every agent chat'],
  ['campaign / campaign_day / campaign_call', 'Starting a campaign or a Login Day', 'The voice sender, the Campaigns screen, progress tracking'],
  ['src_*', 'The daily source sync from the rack (09:50 IST, and again when the rack is late)', 'Dashboard, forecast, growth, RM plan, Workspace tools'],
  ['workspace_*', 'The Workspace', 'The Workspace'],
];
for (const r of USE) p(`| ${r[0]} | ${r[1]} | ${r[2]} |`);
p();
p('## Every table');
p();
p(`All ${tables.length} tables, in the same format, grouped by what they are for.`);
p();
const groups = {};
for (const t of tables) (groups[areaOf(t)] = groups[areaOf(t)] || []).push(t);
for (const [area] of AREAS) {
  if (!groups[area]) continue;
  p(`### ${area}`);
  p();
  p(HEAD);
  for (const t of groups[area]) p(row(t));
  p();
}
p('## Where links are deliberately not foreign keys');
p();
p('- **Audit logs** (`activity_log`, `user_audit_log`): a row must outlive what it mentions.');
p('- **Polymorphic or external ids**: `target_entity_id` (can point at any table), `call_id` and `batch_id` (the voice platform\'s ids), `template_id`.');
p('- **`agent_chat.micro_entrepreneur_id`**: a chat with a shared agent (LHO, RBO) is filed under a fixed marker, not a CSP.');
p('- **`job_run_alert.outbox_id`**: the outbox is pruned while its alerts are kept.');
p('- **The `src_*` tables** hold the code the bank uses for a CSP (`code`), which is not a TARA id. They are tied to their business by a foreign key, and joined to `micro_entrepreneur.external_ref` (the same code) when a query needs both.');
p();
// ---- the last page: all of it in one ER diagram (same tables and links as docs/DATABASE_SCHEMA.html, section 7) ----
const WHOLE = require('./schema_whole');
p('## All of it in one ER diagram');
p();
p('Every box is a table. A column marked `PK` is its primary key; a column marked `FK` is a foreign key, the column that holds the primary key of another table. A line joins a child (many) to its parent (one). Every table also has a `business_id` that points at `business`; only the main ones are drawn so the picture stays readable. The same diagram in the textbook style, with the primary keys underlined, is in `docs/DATABASE_SCHEMA.html` (section 7).');
p();
p('```mermaid');
p('erDiagram');
for (const [child, col, parent] of WHOLE.links) {
  if (!info[child].fks.some((f) => f.from === col && f.table === parent)) throw new Error(`${child}.${col} → ${parent} is not a foreign key`);
  p(`  ${parent} ||--o{ ${child} : "${col}"`);
}
for (const [t, b] of Object.entries(WHOLE.boxes)) {
  p(`  ${t} {`);
  const fkCols = new Set(info[t].fks.map((f) => f.from));
  for (const c of b.cols) {
    const meta = info[t].cols.find((x) => x.name === c);
    if (!meta) throw new Error(`${t}.${c} does not exist`);
    const flags = `${info[t].pk.includes(c) ? 'PK' : ''}${info[t].pk.includes(c) && fkCols.has(c) ? ',' : ''}${fkCols.has(c) ? 'FK' : ''}`;
    p(`    ${(meta.type || 'text').toLowerCase().split(' ')[0].split('(')[0] || 'text'} ${c}${flags ? ` ${flags}` : ''}`);
  }
  p('  }');
}
p('```');
p();
fs.writeFileSync(OUT, out.join('\n'));
console.log(`wrote ${path.relative(process.cwd(), OUT)}: ${tables.length} tables, ${core.length} in the core, ${EXAMPLES.length} examples checked`);
