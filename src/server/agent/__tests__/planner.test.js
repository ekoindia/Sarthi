'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planGoal } = require('../planner');
const { validateNudge } = require('../reasoning/validator');
const { seededStore, monthlyGoal, oneTimeGoal, progressEvent, me } = require('./fixtures');

test('monthly sales goal → a running plan whose why cites real progress numbers', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 48000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.equal(r.decision, 'proceed');
  assert.equal(r.plan.status, 'running');
  assert.equal(r.plan.version, 1);
  assert.match(r.nudge.why, /48,000/);
  assert.match(r.nudge.why, /96%/);
  // the composed why must survive the factuality validator against its own fact block
  assert.equal(validateNudge(r.nudge, r.progress).ok, true);
  // the goal's derived rollup is maintained on the goal row every cycle
  assert.equal(store.getGoal('G-AEPS-88').progress_pct, 96);
});

test('one-time compliance goal → urgent, factual, deadline-framed nudge', async () => {
  const store = seededStore({ me: { call_opt_in: false } });
  store.putGoal(oneTimeGoal());
  store.putProgressEvent(progressEvent({ id: 'k1', goal_id: 'G-KYC-5', occurred_on: '2026-08-05', value: 1, period_key: 'lifetime' }));

  const r = await planGoal(store, 'G-KYC-5', { asOf: '2026-08-14' });
  assert.equal(r.decision, 'proceed');
  assert.equal(r.nudge.priority, 'urgent');
  assert.notEqual(r.nudge.channel, 'call', 'call not consented → never selected');
  assert.match(r.nudge.what, /2026-08-18/);
  assert.match(r.nudge.why, /4 day/);
});

test('goal already at target → parked with goal_already_achieved, no nudge', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 50000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.equal(r.decision, 'parked');
  assert.equal(r.plan.status, 'parked');
  assert.equal(r.plan.withheld_reason, 'goal_already_achieved');
  assert.equal(r.nudge, null);
});

test('goal achieved with a large chunk of the period still remaining → rationale flags it for a next-period target increase, AND actually revises it', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 50000 }));

  // asOf 2026-08-14, period 2026-08-01..2026-08-31 — target hit with roughly
  // half the period still to go.
  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  assert.equal(r.plan.withheld_reason, 'goal_already_achieved');
  assert.match(r.plan.rationale, /Worth raising next period's target/);
  assert.match(r.plan.rationale, /Hit the target in just \d+ of \d+ day\(s\)/);

  // Per explicit user request 2026-09-01 ("change the number"): a real
  // revision now actually happens, not just a rationale note.
  const revision = store.goalTargetRevisions.find((rv) => rv.goal_id === 'G-AEPS-88');
  assert.ok(revision, 'expected a real goal_target_revision row');
  assert.equal(revision.previous_target, 50000);
  assert.equal(revision.new_target, Math.round(50000 * 1.25));
  assert.equal(revision.decided_period_key, '2026-08');
  assert.equal(revision.effective_period_key, '2026-09');

  const goal = store.getGoal('G-AEPS-88');
  assert.equal(goal.agent_target_value, Math.round(50000 * 1.25));
  assert.equal(goal.agent_target_effective_period, '2026-09');

  // The period they actually earned it in must stay achieved — the higher
  // bar only applies going forward, never retroactively.
  const r2 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-15' });
  assert.equal(r2.plan.withheld_reason, 'goal_already_achieved');
});

test('re-planning the same already-achieved goal again in the SAME period does not re-revise (idempotent)', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 50000 }));

  await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-14' });
  await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' }); // daily sweep re-plans it again, same period

  const revisions = store.goalTargetRevisions.filter((rv) => rv.goal_id === 'G-AEPS-88');
  assert.equal(revisions.length, 1, 'only ever revised once per real (goal, period) pair');
});

test('a one_time goal achieved early is never revised — there is no "next period" for it', async () => {
  const store = seededStore({ me: { call_opt_in: false } });
  store.putGoal(oneTimeGoal());
  store.putProgressEvent(progressEvent({ id: 'k1', goal_id: 'G-KYC-5', occurred_on: '2026-08-05', value: 1, period_key: 'lifetime' }));

  await planGoal(store, 'G-KYC-5', { asOf: '2026-08-06' });

  assert.equal(store.goalTargetRevisions.length, 0);
  assert.equal(store.getGoal('G-KYC-5').agent_target_value, undefined);
});

test('goal achieved right at period end → no early-achievement flag, and no revision (nothing left to raise a target against)', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 50000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-30' }); // 1 day left, not a real early finish
  assert.equal(r.plan.withheld_reason, 'goal_already_achieved');
  assert.doesNotMatch(r.plan.rationale, /Worth raising next period's target/);
  assert.equal(store.goalTargetRevisions.length, 0);
});

test('no consented/contactable channel → a FAILED plan flagged for the operator', async () => {
  const store = seededStore({ me: { sms_opt_in: false, whatsapp_opt_in: false, email_opt_in: false, call_opt_in: false } });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.decision, 'failed');
  assert.equal(r.plan.withheld_reason, 'missing_contact');
});

test('quiet-hours-all-day parks for today with quiet_hours reason', async () => {
  // A quiet window covering the whole business send window leaves no viable minute.
  const store = seededStore({ me: { quiet_hours: { start: '00:00', end: '23:59', tz: 'Asia/Kolkata' } } });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.decision, 'parked');
  assert.equal(r.plan.withheld_reason, 'quiet_hours');
});

test('per-ME fatigue cap parks additional goals once the partner-level ceiling is hit', async () => {
  const store = seededStore({ business: { nudge_frequency_cap: 1 } });
  store.putGoal(monthlyGoal());
  // a nudge already sent this window for a DIFFERENT goal of the same ME
  store.insertNudge({
    business_id: 'B1', agent_plan_id: 'other-plan', goal_id: 'G-OTHER', micro_entrepreneur_id: 'M1',
    channel: 'sms', what: 'x', why: 'y', cta: 'z', scheduled_for: '2026-08-27', language: 'hi-IN', status: 'planned',
  });
  store.putProgressEvent(progressEvent({ value: 30000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.decision, 'parked');
  assert.equal(r.plan.withheld_reason, 'fatigue_cap');
});

test('re-planning supersedes the prior version and flags is_new_since_review on change', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ id: 'e1', value: 30000, occurred_on: '2026-08-10' }));

  const r1 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  assert.equal(r1.plan.version, 1);

  // fresh progress → a materially different plan on the next cycle
  store.putProgressEvent(progressEvent({ id: 'e2', value: 45000, occurred_on: '2026-08-24' }));
  const r2 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-25' });
  assert.equal(r2.plan.version, 2);
  assert.equal(r2.plan.is_new_since_review, 1);
  assert.equal(store.getPlan(r1.plan.id).superseded_by, r2.plan.id, 'v1 superseded by v2');
  assert.equal(store.getCurrentPlan('G-AEPS-88').id, r2.plan.id);
});

test('an acknowledged plan re-run with identical content carries over as verified', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000, occurred_on: '2026-08-10' }));

  const r1 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  store.setPlanAck(r1.plan.id, 'operator-1');
  // re-run same day, no new data → content identical → verified carry-over, not re-flagged
  const r2 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  assert.equal(r2.plan.status, 'verified');
  assert.equal(r2.plan.is_new_since_review, 0);
});

test('a channel_restriction directive removes the channel and is recorded on the plan', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const fb = store.insertFeedback({
    business_id: 'B1', scope: 'goal', goal_id: 'G-AEPS-88', directive_type: 'channel_restriction',
    instruction: 'No whatsapp for this goal', effective_from: '2026-08-01',
  });

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.decision, 'proceed');
  assert.notEqual(r.nudge.channel, 'whatsapp');
  assert.ok(r.appliedFeedbackIds.includes(fb.id));
  assert.ok(store.appliedPlanIdsForFeedback(fb.id).includes(r.plan.id), 'forward audit link recorded');
});

test('a suppress_contact directive parks the plan and links the feedback', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const fb = store.insertFeedback({
    business_id: 'B1', scope: 'micro_entrepreneur', micro_entrepreneur_id: 'M1',
    directive_type: 'suppress_contact', instruction: 'Do not contact this week', effective_from: '2026-08-01',
  });

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.decision, 'parked');
  assert.equal(r.plan.withheld_reason, 'operator_suppressed');
  assert.deepEqual(r.appliedFeedbackIds, [fb.id]);
});

test('the rationale surfaces which operator feedback shaped the plan', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  store.insertFeedback({
    business_id: 'B1', scope: 'goal', goal_id: 'G-AEPS-88', directive_type: 'tone',
    instruction: 'Warmer, less formal', effective_from: '2026-08-01',
  });

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.match(r.plan.rationale, /operator feedback/i);
  assert.match(r.plan.rationale, /Warmer, less formal/);
});

test('call in a call-requires-approval business is held out of the export', async () => {
  // Only call is eligible so the escalation lands on it, then approval-gating holds it.
  const store = seededStore({
    business: { call_requires_approval: true, default_channels_allowed: ['call'] },
    me: { call_opt_in: true, sms_opt_in: false, whatsapp_opt_in: false, email_opt_in: false, preferred_channel: 'call' },
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.nudge.channel, 'call');
  assert.equal(r.heldForApproval, true);
});
