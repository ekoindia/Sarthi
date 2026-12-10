'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentEngine } = require('../engine');
const { assembleDailyPlan } = require('../export/assembleDailyPlan');
const { generateDailyExport } = require('../export/dailyPlanExport');
const { validateDailyPlanMarkdown } = require('../../bulk');
const { seededStore, monthlyGoal, oneTimeGoal, progressEvent } = require('./fixtures');

async function plannedStore() {
  const store = seededStore({ me: { call_opt_in: false } });
  store.putGoal(monthlyGoal());
  store.putGoal(oneTimeGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  store.putProgressEvent(progressEvent({ id: 'k1', goal_id: 'G-KYC-5', occurred_on: '2026-08-05', value: 1, period_key: 'lifetime' }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');
  return store;
}

test('assembly groups one entrepreneur under one heading — only the CSP-focus-agent\'s chosen goal contributes a nudge', async () => {
  // plannedStore's ME has 2 active goals (AePS sales + KYC compliance) — the
  // CSP-level focus layer (agent/focusPlanner.js, wired into engine.js#drain)
  // picks exactly one per sweep and withholds the other's Nudge, so a CSP
  // with several products gets ONE coherent export line, not a pile of them.
  const store = await plannedStore();
  const a = assembleDailyPlan(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 1, 'both goals consolidate under one recipient');
  const one = a.entrepreneurs[0];
  assert.equal(one.nudges.length, 1, 'the sibling goal\'s nudge was withheld by the focus agent, not included');
  assert.equal(one.goalsReferenced.length, 1);
});

test('parked/failed plans contribute only to the Withheld list, not the body', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 50000 })); // achieved → parked
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');

  const a = assembleDailyPlan(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 0);
  assert.equal(a.withheld.length, 1);
  assert.equal(a.withheld[0].reason, 'goal_already_achieved');
});

test('a call held for approval is excluded from the body and shown as withheld', async () => {
  const store = seededStore({
    business: { call_requires_approval: true, default_channels_allowed: ['call'] },
    me: { call_opt_in: true, sms_opt_in: false, whatsapp_opt_in: false, email_opt_in: false, preferred_channel: 'call' },
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-28');

  const a = assembleDailyPlan(store, { planDate: '2026-08-28', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 0, 'held call not in the body');
  assert.equal(a.withheld.length, 1);
  assert.equal(a.withheld[0].reason, 'awaiting_call_approval');
});

test('generateDailyExport produces a valid, self-consistent daily-plan.v1 document', async () => {
  const store = await plannedStore();
  const out = generateDailyExport(store, { planDate: '2026-08-14', scope: 'platform' });

  // Only 1, not 2 — the CSP-level focus agent withheld the sibling goal's
  // nudge (see the assembly test above for the full explanation).
  assert.equal(out.totals.nudges, 1);
  const check = validateDailyPlanMarkdown(out.markdown);
  assert.equal(check.ok, true, `document self-validates: ${check.errors.join('; ')}`);
  // totals in the front-matter match the included set
  assert.equal(check.frontMatter.totals.nudges, 1);
  assert.match(out.markdown, /## Nudges by Entrepreneur/);
  // persisted export row + nudges flipped to included_in_export
  assert.equal(store.exports.length, 1);
  assert.equal(store.exports[0].status, 'finalized');
  for (const id of out.includedNudgeIds) {
    assert.equal(store.nudges.find((n) => n.id === id).status, 'included_in_export');
  }
});

test('a zero-eligible-nudge day still yields a valid finalized export (not a failure)', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 50000 })); // achieved → nothing to send
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');

  const out = generateDailyExport(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(out.totals.nudges, 0);
  assert.equal(validateDailyPlanMarkdown(out.markdown).ok, true);
  assert.equal(store.exports[0].status, 'finalized');
});

test('the checksum is stable across identical assembly (deterministic body)', async () => {
  const store = await plannedStore();
  const a = generateDailyExport(store, { planDate: '2026-08-14', scope: 'platform', exportId: 'X', generatedAt: '2026-08-14T00:00:00Z' });
  const b = generateDailyExport(store, { planDate: '2026-08-14', scope: 'platform', exportId: 'X', generatedAt: '2026-08-14T00:00:00Z' });
  assert.equal(a.checksum, b.checksum);
});
