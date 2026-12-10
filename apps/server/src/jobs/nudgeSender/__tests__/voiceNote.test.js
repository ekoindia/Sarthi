'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildVoiceNoteScript } = require('../voiceNote');
const { composeCopy, pickShape } = require('../emailTemplate');

function baseGoal(overrides = {}) {
  return {
    id: 'G1',
    goal_type: 'monthly_recurring',
    pace_status: 'at_risk',
    progress_pct: 60,
    progress_value: 3,
    target_value: 5,
    unit: 'count',
    current_period_end: '2099-01-01',
    due_date: null,
    ...overrides,
  };
}

const me = { full_name: 'Ramesh' };
const product = { name: 'PMJDY', kind: 'product' };
const nudge = { cta: 'Complete a few more transactions today.' };

test('buildVoiceNoteScript returns the exact same spoken Hindi sentence composeCopy writes for the email body, for every shape', () => {
  const cases = [
    { goal: baseGoal({ pace_status: 'achieved' }), product, focusPlan: null },
    {
      goal: baseGoal(),
      product,
      focusPlan: { focus_goal_id: 'G1', focus_reason: 'slab_unlock', rationale: '₹1,200/month DFS incentive — the Slab-1 threshold' },
    },
    { goal: baseGoal(), product, focusPlan: null }, // monthly_progress
    { goal: baseGoal({ goal_type: 'one_time', due_date: '2099-01-01' }), product: { kind: 'activity' }, focusPlan: null }, // compliance_deadline
    { goal: baseGoal({ goal_type: 'one_time', due_date: '2099-01-01' }), product: { kind: 'product' }, focusPlan: null }, // onetime_progress
  ];

  for (const { goal, product: p, focusPlan } of cases) {
    const input = { me, goal, product: p, nudge, focusPlan };
    const expectedShape = pickShape(input);
    const expectedScript = composeCopy(expectedShape, input).lead;

    const result = buildVoiceNoteScript(input);
    assert.equal(result.shape, expectedShape);
    assert.equal(result.script, expectedScript);
    assert.ok(result.script.length > 0);
  }
});

test('a voice note script is real, natural Hindi prose, not raw template-variable fragments', () => {
  const goal = baseGoal();
  const result = buildVoiceNoteScript({ me, goal, product, nudge, focusPlan: null });
  assert.match(result.script, /नमस्ते Ramesh जी/);
  assert.match(result.script, /टारगेट/);
});
