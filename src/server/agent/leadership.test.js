'use strict';

// Real SQL against a real (in-memory) migrated DB. Covers the Operational
// Head Agent (per explicit user request 2026-09-16: "build CEO agent and
// operational head agent... take the decision as you have all the context
// of the business") — a deterministic ranking engine over TARA's own real
// data, not an opaque LLM call (same architectural split the rest of this
// app already uses: deterministic planning + periodic AI insights).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('../../entities/jobs/__tests__/helpers');
const { resolveListBusinessScope } = require('../plansRouter');
const dashboard = require('../../dashboard/index');
const { getOperationalHeadBrief, schemeGaps, structuralBlockers, tierBreakdown, rmBreakdown, buildPriorities } = require('../leadership');

const OPERATOR = { role: 'operator', userId: 'op-1' };
const DEPS = { resolveListBusinessScope, getAgentEffectiveness: dashboard.getAgentEffectiveness };

function seedMonthlyGoal(db, { businessId, meId, paId, targetValue, progressValue, paceStatus = 'at_risk' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      current_period_start, current_period_end, progress_value, progress_pct, pace_status,
      created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'test goal', 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2026-09-01', 'active',
      '2026-09-01', '2026-09-30', ?, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, `G-${id.slice(0, 8)}`, meId, paId, targetValue, progressValue, paceStatus, now, now);
  return id;
}

function seedPlan(db, { businessId, goalId, meId, status = 'failed', withheldReason = null }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, withheld_reason, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, ?, ?, '2026-09-10', 'test', 'sms', 0, 0, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, status, withheldReason, now, now, now);
  return id;
}

function setup(db) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  return { businessId, meId };
}

test('schemeGaps ranks products by real shortfall percentage, worst first', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  const apyPa = seedProductActivity(db, businessId, { name: 'APY', external_ref: 'apy' });
  const pmjdyPa = seedProductActivity(db, businessId, { name: 'PMJDY', external_ref: 'pmjdy' });

  // APY: 3 different partners, each way behind (33% attainment overall)
  for (let i = 0; i < 3; i++) seedMonthlyGoal(db, { businessId, meId: seedMicroEntrepreneur(db, businessId), paId: apyPa, targetValue: 10, progressValue: 3 });
  // PMJDY: 3 different partners, nearly on track (90% attainment overall)
  for (let i = 0; i < 3; i++) seedMonthlyGoal(db, { businessId, meId: seedMicroEntrepreneur(db, businessId), paId: pmjdyPa, targetValue: 10, progressValue: 9 });

  const scope = { all: true };
  const gaps = schemeGaps(db, scope, { minGoalCount: 3 });
  assert.equal(gaps[0].product_name, 'APY');
  assert.equal(gaps[0].shortfall_pct, 70);
  assert.equal(gaps[0].product_activity_id, apyPa, 'carries the real product id, so the frontend can filter by it directly');
  assert.equal(gaps[1].product_name, 'PMJDY');
  assert.equal(gaps[1].shortfall_pct, 10);
});

test('schemeGaps excludes products with fewer than the minimum goal count (avoids noise from a tiny sample)', () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  const paId = seedProductActivity(db, businessId, { name: 'Rare Product' });
  seedMonthlyGoal(db, { businessId, meId, paId, targetValue: 10, progressValue: 0 });

  const gaps = schemeGaps(db, { all: true }, { minGoalCount: 3 });
  assert.equal(gaps.length, 0);
});

test('structuralBlockers counts missing_contact and fatigue_cap separately, real withheld reasons', () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  const paId = seedProductActivity(db, businessId);
  const goalId1 = crypto.randomUUID();
  const goalId2 = crypto.randomUUID();
  // Reuse seedMonthlyGoal to get real Goal rows for the plans to reference
  const g1 = seedMonthlyGoal(db, { businessId, meId, paId, targetValue: 10, progressValue: 0 });
  const paId2 = seedProductActivity(db, businessId, { external_ref: 'PA-2' });
  const g2 = seedMonthlyGoal(db, { businessId, meId, paId: paId2, targetValue: 10, progressValue: 0 });

  seedPlan(db, { businessId, goalId: g1, meId, status: 'failed', withheldReason: 'missing_contact' });
  seedPlan(db, { businessId, goalId: g2, meId, status: 'parked', withheldReason: 'fatigue_cap' });

  const blockers = structuralBlockers(db, { all: true });
  assert.equal(blockers.missing_contact, 1);
  assert.equal(blockers.fatigue_cap, 1);
});

test('buildPriorities flags a scheme only once it crosses the 40% shortfall threshold, ranked critical > high > medium', () => {
  const gaps = [
    { product_name: 'APY', shortfall_pct: 67, total_progress: 627, total_target: 1830, goal_count: 10, missed_count: 3, at_risk_count: 4 },
    { product_name: 'PMSBY', shortfall_pct: 45, total_progress: 500, total_target: 900, goal_count: 8, missed_count: 1, at_risk_count: 2 },
    { product_name: 'PMJDY', shortfall_pct: 5, total_progress: 950, total_target: 1000, goal_count: 5, missed_count: 0, at_risk_count: 0 },
  ];
  const priorities = buildPriorities({ gaps, blockers: {}, effectivenessAgents: [] });

  assert.equal(priorities.length, 2, 'only the two schemes over the 40% threshold are flagged');
  assert.equal(priorities[0].headline.includes('APY'), true);
  assert.equal(priorities[0].severity, 'critical');
  assert.equal(priorities[1].severity, 'high');
});

test('buildPriorities flags an agent with zero sends and real failures as critical', () => {
  const priorities = buildPriorities({
    gaps: [],
    blockers: {},
    effectivenessAgents: [{ label: 'Eric (rural commission)', messages_sent: 0, messages_failed: 116, outcome_acted: 0, outcome_rate: null }],
  });
  assert.equal(priorities.length, 1);
  assert.equal(priorities[0].severity, 'critical');
  assert.match(priorities[0].headline, /Eric.*zero messages/);
});

test('tierBreakdown groups real partners by their real tier, in the fixed Basic->Diamond order', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  const me1 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const me2 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-2' });
  db.prepare('UPDATE micro_entrepreneur SET tier = ? WHERE id = ?').run('Diamond CSP', me1);
  db.prepare('UPDATE micro_entrepreneur SET tier = ? WHERE id = ?').run('Basic CSP', me2);

  const tiers = tierBreakdown(db, { all: true });
  const tierNames = tiers.map((t) => t.tier);
  // Diamond must come before Basic in the returned order, regardless of insertion order
  assert.ok(tierNames.indexOf('Diamond CSP') < tierNames.indexOf('Basic CSP'));
  assert.equal(tiers.find((t) => t.tier === 'Diamond CSP').partner_count, 1);
});

test('tierBreakdown computes health_pct from real goal pace_status, and leaves it null when a tier has no goals yet', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  const paId = seedProductActivity(db, businessId);
  const me1 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  db.prepare('UPDATE micro_entrepreneur SET tier = ? WHERE id = ?').run('Gold CSP', me1);
  seedMonthlyGoal(db, { businessId, meId: me1, paId, targetValue: 10, progressValue: 8, paceStatus: 'on_track' });
  seedMonthlyGoal(db, { businessId, meId: me1, paId: seedProductActivity(db, businessId, { external_ref: 'PA-2' }), targetValue: 10, progressValue: 2, paceStatus: 'at_risk' });

  const me2 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-2' });
  db.prepare('UPDATE micro_entrepreneur SET tier = ? WHERE id = ?').run('Basic CSP', me2);

  const tiers = tierBreakdown(db, { all: true });
  const gold = tiers.find((t) => t.tier === 'Gold CSP');
  const basic = tiers.find((t) => t.tier === 'Basic CSP');
  assert.equal(gold.health_pct, 50, '1 of 2 goals is healthy (on_track)');
  assert.equal(basic.health_pct, null, 'no goals at all for this tier — null, not a false 0%');
});

test('rmBreakdown groups real partners by their real RM assignment, largest portfolio first', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  const vandana1 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' });
  const vandana2 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-2' });
  const shiwani1 = seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-3' });
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run('Vandana', vandana1);
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run('Vandana', vandana2);
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run('Shiwani', shiwani1);

  const rms = rmBreakdown(db, { all: true });
  assert.equal(rms[0].rm_name, 'Vandana');
  assert.equal(rms[0].partner_count, 2);
  assert.equal(rms[1].rm_name, 'Shiwani');
  assert.equal(rms[1].partner_count, 1);
});

test('rmBreakdown excludes partners with no RM assigned yet (never fabricates an "Unassigned" bucket with real people in it silently)', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  seedMicroEntrepreneur(db, businessId, { external_ref: 'ME-1' }); // no rm_name set

  const rms = rmBreakdown(db, { all: true });
  assert.equal(rms.length, 0);
});

test('getOperationalHeadBrief returns a real, business-scoped end-to-end brief', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  const apyPa = seedProductActivity(db, businessId, { name: 'APY' });
  for (let i = 0; i < 3; i++) seedMonthlyGoal(db, { businessId, meId: seedMicroEntrepreneur(db, businessId), paId: apyPa, targetValue: 10, progressValue: 2 });

  const brief = getOperationalHeadBrief(db, OPERATOR, { business_ids: 'all' }, DEPS);
  assert.ok(brief.generated_at);
  assert.ok(Array.isArray(brief.priorities));
  assert.ok(brief.scheme_gaps.some((g) => g.product_name === 'APY'));
});

test('a business_admin never sees another Business\'s operational brief data', () => {
  const db = openDb(':memory:');
  const a = setup(db);
  const b = setup(db);
  const paA = seedProductActivity(db, a.businessId, { name: 'APY' });
  const paB = seedProductActivity(db, b.businessId, { name: 'APY' });
  for (let i = 0; i < 3; i++) seedMonthlyGoal(db, { businessId: a.businessId, meId: seedMicroEntrepreneur(db, a.businessId), paId: paA, targetValue: 10, progressValue: 1 });
  for (let i = 0; i < 3; i++) seedMonthlyGoal(db, { businessId: b.businessId, meId: seedMicroEntrepreneur(db, b.businessId), paId: paB, targetValue: 10, progressValue: 9 });

  const actorA = { role: 'business_admin', userId: 'admin-a', businessId: a.businessId };
  const brief = getOperationalHeadBrief(db, actorA, {}, DEPS);
  const apyGap = brief.scheme_gaps.find((g) => g.product_name === 'APY');
  assert.equal(apyGap.shortfall_pct, 90, 'only Business A\'s own (much worse) APY numbers are visible');
});
