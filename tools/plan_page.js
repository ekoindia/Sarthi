#!/usr/bin/env node
'use strict';

// Turns the checklist in docs/product/TARA_PLATFORM_PLAN.md (or the plan file given as the first argument) into a self-contained progress page next to it (same name, .html).
// Run after every working session:   node tools/plan_page.js   (or: node tools/plan_page.js path/to/plan.md)
// Checkbox meaning:  [x] done and verified   [~] partly done   [ ] not done.
// A line starting "**Status:**" under a day is shown as that day's note.

const fs = require('node:fs');
const path = require('node:path');

const SRC = path.resolve(process.argv[2] || path.join(__dirname, '..', 'docs', 'product', 'TARA_PLATFORM_PLAN.md'));
const OUT = SRC.replace(/\.md$/, '.html');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s)
  .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  .replace(/\*(.+?)\*/g, '<i>$1</i>')
  .replace(/`(.+?)`/g, '<code>$1</code>');

let unit = 'Day';
const meta = { title: 'Plan', sub: '' };
function parse(md) {
  const t = md.match(/^# (.+)$/m); if (t) meta.title = t[1];
  const st = md.match(/^\*\*Start:\*\* (.+)$/m); if (st) meta.sub = 'Start: ' + st[1].replace(/\*\*/g, '');
  const lines = md.split(/\r?\n/);
  const days = [];
  let cur = null;
  for (const line of lines) {
    const h = line.match(/^### (Day|Week) (\d+) \(([^)]+)\): (.+)$/);
    if (h) { unit = h[1]; cur = { n: +h[2], date: h[3], title: h[4], items: [], doneWhen: '', status: '' }; days.push(cur); continue; }
    if (/^## /.test(line) || /^---\s*$/.test(line)) { if (!/^---/.test(line)) cur = null; continue; }
    if (!cur) continue;
    const c = line.match(/^(\s*)- \[([ x~])\] (.+)$/);
    if (c) { cur.items.push({ depth: c[1].length >= 2 ? 1 : 0, state: c[2], text: c[3] }); continue; }
    const w = line.match(/^\*\*Done when:\*\* (.+)$/); if (w) cur.doneWhen = w[1];
    const s = line.match(/^\*\*Status:\*\* (.+)$/); if (s) cur.status = s[1];
  }
  return days;
}

function score(items) {
  let done = 0;
  for (const i of items) done += i.state === 'x' ? 1 : i.state === '~' ? 0.5 : 0;
  return { done, total: items.length, pct: items.length ? Math.round((done / items.length) * 100) : 0 };
}

function dayState(d, pct) {
  if (pct === 100) return ['Done', 'done'];
  if (pct > 0) return ['In progress', 'wip'];
  return ['Not started', 'todo'];
}

function render(days) {
  const all = score(days.flatMap((d) => d.items));
  const today = new Date().toISOString().slice(0, 10);
  const circ = 2 * Math.PI * 52;
  const cards = days.map((d) => {
    const sc = score(d.items);
    const [label, cls] = dayState(d, sc.pct);
    const items = d.items.map((i) => `<li class="d${i.depth} ${i.state === 'x' ? 'x' : i.state === '~' ? 'p' : 'o'}"><span class="box">${i.state === 'x' ? '✓' : i.state === '~' ? '◐' : ''}</span><span>${inline(i.text)}</span></li>`).join('');
    return `<section class="card ${cls}">
  <header><div class="num">${d.n}</div><div class="ttl"><h3>${inline(d.title)}</h3><small>${esc(d.date)}</small></div><span class="chip ${cls}">${label}</span></header>
  <div class="bar"><i style="width:${sc.pct}%"></i></div><div class="cnt">${sc.pct}% · ${Math.floor(sc.done)}${sc.done % 1 ? '½' : ''} of ${sc.total} items</div>
  <ul>${items}</ul>
  ${d.status ? `<p class="status"><b>Status:</b> ${inline(d.status)}</p>` : ''}
  ${d.doneWhen ? `<p class="when"><b>Done when:</b> ${inline(d.doneWhen)}</p>` : ''}
</section>`;
  }).join('\n');
  const strip = days.map((d) => { const [, cls] = dayState(d, score(d.items).pct); return `<a href="#d${d.n}" class="dot ${cls}" title="${unit} ${d.n}: ${score(d.items).pct}%">${d.n}</a>`; }).join('');
  const withIds = cards.replace(/<section class="card/g, (m, off) => m); // ids added below
  let k = 0;
  const body = withIds.replace(/<section class="card/g, () => `<section id="d${days[k++].n}" class="card`);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(meta.title)}: progress</title>
<style>
:root{--brand:#0092cc;--brand-d:#00719e;--ink:#0f172a;--mut:#64748b;--line:#e2e8f0;--bg:#f1f5f9;--ok:#16a34a;--wip:#d97706;--todo:#94a3b8}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--ink);background:var(--bg)}
.hero{background:linear-gradient(135deg,#00719e,#0092cc 60%,#38bdf8);color:#fff;padding:40px 20px 70px}
.wrap{max-width:1040px;margin:0 auto}
.hero h1{margin:0 0 6px;font-size:30px;letter-spacing:-.5px}.hero p{margin:0;opacity:.9}
.top{display:flex;gap:28px;align-items:center;flex-wrap:wrap;margin-top:26px}
.ring{position:relative;width:130px;height:130px}.ring svg{transform:rotate(-90deg)}
.ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:30px}
.kpis{display:flex;gap:14px;flex-wrap:wrap}.kpi{background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.28);border-radius:14px;padding:12px 18px;min-width:120px}
.kpi b{display:block;font-size:24px}.kpi span{font-size:12px;opacity:.9;text-transform:uppercase;letter-spacing:.06em}
.strip{display:flex;gap:8px;flex-wrap:wrap;margin-top:22px}
.dot{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font-weight:700;text-decoration:none;color:#fff;border:2px solid rgba(255,255,255,.6)}
.dot.done{background:var(--ok);border-color:#fff}.dot.wip{background:var(--wip);border-color:#fff}.dot.todo{background:rgba(255,255,255,.12)}
main{max-width:1040px;margin:-40px auto 40px;padding:0 20px;display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:18px}
.card{background:#fff;border-radius:16px;padding:18px;box-shadow:0 4px 18px rgba(15,23,42,.07);border-top:5px solid var(--todo)}
.card.done{border-top-color:var(--ok)}.card.wip{border-top-color:var(--wip)}
.card header{display:flex;gap:12px;align-items:center}
.num{width:42px;height:42px;border-radius:12px;background:#e0f2fe;color:var(--brand-d);display:grid;place-items:center;font-weight:800;font-size:18px;flex:none}
.card.done .num{background:#dcfce7;color:var(--ok)}.card.wip .num{background:#fef3c7;color:var(--wip)}
.ttl{flex:1;min-width:0}.ttl h3{margin:0;font-size:16px;line-height:1.25}.ttl small{color:var(--mut)}
.chip{font-size:11px;font-weight:700;padding:3px 9px;border-radius:99px;text-transform:uppercase;letter-spacing:.04em;white-space:nowrap}
.chip.done{background:#dcfce7;color:#166534}.chip.wip{background:#fef3c7;color:#92400e}.chip.todo{background:#e2e8f0;color:#475569}
.bar{height:8px;background:var(--line);border-radius:9px;margin:14px 0 4px;overflow:hidden}.bar i{display:block;height:100%;background:linear-gradient(90deg,var(--brand),#38bdf8);border-radius:9px}
.card.done .bar i{background:var(--ok)}.card.wip .bar i{background:linear-gradient(90deg,#f59e0b,#fbbf24)}
.cnt{font-size:12px;color:var(--mut);margin-bottom:8px}
ul{list-style:none;margin:0;padding:0}li{display:flex;gap:9px;padding:5px 0;font-size:13.5px;border-top:1px solid #f1f5f9}li.d1{margin-left:22px;font-size:13px}
.box{flex:none;width:19px;height:19px;border-radius:6px;border:2px solid #cbd5e1;display:grid;place-items:center;font-size:12px;font-weight:800;color:#fff;margin-top:1px}
li.x .box{background:var(--ok);border-color:var(--ok)}li.p .box{border-color:var(--wip);color:var(--wip)}li.x>span:last-child{color:#475569}
code{background:#f1f5f9;padding:1px 5px;border-radius:5px;font-size:12px}
.status{background:#f0f9ff;border-left:4px solid var(--brand);padding:8px 10px;border-radius:6px;font-size:13px;margin:12px 0 0}
.when{color:var(--mut);font-size:12.5px;margin:8px 0 0}
footer{text-align:center;color:var(--mut);font-size:12px;padding:0 20px 30px}
</style></head><body>
<div class="hero"><div class="wrap">
<h1>${esc(meta.title)}</h1><p>${inline(meta.sub)}</p>
<div class="top">
<div class="ring"><svg width="130" height="130" viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" fill="none" stroke="rgba(255,255,255,.25)" stroke-width="11"/><circle cx="60" cy="60" r="52" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-dasharray="${(circ * all.pct / 100).toFixed(1)} ${circ.toFixed(1)}"/></svg><b>${all.pct}%</b></div>
<div class="kpis"><div class="kpi"><b>${days.filter((d) => score(d.items).pct === 100).length} / ${days.length}</b><span>${unit}s complete</span></div><div class="kpi"><b>${Math.floor(all.done)} / ${all.total}</b><span>Items done</span></div><div class="kpi"><b>${today}</b><span>Updated</span></div></div>
</div>
<div class="strip">${strip}</div>
</div></div>
<main>
${body}
</main>
<footer>Generated from docs/TARA_APP_10_DAY_PLAN.md by tools/plan_page.js · ✓ done and verified · ◐ partly done · empty = not done</footer>
</body></html>
`;
}

const days = parse(fs.readFileSync(SRC, 'utf8'));
fs.writeFileSync(OUT, render(days));
const all = score(days.flatMap((d) => d.items));
console.log(`wrote ${path.relative(process.cwd(), OUT)}: ${all.pct}% overall (${days.map((d) => `${unit[0]}${d.n} ${score(d.items).pct}%`).join(', ')})`);
