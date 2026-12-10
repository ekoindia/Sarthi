'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { runInsightsAgent } = require('../runner');

function seedPlanAndSentNudge(db, { businessId, goalId, meId }) {
  const planId = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale,
      recommended_channel, nudge_count_in_window, is_new_since_review, last_planned_at,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'running', '2026-08-18', 'test', 'email', 0, 1, ?, ?, 'seed', ?, 'seed')`
  ).run(planId, businessId, goalId, meId, now, now, now);
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'email', 'w', 'w', 'c', '2026-08-18', 'normal', 'en', 'sent', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, planId, goalId, meId, now, now);
  return planId;
}

function setup(db, { productCount = 1 } = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const goalIds = [];
  for (let i = 0; i < productCount; i += 1) {
    const paId = seedProductActivity(db, businessId, { external_ref: `PA-${i}` });
    const goalId = seedGoal(db, businessId, meId, paId, { external_ref: `G-${i}` });
    seedPlanAndSentNudge(db, { businessId, goalId, meId });
    goalIds.push(goalId);
  }
  return { businessId, meId, goalIds };
}

function fakeLlm(evaluationOrFn) {
  return {
    evaluateProduct: async () => ({
      raw: 'raw envelope',
      text: JSON.stringify(typeof evaluationOrFn === 'function' ? evaluationOrFn() : evaluationOrFn),
    }),
  };
}

test('applies the product\'s recommendation as a Goal-scoped AgentFeedback row and re-plans that Goal now', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalIds } = setup(db);
  const llm = fakeLlm({
    assessment: 'Stalled, at risk',
    severity: 'high',
    recommendation: { directive_type: 'priority_change', instruction: 'Raise priority', rationale: 'at_risk, few sends' },
  });

  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.parse('2026-08-19') });

  assert.equal(result.considered, 1);
  assert.equal(result.applied, 1);

  const fb = db.prepare("SELECT * FROM agent_feedback WHERE goal_id = ? AND status = 'active'").get(goalIds[0]);
  assert.equal(fb.scope, 'goal');
  assert.equal(fb.directive_type, 'priority_change');
  assert.equal(fb.created_by, 'system:insights-agent');
  assert.equal(fb.effective_from, '2026-08-19');
  assert.equal(fb.effective_until, '2026-08-22'); // +3 days: next daily review + 2d buffer

  const run = db.prepare('SELECT * FROM agent_insight_run WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(run.status, 'applied');
  assert.equal(businessId, run.business_id);
  assert.ok(JSON.parse(run.feedback_ids_json).includes(fb.id));

  const knowledge = db.prepare('SELECT * FROM agent_insight_knowledge WHERE micro_entrepreneur_id = ?').all(meId);
  assert.equal(knowledge.length, 1);
  assert.equal(knowledge[0].severity, 'high');

  // The accepted adjustment took effect immediately — a new plan version
  // for that same Goal exists now, not just whenever tomorrow's sweep runs.
  const versions = db.prepare('SELECT version, superseded_by FROM agent_plan WHERE goal_id = ? ORDER BY version').all(goalIds[0]);
  assert.equal(versions.length, 2);
  assert.ok(versions[0].superseded_by);
});

test('an evaluation with recommendation: null records no_recommendation, writes no feedback, and does not re-plan', async () => {
  const db = openDb(':memory:');
  const { meId, goalIds } = setup(db);
  const llm = fakeLlm({ assessment: 'On track', severity: 'low', recommendation: null });

  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.now() });

  assert.equal(result.no_recommendation, 1);
  assert.equal(result.applied, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_feedback').get().c, 0);
  const run = db.prepare('SELECT status FROM agent_insight_run WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(run.status, 'no_recommendation');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_insight_knowledge WHERE micro_entrepreneur_id = ?').get(meId).c, 1);
  // No re-plan happened — still only the one original plan version.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_plan WHERE goal_id = ?').get(goalIds[0]).c, 1);
});

test('with more qualifying products than the cap, only the highest-severity ones are applied', async () => {
  const db = openDb(':memory:');
  const { meId, goalIds } = setup(db, { productCount: 5 });
  let call = 0;
  const llm = {
    evaluateProduct: async () => {
      call += 1;
      // Products 4 and 5 are 'high', the rest 'low' — cap is 3, so both
      // highs plus exactly one low should end up applied.
      const severity = call >= 4 ? 'high' : 'low';
      return {
        raw: 'r',
        text: JSON.stringify({
          assessment: `product ${call}`,
          severity,
          recommendation: { directive_type: 'tone', instruction: `adjust ${call}`, rationale: 'x' },
        }),
      };
    },
  };

  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.now() });

  assert.equal(result.applied, 1); // one CSP-level review outcome, even though 3 feedback rows result
  const feedback = db
    .prepare(`SELECT * FROM agent_feedback WHERE goal_id IN (${goalIds.map(() => '?').join(',')}) AND status = 'active'`)
    .all(...goalIds);
  assert.equal(feedback.length, 3); // MAX_INSIGHT_ADJUSTMENTS, not all 5
  assert.ok(feedback.some((f) => /adjust 4/.test(f.instruction)));
  assert.ok(feedback.some((f) => /adjust 5/.test(f.instruction)));
  // All 5 products' evaluations are still recorded as knowledge either way.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_insight_knowledge WHERE micro_entrepreneur_id = ?').get(meId).c, 5);
  assert.ok(goalIds.length === 5);
});

test('an unparseable reply for the only product is a failed run and leaves nothing applied', async () => {
  const db = openDb(':memory:');
  const { meId } = setup(db);
  const llm = { evaluateProduct: async () => ({ raw: 'garbage', text: 'not json' }) };

  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.now() });

  assert.equal(result.failed, 1);
  const run = db.prepare('SELECT status, error FROM agent_insight_run WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(run.status, 'failed');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_insight_knowledge').get().c, 0);
});

test('a thrown LLM error for the only product is a failed run, isolated, never thrown up', async () => {
  const db = openDb(':memory:');
  const { meId } = setup(db);
  const llm = { evaluateProduct: async () => { throw new Error('boom'); } };

  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.now() });

  assert.equal(result.failed, 1);
  const run = db.prepare('SELECT status, error FROM agent_insight_run WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(run.status, 'failed');
});

test('one product\'s LLM error does not take down a sibling product\'s successful evaluation', async () => {
  const db = openDb(':memory:');
  const { meId } = setup(db, { productCount: 2 });
  let call = 0;
  const llm = {
    evaluateProduct: async () => {
      call += 1;
      if (call === 1) throw new Error('transient');
      return { raw: 'r', text: JSON.stringify({ assessment: 'ok', severity: 'medium', recommendation: null }) };
    },
  };

  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.now() });

  assert.equal(result.no_recommendation, 1);
  assert.equal(result.failed, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_insight_knowledge WHERE micro_entrepreneur_id = ?').get(meId).c, 1);
});

test('skips a CSP with zero sends — no LLM call, not considered', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  const paId = seedProductActivity(db, businessId);
  seedGoal(db, businessId, meId, paId); // active goal, but no sent nudge

  let called = false;
  const llm = { evaluateProduct: async () => { called = true; return { raw: '', text: '{}' }; } };
  const result = await runInsightsAgent(db, { llmClient: llm, now: Date.now() });

  assert.equal(called, false);
  assert.equal(result.applied, 0);
  assert.equal(result.no_recommendation, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_insight_run').get().c, 0);
});

test('a later review revokes the prior one\'s feedback for that Goal and replaces it, even with a fresh empty conclusion', async () => {
  const db = openDb(':memory:');
  const { goalIds } = setup(db);
  const day0 = Date.parse('2026-08-19');
  const day8 = day0 + 8 * 24 * 60 * 60 * 1000;

  let call = 0;
  const llm = {
    evaluateProduct: async () => {
      call += 1;
      return call === 1
        ? { raw: 'r1', text: JSON.stringify({ assessment: 'x', severity: 'medium', recommendation: { directive_type: 'tone', instruction: 'be warmer', rationale: 'r1' } }) }
        : { raw: 'r2', text: JSON.stringify({ assessment: 'x', severity: 'low', recommendation: null }) };
    },
  };

  await runInsightsAgent(db, { llmClient: llm, now: day0 });
  const firstRow = db.prepare('SELECT * FROM agent_feedback WHERE goal_id = ?').get(goalIds[0]);
  assert.equal(firstRow.status, 'active');

  await runInsightsAgent(db, { llmClient: llm, now: day8 });

  const revoked = db.prepare('SELECT status FROM agent_feedback WHERE id = ?').get(firstRow.id);
  assert.equal(revoked.status, 'revoked');
  const stillActive = db
    .prepare("SELECT COUNT(*) c FROM agent_feedback WHERE goal_id = ? AND status = 'active'")
    .get(goalIds[0]);
  assert.equal(stillActive.c, 0); // the second review found nothing — no active directive lingers
});

test('a failed review leaves the prior review\'s feedback untouched', async () => {
  const db = openDb(':memory:');
  const { goalIds } = setup(db);
  const day0 = Date.parse('2026-08-19');
  const day8 = day0 + 8 * 24 * 60 * 60 * 1000;

  let call = 0;
  const llm = {
    evaluateProduct: async () => {
      call += 1;
      if (call === 1) return { raw: 'r1', text: JSON.stringify({ assessment: 'x', severity: 'medium', recommendation: { directive_type: 'tone', instruction: 'be warmer', rationale: 'r1' } }) };
      throw new Error('transient LLM error');
    },
  };

  await runInsightsAgent(db, { llmClient: llm, now: day0 });
  const result2 = await runInsightsAgent(db, { llmClient: llm, now: day8 });

  assert.equal(result2.failed, 1);
  const stillActive = db
    .prepare("SELECT COUNT(*) c FROM agent_feedback WHERE goal_id = ? AND status = 'active'")
    .get(goalIds[0]);
  assert.equal(stillActive.c, 1); // the failed run must not have cleared the good prior guidance
});

test('does not re-consider a CSP insighted within the last day', async () => {
  const db = openDb(':memory:');
  const { meId, businessId } = setup(db);
  let calls = 0;
  const llm = { evaluateProduct: async () => { calls += 1; return { raw: '', text: JSON.stringify({ assessment: 'x', severity: 'low', recommendation: null }) }; } };

  const day0 = Date.parse('2026-08-19');
  await runInsightsAgent(db, { llmClient: llm, now: day0 });
  assert.equal(calls, 1);

  // 12 hours later: still within the 1-day recheck window, must not re-call.
  await runInsightsAgent(db, { llmClient: llm, now: day0 + 12 * 60 * 60 * 1000 });
  assert.equal(calls, 1);

  // 2 days later: window has passed, eligible again.
  await runInsightsAgent(db, { llmClient: llm, now: day0 + 2 * 24 * 60 * 60 * 1000 });
  assert.equal(calls, 2);
  assert.ok(businessId);
});

test('a failed run does not lock the CSP out of the 1-day recheck window — retried on the next tick', async () => {
  const db = openDb(':memory:');
  const { meId } = setup(db);

  const failing = { evaluateProduct: async () => { throw new Error('transient CLI auth error'); } };
  const day0 = Date.parse('2026-08-19');
  const result1 = await runInsightsAgent(db, { llmClient: failing, now: day0 });
  assert.equal(result1.failed, 1);

  // Only an hour later — well inside the 1-day recheck window — but since the
  // only prior run for this CSP failed, it must be eligible again immediately.
  let calls = 0;
  const succeeding = {
    evaluateProduct: async () => {
      calls += 1;
      return { raw: '', text: JSON.stringify({ assessment: 'x', severity: 'low', recommendation: null }) };
    },
  };
  const result2 = await runInsightsAgent(db, { llmClient: succeeding, now: day0 + 60 * 60 * 1000 });
  assert.equal(calls, 1);
  assert.equal(result2.no_recommendation, 1);

  // `run_at` is real wall-clock Date.now() (insertRun's own timestamp, not the
  // test's `now` param) — two inserts in the same fast test can tie, so order
  // by rowid (true insertion order) instead of risking a tied ORDER BY run_at.
  const latestStatus = db
    .prepare('SELECT status FROM agent_insight_run WHERE micro_entrepreneur_id = ? ORDER BY rowid DESC LIMIT 1')
    .get(meId).status;
  assert.equal(latestStatus, 'no_recommendation');
});
