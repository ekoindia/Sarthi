'use strict';

// Real SQL against a real (in-memory) migrated DB. Covers the email export
// hand-off — per explicit user request (same externalization pattern as
// WhatsApp, 2026-09-23): email-channel Nudges now go out through an external
// Gmail-sending platform, not TARA's own internal SMTP send. Mirrors
// whatsappExport.test.js's own coverage exactly, for channel='email'.
// Eric's/E.Y.E.S's content+audit-trail tests moved here from
// nudgeSender/__tests__/runner.test.js now that this export (not the
// internal sender) is what actually triggers their real bookkeeping.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const {
  listExportableEmailNudges,
  buildEmailExportRows,
  buildEmailExportWorkbook,
  listAlreadyExportedRows,
} = require('../emailExport');

const TODAY = '2026-09-23';

function seedPlan(db, { businessId, goalId, meId, acknowledged = true }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, acknowledged_at, acknowledged_by, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', ?, 'test', 'email', 0, 0, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, TODAY, now, acknowledged ? now : null, acknowledged ? 'system:auto-ack-agent' : null, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'email', scheduledFor = TODAY, what, why, cta }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO nudge (
      id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta,
      scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', 'hi', 'planned', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, planId, goalId, meId, channel, what || 'test message', why || 'Behind on target.', cta || 'Deposit more.', scheduledFor, now, now);
  return id;
}

function setup(db, overrides = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, {
    full_name: overrides.full_name || 'Sunita Devi',
    external_ref: '1A850002',
    email: overrides.email === null ? undefined : overrides.email || 'sunita@example.com',
  });
  if (overrides.email === null) {
    db.prepare('UPDATE micro_entrepreneur SET email = NULL WHERE id = ?').run(meId);
  }
  const paId = seedProductActivity(db, businessId, { name: 'PMSBY', kind: 'product' });
  const goalId = seedGoal(db, businessId, meId, paId);
  db.prepare('UPDATE goal SET target_value = 10, progress_value = 3, progress_pct = 30, pace_status = ? WHERE id = ?').run('at_risk', goalId);
  const planId = seedPlan(db, { businessId, goalId, meId, acknowledged: overrides.acknowledged !== false });
  const nudgeId = seedNudge(db, {
    businessId,
    planId,
    goalId,
    meId,
    channel: overrides.channel || 'email',
    scheduledFor: overrides.scheduledFor || TODAY,
    what: overrides.what,
    cta: overrides.cta,
  });
  return { businessId, meId, goalId, planId, nudgeId };
}

test('buildEmailExportRows returns a real name/email/subject/message row for a today, acknowledged, email nudge, and claims it', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);

  const { rows, skipped } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);
  assert.equal(skipped.length, 0);
  assert.equal(rows[0].nudge_id, nudgeId);
  assert.equal(rows[0].name, 'Sunita Devi');
  assert.equal(rows[0].email, 'sunita@example.com');
  assert.ok(rows[0].subject);
  // the EKO platform adds its own greeting and sign-off, so the text carries neither of TARA's own
  assert.ok(!rows[0].message.includes('नमस्ते'), 'no TARA greeting');
  assert.ok(!rows[0].message.includes('ऑटोमेटिक अपडेट'), 'no TARA footer');
  assert.ok(rows[0].message.includes('PMSBY'));
  assert.equal(rows[0].shape, 'onetime_progress');
  assert.equal(rows[0].meta.gap, 7);

  const nudge = db.prepare('SELECT status, export_shape FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(nudge.status, 'included_in_export');
  assert.equal(nudge.export_shape, 'onetime_progress');
});

test('a partner with no email on file is skipped, and left untouched (still planned)', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db, { email: null });

  const { rows, skipped } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, 'no email on file for this partner');

  const nudge = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(nudge.status, 'planned');
});

test('a partner on the do-not-contact list is skipped and left untouched; opting back in lets them through', () => {
  const consent = require('../../consent/store');
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);
  const email = db.prepare('SELECT email FROM micro_entrepreneur LIMIT 1').get().email;
  consent.set(db, { businessId, channel: 'email', contact: email, status: 'opted_out', by: 't' });
  const first = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(first.rows.length, 0);
  assert.equal(first.skipped[0].reason, 'on the do-not-contact list');
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
  consent.set(db, { businessId, channel: 'email', contact: email, status: 'opted_in', by: 't' });
  assert.equal(buildEmailExportRows(db, businessId, TODAY).rows.length, 1);
});

test('an unacknowledged plan is never exported', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { acknowledged: false });

  const { rows } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
});

test('a whatsapp-channel nudge is never exported to the email sheet', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { channel: 'whatsapp' });

  const { rows } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
});

test('a nudge scheduled for a different date is not included in today\'s export', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { scheduledFor: '2026-09-24' });

  const { rows } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
  assert.equal(listExportableEmailNudges(db, businessId, '2026-09-24').length, 1);
});

test('once exported, the nudge is no longer picked up by the internal sender (no double send)', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);

  const before = db
    .prepare("SELECT id FROM nudge WHERE business_id = ? AND status = 'planned' AND channel = 'email'")
    .all(businessId);
  assert.equal(before.length, 1);

  buildEmailExportRows(db, businessId, TODAY);

  const after = db
    .prepare("SELECT id FROM nudge WHERE business_id = ? AND status = 'planned' AND channel = 'email'")
    .all(businessId);
  assert.equal(after.length, 0, 'the exported nudge must no longer be in planned/sendable state');

  const claimed = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(claimed.status, 'included_in_export');
});

// Eric integration (moved from nudgeSender/__tests__/runner.test.js now
// that this export, not the internal sender, is what claims an email
// Nudge): an acknowledged email Nudge for the CSP's real 'total-
// transactions' Goal, inside a real month-start/month-end window, exports
// Eric's real commission-eligibility content AND writes the real audit
// trail (csp_rural_commission_action) — the same real bookkeeping a
// successful internal send used to produce, now driven by the export claim.
test('exporting an email Nudge for the CSP\'s total-transactions Goal inside a real window carries Eric content and records the real audit trail', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email: 'ramesh@example.com' });
  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', kind: 'activity', name: 'Login Days' });
  const txnPaId = seedProductActivity(db, businessId, { external_ref: 'total-transactions', kind: 'activity', name: 'Total Transactions' });

  function seedRealGoal(paId, targetValue, progressValue) {
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(
      `INSERT INTO goal (
        id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
        goal_type, metric, target_value, unit, direction, period, starts_on, status,
        progress_value, progress_pct, pace_status, created_at, created_by, updated_at, updated_by
      ) VALUES (?, ?, ?, ?, ?, 'g', 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2020-01-01', 'active', ?, 0, 'on_track', ?, 'seed', ?, 'seed')`
    ).run(id, businessId, `G-${id.slice(0, 8)}`, meId, paId, targetValue, progressValue, now, now);
    return id;
  }
  seedRealGoal(loginPaId, 21, 10);
  const txnGoalId = seedRealGoal(txnPaId, 100, 40);

  const planId = seedPlan(db, { businessId, goalId: txnGoalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId: txnGoalId, meId });

  const monthStart = Date.UTC(2026, 7, 3); // real month-start window
  const { rows } = buildEmailExportRows(db, businessId, TODAY, monthStart);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].nudge_id, nudgeId);
  assert.equal(rows[0].shape, 'rural_commission');
  assert.equal(rows[0].meta.loginDays, 10);
  assert.equal(rows[0].meta.txnCount, 40);

  const nudge = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(nudge.status, 'included_in_export');

  const action = db.prepare('SELECT * FROM csp_rural_commission_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.ok(action, 'exporting must also write Eric\'s real audit trail');
  assert.equal(action.action, 'messaged');
  assert.equal(action.phase, 'month_start');
  assert.equal(action.login_days, 10);
  assert.equal(action.txn_count, 40);
});

// E.Y.E.S integration (moved from nudgeSender/__tests__/runner.test.js):
// an acknowledged email Nudge for a real checkpoint-crossing CSP's sole
// active Goal exports E.Y.E.S's real checkpoint content AND writes the real
// audit trail (csp_inactivity_action). csp_inactivity_state's ladder
// pointer stays untouched — owned by runInactivityControl, unchanged.
test('exporting an email Nudge for a CSP with a real new inactivity checkpoint carries E.Y.E.S content and records the real audit trail', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email: 'ramesh@example.com' });
  db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);

  const now = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const activityAt = now - 6 * DAY_MS;
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, 1, 'delta', 'inr', 'lifetime', 'system_feed', ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, goalId, meId, new Date(activityAt).toISOString().slice(0, 10), activityAt, activityAt, activityAt);

  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, scheduledFor: new Date(now).toISOString().slice(0, 10) });

  const { rows } = buildEmailExportRows(db, businessId, new Date(now).toISOString().slice(0, 10), now);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].shape, 'eyes_inactivity');
  assert.equal(rows[0].meta.checkpointDays, 5);
  assert.equal(rows[0].meta.daysInactive, 6);

  const nudge = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(nudge.status, 'included_in_export');

  const action = db.prepare('SELECT * FROM csp_inactivity_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.ok(action, 'exporting must also write E.Y.E.S\'s real audit trail');
  assert.equal(action.action, 'messaged');
  assert.equal(action.checkpoint_days, 5);
  assert.equal(action.days_inactive, 6);

  assert.equal(db.prepare('SELECT * FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId), undefined);
});

test('listAlreadyExportedRows re-lists a claimed nudge with the EXACT text first exported + real subject/meta, without re-claiming anything', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db, { what: 'Real Hindi content already shown in the Plan.', cta: 'Real CTA text.' });

  const { rows } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);
  const firstText = rows[0].message;

  const before = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(before.status, 'included_in_export');

  const relisted = listAlreadyExportedRows(db, businessId, TODAY);
  assert.equal(relisted.length, 1);
  assert.equal(relisted[0].nudge_id, nudgeId);
  assert.equal(relisted[0].message, firstText, 'a recovery run sends exactly what the first export produced');
  assert.equal(relisted[0].shape, 'onetime_progress');
  assert.ok(relisted[0].subject);
  assert.equal(relisted[0].meta.gap, 7);

  // Calling it again changes nothing — purely read-only.
  const relistedAgain = listAlreadyExportedRows(db, businessId, TODAY);
  assert.deepEqual(relisted, relistedAgain);
  const after = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(after.status, 'included_in_export');
});

test('listAlreadyExportedRows returns nothing for a nudge still in planned status (not yet exported)', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  assert.deepEqual(listAlreadyExportedRows(db, businessId, TODAY), []);
});

test('buildEmailExportWorkbook produces a real .xlsx with Name/Email/Subject/Message plus the real structured-data columns', async () => {
  const rows = [
    { nudge_id: 'n1', name: 'Ramesh Kumar', email: 'ramesh@example.com', subject: 'Your update', message: 'Namaste Ramesh ji' },
    {
      nudge_id: 'n2',
      name: 'Geeta Devi',
      email: 'geeta@example.com',
      subject: 'Commission target',
      message: 'Namaste Geeta ji',
      shape: 'rural_commission',
      meta: { loginDays: 9, loginTarget: 21, txnCount: 30, txnTarget: 100, eligible: false },
    },
  ];
  const buffer = await buildEmailExportWorkbook(rows);
  assert.ok(Buffer.isBuffer(Buffer.from(buffer)));

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(buffer));
  const sheet = workbook.getWorksheet('Email Nudges');
  assert.ok(sheet);
  assert.deepEqual(sheet.getRow(1).values.slice(1, 5), ['Name', 'Email', 'Subject', 'Message']);
  assert.ok(sheet.getRow(1).values.includes('Shape'));

  const headerRow = sheet.getRow(1).values;
  const loginDaysCol = headerRow.indexOf('Login Days Done');
  const row3 = sheet.getRow(3).values;
  assert.equal(row3[headerRow.indexOf('Shape')], 'rural_commission');
  assert.equal(row3[loginDaysCol], 9);

  assert.equal(sheet.rowCount, 3);
});

test('one email per partner per day: the highest-priority one is chosen, the others are left untouched', () => {
  const db = openDb(':memory:');
  const { businessId, meId, planId, goalId, nudgeId } = setup(db);
  const paId2 = seedProductActivity(db, businessId, { name: 'PMJJBY', kind: 'product' });
  const goalId2 = seedGoal(db, businessId, meId, paId2);
  const plan2 = seedPlan(db, { businessId, goalId: goalId2, meId });
  const urgent = seedNudge(db, { businessId, planId: plan2, goalId: goalId2, meId });
  db.prepare("UPDATE nudge SET priority = 'urgent' WHERE id = ?").run(urgent);

  const { rows, skipped } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nudge_id, urgent);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].reason, /one per partner per day/);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned', 'the other one is not claimed');
});

test('an email address that is not valid is skipped and left untouched', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db, { email: 'not an email' });
  const { rows, skipped } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
  assert.match(skipped[0].reason, /not valid/);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
});

test('preview builds the same list but claims and records nothing', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);
  const { rows } = buildEmailExportRows(db, businessId, TODAY, Date.now(), { preview: true });
  assert.equal(rows.length, 1);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
  // and the real export afterwards still gets it
  assert.equal(buildEmailExportRows(db, businessId, TODAY).rows.length, 1);
});

test('forPlatform removes TARA\'s own greeting and footer only', () => {
  const { forPlatform } = require('../emailExport');
  assert.equal(forPlatform('इस महीने का अपडेट\n\nनमस्ते Raja Khan जी, आपका टारगेट 37% है।\n\nयह एक ऑटोमेटिक अपडेट है — एको भारत वेंचर्स'), 'इस महीने का अपडेट\n\nआपका टारगेट 37% है।');
  assert.equal(forPlatform('plain text'), 'plain text');
});

test('safeCta keeps a closing line whose numbers are today\'s, and replaces one carrying old numbers', () => {
  const { safeCta } = require('../emailExport');
  const goal = { target_value: 68, progress_value: 2, progress_pct: 2, unit: 'count', title: 'PMJDY' };
  const product = { name: 'PMJDY' };
  // old numbers ("83 gap" for a 68 target): replaced by a line from today's figures
  assert.equal(safeCta({ cta: 'Complete a few more PMJDY today to close the 83 gap.' }, goal, product), 'PMJDY mein aaj 66 aur karein — target poora!');
  // no numbers at all: kept as is
  assert.equal(safeCta({ cta: 'PMJDY par aaj kaam karein' }, goal, product), 'PMJDY par aaj kaam karein');
  // numbers that match today's figures: kept
  assert.equal(safeCta({ cta: 'Sirf 66 aur baaki hain.' }, goal, product), 'Sirf 66 aur baaki hain.');
  // target already reached: no closing line rather than a wrong one
  assert.equal(safeCta({ cta: 'close the 5 gap' }, { ...goal, progress_value: 68 }, product), '');
  // money
  assert.equal(safeCta({ cta: 'add 83 more' }, { ...goal, unit: 'inr', target_value: 1000, progress_value: 400 }, product), 'PMJDY mein aaj ₹600 aur karein — target poora!');
});

test('the exported email never carries a closing line with old numbers', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { cta: 'Complete a few more PMSBY today to close the 83 gap.' });
  const { rows } = buildEmailExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].message.includes('83 gap'), rows[0].message);
  assert.match(rows[0].message, /PMSBY mein aaj ₹7 aur karein/); // the fixture goal is in rupees
});
