'use strict';

// The product agents. Each one OBSERVES the data, THINKS (builds options, estimates what each is worth, and picks one or decides to hold), and returns a decision with its reasons.
// "Thinking" here is explicit and inspectable: every number in the reasoning comes from the data, and every assumption is labelled as one. The AI writer is a separate switch and is not needed.
// An agent never sends anything. It proposes; the chief ranks; the owner approves.

const calendar = require('../rmPlan/calendar');

// SBI scorecard marks per scheme (EASE 9.0): what a sale is worth to the bank's grading, used as the agent's weight.
const SCHEMES = [
  { key: 'pmjjby', hi: 'jeevan bima (PMJJBY)', name: 'PMJJBY (life insurance)', marks: 9, theme: 'Insurance: the easy sale to existing customers' },
  { key: 'pmsby', hi: 'durghatna bima (PMSBY)', name: 'PMSBY (accident insurance)', marks: 9, theme: 'Insurance: the easy sale to existing customers' },
  { key: 'apy', hi: 'pension yojana (APY)', name: 'APY (pension)', marks: 11, theme: 'Pension: who to ask and what to say' },
  { key: 'pmjdy', hi: 'naya khata (PMJDY)', name: 'PMJDY (new accounts)', marks: 5, theme: 'Ask for new accounts: how many each CSP opened this week' },
];

// How often each way of reaching a CSP turns into a sale. These are STARTING assumptions, replaced by measured results as decisions are executed (see learnedRate).
const PRIOR_RATE = { whatsapp_push: 0.06, ai_calls: 0.1, rm_calls: 0.3 };
const RM_CALL_CAPACITY = 150; // calls a day across the three RMs
const AI_CALLS_PER_DAY = 23;

// The conversion rate for a way of reaching CSPs: what this business measured on earlier decisions, blended with the starting assumption by how much evidence there is.
function learnedRate(db, businessId, agentKey, kind) {
  const prior = PRIOR_RATE[kind];
  try {
    const rows = db
      .prepare("SELECT audience_size, outcome FROM agent_decision WHERE business_id = ? AND agent_key = ? AND kind = ? AND status = 'measured' ORDER BY day DESC LIMIT 6")
      .all(businessId, agentKey, kind);
    let reached = 0;
    let won = 0;
    for (const r of rows) {
      const o = JSON.parse(r.outcome || '{}');
      if (Number.isFinite(o.units_added) && r.audience_size > 0) {
        reached += r.audience_size;
        won += o.units_added;
      }
    }
    if (reached < 30) return { rate: prior, source: 'assumed, no measured results yet' };
    const w = reached / (reached + 100); // 100 CSPs of evidence counts as much as the assumption
    return { rate: prior * (1 - w) + (won / reached) * w, source: `learned from ${reached} CSPs reached before` };
  } catch {
    return { rate: prior, source: 'assumed' };
  }
}

function schemeObservation(db, businessId, ref, today, holidays) {
  const rows = db
    .prepare(
      `SELECT me.external_ref AS ref, me.rm_name, me.phone_e164 AS phone, g.target_value AS target, g.progress_value AS progress
         FROM goal g JOIN product_activity pa ON pa.id = g.product_activity_id JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
        WHERE g.business_id = ? AND g.status = 'active' AND g.deleted_at IS NULL AND pa.external_ref = ? AND me.status = 'active' AND me.deleted_at IS NULL`
    )
    .all(businessId, ref);
  const days = calendar.workingDaysOfMonth(today, holidays);
  const left = days.filter((d) => d >= today).length;
  const elapsed = days.length - left;
  const expectedShare = days.length ? elapsed / days.length : 0;
  let target = 0;
  let progress = 0;
  const behind = [];
  for (const r of rows) {
    target += r.target;
    progress += Math.min(r.progress, r.target);
    const remaining = Math.max(0, r.target - r.progress);
    if (remaining > 0 && r.progress < r.target * expectedShare - 0.5) behind.push({ ...r, remaining });
  }
  return { rows, target, progress, remaining: Math.max(0, target - progress), left, total: days.length, elapsed, expectedShare, behind };
}

const nice = (k) => k.replace('_', ' ');

// The exact words that go to the CSPs if the owner approves a WhatsApp push. They state only what is true when the agent decides to push (the scheme is behind its month's target) and make one
// plain ask. The approval card shows this text, so approving the decision is approving these words.
function whatsappText(scheme) {
  return `Is mahine ${scheme.hi} ka target abhi peeche chal raha hai. Har aane wale customer ko ${scheme.hi} ke baare mein zaroor bataiye: aapki har ek sale ginti mein aati hai. Koi dikkat ho to humein batayein.`;
}

// One scheme agent. Returns a decision, or null when the scheme has no active goals.
function schemeAgent(db, businessId, scheme, ctx) {
  const o = schemeObservation(db, businessId, scheme.key, ctx.today, ctx.holidays);
  if (!o.rows.length || o.target === 0) return null;
  const reasoning = [];
  const pct = Math.round((o.progress / o.target) * 100);
  reasoning.push(`${scheme.name}: ${o.progress.toLocaleString('en-IN')} of ${o.target.toLocaleString('en-IN')} done (${pct}%), with ${o.left} of ${o.total} working days left. On a straight line it would be ${Math.round(o.expectedShare * 100)}% by now.`);
  const base = { agent_key: `scheme_${scheme.key}` };

  if (o.remaining === 0 || pct >= Math.round(o.expectedShare * 100) + 3) {
    reasoning.push('It is ahead of the straight line, so pushing harder here is not the best use of calls or messages today.');
    return { ...base, kind: 'hold', title: `${scheme.name}: on pace, no push needed`, audience: [], expected_units: 0, score: 0, reasoning, action: { channel: null } };
  }

  // Who to reach: a CSP needing only a few more is easier to win than one needing many.
  const need = o.behind.sort((a, b) => a.remaining - b.remaining);
  const near = need.filter((r) => r.remaining <= 5);
  reasoning.push(`${o.behind.length} CSPs are behind the straight line; ${near.length} of them need 5 or fewer to finish.`);

  const options = [];
  const rmAud = near.slice(0, Math.min(ctx.rmCapacity, 60));
  if (rmAud.length) options.push({ kind: 'rm_calls', aud: rmAud, rate: learnedRate(db, businessId, base.agent_key, 'rm_calls'), cost: rmAud.length * 3 });
  const waAud = need.filter((r) => r.phone);
  if (waAud.length) options.push({ kind: 'whatsapp_push', aud: waAud, rate: learnedRate(db, businessId, base.agent_key, 'whatsapp_push'), cost: 1 });
  const aiAud = waAud.slice(0, AI_CALLS_PER_DAY * Math.max(1, Math.min(o.left, 10)));
  if (aiAud.length) options.push({ kind: 'ai_calls', aud: aiAud, rate: learnedRate(db, businessId, base.agent_key, 'ai_calls'), cost: 4 });

  for (const op of options) {
    op.units = op.aud.reduce((s, r) => s + Math.min(r.remaining, 3), 0) * op.rate.rate; // a reached CSP is expected to add a few sales at most
    op.value = (op.units * scheme.marks) / Math.max(1, op.cost / 3 + 1); // weighted by the scorecard, softened by effort
  }
  options.sort((a, b) => b.value - a.value);
  const best = options[0];
  if (!best) {
    reasoning.push('There is nobody reachable to push, so it holds.');
    return { ...base, kind: 'hold', title: `${scheme.name}: behind, but nobody reachable`, audience: [], expected_units: 0, score: 0, reasoning, action: { channel: null } };
  }
  for (const op of options) reasoning.push(`Option ${nice(op.kind)}: reaches ${op.aud.length} CSPs, expects about ${op.units.toFixed(1)} sales (${Math.round(op.rate.rate * 100)}% rate, ${op.rate.source}).`);
  reasoning.push(`It chooses ${nice(best.kind)}: the best expected result for the effort.`);
  const who = best.kind === 'rm_calls' ? 'RMs call' : best.kind === 'ai_calls' ? 'AI calls to' : 'WhatsApp to';
  return {
    ...base, kind: best.kind, title: `${scheme.name}: ${who} ${best.aud.length} CSPs behind`,
    audience: best.aud.map((r) => ({ ref: r.ref, remaining: r.remaining })), expected_units: best.units, score: best.units * scheme.marks,
    reasoning, action: { channel: best.kind, scheme: scheme.key, theme: scheme.theme, audience_count: best.aud.length, ...(best.kind === 'whatsapp_push' ? { message: whatsappText(scheme) } : {}) },
  };
}

// The lever agent: the Opportunity Engine's biggest realistic lever that no scheme agent covers (balance slab, rural bonus, win back).
const safe = (fn, fb) => { try { return fn(); } catch { return fb; } };

function leverAgent(db, businessId) {
  let row = null;
  try {
    row = db
      .prepare("SELECT lever_key, title, realistic_inr, csp_count, how FROM opportunity WHERE business_id = ? AND as_of = (SELECT MAX(as_of) FROM opportunity WHERE business_id = ?) AND lever_key NOT LIKE 'pm%' AND lever_key NOT LIKE 'apy%' ORDER BY realistic_inr DESC LIMIT 1")
      .get(businessId, businessId);
  } catch {
    row = null;
  }
  if (!row || !(row.realistic_inr > 0)) return null;
  const csps = safe(() => db.prepare('SELECT external_ref AS ref, monthly_inr AS n FROM opportunity_csp WHERE business_id = ? AND as_of = (SELECT MAX(as_of) FROM opportunity WHERE business_id = ?) AND lever_key = ? ORDER BY monthly_inr DESC LIMIT 60').all(businessId, businessId, row.lever_key), []);
  const reasoning = [
    `Biggest lever outside the four schemes: ${row.title}, realistically worth ₹${Math.round(row.realistic_inr).toLocaleString('en-IN')} a month across ${row.csp_count} CSPs.`,
    `What the Opportunity Engine says to do: ${row.how}`,
    'Balance and bonus levers move slowly, so the best way to reach them is the RMs, who can change how a CSP works. It proposes RM calls.',
  ];
  return {
    agent_key: 'lever', kind: 'rm_calls', title: `${row.title}: RMs call the ${csps.length || row.csp_count} biggest CSPs`, audience: csps.map((c) => ({ ref: c.ref, remaining: c.n })), audience_size: csps.length || row.csp_count,
    expected_units: 0, score: row.realistic_inr / 1000, reasoning, action: { channel: 'rm_calls', lever: row.lever_key, audience_count: row.csp_count },
  };
}

// The pace agent: is the month on track for the goal, and if not, tell the owner and ask the chief to favour the highest-value decisions.
function paceAgent(db, businessId, ctx) {
  let fc = null;
  try {
    fc = db.prepare("SELECT month, as_of, accrued_inr, projected_inr FROM forecast_daily WHERE business_id = ? AND level = 'business' ORDER BY as_of DESC LIMIT 1").get(businessId);
  } catch {
    fc = null;
  }
  if (!fc || String(fc.as_of).slice(0, 7) !== ctx.today.slice(0, 7)) return null;
  const gap = ctx.goalInr - fc.projected_inr;
  const reasoning = [`Earned ₹${Math.round(fc.accrued_inr).toLocaleString('en-IN')} so far; heading for ₹${Math.round(fc.projected_inr).toLocaleString('en-IN')} against the ₹${Math.round(ctx.goalInr).toLocaleString('en-IN')} goal.`];
  if (gap <= 0) {
    reasoning.push('The month is on course, so it asks the other agents to keep going and holds its own action.');
    return { agent_key: 'pace', kind: 'hold', title: 'Month on track: no escalation', audience: [], expected_units: 0, score: 0, reasoning, action: { channel: null } };
  }
  reasoning.push(`That is ₹${Math.round(gap).toLocaleString('en-IN')} short. Messages alone cannot close it, so it tells the owner and asks the chief to give RM call capacity to the highest-value decisions first.`);
  return { agent_key: 'pace', kind: 'escalate', title: `Month ₹${(Math.round(gap / 1e4) / 10).toFixed(1)} lakh short at this pace: tell the owner`, audience: [], expected_units: 0, score: gap / 1e4, reasoning, action: { channel: 'owner', gap_inr: Math.round(gap) } };
}

module.exports = { SCHEMES, PRIOR_RATE, RM_CALL_CAPACITY, AI_CALLS_PER_DAY, schemeAgent, leverAgent, paceAgent, learnedRate };
