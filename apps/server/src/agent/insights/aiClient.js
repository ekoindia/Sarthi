'use strict';

// The Insights review done by AI. For each CSP the model is given the facts (numbers from the bank data, peers, reach, calls), the state of each of its goals,
// and what the review said last time, and writes ITS OWN reading of every product: what is going on, how serious it is, the facts it rests on, and, only when a
// message can plausibly help, one recommendation. Nothing here is a template: two CSPs in the same situation get different words because they have different numbers,
// and a CSP whose situation did not change is told what is unchanged and for how long, not the same sentence again.
//
// Several CSPs go in one call (a call takes tens of seconds; one per product per CSP would take days). The reply is checked with the same validator as before
// (agent/insights/recommend.js), so whatever the model says, a recommendation can only be one of two kinds, with bounded text, and a malformed reply is never applied.

const { buildCspHistorySummary, getProductKnowledgeHistory } = require('./analyzer');
const scenarios = require('./scenarios');
const { parseProductEvaluation } = require('./recommend');

const BATCH = 5; // CSPs per call
const PRODUCTS_PER_CSP = 8; // the most pressing goals of a CSP; the rest are on target or add nothing
const CONCURRENCY = 2;
const MODE_SETTING = 'insights.llm';

const SYSTEM = `You are the Insights agent of TARA, a platform that helps SBI Kiosk operators (CSPs, small banking points in India) do better. Every day you review each CSP and write, for each of its goals, what is really going on.

You are given, for each CSP: facts from the bank data (daily transactions and scheme counts for the last two weeks against the two before, quiet working days, the median of its branch peers, whether messages reach it, terminal and login state, payment problems, what its RM recorded) and the state of each goal (target, done, days left, pace, how many messages were sent). For each goal there may be "observations": numbers a simple rule noticed. They are hints only; reason from the facts yourself.

Write for EACH goal:
- assessment: one or two plain sentences (at most 230 characters) saying what is going on for THIS CSP and THIS product, with the real numbers (for example "PMSBY: 1 of 3 with 4 days left, but 0 in the last 7 days after 5 the week before; no login for 9 days"). Say WHO has to act if a message cannot fix it (the RM for a dead terminal, the bank for a payment problem).
- severity: "low", "medium" or "high".
- scenario: a short snake_case name of the situation (for example stopped_transacting, behind_pace, close_to_target, peers_ahead, terminal_down, payment_issue, on_track, achieved).
- evidence: 2 to 4 short facts that your reading rests on (at most 110 characters each).
- recommendation: null, or one change to how TARA messages this CSP about this product: {"directive_type": "priority_change" or "tone", "instruction": "...", "rationale": "..."} (each at most 230 characters). For a priority_change the instruction must say "raise ... priority" to push, or "lower ... priority" to ease off. Use a recommendation only when a message can plausibly help; otherwise null.

Rules: never reuse the same sentence for two CSPs; never invent a number that is not in the facts; if the situation is the same as in "previous" say what is unchanged and for how long instead of repeating it, and keep the severity unless the numbers moved; an achieved or on-track goal gets severity "low" and recommendation null. Reply with ONE JSON object and nothing else:
{"csps":[{"code":"<csp code>","products":[{"goal_id":"<goal_id>","assessment":"...","severity":"...","scenario":"...","evidence":["..."],"recommendation":null}]}]}`;

function llmFor(db) {
  try {
    const settings = require('../../settings');
    const get = (k) => settings.appSettings.get(db, k);
    if (get(MODE_SETTING) !== 'claude_cli') return null; // anything else keeps the old rule-based reading
    return require('../../workspace/cliLlm').createCliLlm({ settings: { get } });
  } catch { return null; }
}

const round = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);

function compact(db, summary) {
  const f = summary.facts || {};
  const facts = summary.facts ? {
    as_of: f.as_of, active_days_in_last_56: f.data_days, last_transaction: f.last_txn, quiet_working_days: f.quiet_working_days,
    transactions_last_7_days: f.txn_w1, transactions_the_7_before: f.txn_w2, transactions_daily_avg_28: round(f.txn_avg28),
    schemes: Object.fromEntries(Object.entries(f.schemes || {}).map(([k, v]) => [k, { last14: v.e14, prev14: v.p14, last7: v.e7, prev7: v.prev7, best_day: v.best_day }])),
    branch_peers: f.peers, messages: f.reach, terminal: f.terminal, last_login: f.last_login, payment_issue: f.payment_issue, rm_calls: f.rm, campaign_focus: f.campaign_focus,
  } : null;
  const order = { missed: 0, at_risk: 1, on_track: 2, achieved: 3 };
  const products = [...summary.products].sort((a, b) => (order[a.pace_status] ?? 2) - (order[b.pace_status] ?? 2)).slice(0, PRODUCTS_PER_CSP).map((p) => {
    const obs = summary.facts ? (scenarios.candidates(summary.facts, p) || []).slice(0, 3).map((c) => c.evidence.join('; ').slice(0, 200)) : [];
    const prev = getProductKnowledgeHistory(db, summary.micro_entrepreneur_id, p.product_activity_id, 2).map((k) => ({ days_ago: Math.round((Date.now() - k.created_at) / 86400e3), said: k.assessment }));
    return {
      goal_id: p.goal_id, product: p.name, target: p.target, done: p.progress, days_left: p.days_left, pace: p.pace_status, pct: p.progress_pct,
      messages_sent: p.sent_total, by_channel: Object.fromEntries(Object.entries(p.sent_by_channel || {}).filter(([, n]) => n > 0)),
      already_active_instruction: (p.existing_feedback || []).slice(0, 2).map((x) => String(x.instruction || '').slice(0, 100)),
      observations: obs, previous: prev,
    };
  });
  const me = db.prepare('SELECT external_ref, full_name FROM micro_entrepreneur WHERE id = ?').get(summary.micro_entrepreneur_id) || {};
  const tier = (() => { try { return db.prepare('SELECT category FROM src_csp WHERE business_id = ? AND code = ?').get(summary.business_id, me.external_ref); } catch { return null; } })();
  return { code: me.external_ref, name: me.full_name, tier: tier && tier.category, facts, products };
}

function parseBatch(text) {
  let obj;
  try {
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(String(text || ''));
    const t = fence ? fence[1] : String(text || '');
    obj = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
  } catch { return null; }
  return obj && Array.isArray(obj.csps) ? obj : null;
}

async function callBatch(llm, items) {
  const out = await llm({ system: SYSTEM, format: 'json', messages: [{ role: 'user', content: `Review these ${items.length} CSP(s) as of today.\n${JSON.stringify(items.map((x) => x.compact))}` }], tools: [] });
  const text = (out.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return parseBatch(text);
}

/**
 * Reviews the given CSPs with the AI. Returns a map goal_id -> the evaluation as JSON text, in the shape the runner already reads
 * (assessment, severity, recommendation, scenario, evidence). A goal the model did not answer, or answered badly, is simply missing: the runner records the CSP as failed
 * and tries again on its next tick; nothing is made up in its place.
 */
async function reviewMany(db, eligible, { llm, nowMs = Date.now(), cache = new Map(), pause = async () => {}, onBatch = null } = {}) {
  const prepared = [];
  for (const e of eligible) {
    await pause();
    const summary = buildCspHistorySummary(db, e.business_id, e.micro_entrepreneur_id, { nowMs, cache });
    const withData = summary.facts ? summary.products : summary.products.filter((p) => p.sent_total > 0);
    if (!withData.length) continue;
    prepared.push({ meId: e.micro_entrepreneur_id, summary, compact: compact(db, { ...summary, products: withData }) });
  }
  const results = new Map();
  const batches = [];
  for (let i = 0; i < prepared.length; i += BATCH) batches.push(prepared.slice(i, i + BATCH));
  const run = async (items, depth = 0) => {
    let parsed = null;
    try { parsed = await callBatch(llm, items); } catch { parsed = null; }
    if (!parsed) {
      if (depth < 1 && items.length > 1) { const h = Math.ceil(items.length / 2); await run(items.slice(0, h), depth + 1); await run(items.slice(h), depth + 1); }
      return;
    }
    for (const csp of parsed.csps) {
      const item = items.find((x) => x.compact.code === csp.code);
      if (!item || !Array.isArray(csp.products)) continue;
      for (const p of csp.products) {
        const known = item.compact.products.find((x) => x.goal_id === p.goal_id);
        if (!known) continue;
        const text = JSON.stringify({ assessment: p.assessment, severity: p.severity, recommendation: p.recommendation === undefined ? null : p.recommendation, scenario: p.scenario, evidence: p.evidence });
        if (parseProductEvaluation(text)) results.set(p.goal_id, text);
      }
    }
    if (onBatch) onBatch(items.length);
  };
  let next = 0;
  const worker = async () => { while (next < batches.length) { const b = batches[next++]; await run(b); } };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));
  return { results, summaries: new Map(prepared.map((x) => [x.meId, x.summary])), reviewed: prepared.length };
}

/** A client with the same shape the runner already uses, answering from what the AI wrote for each goal. */
function clientFrom(results) {
  return {
    async evaluateProduct(input) {
      const text = results.get(input.product.goal_id);
      if (!text) throw new Error('the AI gave no evaluation for this goal');
      return { raw: text, text };
    },
  };
}

module.exports = { llmFor, reviewMany, clientFrom, compact, parseBatch, MODE_SETTING, SYSTEM };
