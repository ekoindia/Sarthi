'use strict';

// What approved product-agent decisions ask of the RM plan. A decision the owner has approved (and that is about RM calls) names the CSPs it is for.
// The RM planner reads this map and, for those CSPs: includes them even if they look on pace, ranks them ahead of ordinary calls (below SBI's own inactivity rule),
// and writes the agent's reason into the call and the talking points, so the RM knows WHY this CSP is on the list.
// Directives last 3 days after the decision, then lapse, so an old decision never keeps pulling CSPs onto the list.

const agents = require('./agents');

function productDirectives(db, businessId, planDate) {
  const out = new Map();
  let rows = [];
  try {
    rows = db
      .prepare("SELECT agent_key, title, baseline FROM agent_decision WHERE business_id = ? AND kind = 'rm_calls' AND status IN ('approved', 'executed') AND day >= date(?, '-2 days') AND day <= ? AND baseline IS NOT NULL")
      .all(businessId, planDate, planDate);
  } catch {
    return out; // the table is not there yet: the plan is exactly what it was
  }
  for (const r of rows) {
    let base = {};
    try { base = JSON.parse(r.baseline); } catch { continue; }
    const scheme = agents.SCHEMES.find((s) => `scheme_${s.key}` === r.agent_key);
    for (const [ref, n] of Object.entries(base)) {
      const text = scheme
        ? `${scheme.name}: this CSP still needs ${n} more this month (product agent, approved by the owner). Ask for ${Math.min(n, 3)} today.`
        : `${r.title.split(':')[0]}: worth about ₹${Math.round(n).toLocaleString('en-IN')} a month for this CSP (product agent, approved by the owner).`;
      if (!out.has(ref)) out.set(ref, []);
      out.get(ref).push({ agent: r.agent_key, text });
    }
  }
  return out;
}

module.exports = { productDirectives };
