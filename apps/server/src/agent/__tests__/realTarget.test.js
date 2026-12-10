'use strict';

// Real finding, 26 Oct 2026: 294 of 842 planner messages told a CSP more was left than SBI's target implied ("8 short of 25" where SBI's target is 20 and the CSP
// had done 17), because the message used the agent's stretch target. The pacing keeps the stretch target; the words a person reads use the goal's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const { planGoal } = require('../planner');
const { validateNudge } = require('../reasoning/validator');
const { computeGoalProgress } = require('../domain/progress');
const { seededStore, monthlyGoal, progressEvent } = require('./fixtures');

const goal = (over = {}) => monthlyGoal({ target_value: 20, unit: 'count', metric: 'txn_count', agent_target_value: 25, agent_target_effective_period: '2026-08', ...over });

test('the facts carry both: the stretch target for pacing and the goal\'s own target for the words', () => {
  const p = computeGoalProgress(goal(), [progressEvent({ value: 3 })], '2026-08-14');
  assert.equal(p.target_value, 25);
  assert.equal(p.gap_to_target, 22);
  assert.equal(p.real_target_value, 20);
  assert.equal(p.real_gap_to_target, 17);
  assert.equal(p.real_progress_pct, 15);
  assert.equal(p.real_achieved, false);
});

test('a message says the goal\'s own target and what is really left, and still passes the planner\'s factuality check', async () => {
  const store = seededStore();
  store.putGoal(goal());
  store.putProgressEvent(progressEvent({ value: 3 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.equal(r.decision, 'proceed');
  assert.match(r.nudge.what, /You're 17 short of this 2026-08 20 /);
  assert.ok(!/25|22/.test(r.nudge.what), 'neither the stretch target nor its gap reaches the CSP');
  assert.match(r.nudge.why, /15% of target/);
  assert.equal(validateNudge(r.nudge, r.progress).ok, true);
});

test('a CSP who has met the goal\'s own target is told so, even though the stretch target is not met yet', async () => {
  const store = seededStore();
  store.putGoal(goal());
  store.putProgressEvent(progressEvent({ value: 22 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.match(r.nudge.what, /You've hit this period's 20 /);
});

test('with no stretch target the message is what it always was', async () => {
  const store = seededStore();
  store.putGoal(goal({ agent_target_value: null, agent_target_effective_period: null }));
  store.putProgressEvent(progressEvent({ value: 3 }));
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.match(r.nudge.what, /You're 17 short of this 2026-08 20 /);
});
