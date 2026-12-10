'use strict';

// Keeps the agents' context current without anyone feeding it, and it travels the way everything else does: down the hierarchy.
// Once a day (and after every hourly sheet copy) the latest of each signal the system holds is read per CSP: the last call in the
// Calling Sheet, the last RM outcome, the grow / degrow status and the biggest revenue lever. Then:
//   1. each agent in the hierarchy (the bank, LHO, AO, RBO, branch, RM, DC) gets that signal summed up over the CSPs under it, in
//      words, and a record of which agent it came from, so a branch agent holds a narrower picture than the RBO above it;
//   2. each CSP gets its own precise reading, and passes what applies to each of its product agents down to them; the product agents
//      are the last step before the CSP's focus agent.
// One item per agent (or CSP) per signal, with a fixed id, replaced on every run, so nothing piles up.

const TTL_MS = 2 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const json = (o) => JSON.stringify(o);
const SOURCES = ['sheet_call', 'rm_outcome', 'growth', 'opportunities'];
const LEVEL_WORDS = { co: 'SBI CO', circle: 'LHO', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State' };
const ANCESTOR_COLUMNS = ['circle_id', 'rbo_id', 'branch_id', 'ao_id', 'rm_id', 'dc_id', 'district_id', 'state_id'];
const word = (level) => LEVEL_WORDS[level] || level;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const topCounts = (m, take = 4) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, take).map(([k, v]) => `${k} ${v}`).join(', ');
const tally = (rows, key) => { const m = new Map(); for (const r of rows) m.set(r[key] || 'none', (m.get(r[key] || 'none') || 0) + 1); return m; };

/** The agents' words for what a set of CSPs shows, from the per-CSP readings of one signal. */
const SUMMARY = {
  sheet_call: (rows, nowMs) => {
    const since = new Date(nowMs - 14 * DAY_MS).toISOString().slice(0, 10);
    const recent = rows.filter((r) => r.call_date >= since);
    return { because: 'Calls in the Calling Sheet, last 14 days', called: recent.length,
      text: `${plural(recent.length, 'CSP was', 'CSPs were')} called in the last 14 days${recent.length ? ` (${topCounts(tally(recent, 'status'))})` : ''}; ${rows.length - recent.length} had no call in that time.` };
  },
  rm_outcome: (rows) => ({ because: 'What happened on the last RM call', outcomes: Object.fromEntries(tally(rows, 'status')), text: `Last RM call outcomes: ${topCounts(tally(rows, 'status'))}.` }),
  growth: (rows) => {
    const by = tally(rows, 'status');
    return { because: 'Revenue against its comparison, latest month', status: Object.fromEntries(by),
      text: `${plural(rows.length, 'CSP has', 'CSPs have')} a growth reading: ${by.get('grow') || 0} growing, ${by.get('degrow') || 0} degrowing, ${by.get('stable') || 0} stable.` };
  },
  opportunities: (rows) => {
    const total = rows.reduce((a, r) => a + r.monthly_inr, 0);
    const lever = new Map();
    for (const r of rows) lever.set(r.lever_key, (lever.get(r.lever_key) || 0) + r.monthly_inr);
    const best = [...lever.entries()].sort((a, b) => b[1] - a[1])[0];
    return { because: 'The biggest revenue lever for each CSP', monthly_inr: Math.round(total), top_lever: best ? best[0] : null,
      text: `Biggest levers add up to about Rs ${Math.round(total).toLocaleString('en-IN')} a month across ${plural(rows.length, 'CSP', 'CSPs')}${best ? `; the largest is ${best[0]}` : ''}.` };
  },
};

const PRECISE = {
  sheet_call: (r) => ({ because: 'Last call in the Calling Sheet', date: r.call_date, status: r.status, call_type: r.call_type, owner: r.owner, remarks: r.remarks }),
  rm_outcome: (r) => ({ because: 'What happened on the last RM call', date: r.plan_date, rm: r.rm_name, outcome: r.status, note: r.note }),
  growth: (r) => ({ because: `Revenue is ${r.status} against its comparison`, month: r.month, status: r.status, growth_pct: r.growth_pct, revenue: r.revenue, comparator: r.comparator }),
  opportunities: (r) => ({ because: 'The biggest revenue lever for this CSP', lever: r.lever_key, monthly_inr: r.monthly_inr, as_of: r.as_of }),
};
const KIND = { sheet_call: 'last_call', rm_outcome: 'rm_outcome', growth: 'growth_status', opportunities: 'top_opportunity' };

function refreshContext(db, businessId, { nowMs = Date.now() } = {}) {
  const counts = { sheet_call: 0, rm_outcome: 0, growth: 0, opportunities: 0, nodes: 0, product_inputs: 0 };
  const orgRows = db.prepare('SELECT * FROM csp_org WHERE business_id = ?').all(businessId);
  if (!orgRows.length) return counts;
  const known = new Set(orgRows.map((r) => r.csp_code));

  // one ordered pass per signal; the last row seen for a CSP is its latest
  const latest = (rows) => { const m = new Map(); for (const r of rows) if (known.has(r.code)) m.set(r.code, r); return m; };
  const readings = {
    sheet_call: latest(db.prepare('SELECT code, call_date, status, call_type, owner, remarks FROM sheet_call_log WHERE business_id = ? ORDER BY call_date').all(businessId)),
    rm_outcome: latest(db.prepare("SELECT external_ref AS code, plan_date, rm_name, status, note FROM rm_daily_plan WHERE business_id = ? AND status <> 'open' ORDER BY plan_date").all(businessId)),
    growth: latest(db.prepare("SELECT node_key AS code, month, status, growth_pct, revenue, comparator FROM growth_score WHERE business_id = ? AND level = 'csp' ORDER BY month").all(businessId)),
    opportunities: new Map(),
  };
  const asOf = db.prepare('SELECT MAX(as_of) AS d FROM opportunity_csp WHERE business_id = ?').get(businessId).d;
  if (asOf) {
    // rows come biggest first, so the first one seen for a CSP is its biggest lever
    for (const r of db.prepare('SELECT external_ref AS code, lever_key, monthly_inr FROM opportunity_csp WHERE business_id = ? AND as_of = ? ORDER BY monthly_inr DESC').all(businessId, asOf)) {
      if (known.has(r.code) && !readings.opportunities.has(r.code) && r.monthly_inr > 0) readings.opportunities.set(r.code, { ...r, as_of: asOf });
    }
  }

  const upsertItem = db.prepare(`INSERT INTO context_item (id, business_id, scope_node_id, csp_code, source_agent, kind, payload, priority, valid_from, valid_until, created_by, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, 'normal', ?, ?, 'signal', ?)
                                 ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, valid_from = excluded.valid_from, valid_until = excluded.valid_until, created_at = excluded.created_at`);
  const upsertInput = db.prepare(`INSERT INTO agent_input (id, business_id, context_item_id, node_id, received_from_node_id, depth, csp_count, note, created_at)
                                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                                  ON CONFLICT (context_item_id, node_id) DO UPDATE SET received_from_node_id = excluded.received_from_node_id, depth = excluded.depth, csp_count = excluded.csp_count, note = excluded.note, created_at = excluded.created_at`);

  db.exec('SAVEPOINT ctx_refresh');
  try {
    // 2. each CSP's own precise reading
    for (const source of SOURCES) {
      for (const [code, r] of readings[source]) {
        upsertItem.run(`sig:${businessId}:${code}:${source}`, businessId, null, code, source, KIND[source], json(PRECISE[source](r)), nowMs, nowMs + TTL_MS, nowMs);
        counts[source] += 1;
      }
    }

    // 1. each agent above them gets the signal summed over the CSPs under it, from the agent above it
    const nodes = new Map(db.prepare("SELECT id, level, name, parent_id FROM org_node WHERE business_id = ? AND status <> 'retired'").all(businessId).map((n) => [n.id, n]));
    const depthOf = (id) => { let d = 0; for (let n = nodes.get(id); n && n.parent_id && d < 10; n = nodes.get(n.parent_id)) d += 1; return d; };
    const top = [...nodes.values()].find((n) => n.level === 'co');
    const under = new Map(); // node id -> csp codes under it
    for (const row of orgRows) {
      const ids = [top && top.id, ...ANCESTOR_COLUMNS.map((c) => row[c])].filter((id) => id && nodes.has(id));
      for (const id of ids) { if (!under.has(id)) under.set(id, []); under.get(id).push(row.csp_code); }
    }
    for (const [nodeId, codes] of under) {
      const node = nodes.get(nodeId);
      const parent = node.parent_id && under.has(node.parent_id) ? nodes.get(node.parent_id) : null;
      const depth = depthOf(nodeId);
      for (const source of SOURCES) {
        const rows = codes.map((c) => readings[source].get(c)).filter(Boolean);
        if (!rows.length) continue;
        const itemId = `sig:${businessId}:${nodeId}:${source}`;
        upsertItem.run(itemId, businessId, nodeId, null, source, 'rollup', json({ ...SUMMARY[source](rows, nowMs), csp_count: codes.length, covered: rows.length }), nowMs, nowMs + TTL_MS, nowMs);
        const note = parent
          ? `Received from the ${word(parent.level)} agent (${plural(under.get(parent.id).length, 'CSP', 'CSPs')}); narrowed to the ${plural(codes.length, 'CSP', 'CSPs')} under this ${word(node.level)}.`
          : `Worked out here from every CSP (${codes.length}). Passes it to each agent below, narrowed at every step.`;
        upsertInput.run(`sigin:${itemId}`, businessId, itemId, nodeId, parent ? parent.id : null, depth, codes.length, note, nowMs);
        counts.nodes += 1;
      }
    }
    db.exec('RELEASE ctx_refresh');
    // last step down: the product agents under each CSP get what applies to them
    // SBI's directives, passed down from the top agent (at most every six hours); the product agents then take the scheme ones
    try { counts.sbi = require('./sbi').feed(db, businessId, { nowMs }); } catch (e) { counts.sbi = { error: e.message }; }
    try { counts.calendar = require('./calendarContext').feed(db, businessId, { nowMs }); } catch (e) { counts.calendar = { error: e.message }; }
    counts.product_inputs = require('./productAgents').passDown(db, { businessId, nowMs }).inputs;
  } catch (e) {
    db.exec('ROLLBACK TO ctx_refresh; RELEASE ctx_refresh');
    throw e;
  }
  return counts;
}

module.exports = { refreshContext };
