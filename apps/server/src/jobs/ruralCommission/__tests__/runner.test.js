'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('../../../entities/jobs/__tests__/helpers');
const {
  runRuralCommissionAssurance,
  listCspsWithCommissionGoals,
  determinePhase,
  monthKeyOf,
} = require('../runner');

// A real active Goal on a specific product, with real progress_value and
// target_value — the two numbers this agent actually compares, unlike the
// shared seedGoal() helper which hardcodes both.
function seedCommissionGoal(db, { businessId, meId, paId, targetValue, progressValue }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      current_period_start, current_period_end, progress_value, progress_pct, pace_status,
      progress_updated_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'Monthly target', 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2020-01-01', 'active', '2026-08-01', '2026-08-31', ?, 0, 'on_track', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, `G-${id.slice(0, 8)}`, meId, paId, targetValue, progressValue, now, now, now);
  return id;
}

function setup(db, { email = 'partner@example.com', optIn = true, loginDays, loginTarget = 21, txnCount, txnTarget = 100 } = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email });
  if (optIn) db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', name: 'Login Days', kind: 'activity' });
  const txnPaId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', name: 'Total Transactions', kind: 'activity' });
  seedCommissionGoal(db, { businessId, meId, paId: loginPaId, targetValue: loginTarget, progressValue: loginDays });
  seedCommissionGoal(db, { businessId, meId, paId: txnPaId, targetValue: txnTarget, progressValue: txnCount });
  return { businessId, meId };
}

function fakeSender(overrides = {}) {
  const sent = [];
  return {
    sent,
    async send(input) {
      sent.push(input);
      if (overrides.throwOnSend) throw new Error(overrides.throwOnSend);
      return { ok: true, id: 'msg_test' };
    },
  };
}

const MONTH_START = Date.UTC(2026, 7, 3); // Aug 3, 2026 — inside month_start window
const MONTH_END = Date.UTC(2026, 7, 27); // Aug 27, 2026 — inside month_end window
const MID_MONTH = Date.UTC(2026, 7, 15); // Aug 15, 2026 — outside both windows

test('determinePhase: day 1-5 is month_start, day >=24 is month_end, mid-month is neither', () => {
  assert.equal(determinePhase(new Date(Date.UTC(2026, 7, 1))), 'month_start');
  assert.equal(determinePhase(new Date(Date.UTC(2026, 7, 5))), 'month_start');
  assert.equal(determinePhase(new Date(Date.UTC(2026, 7, 6))), null);
  assert.equal(determinePhase(new Date(Date.UTC(2026, 7, 23))), null);
  assert.equal(determinePhase(new Date(Date.UTC(2026, 7, 24))), 'month_end');
  assert.equal(determinePhase(new Date(Date.UTC(2026, 7, 31))), 'month_end');
});

test('outside both real monthly windows, the agent does nothing at all', async () => {
  const db = openDb(':memory:');
  setup(db, { loginDays: 25, txnCount: 120 });
  const result = await runRuralCommissionAssurance(db, 'nonexistent', { now: MID_MONTH, sender: fakeSender() });
  assert.deepEqual(result, { checked: 0, messaged: 0, skipped: 0, failed: 0, eligible: 0, already_actioned: 0, phase: null });
});

test('a CSP who has cleared both real targets is classified eligible and gets the congratulatory message', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db, { loginDays: 22, loginTarget: 21, txnCount: 110, txnTarget: 100 });

  const sender = fakeSender();
  const result = await runRuralCommissionAssurance(db, businessId, { now: MONTH_END, sender });

  assert.equal(result.checked, 1);
  assert.equal(result.eligible, 1);
  assert.equal(result.messaged, 1);
  assert.match(sender.sent[0].subject, /बधाई/);

  const action = db.prepare('SELECT * FROM csp_rural_commission_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.eligible, 1);
  assert.equal(action.phase, 'month_end');
  assert.equal(action.action, 'messaged');
});

test('a CSP short on BOTH real targets is not eligible and the message names the real gap', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { loginDays: 10, loginTarget: 21, txnCount: 40, txnTarget: 100 });

  const sender = fakeSender();
  const result = await runRuralCommissionAssurance(db, businessId, { now: MONTH_END, sender });

  assert.equal(result.eligible, 0);
  assert.equal(result.messaged, 1);
  assert.ok(sender.sent[0].template.includes('11 login days'));
  assert.ok(sender.sent[0].template.includes('60 transactions'));
});

test('month_start phase sends the early nudge, month_end sends the final-push wording, for the same gap', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { loginDays: 5, loginTarget: 21, txnCount: 30, txnTarget: 100 });

  const startSender = fakeSender();
  const startResult = await runRuralCommissionAssurance(db, businessId, { now: MONTH_START, sender: startSender });
  assert.equal(startResult.messaged, 1);
  assert.ok(startSender.sent[0].template.includes('16 login days') || startSender.sent[0].template.includes('login days'));

  const db2 = openDb(':memory:');
  const { businessId: businessId2 } = setup(db2, { loginDays: 5, loginTarget: 21, txnCount: 30, txnTarget: 100 });
  const endSender = fakeSender();
  const endResult = await runRuralCommissionAssurance(db2, businessId2, { now: MONTH_END, sender: endSender });
  assert.equal(endResult.messaged, 1);
  assert.notEqual(startSender.sent[0].subject, endSender.sent[0].subject);
});

test('the same CSP is never messaged twice for the same month+phase, even if the job runs again', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { loginDays: 5, loginTarget: 21, txnCount: 30, txnTarget: 100 });

  const sender = fakeSender();
  const first = await runRuralCommissionAssurance(db, businessId, { now: MONTH_START, sender });
  assert.equal(first.messaged, 1);

  const second = await runRuralCommissionAssurance(db, businessId, { now: MONTH_START + 24 * 60 * 60 * 1000, sender });
  assert.equal(second.messaged, 0);
  assert.equal(second.already_actioned, 1);
  assert.equal(sender.sent.length, 1, 'only the first run actually sent anything');
});

test('the SAME CSP IS messaged again once month_end begins, a distinct real window from month_start', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { loginDays: 5, loginTarget: 21, txnCount: 30, txnTarget: 100 });

  const sender = fakeSender();
  await runRuralCommissionAssurance(db, businessId, { now: MONTH_START, sender });
  const endResult = await runRuralCommissionAssurance(db, businessId, { now: MONTH_END, sender });

  assert.equal(endResult.messaged, 1);
  assert.equal(sender.sent.length, 2);
});

test('a CSP with no email on file is recorded as skipped, never silently dropped', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare('UPDATE micro_entrepreneur SET email = NULL WHERE id = ?').run(meId);
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', name: 'Login Days', kind: 'activity' });
  const txnPaId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', name: 'Total Transactions', kind: 'activity' });
  seedCommissionGoal(db, { businessId, meId, paId: loginPaId, targetValue: 21, progressValue: 10 });
  seedCommissionGoal(db, { businessId, meId, paId: txnPaId, targetValue: 100, progressValue: 40 });

  const result = await runRuralCommissionAssurance(db, businessId, { now: MONTH_START, sender: fakeSender() });
  assert.equal(result.skipped, 1);
  const action = db.prepare('SELECT * FROM csp_rural_commission_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.action, 'skipped_no_contact');
});

test('a CSP missing the total-transactions goal (no real data yet) is invisible to this agent, not guessed at', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', name: 'Login Days', kind: 'activity' });
  seedCommissionGoal(db, { businessId, meId, paId: loginPaId, targetValue: 21, progressValue: 10 });

  const rows = listCspsWithCommissionGoals(db, businessId);
  assert.equal(rows.length, 0);
});

test('a real send failure is recorded as send_failed with the real error, not silently swallowed', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db, { loginDays: 5, loginTarget: 21, txnCount: 30, txnTarget: 100 });

  const result = await runRuralCommissionAssurance(db, businessId, { now: MONTH_START, sender: fakeSender({ throwOnSend: 'smtp timeout' }) });
  assert.equal(result.failed, 1);
  const action = db.prepare('SELECT * FROM csp_rural_commission_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.action, 'send_failed');
  assert.equal(action.detail, 'smtp timeout');
});

test('monthKeyOf renders a stable YYYY-MM key from a UTC date', () => {
  assert.equal(monthKeyOf(new Date(Date.UTC(2026, 7, 3))), '2026-08');
  assert.equal(monthKeyOf(new Date(Date.UTC(2026, 0, 31))), '2026-01');
});
