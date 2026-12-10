'use strict';

// One agent per CSP per product, sitting under the CSP's own agent. It writes down its own plan and a one-sentence insight, and it is
// told what applies to its product by the agent above it (the CSP's agent): instructions given at the CSP or passed down from any part
// of the hierarchy above, and the CSP's own precise readings. The CSP focus agent reads them all when it chooses.

const crypto = require('node:crypto');

const LEVEL_WORDS = { co: 'SBI CO', circle: 'LHO', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State' };
const ANCESTOR_COLUMNS = ['circle_id', 'rbo_id', 'branch_id', 'ao_id', 'rm_id', 'dc_id', 'district_id', 'state_id'];
const json = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

const words = (c) => {
  const gap = c.gap > 0 ? `${c.gap} short of target` : 'target reached';
  const pace = c.pace_status ? c.pace_status.replace(/_/g, ' ') : 'no pace yet';
  return `${c.product_name}: ${pace}, ${gap}.`;
};

/** Writes each product agent plan and insight from what the focus agent considered. Never throws: a record must not stop planning. */
function refresh(db, { businessId, cspCode, considered, focusGoalId, now = Date.now() }) {
  try {
    const up = db.prepare(`INSERT INTO csp_product_agent (business_id, csp_code, goal_id, product, pace_status, progress, target, gap, plan, insight, is_focus, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT (business_id, csp_code, goal_id) DO UPDATE SET product = excluded.product, pace_status = excluded.pace_status, progress = excluded.progress,
                             target = excluded.target, gap = excluded.gap, plan = excluded.plan, insight = excluded.insight, is_focus = excluded.is_focus, updated_at = excluded.updated_at`);
    const planOf = db.prepare('SELECT rationale FROM agent_plan WHERE goal_id = ? AND business_id = ? ORDER BY created_at DESC LIMIT 1');
    for (const c of considered) {
      const p = planOf.get(c.goal_id, businessId);
      up.run(businessId, cspCode, c.goal_id, c.product_name, c.pace_status || null, Number(c.progress_value || 0), Number(c.target_value || 0), Number(c.gap || 0), p ? p.rationale : null, words(c), c.goal_id === focusGoalId ? 1 : 0, now);
    }
  } catch { /* record only */ }
}

/**
 * Tells each product agent what applies to its product, from the agent above it (the CSP's agent). One pass over the business, or only
 * the given CSPs. A "focus" instruction reaches only the agent of the product it names; holds and information reach every product agent
 * of the CSP; the CSP's own readings (last call, RM outcome, growth, biggest lever) reach all of them. Never throws.
 */
function passDown(db, { businessId, cspCodes = null, nowMs = Date.now() }) {
  const result = { agents: 0, inputs: 0 };
  try {
    const only = cspCodes ? new Set(cspCodes) : null;
    const agents = db.prepare('SELECT csp_code, goal_id, product FROM csp_product_agent WHERE business_id = ?').all(businessId).filter((a) => !only || only.has(a.csp_code));
    if (!agents.length) return result;
    const org = new Map(db.prepare('SELECT * FROM csp_org WHERE business_id = ?').all(businessId).map((r) => [r.csp_code, r]));
    const top = db.prepare("SELECT id FROM org_node WHERE business_id = ? AND level = 'co' AND status <> 'retired' LIMIT 1").get(businessId);
    const items = db.prepare(`SELECT c.id, c.csp_code, c.scope_node_id, c.kind, c.source_agent, c.payload, n.name AS node_name, n.level AS node_level
                                FROM context_item c LEFT JOIN org_node n ON n.id = c.scope_node_id
                               WHERE c.business_id = ? AND (c.valid_until IS NULL OR c.valid_until >= ?)
                                 AND (c.kind = 'instruction' OR c.kind = 'sbi_directive' OR (c.created_by = 'signal' AND c.csp_code IS NOT NULL))`).all(businessId, nowMs)
      .map((c) => ({ ...c, p: json(c.payload, {}) || {} }));
    const atCsp = new Map();
    const atNode = new Map();
    for (const it of items) {
      const map = it.csp_code ? atCsp : atNode;
      const key = it.csp_code || it.scope_node_id;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(it);
    }
    const put = db.prepare(`INSERT INTO product_agent_input (id, business_id, csp_code, goal_id, context_item_id, from_node_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT (goal_id, context_item_id) DO UPDATE SET from_node_id = excluded.from_node_id, note = excluded.note, created_at = excluded.created_at`);
    db.exec('SAVEPOINT pa_input');
    try {
      for (const a of agents) {
        const row = org.get(a.csp_code);
        const above = [top && top.id, ...(row ? ANCESTOR_COLUMNS.map((c) => row[c]) : [])].filter(Boolean);
        const reaching = [...(atCsp.get(a.csp_code) || []), ...above.flatMap((id) => atNode.get(id) || [])];
        for (const it of reaching) {
          if (it.kind === 'instruction' && it.p.directive === 'focus' && !same(it.p.product, a.product)) continue; // about another product
          if (it.kind === 'sbi_directive' && !(Array.isArray(it.p.products) && it.p.products.some((p) => same(p, a.product)))) continue; // SBI topics about other schemes, or about the CSP as a whole
          let note;
          if (it.kind === 'sbi_directive') note = `Passed down from SBI through the agents above: ${it.p.because || it.p.topic}.`;
          else if (it.kind !== 'instruction') note = `From the CSP agent: ${it.p.because || it.source_agent}.`;
          else if (it.scope_node_id) note = `Passed down by the ${LEVEL_WORDS[it.node_level] || it.node_level} agent (${it.node_name}) through the CSP agent${it.p.directive === 'focus' ? `; it is about ${a.product}` : ''}. ${require('./breakdown').noteFor({ level: 'product', csps: 1, text: it.p.text, kind: it.p.directive || 'info', product: it.p.product, until: it.p.until, breakdown: it.p.breakdown, onlyProduct: a.product }).replace(/^Given here\. /, '')}`;
          else note = 'Given at this CSP and passed to its product agents.';
          put.run(crypto.randomUUID(), businessId, a.csp_code, a.goal_id, it.id, it.scope_node_id || null, note, nowMs);
          result.inputs += 1;
        }
        result.agents += 1;
      }
      db.exec('RELEASE pa_input');
    } catch (e) { db.exec('ROLLBACK TO pa_input; RELEASE pa_input'); throw e; }
  } catch (e) { if (process.env.DEBUG_HOLD) console.error(e); }
  return result;
}

function listFor(db, businessId, cspCode, nowMs = Date.now()) {
  const received = new Map();
  for (const r of db.prepare(`SELECT i.goal_id, i.note, c.kind, c.source_agent, c.payload, n.name AS node_name, n.level AS node_level
                                FROM product_agent_input i JOIN context_item c ON c.id = i.context_item_id LEFT JOIN org_node n ON n.id = i.from_node_id
                               WHERE i.business_id = ? AND i.csp_code = ? AND (c.valid_until IS NULL OR c.valid_until >= ?)
                               ORDER BY (c.kind = 'instruction') DESC, c.created_at DESC`).all(businessId, cspCode, nowMs)) {
    const p = json(r.payload, {}) || {};
    if (!received.has(r.goal_id)) received.set(r.goal_id, []);
    received.get(r.goal_id).push({ kind: r.kind === 'instruction' ? (p.directive || 'info') : r.source_agent, text: p.text || p.because || '', from: r.node_name ? `${LEVEL_WORDS[r.node_level] || r.node_level}: ${r.node_name}` : 'CSP agent', note: r.note });
  }
  return db.prepare('SELECT goal_id, product, pace_status, progress, target, gap, plan, insight, is_focus, updated_at FROM csp_product_agent WHERE business_id = ? AND csp_code = ? ORDER BY is_focus DESC, product')
    .all(businessId, cspCode).map((r) => ({ ...r, is_focus: Boolean(r.is_focus), received: (received.get(r.goal_id) || []).slice(0, 8) }));
}

module.exports = { refresh, listFor, passDown };
