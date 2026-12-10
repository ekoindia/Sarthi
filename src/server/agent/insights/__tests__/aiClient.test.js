'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const aiClient = require('../aiClient');
const { runInsightsAgent } = require('../../../jobs/insights/runner');

function setup(db, { csps = 1, products = 2 } = {}) {
  const businessId = seedBusiness(db);
  const out = [];
  for (let c = 0; c < csps; c += 1) {
    const meId = seedMicroEntrepreneur(db, businessId, { external_ref: `1A${c}`, full_name: `CSP ${c}` });
    const goals = [];
    for (let i = 0; i < products; i += 1) {
      const paId = seedProductActivity(db, businessId, { external_ref: `PA-${c}-${i}`, name: i ? 'PMSBY' : 'APY' });
      const goalId = seedGoal(db, businessId, meId, paId, { external_ref: `G-${c}-${i}` });
      const planId = crypto.randomUUID(); const now = Date.now();
      db.prepare("INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 'running', '2026-08-18', 't', 'email', 0, 1, ?, ?, 'seed', ?, 'seed')").run(planId, businessId, goalId, meId, now, now, now);
      db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 'email', 'w', 'w', 'c', '2026-08-18', 'normal', 'en', 'sent', ?, 'seed', ?, 'seed')").run(crypto.randomUUID(), businessId, planId, goalId, meId, now, now);
      goals.push(goalId);
    }
    out.push({ meId, goals, code: `1A${c}` });
  }
  return { businessId, csps: out };
}

// a model that answers each CSP in the batch with a different, specific reading
const model = (log) => async ({ messages }) => {
  const items = JSON.parse(messages[0].content.slice(messages[0].content.indexOf('[')));
  log.push(items.map((i) => i.code));
  return { content: [{ type: 'text', text: JSON.stringify({ csps: items.map((i) => ({ code: i.code, products: i.products.map((p, k) => ({ goal_id: p.goal_id, assessment: `${i.code} ${p.product}: reading number ${k} written for this CSP`, severity: 'medium', scenario: 'behind_pace', evidence: [`${p.done} of ${p.target}`], recommendation: null })) })) }) }] };
};

test('every CSP of a batch gets its own reading of every goal, written by the model, in one call', async () => {
  const db = openDb(':memory:');
  const { csps } = setup(db, { csps: 3, products: 2 });
  const log = [];
  const r = await aiClient.reviewMany(db, csps.map((c) => ({ micro_entrepreneur_id: c.meId, business_id: db.prepare('SELECT business_id b FROM micro_entrepreneur WHERE id = ?').get(c.meId).b })), { llm: model(log) });
  assert.equal(log.length, 1, 'three CSPs, one call');
  assert.equal(r.results.size, 6);
  const texts = [...r.results.values()].map((t) => JSON.parse(t).assessment);
  assert.equal(new Set(texts).size, 6, 'no two goals got the same words');
  assert.match(texts[0], /1A0 /);
});

test('what the model returns is validated: an over-long or malformed answer is dropped, never applied', async () => {
  const db = openDb(':memory:');
  const { csps } = setup(db, { products: 1 });
  const bad = async ({ messages }) => {
    const items = JSON.parse(messages[0].content.slice(messages[0].content.indexOf('[')));
    return { content: [{ type: 'text', text: JSON.stringify({ csps: [{ code: items[0].code, products: [{ goal_id: items[0].products[0].goal_id, assessment: 'x'.repeat(500), severity: 'high', scenario: 'a', evidence: [], recommendation: null }] }] }) }] };
  };
  const r = await aiClient.reviewMany(db, [{ micro_entrepreneur_id: csps[0].meId, business_id: db.prepare('SELECT business_id b FROM micro_entrepreneur').get().b }], { llm: bad });
  assert.equal(r.results.size, 0);
});

test('when a batch call fails it is split and tried again, so one bad reply does not lose the others', async () => {
  const db = openDb(':memory:');
  const { csps } = setup(db, { csps: 4, products: 1 });
  let calls = 0;
  const flaky = async (args) => { calls += 1; if (calls === 1) throw new Error('boom'); return model([])(args); };
  const r = await aiClient.reviewMany(db, csps.map((c) => ({ micro_entrepreneur_id: c.meId, business_id: db.prepare('SELECT business_id b FROM micro_entrepreneur WHERE id = ?').get(c.meId).b })), { llm: flaky });
  assert.equal(r.results.size, 4);
  assert.equal(calls, 3, 'the whole batch failed, then each half');
});

test('the Insights job uses the AI when it is switched on; a CSP the AI did not answer is failed and retried, never filled with rule text', async () => {
  const db = openDb(':memory:');
  const { csps } = setup(db, { csps: 2, products: 1 });
  const original = aiClient.llmFor;
  // answers only the first CSP
  aiClient.llmFor = () => async ({ messages }) => {
    const items = JSON.parse(messages[0].content.slice(messages[0].content.indexOf('[')));
    const first = items[0];
    return { content: [{ type: 'text', text: JSON.stringify({ csps: [{ code: first.code, products: [{ goal_id: first.products[0].goal_id, assessment: 'Written by the model for this CSP', severity: 'high', scenario: 'stopped_transacting', evidence: ['no sale for 9 days'], recommendation: null }] }] }) }] };
  };
  try {
    const result = await runInsightsAgent(db, { now: Date.parse('2026-08-19') });
    assert.equal(result.ai, true);
    assert.equal(result.failed, 1, 'the second CSP was not answered');
    const k = db.prepare('SELECT assessment, scenario FROM agent_insight_knowledge').all();
    assert.equal(k.length, 1);
    assert.equal(k[0].assessment, 'Written by the model for this CSP');
    assert.equal(k[0].scenario, 'stopped_transacting');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM agent_insight_run WHERE status = 'failed'").get().n, 1);
  } finally { aiClient.llmFor = original; }
});

test('with the AI switched off the job still reads the facts by rules, as before', async () => {
  const db = openDb(':memory:');
  setup(db, { products: 1 });
  const r = await runInsightsAgent(db, { now: Date.parse('2026-08-19') });
  assert.equal(r.ai, false);
});
