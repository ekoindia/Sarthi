'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateGate } = require('../domain/gate');
const { monthlyGoal, me, business } = require('./fixtures');

function baseCtx(over = {}) {
  return {
    goal: monthlyGoal(),
    progress: { achieved: false, progress_pct: 60, pace_status: 'at_risk', period: '2026-08', unit: 'inr', progress_value: 30000, target_value: 50000, days_remaining: 5 },
    me: me(),
    business: business(),
    eligibleForContact: ['sms', 'whatsapp'],
    fatigue: { count: 0, cap: 3, windowDays: 7 },
    suppressDirective: null,
    sendWindow: { earliest: '09:00', latest: '19:00', tz: 'Asia/Kolkata' },
    ...over,
  };
}

test('an inactive goal is skipped entirely — no plan generated', () => {
  const r = evaluateGate(baseCtx({ goal: monthlyGoal({ status: 'paused' }) }));
  assert.equal(r.decision, 'skip');
});

test('rule order: achieved beats fatigue beats missing-contact beats suppress beats quiet-hours', () => {
  // achieved wins even with everything else also tripped
  const achieved = evaluateGate(baseCtx({
    progress: { ...baseCtx().progress, achieved: true },
    fatigue: { count: 9, cap: 3 },
    eligibleForContact: [],
    suppressDirective: { id: 'f1', instruction: 'stop' },
    sendWindow: null,
  }));
  assert.equal(achieved.decision, 'park');
  assert.equal(achieved.withheldReason, 'goal_already_achieved');
});

test('fatigue cap parks before a missing channel can fail it', () => {
  const r = evaluateGate(baseCtx({ fatigue: { count: 3, cap: 3 }, eligibleForContact: [] }));
  assert.equal(r.decision, 'park');
  assert.equal(r.withheldReason, 'fatigue_cap');
});

test('no consented/contactable channel is a FAIL (needs operator attention), not a park', () => {
  const r = evaluateGate(baseCtx({ eligibleForContact: [] }));
  assert.equal(r.decision, 'fail');
  assert.equal(r.withheldReason, 'missing_contact');
});

test('an active suppress_contact directive parks and records which feedback did it', () => {
  const r = evaluateGate(baseCtx({ suppressDirective: { id: 'fb-9', instruction: 'no contact this week' } }));
  assert.equal(r.decision, 'park');
  assert.equal(r.withheldReason, 'operator_suppressed');
  assert.equal(r.appliedFeedbackId, 'fb-9');
});

test('no viable send time today parks for quiet_hours (re-evaluated next cycle)', () => {
  const r = evaluateGate(baseCtx({ sendWindow: null }));
  assert.equal(r.decision, 'park');
  assert.equal(r.withheldReason, 'quiet_hours');
});

test('all clear → proceed', () => {
  assert.equal(evaluateGate(baseCtx()).decision, 'proceed');
});
