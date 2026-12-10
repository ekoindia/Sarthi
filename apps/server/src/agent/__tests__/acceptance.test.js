'use strict';

// Tests mapped directly to the NUMBERED acceptance criteria in
// docs/specs/functional-spec.md that govern this track (agent planning / nudge decisions /
// the daily .md export) and docs/specs/agent-planning-spec.md. Each test cites the exact AC
// it verifies. This file is additive to the existing gate/planner/channels/progress/
// export/engine/validator suites — it targets criteria not already covered there.

const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentEngine } = require('../engine');
const { planGoal } = require('../planner');
const { assembleDailyPlan } = require('../export/assembleDailyPlan');
const { generateDailyExport } = require('../export/dailyPlanExport');
const { seededStore, monthlyGoal, oneTimeGoal, progressEvent } = require('./fixtures');

// --- functional-spec §4.7 AC5 ------------------------------------------------------
// "Pausing a Goal immediately removes it from the agent's active planning set (no
// further nudges are planned for it) but its Achievement history remains visible."
test('FS §4.7 AC5: pausing a Goal removes it from the active planning set — no further plans generated', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });

  const r1 = await eng.dailySweep('2026-08-14');
  assert.equal(r1.find((x) => x.goalId === 'G-AEPS-88').decision, 'proceed');
  const versionAfterFirstSweep = store.getCurrentPlan('G-AEPS-88').version;

  store.getGoal('G-AEPS-88').status = 'paused';
  const r2 = await eng.dailySweep('2026-08-15');
  assert.equal(r2.length, 0, 'a paused goal is not even enqueued for the sweep');

  // No new plan version was written — the last plan is stale, not superseded/replaced.
  assert.equal(store.getCurrentPlan('G-AEPS-88').version, versionAfterFirstSweep);

  // Achievement history remains readable regardless of the Goal's planning status.
  assert.equal(store.listProgressEventsForGoal('G-AEPS-88').length, 1);
});

// --- functional-spec §5.7 AC6 ------------------------------------------------------
// "The Goal's 'why' context available to the agent (§6) always reflects the most
// recently recorded Achievement, including corrections."
test('FS §5.7 AC6: the next cycle\'s "why" reflects the most recently recorded/corrected Achievement', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ id: 'e1', value: 30000, occurred_on: '2026-08-10' }));

  const r1 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  assert.match(r1.nudge.why, /30,000/);

  // A correction overwrites the same reading (upsert semantics owned by bulk-io's
  // Achievements ingestion, functional-spec §5.4) — simulate the corrected value by
  // recording a fresh, later Achievement, which is the input the agent actually reads.
  store.putProgressEvent(progressEvent({ id: 'e2', value: 42000, occurred_on: '2026-08-19' }));
  const r2 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  assert.match(r2.nudge.why, /42,000/, 'why cites the corrected/latest value, not the stale one');
  assert.equal(store.getGoal('G-AEPS-88').progress_value, 42000, 'goal rollup recomputed, never stored independently');
});

// --- functional-spec §6.7 AC2 ------------------------------------------------------
// "If a plan is regenerated with different content after acknowledgment, it reappears
// in the unacknowledged queue, clearly marked 'changed since your review.'"
test('FS §6.7 AC2: a plan whose content changes after acknowledgment comes back unacknowledged', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000, occurred_on: '2026-08-10' }));

  const r1 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  store.setPlanAck(r1.plan.id, 'operator-1');
  assert.ok(store.getPlan(r1.plan.id).acknowledged_version);

  // Materially different progress on the next cycle → a new, unacknowledged version.
  store.putProgressEvent(progressEvent({ id: 'e2', value: 45000, occurred_on: '2026-08-19' }));
  const r2 = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-20' });
  assert.equal(r2.plan.is_new_since_review, 1, 'flagged changed-since-review');
  assert.equal(r2.plan.acknowledged_version, null, 'the new version itself is not acknowledged');
  assert.equal(r2.plan.acknowledged_by, null);
});

// --- functional-spec §6.7 AC3 ------------------------------------------------------
// "Submitting a 'no Call this week' feedback scoped to a specific partner results, at
// the next planning cycle, in that partner having no Call-channel plan for the
// specified window; the resulting plan ... is visibly linked to the feedback."
test('FS §6.7 AC3: a "no Call" feedback for a partner yields no Call-channel plan, visibly linked', async () => {
  const store = seededStore({
    business: { call_requires_approval: false },
    me: { call_opt_in: true, sms_opt_in: true, whatsapp_opt_in: true, email_opt_in: true, preferred_channel: 'call' },
  });
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const fb = store.insertFeedback({
    business_id: 'B1', scope: 'micro_entrepreneur', micro_entrepreneur_id: 'M1',
    directive_type: 'channel_restriction', instruction: 'No Call this week', effective_from: '2026-08-01',
  });

  const r = await planGoal(store, 'G-AEPS-88', { asOf: '2026-08-28' });
  assert.equal(r.decision, 'proceed');
  assert.notEqual(r.nudge.channel, 'call', 'call excluded from the candidate set by the directive');
  assert.match(r.plan.rationale, /operator feedback/i, 'plan visibly links back to the feedback');
  assert.ok(store.appliedPlanIdsForFeedback(fb.id).includes(r.plan.id));
});

// --- functional-spec §8.5 AC2 ------------------------------------------------------
// "Every nudge entry in the file contains What, Why, CTA, Channel, and a contact value
// sufficient to execute — an entry missing any of these is a generation failure for
// that row, not a silently incomplete entry."
test('FS §8.5 AC2: every assembled nudge carries a contact value sufficient to execute the channel', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 48000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');

  const a = assembleDailyPlan(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 1);
  for (const entry of a.entrepreneurs) {
    for (const n of entry.nudges) {
      assert.ok(n.contact, `nudge for channel ${n.channel} must carry a contact value`);
      if (n.channel === 'email') assert.equal(n.contact, 'rekha@example.in');
      else assert.equal(n.contact, '+919000000001');
    }
  }
});

// --- functional-spec §8.5 AC3 ------------------------------------------------------
// "Re-triggering generation after an operator correction produces a new file that
// reflects the correction, and the prior file remains retrievable in export history
// (never overwritten/deleted)."
test('FS §8.5 AC3: re-triggering export generation retains the prior file and adds a new one', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');

  const first = eng.generateExport({ planDate: '2026-08-14', scope: 'platform' });
  assert.equal(store.exports.length, 1);

  // Operator correction: new Achievement data, re-plan, re-trigger export generation.
  store.putProgressEvent(progressEvent({ id: 'e2', value: 46000, occurred_on: '2026-08-14' }));
  await eng.dailySweep('2026-08-14');
  const second = eng.generateExport({ planDate: '2026-08-14', scope: 'platform' });

  assert.equal(store.exports.length, 2, 'prior export retained, not overwritten');
  assert.notEqual(first.export.id, second.export.id);
  assert.ok(store.exports.some((e) => e.id === first.export.id), 'first export still retrievable');
  assert.notEqual(first.markdown, second.markdown, 'the new file reflects the correction');
});

// --- functional-spec §8.5 AC5 ------------------------------------------------------
// "Acknowledgment status is never a precondition for inclusion ... a Running,
// unacknowledged plan still appears in the export."
test('FS §8.5 AC5: an unacknowledged Running plan is still included in the export', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');

  const plan = store.getCurrentPlan('G-AEPS-88');
  assert.equal(plan.status, 'running');
  assert.equal(plan.acknowledged_version, null, 'never acknowledged');

  const out = eng.generateExport({ planDate: '2026-08-14', scope: 'platform' });
  assert.equal(out.totals.nudges, 1, 'included despite being unacknowledged');
});

// --- functional-spec §10 CC5 --------------------------------------------------------
// "Every object that feeds the daily .md export (Business, Micro-entrepreneur,
// Product/Activity, Goal, Achievement) being Inactive/Paused/terminal at export time
// results in that object's associated plans being excluded from the export,
// consistently with ... the review queue (§6) at the same point in time."
test('FS §10 CC5: a Goal paused after planning is excluded from that day\'s export', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');
  assert.equal(store.getCurrentPlan('G-AEPS-88').status, 'running');

  // Goal is paused after the plan was generated but before export cutoff.
  store.getGoal('G-AEPS-88').status = 'paused';

  const a = assembleDailyPlan(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 0, 'no nudge body entries for a since-paused Goal');
});

test('FS §10 CC5: a Micro-entrepreneur deactivated after planning is excluded from that day\'s export', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');
  assert.equal(store.getCurrentPlan('G-AEPS-88').status, 'running');

  store.getMe('M1').status = 'inactive';

  const a = assembleDailyPlan(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 0, 'no nudge body entries for a since-deactivated partner');
});

test('FS §10 CC5: a Business archived after planning is excluded from that day\'s export', async () => {
  const store = seededStore();
  store.putGoal(monthlyGoal());
  store.putProgressEvent(progressEvent({ value: 30000 }));
  const eng = new AgentEngine({ store });
  await eng.dailySweep('2026-08-14');
  assert.equal(store.getCurrentPlan('G-AEPS-88').status, 'running');

  store.getBusiness('B1').status = 'archived';

  const a = assembleDailyPlan(store, { planDate: '2026-08-14', scope: 'platform' });
  assert.equal(a.entrepreneurs.length, 0, 'no nudge body entries for a since-archived Business');
});
