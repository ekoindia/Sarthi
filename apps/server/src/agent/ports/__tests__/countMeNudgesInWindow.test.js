'use strict';

// Regression coverage for the fatigue-cap runaway-inflation bug: repeatedly
// re-planning the same goal (daily sweep, feedback re-plan, manual re-run)
// leaves each prior plan version's own never-sent nudge sitting in the table
// forever. Before this fix, countMeNudgesInWindow counted every one of those
// stale rows, so a partner who was merely re-planned several times in a week
// — with nothing ever actually sent — could exhaust their fatigue cap on
// phantom nudges alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const { InMemoryDataStore } = require('../dataStore');

function plan(store, over = {}) {
  return store.insertPlan({
    business_id: 'B1',
    goal_id: 'G1',
    micro_entrepreneur_id: 'M1',
    version: 1,
    status: 'running',
    planned_for: '2026-08-20',
    rationale: 'r',
    recommended_channel: 'whatsapp',
    ...over,
  });
}

function nudge(store, planId, over = {}) {
  return store.insertNudge({
    business_id: 'B1',
    agent_plan_id: planId,
    goal_id: 'G1',
    micro_entrepreneur_id: 'M1',
    channel: 'whatsapp',
    what: 'w',
    why: 'w',
    cta: 'w',
    scheduled_for: '2026-08-20',
    language: 'hi-IN',
    ...over,
  });
}

test('a superseded plan version\'s never-sent nudge does not count toward the fatigue window', () => {
  const store = new InMemoryDataStore();
  const p1 = plan(store);
  nudge(store, p1.id);
  const p2 = plan(store, { version: 2 });
  nudge(store, p2.id);
  store.supersedePlan(p1.id, p2.id); // p1 is now stale — re-planned before it ever sent

  assert.equal(store.countMeNudgesInWindow('M1', '2026-08-14', '2026-08-20'), 1);
});

test('re-planning the same goal many times in a week never inflates the count past what is actually current or sent', () => {
  const store = new InMemoryDataStore();
  let prior = null;
  for (let v = 1; v <= 6; v += 1) {
    const p = plan(store, { version: v });
    nudge(store, p.id);
    if (prior) store.supersedePlan(prior.id, p.id);
    prior = p;
  }

  // Only the current (unsuperseded) version's nudge counts — 5 stale re-plans
  // worth of phantom nudges are excluded.
  assert.equal(store.countMeNudgesInWindow('M1', '2026-08-14', '2026-08-20'), 1);
});

test('a nudge that actually sent still counts even after its plan is later superseded', () => {
  const store = new InMemoryDataStore();
  const p1 = plan(store);
  nudge(store, p1.id, { status: 'sent' });
  const p2 = plan(store, { version: 2 });
  nudge(store, p2.id);
  store.supersedePlan(p1.id, p2.id);

  assert.equal(store.countMeNudgesInWindow('M1', '2026-08-14', '2026-08-20'), 2);
});

test('a withheld nudge never counts, superseded or not', () => {
  const store = new InMemoryDataStore();
  const p1 = plan(store);
  nudge(store, p1.id, { status: 'withheld', withheld_reason: 'fatigue_cap' });

  assert.equal(store.countMeNudgesInWindow('M1', '2026-08-14', '2026-08-20'), 0);
});
