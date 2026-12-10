'use strict';

// docs/AGENT_ER.html: ONE ER diagram of only what the agents use (planner and nudger, the hierarchy agents, insights, RM plan, the Workspace agent), drawn from the real
// database. Every box column and every link is checked against the real schema, and no connector may cross a box.
//   node scripts/gen_agent_er.js

const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/server/entities/jobs/db');

const OUT = path.join(__dirname, '..', 'docs', 'AGENT_ER.html');
const db = openDb(':memory:');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const info = {};
for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
  const cols = db.prepare(`PRAGMA table_info(${name})`).all();
  info[name] = { cols, fks: db.prepare(`PRAGMA foreign_key_list(${name})`).all(), pk: cols.filter((c) => c.pk).map((c) => c.name) };
}

const X = [30, 350, 670, 990];
const BOXES = {
  // column 1: what the planner works on
  product_activity: { x: X[0], y: 40, cols: ['id', 'business_id', 'name', 'kind'] },
  goal: { x: X[0], y: 230, cols: ['id', 'micro_entrepreneur_id', 'product_activity_id', 'title', 'target_value', 'progress_value'] },
  agent_plan: { x: X[0], y: 470, cols: ['id', 'goal_id', 'micro_entrepreneur_id', 'status', 'rationale'] },
  nudge: { x: X[0], y: 680, cols: ['id', 'agent_plan_id', 'goal_id', 'micro_entrepreneur_id', 'channel', 'what', 'status'] },
  message_hold: { x: X[0], y: 910, cols: ['nudge_id', 'micro_entrepreneur_id', 'problems', 'attempts'] },
  agent_insight_run: { x: X[0], y: 1090, cols: ['id', 'micro_entrepreneur_id', 'run_at', 'status'] },
  agent_insight_knowledge: { x: X[0], y: 1250, cols: ['id', 'insight_run_id', 'product_activity_id', 'assessment', 'severity'] },
  // column 2: the partner and the one-product focus
  business: { x: X[1], y: 40, cols: ['id', 'name', 'status'] },
  micro_entrepreneur: { x: X[1], y: 230, cols: ['id', 'business_id', 'external_ref', 'full_name', 'preferred_channel'] },
  csp_focus_plan: { x: X[1], y: 470, cols: ['id', 'micro_entrepreneur_id', 'focus_goal_id', 'focus_reason', 'status'] },
  workspace_session: { x: X[1], y: 760, cols: ['id', 'business_id', 'title'] },
  workspace_message: { x: X[1], y: 910, cols: ['id', 'session_id', 'role', 'text'] },
  // column 3: the hierarchy of agents
  rm_daily_plan: { x: X[2], y: 40, cols: ['id', 'micro_entrepreneur_id', 'plan_date', 'rm_name', 'status'] },
  csp_org: { x: X[2], y: 230, cols: ['business_id', 'csp_code', 'micro_entrepreneur_id', 'circle_id', 'rbo_id', 'branch_id', 'rm_id'] },
  org_node: { x: X[2], y: 470, cols: ['id', 'business_id', 'parent_id', 'level', 'name'] },
  agent_input: { x: X[2], y: 640, cols: ['id', 'context_item_id', 'node_id', 'note'] },
  workspace_run: { x: X[2], y: 760, cols: ['id', 'session_id', 'status'] },
  workspace_proposal: { x: X[2], y: 910, cols: ['id', 'session_id', 'run_id', 'action', 'status'] },
  // column 4
  context_item: { x: X[3], y: 470, cols: ['id', 'scope_node_id', 'kind', 'payload'] },
  workspace_step: { x: X[3], y: 760, cols: ['id', 'run_id', 'kind', 'title'] },
};
const LINKS = [
  ['product_activity', 'business_id', 'business'], ['micro_entrepreneur', 'business_id', 'business'],
  ['goal', 'micro_entrepreneur_id', 'micro_entrepreneur'], ['goal', 'product_activity_id', 'product_activity'],
  ['agent_plan', 'goal_id', 'goal'], ['nudge', 'agent_plan_id', 'agent_plan'], ['message_hold', 'nudge_id', 'nudge'],
  ['csp_focus_plan', 'micro_entrepreneur_id', 'micro_entrepreneur'], ['csp_focus_plan', 'focus_goal_id', 'goal'],
  ['agent_insight_run', 'micro_entrepreneur_id', 'micro_entrepreneur'], ['agent_insight_knowledge', 'insight_run_id', 'agent_insight_run'],
  ['rm_daily_plan', 'micro_entrepreneur_id', 'micro_entrepreneur'],
  ['csp_org', 'micro_entrepreneur_id', 'micro_entrepreneur'], ['csp_org', 'circle_id', 'org_node'], ['org_node', 'parent_id', 'org_node'],
  ['agent_input', 'node_id', 'org_node'], ['agent_input', 'context_item_id', 'context_item'], ['context_item', 'scope_node_id', 'org_node'],
  ['workspace_message', 'session_id', 'workspace_session'], ['workspace_run', 'session_id', 'workspace_session'],
  ['workspace_proposal', 'session_id', 'workspace_session'], ['workspace_step', 'run_id', 'workspace_run'],
];

const ROW = 19, HEAD = 26, PAD = 8, CHAR = 7.4;
const place = {};
for (const [t, b] of Object.entries(BOXES)) {
  for (const c of b.cols) if (!info[t] || !info[t].cols.some((x) => x.name === c)) throw new Error(`${t}.${c} does not exist`);
  place[t] = { ...b, w: Math.max(230, Math.max(t.length, ...b.cols.map((c) => c.length + 5)) * CHAR + 2 * PAD), h: HEAD + b.cols.length * ROW + 6 };
}
const segs = [];
const seg = (a, b, c, d) => segs.push([a, b, c, d]);
const used = {};
let lines = '';
const lab = (x, y, t, anchor = 'start') => { lines += `<text x="${x}" y="${y}" class="mk" text-anchor="${anchor}">${t}</text>`; };
for (const [t, col, parent] of LINKS) {
  if (!info[t].fks.some((f) => f.from === col && f.table === parent)) throw new Error(`${t}.${col} → ${parent} is not a foreign key`);
  const c = place[t]; const p = place[parent];
  const ry = c.y + HEAD + c.cols.indexOf(col) * ROW + ROW / 2;
  if (t === parent) {
    const x = c.x + c.w; const y2 = c.y + HEAD + ROW * 1.5;
    lines += `<path d="M${x},${ry} H${x + 34} V${y2} H${x}" class="ln"/>`; lab(x + 6, ry - 4, '∞'); lab(x + 6, y2 + 14, '1');
    seg(x, ry, x + 34, ry); seg(x + 34, ry, x + 34, y2); seg(x + 34, y2, x, y2);
    continue;
  }
  const overlapX = Math.min(c.x + c.w, p.x + p.w) - Math.max(c.x, p.x);
  if (overlapX > 40) {
    const k = (used[`${t}>${parent}`] = (used[`${t}>${parent}`] || 0) + 1) - 1;
    const x = Math.max(c.x, p.x) + 40 + k * 22 + (used.col = (used.col || 0)) * 0;
    const above = p.y + p.h <= c.y;
    const y1 = above ? c.y : c.y + c.h; const y2 = above ? p.y + p.h : p.y;
    lines += `<path d="M${x},${y1} V${y2}" class="ln"/>`; lab(x + 4, y1 + (above ? -4 : 13), '∞'); lab(x + 4, y2 + (above ? 13 : -4), '1');
    seg(x, y1, x, y2);
  } else {
    const leftOf = p.x + p.w <= c.x;
    const x1 = leftOf ? c.x : c.x + c.w; const x2 = leftOf ? p.x + p.w : p.x;
    const y2 = Math.min(p.y + p.h - 10, Math.max(p.y + HEAD / 2 + 4, ry));
    const mid = (x1 + x2) / 2 + (used[`m${Math.round(x1)}`] = (used[`m${Math.round(x1)}`] || 0) + 1) * 7 - 7;
    lines += `<path d="M${x1},${ry} H${mid} V${y2} H${x2}" class="ln"/>`;
    lab(leftOf ? x1 - 4 : x1 + 4, ry - 5, '∞', leftOf ? 'end' : 'start'); lab(leftOf ? x2 + 4 : x2 - 4, y2 - 5, '1', leftOf ? 'start' : 'end');
    seg(x1, ry, mid, ry); seg(mid, ry, mid, y2); seg(mid, y2, x2, y2);
  }
}
const hits = [];
for (const [a, b, c2, d2] of segs) for (const [t, r] of Object.entries(place)) {
  const x0 = Math.min(a, c2); const x1 = Math.max(a, c2); const y0 = Math.min(b, d2); const y1 = Math.max(b, d2);
  if (x1 > r.x + 3 && x0 < r.x + r.w - 3 && y1 > r.y + 3 && y0 < r.y + r.h - 3) hits.push(`${t} at (${Math.round(a)},${Math.round(b)})-(${Math.round(c2)},${Math.round(d2)})`);
}
if (hits.length) throw new Error(`connectors cross boxes: ${hits.slice(0, 8).join('; ')}`);

let boxes = '';
for (const [t, b] of Object.entries(place)) {
  const fkCols = new Set(info[t].fks.map((f) => f.from));
  boxes += `<g data-t="${t}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" class="bx"/><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${HEAD}" class="hd"/><text x="${b.x + b.w / 2}" y="${b.y + 17}" class="tt">${esc(t.toUpperCase())}</text><text x="${b.x + b.w}" y="${b.y - 5}" class="ct" text-anchor="end" data-ct="${t}"></text>`;
  b.cols.forEach((c, i) => {
    boxes += `<text x="${b.x + PAD}" y="${b.y + HEAD + i * ROW + 14}" class="${info[t].pk.includes(c) ? 'pk' : 'cl'}">${esc(c)}${fkCols.has(c) ? '<tspan class="fk"> (FK)</tspan>' : ''}</text>`;
  });
  boxes += '</g>';
}
const H = Math.max(...Object.values(place).map((b) => b.y + b.h)) + 30;
const zones = [
  ['PLANNER AND MESSAGES', 30, 12], ['PARTNER AND FOCUS', 350, 12], ['RM PLAN, HIERARCHY OF AGENTS', 670, 12], ['INSIGHTS AGENT', 30, 1062], ['WORKSPACE AGENT', 350, 732],
].map(([t, x, y]) => `<text x="${x}" y="${y + 14}" class="zn">${t}</text>`).join('');
const svg = `<svg viewBox="0 0 1260 ${H}" role="img" aria-label="ER diagram of the tables the agents use">${zones}${lines}${boxes}</svg>`;

const AGENTS = [
  [{ name: 'Planner (daily 10:30)', key: 'planner', card: 'planner' }, 'goal, product_activity → agent_plan → nudge', 'Decides for every goal what to say, on which channel, when. A plan needs acknowledgement before it sends.'],
  [{ name: 'CSP focus (main agent)', key: 'focus', card: null }, 'micro_entrepreneur, goal → csp_focus_plan', 'Looks across all of one partner\'s goals and picks the ONE product to push; the other goals\' nudges are withheld.'],
  [{ name: 'Message verifier and nudge sender', key: 'verifier', card: 'senders' }, 'nudge → message_hold', 'Re-reads every number against the live data before a message leaves; a wrong or stale one is held with the reason.'],
  [{ name: 'Hierarchy agents (one per circle, RBO, branch, AO, RM, DC)', key: 'hierarchy', card: null }, 'org_node, csp_org, context_item, agent_input', 'org_node is the tree, csp_org says where a CSP sits. An instruction (context_item) reaches many agents and an agent holds many instructions, so agent_input sits between them.'],
  [{ name: 'Insights agent', key: 'insights', card: null }, 'micro_entrepreneur → agent_insight_run → agent_insight_knowledge', 'One review per partner, with one finding per product (assessment, severity, recommendation).'],
  [{ name: 'RM plan', key: 'rm_plan', card: 'rm_plan' }, 'micro_entrepreneur → rm_daily_plan', 'Each RM\'s ranked call list for the day, with what to say.'],
  [{ name: 'Workspace agent', key: 'workspace', card: null }, 'workspace_session → workspace_run → workspace_step, workspace_proposal; workspace_session → workspace_message', 'The owner\'s chat: a run has steps (what it did) and proposals (changes that wait for a human to approve).'],
];

const css = `body{font-family:Calibri,'Segoe UI',Arial,sans-serif;color:#111;max-width:1180px;margin:30px auto;padding:0 24px;line-height:1.5}
h1{font-size:30px;margin:0 0 6px} h2{font-size:21px;margin:30px 0 10px;border-bottom:2px solid #111;padding-bottom:4px}
table{border-collapse:collapse;width:100%;margin:10px 0 18px} th,td{border:1.5px solid #222;padding:7px 11px;text-align:left;vertical-align:top;font-size:15px}
svg{width:100%;height:auto;border:1.5px solid #222;margin:8px 0 6px;background:#fff}
.bx{fill:#fff;stroke:#111;stroke-width:1.5} .hd{fill:#e9e9e9;stroke:#111;stroke-width:1.5} .tt{font:700 13px Calibri,Arial,sans-serif;text-anchor:middle;fill:#111}
.cl{font:13px Calibri,Arial,sans-serif;fill:#111} .pk{font:700 13px Calibri,Arial,sans-serif;fill:#111;text-decoration:underline} .fk{font:italic 12px Calibri,Arial,sans-serif;fill:#555}
.ln{fill:none;stroke:#111;stroke-width:1.3} .mk{font:700 12px Calibri,Arial,sans-serif;fill:#111} .zn{font:700 13px Calibri,Arial,sans-serif;fill:#666;letter-spacing:.5px}
.note{margin:8px 0;color:#333} @media print{body{margin:0;max-width:none} svg,table{page-break-inside:avoid}}`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TARA agents: ER diagram</title><style>${css}</style></head><body>
<h1>TARA agents: how their tables connect</h1>
<div class="note">Only what the agents use. Each box is a table, the <u>underlined</u> column is its primary key, <i>(FK)</i> marks a foreign key. A line goes from the child (∞, many) to its parent (1). Every table also holds a <code>business_id</code> that points at <code>business</code>; only the main links are drawn (for example a Workspace chat also points at its business). Made from the real database, so it always matches it.</div>
${svg}
<h2>What each agent works on</h2>
<table><tr><th>Agent</th><th>Tables</th><th>How it uses them</th></tr>${AGENTS.map((a) => `<tr><td>${esc(a[0].name)}</td><td>${esc(a[1])}</td><td>${esc(a[2])}</td></tr>`).join('')}</table>
</body></html>`;
fs.writeFileSync(OUT, html);
// the same picture for the Agents page of the app (generated, so it always matches the database)
const TS = path.join(__dirname, '..', 'web', 'src', 'features', 'agents', 'agentEr.generated.ts');
fs.writeFileSync(TS, `// GENERATED by scripts/gen_agent_er.js from the real database. Do not edit; run the script again.
export const AGENT_ER_SVG = ${JSON.stringify(svg)};
export const AGENT_ER_ROWS: Array<{ agent: string; key: string; card: string | null; tables: string; uses: string }> = ${JSON.stringify(AGENTS.map((a) => ({ agent: a[0].name, key: a[0].key, card: a[0].card, tables: a[1], uses: a[2] })), null, 2)};
`);
console.log('wrote', OUT, Object.keys(place).length, 'tables,', LINKS.length, 'links');
