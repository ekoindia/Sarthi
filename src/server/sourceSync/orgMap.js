'use strict';

// Builds the hierarchy for one business from what TARA already holds: the Calling Sheet copy (sheet_csp), the branch master
// (csp_branch) and the partner list (micro_entrepreneur). Every part of the bank gets a node and an agent; every CSP gets one
// csp_org row saying where it sits. Safe to run again and again: nodes keep the same id, so anything saved against them stays valid.
//
//   bank chain:   SBI CO -> circle -> rbo -> branch -> CSP        (circle -> ao -> CSP is a parallel chain)
//   field chain:  rm -> dc -> CSP
//   places:       state -> district

const crypto = require('node:crypto');

const LEVEL_LABEL = { co: 'SBI CO', circle: 'LHO', rbo: 'RBO', branch: 'Branch', ao: 'AO', rm: 'RM', dc: 'DC', district: 'District', state: 'State', sub_ko: 'Sub-KO' };
// the same circle is spelled differently in different sources; one canonical name per circle
const CIRCLE_ALIAS = { delhi: 'New Delhi', 'new delhi': 'New Delhi', 'mumbai metro': 'Mumbai Metro', maharashtra: 'Maharashtra' };
const PLACEHOLDER_DC = /^(tba|tbd|na|n\/a|none|-|)$/i;

const text = (v) => { const s = v === null || v === undefined ? '' : String(v).trim(); return s === '' ? null : s; };
const canonCircle = (c) => { const t = text(c); return t ? (CIRCLE_ALIAS[t.toLowerCase()] || t) : null; };
const nodeId = (businessId, level, key) => crypto.createHash('sha1').update(`${businessId}|${level}|${key}`).digest('hex').slice(0, 24);

function orgMap(db, businessId, { nowMs = Date.now() } = {}) {
  const sheet = db.prepare('SELECT * FROM sheet_csp WHERE business_id = ?').all(businessId);
  const partners = db.prepare('SELECT id, external_ref, rm_name, status, geo_state, geo_city FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL').all(businessId);
  if (!partners.length && !sheet.length) return { nodes: 0, csps: 0, issues: 0 };
  const sheetBy = new Map(sheet.map((r) => [r.code, r]));
  const master = new Map(db.prepare('SELECT external_ref, branch_code, branch_name, district, state, rbo, lho FROM csp_branch').all().map((r) => [r.external_ref, r]));

  const nodes = new Map();      // id -> { id, level, key, name, parent, status }
  const contacts = new Map();   // `${id}|${role}` -> contact
  const issues = [];
  const issue = (kind, code, detail) => issues.push({ kind, code, detail });

  const node = (level, key, name, parent = null, status = 'active') => {
    const id = nodeId(businessId, level, key);
    if (!nodes.has(id)) nodes.set(id, { id, level, key, name, parent: parent ? parent.id : null, status });
    return nodes.get(id); // the first sighting wins
  };
  const contact = (n, role, name, email, mobile, source = 'sheet') => {
    if (!n || (!email && !mobile && !name)) return;
    const k = `${n.id}|${role}`;
    const c = contacts.get(k) || { node_id: n.id, role, name: null, email: null, mobile: null, source };
    c.name = c.name || name; c.email = c.email || email; c.mobile = c.mobile || mobile;
    contacts.set(k, c);
  };

  const co = node('co', 'SBI', 'SBI CO');
  const rows = [];

  for (const p of partners) {
    const code = p.external_ref;
    const s = sheetBy.get(code) || null;
    const m = master.get(code) || null;
    if (!s) issue('csp_not_in_sheet', code, `${code} is a partner in TARA but not in the Calling Sheet copy.`);

    const circleName = canonCircle(s && s.circle) || canonCircle(m && m.lho);
    const circle = circleName ? node('circle', circleName, circleName, co) : null;
    if (s && s.circle && m && m.lho && canonCircle(s.circle) !== canonCircle(m.lho)) issue('circle_name_conflict', code, `${code}: the sheet says ${s.circle}, the branch master says ${m.lho}.`);

    // RBO: the real name comes from the branch master; the sheet only has a number that repeats in every circle
    let rbo = null; let rboSource = 'unknown';
    if (circle) {
      if (m && text(m.rbo)) { rbo = node('rbo', `${circle.key}|${text(m.rbo)}`, text(m.rbo), circle); rboSource = 'branch_master'; }
      else if (s && text(s.rbo)) { rbo = node('rbo', `${circle.key}|#${text(s.rbo)}`, `RBO ${text(s.rbo)} (name not verified)`, circle, 'unknown'); rboSource = 'sheet_number'; issue('rbo_unknown', code, `${code}: no RBO name in the branch master; the sheet only says ${text(s.rbo)}.`); }
      else issue('rbo_unknown', code, `${code}: no RBO in either source.`);
    }

    const branchCode = text(s && s.branch_code) || text(m && m.branch_code);
    let branch = null;
    if (branchCode) {
      branch = node('branch', branchCode, `${text(s && s.branch_name) || text(m && m.branch_name) || 'Branch'} (${branchCode})`, rbo || circle);
      contact(branch, 'branch', null, text(s && s.branch_email), null);
    } else issue('branch_missing', code, `${code}: no branch code.`);

    const aoName = text(s && s.ao_name);
    const ao = aoName && circle ? node('ao', `${circle.key}|${aoName}`, aoName, circle) : null;
    if (ao) contact(ao, 'ao', aoName, text(s && s.ao_email), null);

    const rmName = text(s && s.rm_name) || text(p.rm_name);
    const rm = rmName ? node('rm', rmName, rmName) : null;
    if (rm) contact(rm, 'rm', rmName, text(s && s.rm_email), text(s && s.rm_mobile));

    const dcName = text(s && s.dc_name);
    let dc = null;
    if (dcName && !PLACEHOLDER_DC.test(dcName) && rm) { dc = node('dc', `${rm.key}|${dcName}`, dcName, rm); contact(dc, 'dc', dcName, text(s && s.dc_email), text(s && s.dc_mobile)); }
    else if (dcName) issue('dc_unassigned', code, `${code}: the DC is "${dcName}" (no DC named yet).`);

    if (circle) contact(circle, 'circle_head', null, text(s && s.circle_head_email) || text(s && s.lho_email), null);
    if (rbo && s) contact(rbo, 'rbo', null, text(s.rbo_email), null);

    const stateName = text(s && s.state) || text(m && m.state) || text(p.geo_state);
    const state = stateName ? node('state', stateName.toUpperCase(), stateName) : null;
    const districtName = text(s && s.district) || text(m && m.district) || text(p.geo_city);
    const district = districtName && state ? node('district', `${state.key}|${districtName.toUpperCase()}`, districtName, state) : null;

    rows.push({ code, me: p.id, status: p.status, circle, rbo, branch, ao, rm, dc, district, state, rboSource });
  }

  db.exec('SAVEPOINT org_map');
  try {
    const seen = [];
    const upNode = db.prepare(`INSERT INTO org_node (id, business_id, level, key, name, parent_id, status, synced_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
                               ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, synced_at = excluded.synced_at`);
    for (const n of nodes.values()) { upNode.run(n.id, businessId, n.level, n.key, n.name, n.status, nowMs); seen.push(n.id); }
    // parents after every node exists (a parent may be created after its child)
    const setParent = db.prepare('UPDATE org_node SET parent_id = ? WHERE id = ?');
    for (const n of nodes.values()) setParent.run(n.parent, n.id);
    // nodes nobody points at any more are retired, never deleted (feeds and context may still name them)
    db.prepare("UPDATE org_node SET status = 'retired', csp_count = 0, active_count = 0 WHERE business_id = ? AND synced_at < ? AND status <> 'retired'").run(businessId, nowMs);
    // a retired part holds nothing: its agent is paused, the readings built for it stop, and what was handed down to it is dropped
    // (derived records, handed down again if the part ever returns). An instruction an operator gave at that part is left alone.
    const retiredIds = "(SELECT id FROM org_node WHERE business_id = ? AND status = 'retired')";
    db.prepare(`UPDATE node_agent SET status = 'paused' WHERE status <> 'paused' AND node_id IN ${retiredIds}`).run(businessId);
    db.prepare(`UPDATE context_item SET valid_until = ? WHERE business_id = ? AND kind = 'rollup' AND (valid_until IS NULL OR valid_until > ?) AND scope_node_id IN ${retiredIds}`).run(nowMs - 1, businessId, nowMs, businessId);
    db.prepare(`DELETE FROM agent_input WHERE business_id = ? AND node_id IN ${retiredIds}`).run(businessId, businessId);

    // an agent for every part
    const upAgent = db.prepare(`INSERT INTO node_agent (node_id, business_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                                ON CONFLICT(node_id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`);
    for (const n of nodes.values()) upAgent.run(n.id, businessId, `${LEVEL_LABEL[n.level]} agent: ${n.name}`, nowMs, nowMs);

    // the path table: every part and everything above it
    db.prepare('DELETE FROM org_path WHERE business_id = ?').run(businessId);
    const insPath = db.prepare('INSERT OR IGNORE INTO org_path (business_id, node_id, ancestor_id, depth) VALUES (?, ?, ?, ?)');
    for (const n of nodes.values()) {
      let cur = n; let depth = 0; const guard = new Set();
      while (cur && !guard.has(cur.id)) { guard.add(cur.id); insPath.run(businessId, n.id, cur.id, depth); depth += 1; cur = cur.parent ? nodes.get(cur.parent) : null; }
    }

    db.prepare('DELETE FROM org_contact WHERE business_id = ?').run(businessId);
    const insContact = db.prepare('INSERT OR IGNORE INTO org_contact (business_id, node_id, role, name, email, mobile) VALUES (?, ?, ?, ?, ?, ?)');
    for (const c of contacts.values()) insContact.run(businessId, c.node_id, c.role, c.name, c.email, c.mobile);

    const upCsp = db.prepare(`INSERT INTO csp_org (business_id, csp_code, micro_entrepreneur_id, circle_id, rbo_id, branch_id, ao_id, rm_id, dc_id, district_id, state_id, rbo_source, synced_at)
                              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                              ON CONFLICT(business_id, csp_code) DO UPDATE SET micro_entrepreneur_id = excluded.micro_entrepreneur_id, circle_id = excluded.circle_id, rbo_id = excluded.rbo_id,
                                branch_id = excluded.branch_id, ao_id = excluded.ao_id, rm_id = excluded.rm_id, dc_id = excluded.dc_id, district_id = excluded.district_id,
                                state_id = excluded.state_id, rbo_source = excluded.rbo_source, synced_at = excluded.synced_at`);
    const counts = new Map();
    const bump = (n, active) => { if (!n) return; const c = counts.get(n.id) || [0, 0]; c[0] += 1; if (active) c[1] += 1; counts.set(n.id, c); };
    for (const r of rows) {
      const id = (n) => (n ? n.id : null);
      upCsp.run(businessId, r.code, r.me, id(r.circle), id(r.rbo), id(r.branch), id(r.ao), id(r.rm), id(r.dc), id(r.district), id(r.state), r.rboSource, nowMs);
      const active = r.status === 'active';
      // a CSP counts once under every part above it
      const above = new Set();
      for (const leaf of [r.branch || r.rbo || r.circle, r.ao, r.dc || r.rm, r.district]) {
        let cur = leaf; const guard = new Set();
        while (cur && !guard.has(cur.id)) { guard.add(cur.id); above.add(cur.id); cur = cur.parent ? nodes.get(cur.parent) : null; }
      }
      above.forEach((nid) => bump(nodes.get(nid), active));
    }
    db.prepare('DELETE FROM csp_org WHERE business_id = ? AND synced_at < ?').run(businessId, nowMs);
    const setCount = db.prepare('UPDATE org_node SET csp_count = ?, active_count = ? WHERE id = ?');
    for (const n of nodes.values()) { const c = counts.get(n.id) || [0, 0]; setCount.run(c[0], c[1], n.id); }

    db.prepare('DELETE FROM org_issue WHERE business_id = ?').run(businessId);
    const insIssue = db.prepare('INSERT INTO org_issue (business_id, kind, code, detail, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const i of issues) insIssue.run(businessId, i.kind, i.code, i.detail, nowMs);
    db.exec('RELEASE org_map');
  } catch (e) {
    try { db.exec('ROLLBACK TO org_map'); db.exec('RELEASE org_map'); } catch { /* already out */ }
    throw e;
  }
  const byKind = {}; for (const i of issues) byKind[i.kind] = (byKind[i.kind] || 0) + 1;
  return { nodes: nodes.size, csps: rows.length, issues: issues.length, issues_by_kind: byKind };
}

/** Every CSP under a part of the bank (the part itself, or anything below it). */
function cspsUnder(db, businessId, nodeIdValue) {
  const n = db.prepare('SELECT level FROM org_node WHERE id = ? AND business_id = ?').get(nodeIdValue, businessId);
  if (!n) return [];
  const col = { circle: 'circle_id', rbo: 'rbo_id', branch: 'branch_id', ao: 'ao_id', rm: 'rm_id', dc: 'dc_id', district: 'district_id', state: 'state_id' }[n.level];
  if (n.level === 'co') return db.prepare('SELECT csp_code FROM csp_org WHERE business_id = ?').all(businessId).map((r) => r.csp_code);
  if (!col) return [];
  return db.prepare(`SELECT csp_code FROM csp_org WHERE business_id = ? AND ${col} = ?`).all(businessId, nodeIdValue).map((r) => r.csp_code);
}

/** Every agent that speaks to one CSP: the nodes above the CSP on every chain. */
function agentsAbove(db, businessId, cspCode) {
  const r = db.prepare('SELECT circle_id, rbo_id, branch_id, ao_id, rm_id, dc_id, district_id, state_id FROM csp_org WHERE business_id = ? AND csp_code = ?').get(businessId, cspCode);
  if (!r) return [];
  const leaves = [r.branch_id || r.rbo_id || r.circle_id, r.ao_id, r.dc_id || r.rm_id, r.district_id].filter(Boolean);
  if (!leaves.length) return [];
  const rows = db.prepare(`SELECT DISTINCT n.id, n.level, n.name, a.node_id AS agent FROM org_path p JOIN org_node n ON n.id = p.ancestor_id LEFT JOIN node_agent a ON a.node_id = n.id
                           WHERE p.business_id = ? AND p.node_id IN (${leaves.map(() => '?').join(',')}) AND n.status <> 'retired'`).all(businessId, ...leaves);
  return rows;
}

module.exports = { orgMap, cspsUnder, agentsAbove, canonCircle, LEVEL_LABEL };
