'use strict';

// docs/DATABASE_SCHEMA.html: the same pages as the textbook (the table of table types, the three-part split, and the boxes-and-lines picture with the primary key
// underlined) for TARA, made from the real database. Open it in a browser; Print -> Save as PDF gives a PDF.
//   node scripts/gen_schema_html.js

const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/server/entities/jobs/db');

const OUT = path.join(__dirname, '..', 'docs', 'DATABASE_SCHEMA.html');
const POINTS = require('./schema_points');
const db = openDb(':memory:');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations' ORDER BY name").all().map((r) => r.name);
const info = {};
for (const t of tables) {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all();
  const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
  const uniques = [];
  for (const i of db.prepare(`PRAGMA index_list(${t})`).all()) if (i.unique && i.origin !== 'pk') uniques.push(db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name));
  info[t] = { cols, fks, uniques, pk: cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name) };
}
const referencedBy = {};
for (const t of tables) for (const f of info[t].fks) if (f.table !== t) (referencedBy[f.table] = referencedBy[f.table] || new Set()).add(t);
const kind = (t) => {
  const out = info[t].fks.some((f) => f.table !== t);
  const into = Boolean(referencedBy[t] && referencedBy[t].size);
  return !out && into ? 'Parent Table' : out && into ? 'Parent & Child Table' : out ? 'Child Table' : 'Not linked';
};
const keyText = (t) => {
  const { pk, fks } = info[t];
  if (pk.length > 1) return fks.length ? 'Composite Primary & Foreign' : 'Composite Primary';
  return fks.length ? 'Primary & Foreign' : 'Primary Key';
};

// ---- the three pictures: which tables, which columns to show, where they sit ----
const PICTURES = [
  {
    key: 'partners',
    title: 'Partners, goals, plans and messages',
    note: 'A CSP (micro_entrepreneur) has goals; a goal has plans; a plan makes messages (nudge). It is the textbook\'s Customers → Orders → Orderitems chain.',
    width: 1060, height: 560,
    boxes: {
      business: { x: 30, y: 40, cols: ['id', 'name', 'status'] },
      product_activity: { x: 30, y: 250, cols: ['id', 'business_id', 'name', 'kind'] },
      micro_entrepreneur: { x: 290, y: 30, cols: ['id', 'business_id', 'external_ref', 'full_name', 'phone_e164', 'rm_name'] },
      goal: { x: 290, y: 290, cols: ['id', 'micro_entrepreneur_id', 'product_activity_id', 'title', 'target_value', 'progress_value'] },
      agent_plan: { x: 560, y: 180, cols: ['id', 'goal_id', 'micro_entrepreneur_id', 'status', 'rationale'] },
      nudge: { x: 790, y: 320, cols: ['id', 'agent_plan_id', 'goal_id', 'micro_entrepreneur_id', 'channel', 'what', 'status'] },
    },
  },
  {
    key: 'hierarchy',
    title: 'The hierarchy and what its agents are told',
    note: 'org_node is the tree (circle, RBO, branch, AO, RM, DC); csp_org says where each CSP sits. An instruction (context_item) reaches many agents and an agent holds many instructions, so agent_input sits between them, like the textbook\'s BookAuthor between Books and Author.',
    width: 1060, height: 520,
    boxes: {
      micro_entrepreneur: { x: 30, y: 40, cols: ['id', 'external_ref', 'full_name'] },
      csp_org: { x: 30, y: 230, cols: ['business_id', 'csp_code', 'micro_entrepreneur_id', 'circle_id', 'rbo_id', 'branch_id', 'rm_id'] },
      org_node: { x: 360, y: 190, cols: ['id', 'business_id', 'parent_id', 'level', 'name'] },
      agent_input: { x: 650, y: 190, cols: ['id', 'context_item_id', 'node_id', 'note'] },
      context_item: { x: 650, y: 20, cols: ['id', 'scope_node_id', 'kind', 'payload'] },
    },
  },
  {
    key: 'campaign',
    title: 'Campaigns and AI calling',
    note: 'A campaign has days (campaign_day, unique per campaign + date). On a day the campaign phones, the same row carries the call status and the day has one call per CSP (campaign_call). A Login Day is not a table of its own: it is a day of a campaign.',
    width: 1060, height: 520,
    boxes: {
      campaign: { x: 30, y: 40, cols: ['id', 'business_id', 'name', 'circle', 'status', 'kind'] },
      campaign_day: { x: 360, y: 40, cols: ['id', 'campaign_id', 'date', 'csps', 'met_all', 'call_status', 'call_text'] },
      campaign_call: { x: 700, y: 60, cols: ['id', 'day_id', 'micro_entrepreneur_id', 'csp_code', 'status', 'result'] },
      campaign_call_question: { x: 700, y: 300, cols: ['id', 'call_row_id', 'question', 'answer'] },
      micro_entrepreneur: { x: 360, y: 330, cols: ['id', 'external_ref', 'full_name'] },
    },
  },
];

const ROW = 19, HEAD = 26, PAD = 8, CHAR = 7.4;
function boxSize(t, cols) { return { w: Math.max(150, Math.max(t.length, ...cols.map((c) => c.length + 5)) * CHAR + 2 * PAD), h: HEAD + cols.length * ROW + 6 }; }

function picture(pic) {
  const place = {};
  let svg = '';
  for (const [t, b] of Object.entries(pic.boxes)) {
    for (const c of b.cols) if (!info[t].cols.some((x) => x.name === c)) throw new Error(`${t}.${c} does not exist`);
    const { w, h } = boxSize(t, b.cols);
    place[t] = { ...b, w, h };
  }
  // connectors first (under the boxes): from the child's foreign key row to the parent's box
  let lines = '';
  const seen = new Set();
  for (const [t, b] of Object.entries(place)) {
    for (const f of info[t].fks) {
      const p = place[f.table];
      if (!p || f.table === t || !b.cols.includes(f.from)) continue;
      const key = `${t}.${f.from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ry = b.y + HEAD + b.cols.indexOf(f.from) * ROW + ROW / 2;
      const pTop = p.y + HEAD / 2;
      const leftOf = p.x + p.w <= b.x;
      const rightOf = p.x >= b.x + b.w;
      let x1; let x2; let path;
      if (leftOf || rightOf) {
        x1 = leftOf ? b.x : b.x + b.w; x2 = leftOf ? p.x + p.w : p.x;
        const y2 = Math.min(p.y + p.h - 8, Math.max(pTop, ry));
        const mid = (x1 + x2) / 2;
        path = `M${x1},${ry} H${mid} V${y2} H${x2}`;
        lines += `<path d="${path}" class="ln"/><text x="${x1 + (leftOf ? -16 : 6)}" y="${ry - 5}" class="mk">∞</text><text x="${x2 + (leftOf ? 6 : -14)}" y="${y2 - 5}" class="mk">1</text>`;
      } else {
        const below = p.y + p.h <= b.y;
        x1 = b.x + b.w / 2 + (b.cols.indexOf(f.from) % 3) * 14; x2 = p.x + p.w / 2 + (b.cols.indexOf(f.from) % 3) * 14;
        const yA = below ? b.y : b.y + b.h; const yB = below ? p.y + p.h : p.y;
        const mid = (yA + yB) / 2;
        lines += `<path d="M${x1},${yA} V${mid} H${x2} V${yB}" class="ln"/><text x="${x1 + 4}" y="${yA + (below ? -4 : 12)}" class="mk">∞</text><text x="${x2 + 4}" y="${yB + (below ? 12 : -4)}" class="mk">1</text>`;
      }
    }
  }
  for (const [t, b] of Object.entries(place)) {
    const fkCols = new Set(info[t].fks.map((f) => f.from));
    svg += `<g><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" class="bx"/><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${HEAD}" class="hd"/><text x="${b.x + b.w / 2}" y="${b.y + 17}" class="tt">${esc(t.toUpperCase())}</text>`;
    b.cols.forEach((c, i) => {
      const isPk = info[t].pk.includes(c);
      svg += `<text x="${b.x + PAD}" y="${b.y + HEAD + i * ROW + 14}" class="${isPk ? 'pk' : 'cl'}">${esc(c)}${fkCols.has(c) ? '<tspan class="fk"> (FK)</tspan>' : ''}</text>`;
    });
    svg += '</g>';
  }
  return `<svg viewBox="0 0 ${pic.width} ${pic.height}" role="img" aria-label="${esc(pic.title)}">${lines}${svg}</svg>`;
}

const WHOLE = { width: 1560, height: 1290, ...require('./schema_whole') };

function wholePicture() {
  const place = {};
  for (const [t, b] of Object.entries(WHOLE.boxes)) {
    for (const c of b.cols) if (!info[t].cols.some((x) => x.name === c)) throw new Error(`${t}.${c} does not exist`);
    const { w, h } = boxSize(t, b.cols);
    place[t] = { ...b, w: Math.max(w, 230), h };
  }
  const segs = []; // every drawn straight piece, to prove no connector crosses a box
  const seg = (a, b, c, d) => segs.push([a, b, c, d]);
  const used = {};
  let lines = '';
  const lab = (x, y, t, anchor = 'start') => { lines += `<text x="${x}" y="${y}" class="mk" text-anchor="${anchor}">${t}</text>`; };
  for (const [t, col, parent] of WHOLE.links) {
    if (!info[t].fks.some((f) => f.from === col && f.table === parent)) throw new Error(`${t}.${col} → ${parent} is not a foreign key`);
    const c = place[t]; const p = place[parent];
    if (!c.cols.includes(col)) throw new Error(`${t}.${col} is not drawn`);
    const ry = c.y + HEAD + c.cols.indexOf(col) * ROW + ROW / 2;
    if (t === parent) { // a table that points at itself: a loop on its right side
      const x = c.x + c.w; const y2 = c.y + HEAD + ROW * 1.5;
      lines += `<path d="M${x},${ry} H${x + 34} V${y2} H${x}" class="ln"/>`; lab(x + 6, ry - 4, '∞'); lab(x + 6, y2 + 14, '1');
      seg(x, ry, x + 34, ry); seg(x + 34, ry, x + 34, y2); seg(x + 34, y2, x, y2);
      continue;
    }
    const overlapX = Math.min(c.x + c.w, p.x + p.w) - Math.max(c.x, p.x);
    if (overlapX > 40) { // one above the other: a straight vertical line
      const k = (used[`${t}>${parent}`] = (used[`${t}>${parent}`] || 0) + 1) - 1;
      const x = Math.max(c.x, p.x) + 40 + k * 22 + (c.x === p.x ? 0 : 0);
      const above = p.y + p.h <= c.y;
      const y1 = above ? c.y : c.y + c.h; const y2 = above ? p.y + p.h : p.y;
      lines += `<path d="M${x},${y1} V${y2}" class="ln"/>`; lab(x + 4, y1 + (above ? -4 : 13), '∞'); lab(x + 4, y2 + (above ? 13 : -4), '1');
      seg(x, y1, x, y2);
    } else { // side by side: out of the side, along the gap, into the side
      const leftOf = p.x + p.w <= c.x;
      const x1 = leftOf ? c.x : c.x + c.w; const x2 = leftOf ? p.x + p.w : p.x;
      const y2 = Math.min(p.y + p.h - 10, Math.max(p.y + HEAD / 2 + 4, ry));
      const mid = (x1 + x2) / 2;
      lines += `<path d="M${x1},${ry} H${mid} V${y2} H${x2}" class="ln"/>`;
      lab(leftOf ? x1 - 4 : x1 + 4, ry - 5, '∞', leftOf ? 'end' : 'start'); lab(leftOf ? x2 + 4 : x2 - 4, y2 - 5, '1', leftOf ? 'start' : 'end');
      seg(x1, ry, mid, ry); seg(mid, ry, mid, y2); seg(mid, y2, x2, y2);
    }
  }
  // no connector may cross a box it does not belong to
  const hits = [];
  for (const [a, b, c2, d2] of segs) for (const [t, r] of Object.entries(place)) {
    const x0 = Math.min(a, c2); const x1 = Math.max(a, c2); const y0 = Math.min(b, d2); const y1 = Math.max(b, d2);
    if (x1 > r.x + 3 && x0 < r.x + r.w - 3 && y1 > r.y + 3 && y0 < r.y + r.h - 3) hits.push(`${t} at (${Math.round(a)},${Math.round(b)})-(${Math.round(c2)},${Math.round(d2)})`);
  }
  if (hits.length) throw new Error(`connectors cross boxes: ${hits.slice(0, 6).join('; ')}`);
  let boxes = '';
  for (const [t, b] of Object.entries(place)) {
    const fkCols = new Set(info[t].fks.map((f) => f.from));
    boxes += `<g><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" class="bx"/><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${HEAD}" class="hd"/><text x="${b.x + b.w / 2}" y="${b.y + 17}" class="tt">${esc(t.toUpperCase())}</text>`;
    b.cols.forEach((c, i) => {
      const isPk = info[t].pk.includes(c);
      boxes += `<text x="${b.x + PAD}" y="${b.y + HEAD + i * ROW + 14}" class="${isPk ? 'pk' : 'cl'}">${esc(c)}${fkCols.has(c) ? '<tspan class="fk"> (FK)</tspan>' : ''}</text>`;
    });
    boxes += '</g>';
  }
  const zones = [
    ['PARTNERS, GOALS, PLANS, MESSAGES', 20, 8], ['BUSINESS', 330, 8], ['CAMPAIGNS AND AI CALLING', 640, 205], ['HIERARCHY AND AGENTS', 400, 445], ['WORKSPACE (a conversation belongs to a business: workspace_session.business_id → business)', 330, 1005],
  ].map(([t, x, y]) => `<text x="${x}" y="${y + 14}" class="zn">${t}</text>`).join('');
  return `<svg viewBox="0 0 ${WHOLE.width} ${WHOLE.height}" role="img" aria-label="The whole core of the TARA database in one diagram">${zones}${lines}${boxes}</svg>`;
}

const CORE = ['business', 'micro_entrepreneur', 'product_activity', 'goal', 'agent_plan', 'nudge', 'org_node', 'csp_org', 'context_item', 'agent_input', 'campaign', 'campaign_day', 'campaign_call', 'workspace_session', 'workspace_run', 'workspace_step', 'workspace_message', 'src_csp', 'src_daily'];
const refs = (t) => { const g = {}; for (const f of info[t].fks) if (f.table !== t || true) (g[f.table] = g[f.table] || []).push(f.from); return Object.entries(g).filter(([p]) => p !== 'business' || t === 'micro_entrepreneur').map(([p, c]) => `${esc(c.join(', '))} → ${esc(p)}`).join('<br>') || '-'; };
const uniq = (t) => esc(info[t].pk.join(' + ') || '-');

const EXAMPLES = [
  ['One CSP, from partner to message', 'Four tables, three join conditions (tables minus one).', `SELECT m.full_name, pa.name AS product, g.progress_value, g.target_value, p.rationale, n.channel, n.status, n.what
  FROM micro_entrepreneur m
  JOIN goal             g  ON g.micro_entrepreneur_id = m.id
  JOIN product_activity pa ON pa.id = g.product_activity_id
  JOIN agent_plan       p  ON p.goal_id = g.id AND p.superseded_by IS NULL
  JOIN nudge            n  ON n.agent_plan_id = p.id
 WHERE m.external_ref = '1A850143'`, 'Partners screen, "Plans made for this CSP" in the Hierarchy, the Workspace agent.'],
  ['The agents above a CSP (many-to-many through agent_input)', 'One instruction reaches many agents; one agent holds many instructions.', `SELECT n.level, n.name AS agent, c.kind, i.note
  FROM csp_org o
  JOIN org_node     n ON n.id IN (o.circle_id, o.rbo_id, o.branch_id, o.ao_id, o.rm_id, o.dc_id)
  JOIN agent_input  i ON i.node_id = n.id
  JOIN context_item c ON c.id = i.context_item_id
 WHERE o.csp_code = '1A850143'`, '"How it reached this CSP", and what an LHO or RBO agent answers when asked what it has been told.'],
  ['A campaign, its days and its calls', 'A calling day is a day of the campaign. Delete a day and its calls go with it (ON DELETE CASCADE).', `SELECT c.name, d.date, d.call_status, l.csp_code, l.status
  FROM campaign      c
  JOIN campaign_day  d ON d.campaign_id = c.id
  JOIN campaign_call l ON l.day_id = d.id
 WHERE c.business_id = 'b1'`, 'Campaigns screen, the Workspace "AI calling" list, the voice sender.'],
];
for (const e of EXAMPLES) db.prepare(e[2]).all();

const css = `
body{font-family:Calibri,'Segoe UI',Arial,sans-serif;color:#111;max-width:1100px;margin:30px auto;padding:0 24px;line-height:1.5}
h1{font-size:30px;margin:0 0 6px} h2{font-size:22px;margin:34px 0 10px;border-bottom:2px solid #111;padding-bottom:4px} h3{font-size:17px;margin:22px 0 8px} h4{font-size:15px;margin:14px 0 4px} .pts{margin:6px 0 10px;padding-left:22px} .pts li{margin:7px 0}
table{border-collapse:collapse;width:100%;margin:10px 0 18px} th,td{border:1.5px solid #222;padding:7px 11px;text-align:left;vertical-align:top;font-size:15px} th{font-size:16px}
.note{margin:8px 0} .box{border:1.5px solid #222;padding:8px 14px;margin:10px 0;background:#fafafa}
pre{background:#f4f4f4;border:1px solid #bbb;padding:10px 14px;overflow:auto;font-size:13px} code{background:#f0f0f0;padding:0 4px}
svg{width:100%;height:auto;border:1.5px solid #222;margin:8px 0 6px;background:#fff}
.bx{fill:#fff;stroke:#111;stroke-width:1.5} .hd{fill:#e9e9e9;stroke:#111;stroke-width:1.5} .tt{font:700 13px Calibri,Arial,sans-serif;text-anchor:middle;fill:#111}
.cl{font:13px Calibri,Arial,sans-serif;fill:#111} .pk{font:700 13px Calibri,Arial,sans-serif;fill:#111;text-decoration:underline} .fk{font:italic 12px Calibri,Arial,sans-serif;fill:#555}
.ln{fill:none;stroke:#111;stroke-width:1.3} .mk{font:700 12px Calibri,Arial,sans-serif;fill:#111}
.legend{font-size:14px;color:#333} .zn{font:700 13px Calibri,Arial,sans-serif;fill:#666;letter-spacing:.5px} @page whole{size:A3 landscape;margin:12mm} .wholepage{page:whole;break-before:page} .wholepage h2{margin:0 0 6px} .wholepage .box{margin:4px 0;font-size:13px;padding:5px 10px} .wholepage svg{width:auto;height:228mm;max-width:100%;display:block;margin:4px auto} .wholepage .legend{page-break-before:avoid}
@media print{body{margin:0;max-width:none} h2{page-break-after:avoid} svg,table{page-break-inside:avoid}}`;

const out = [];
const p = (s = '') => out.push(s);
p(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>The database of TARA</title><style>${css}</style></head><body>`);
p('<h1>The database of TARA</h1>');
p('<div class="note">The same layout as the textbook: tables with a <b>primary key</b> (underlined in the pictures), <b>foreign keys</b> that point from a child table to a parent table, and bridge tables for many-to-many. Made from the real database, so it always matches it.</div>');

p('<h2>1. Table, type, uniqueness, references, key</h2>');
p('<table><tr><th>Table name</th><th>Table Type</th><th>Uniqueness</th><th>References</th><th>Constraints Key</th></tr>');
for (const t of CORE) p(`<tr><td>${esc(t)}</td><td>${kind(t)}</td><td>${uniq(t)}</td><td>${refs(t)}</td><td>${keyText(t)}</td></tr>`);
p('</table>');
p('<div class="legend">Every table also holds a <code>business_id</code> that points at <code>business</code> (left out of the References column to keep it short, except for micro_entrepreneur).</div>');

p('<h2>2. The same tables in three parts</h2>');
const parts = { 'Parent Table': [], 'Parent & Child Table': [], 'Child Table': [] };
for (const t of CORE) if (parts[kind(t)]) parts[kind(t)].push(t);
p('<table><tr><th>Parent Table</th><th>Child-Parent Table</th><th>Child Table</th></tr>');
const n = Math.max(...Object.values(parts).map((a) => a.length));
for (let i = 0; i < n; i++) p(`<tr><td>${esc(parts['Parent Table'][i] || '')}</td><td>${esc(parts['Parent & Child Table'][i] || '')}</td><td>${esc(parts['Child Table'][i] || '')}</td></tr>`);
p('</table>');
p('<div class="note"><b>Note:</b> a table that nothing links to and that links to nothing is not part of the family (the textbook\'s Promotion table). The primary key is always in the parent table and the foreign key in the child table. Parents are created first.</div>');

p('<h2>3. How the tables are related</h2>');
p('<div class="box"><b>1 → ∞</b> in the pictures means one row of the parent has many rows in the child (one CSP, many goals). A many-to-many is never a single column: it goes through a bridge table whose two foreign keys together are unique.</div>');
PICTURES.forEach((pic, i) => {
  p(`<h3>3.${i + 1} ${esc(pic.title)}</h3>`);
  p(`<div class="note">${esc(pic.note)}</div>`);
  p(picture(pic));
  p('<div class="legend"><b><u>underlined</u></b> = primary key &nbsp; (FK) = foreign key &nbsp; ∞ = many &nbsp; 1 = one</div>');
  const ex = POINTS[pic.key];
  p('<h4>How it works</h4>');
  for (const t of ex.intro) p(`<div class="note">${esc(t)}</div>`);
  p('<ol class="pts">');
  for (const pt of ex.points) {
    const [child, , parent] = pt.link.split(' ');
    const [ct, cc] = child.split('.');
    // every point must describe a real foreign key
    if (!info[ct] || !info[ct].fks.some((f) => f.from === cc && f.table === parent)) throw new Error(`"${pt.link}" is not a foreign key in the database`);
    p(`<li><b>${esc(ct)}.${esc(cc)} → ${esc(parent)}</b><br>${esc(pt.text)}</li>`);
  }
  p('</ol>');
  p(`<div class="box"><b>To join them:</b> ${esc(ex.join)}</div>`);
});

p('<h2>4. Delete rules</h2>');
p('<div class="box">Rows that only exist as part of their parent are deleted with it (<code>ON DELETE CASCADE</code>): the steps of a run, a conversation\'s messages, a campaign\'s days, a calling day\'s calls, what an agent received. Things that stand on their own (a CSP, a goal, a plan, a node of the hierarchy) cannot be deleted while others still point at them. People and history are kept with a <code>deleted_at</code> mark instead of being removed.</div>');

p('<h2>5. How TARA uses it</h2>');
for (const [title, why, sql, where] of EXAMPLES) {
  p(`<h3>${esc(title)}</h3><div class="note">${esc(why)}</div><pre>${esc(sql)}</pre><div class="note"><b>Used by:</b> ${esc(where)}</div>`);
}
p('<h3>What reads and writes what</h3>');
p('<table><tr><th>Table</th><th>Written by</th><th>Read by</th></tr>');
for (const r of [
  ['micro_entrepreneur', 'Partner screens; the daily source sync (adds CSPs, sets RMs)', 'Every agent, the sender, the dashboard'],
  ['goal', 'The Google Sheet goal syncs (10:10 IST)', 'The planner, the dashboard, the RM plan'],
  ['agent_plan', 'The daily plan (about 10:40 IST) and any re-plan', 'The nudge sender, the CSP view, the Workspace'],
  ['nudge', 'The planner (one row per message)', 'The WhatsApp / email export, the supervisor, Messages screens'],
  ['org_node, csp_org', 'The hierarchy build from the Calling Sheet', 'Hierarchy screens, instructions, campaigns'],
  ['context_item, agent_input', '"Tell …" instructions, campaigns, SBI directives', 'The focus planner, every agent chat'],
  ['campaign, campaign_day, campaign_call', 'Starting a campaign or a Login Day', 'The voice sender, the Campaigns screen, progress tracking'],
  ['src_*', 'The daily source sync from the rack (09:50 IST, and again when the rack is late)', 'Dashboard, forecast, growth, RM plan, Workspace tools'],
  ['workspace_*', 'The Workspace', 'The Workspace'],
]) p(`<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`);
p('</table>');

p(`<h2>6. Every table (${tables.length})</h2>`);
p('<table><tr><th>Table name</th><th>Table Type</th><th>Uniqueness</th><th>References</th><th>Constraints Key</th></tr>');
for (const t of tables) p(`<tr><td>${esc(t)}</td><td>${kind(t)}</td><td>${uniq(t)}</td><td>${refs(t)}</td><td>${keyText(t)}</td></tr>`);
p('</table>');
p('<div class="wholepage">');
p('<h2>7. All of it in one ER diagram</h2>');
p('<div class="box"><b>How to read it.</b> Every box is a table. The <b><u>underlined</u></b> name is its <b>primary key</b>; a name marked <i>(FK)</i> is a <b>foreign key</b>, the column that holds the primary key of another table. A line joins a foreign key (the <b>∞</b> end, the child) to the primary key it points at (the <b>1</b> end, the parent): one parent row has many child rows. Parents are above or to the left of their children, so you can read it from the top left downwards. Every table also has a <code>business_id</code> that points at <code>business</code>; only the main ones are drawn so the picture stays readable, and section 1 lists every link of each table.</div>');
p(wholePicture());
p('<div class="legend"><b><u>underlined</u></b> = primary key &nbsp; (FK) = foreign key &nbsp; ∞ = many &nbsp; 1 = one</div>');
p('</div>');
p('</body></html>');
fs.writeFileSync(OUT, out.join('\n'));
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${Math.round(fs.statSync(OUT).size / 1024)} KB): ${CORE.length} core tables, ${PICTURES.length} pictures, ${tables.length} tables listed`);
