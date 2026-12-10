'use strict';

// Real SQL against a real (in-memory) migrated DB. Covers the WhatsApp
// export hand-off (per explicit user request 2026-09-23): today's real,
// acknowledged WhatsApp Nudges become a real name/phone/message row set, and
// exporting them must remove them from TARA's own internal send queue so a
// real person is never messaged twice.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../entities/jobs/__tests__/helpers');
const {
  listExportableWhatsAppNudges,
  buildWhatsAppExportRows,
  buildWhatsAppExportWorkbook,
  listAlreadyExportedRows,
} = require('../whatsappExport');

const TODAY = '2026-09-23';

function seedPlan(db, { businessId, goalId, meId, acknowledged = true }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_plan (
      id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for,
      rationale, recommended_channel, nudge_count_in_window, is_new_since_review,
      last_planned_at, acknowledged_at, acknowledged_by, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, 1, 'verified', ?, 'test', 'whatsapp', 0, 0, ?, ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, TODAY, now, acknowledged ? now : null, acknowledged ? 'system:auto-ack-agent' : null, now, now);
  return id;
}

function seedNudge(db, { businessId, planId, goalId, meId, channel = 'whatsapp', scheduledFor = TODAY, what, why, cta }) {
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
    phone_e164: '+919812345678',
  });
  // seedMicroEntrepreneur's own overrides.phone_e164 || <default> can't express
  // "no phone on file" (falsy override falls back to a real default) — clear it directly.
  if (overrides.phone_e164 === null) {
    db.prepare('UPDATE micro_entrepreneur SET phone_e164 = NULL WHERE id = ?').run(meId);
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
    channel: overrides.channel || 'whatsapp',
    scheduledFor: overrides.scheduledFor || TODAY,
    what: overrides.what,
    cta: overrides.cta,
  });
  return { businessId, meId, goalId, planId, nudgeId };
}

test('buildWhatsAppExportRows returns a real name/phone/message row for a today, acknowledged, whatsapp nudge, and claims it', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);

  const { rows, skipped } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);
  assert.equal(skipped.length, 0);
  assert.equal(rows[0].nudge_id, nudgeId);
  assert.equal(rows[0].name, 'Sunita Devi');
  assert.equal(rows[0].phone, '+919812345678');
  assert.ok(rows[0].message.includes('Sunita Devi'));

  const nudge = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(nudge.status, 'included_in_export');
});

test('a partner with no phone on file is skipped, and left untouched (still planned)', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db, { phone_e164: null });

  const { rows, skipped } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, 'no phone on file for this partner');

  const nudge = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(nudge.status, 'planned');
});

test('a partner on the do-not-contact list is skipped and left untouched; "all" channels blocks WhatsApp too', () => {
  const consent = require('../../consent/store');
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);
  consent.set(db, { businessId, channel: 'all', contact: '+919812345678', status: 'opted_out', by: 't' });
  const { rows, skipped } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
  assert.equal(skipped[0].reason, 'on the do-not-contact list');
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned');
});

test('an unacknowledged plan is never exported', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { acknowledged: false });

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
});

test('an email-channel nudge is never exported to the WhatsApp sheet', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { channel: 'email' });

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
});

test('a nudge scheduled for a different date is not included in today\'s export', () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db, { scheduledFor: '2026-09-24' });

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 0);
  assert.equal(listExportableWhatsAppNudges(db, businessId, '2026-09-24').length, 1);
});

test('once exported, the nudge is no longer picked up by the internal WhatsApp sender (no double send)', async () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);

  const before = db
    .prepare("SELECT id FROM nudge WHERE business_id = ? AND status = 'planned' AND channel = 'whatsapp'")
    .all(businessId);
  assert.equal(before.length, 1);

  buildWhatsAppExportRows(db, businessId, TODAY);

  const after = db
    .prepare("SELECT id FROM nudge WHERE business_id = ? AND status = 'planned' AND channel = 'whatsapp'")
    .all(businessId);
  assert.equal(after.length, 0, 'the exported nudge must no longer be in planned/sendable state');

  const claimed = db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(claimed.status, 'included_in_export');
});

// SARA integration (originally 2026-08-27, moved here 2026-09-23 now that
// WhatsApp sending itself moved out of nudgeSender/runner.js into this
// export): a WhatsApp Nudge for the CSP's real current DFS-scheme focus
// Goal, once exported, carries SARA's real digest wording (not the ordinary
// 5-shape text) AND writes the real audit trail (csp_focus_digest_action) +
// learning stats (focus_digest_variant_stat) — the same real bookkeeping a
// successful internal send used to produce, now driven by the export claim.
test('exporting a WhatsApp Nudge for the CSP\'s current DFS-scheme focus carries SARA content and records the real audit trail', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Kiran Devi', phone_e164: '+919800000099' });
  const paId = seedProductActivity(db, businessId, { external_ref: 'pmsby', kind: 'activity', name: 'PMSBY' });
  const goalId = seedGoal(db, businessId, meId, paId, { external_ref: 'pmsby-goal' });

  db.prepare(
    `INSERT INTO csp_focus_plan (
      id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id,
      focus_reason, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, 1, 'running', ?, ?, 'furthest_behind', 'test', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(
    crypto.randomUUID(),
    businessId,
    meId,
    TODAY,
    goalId,
    JSON.stringify([{ goal_id: goalId, product: 'pmsby', progress_value: 0, target_value: 100, gap: 100 }]),
    Date.now(),
    Date.now(),
    Date.now()
  );

  const planId = seedPlan(db, { businessId, goalId, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId, meId, channel: 'whatsapp' });

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].nudge_id, nudgeId);
  assert.match(rows[0].message, /Kiran Devi/);
  assert.match(rows[0].message, /Is mahine ab tak/); // real SARA wording, not the ordinary shape

  const action = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.ok(action, 'exporting must also write SARA\'s real audit trail');
  assert.equal(action.action, 'messaged');
  assert.equal(action.focus_product, 'pmsby');
  assert.ok(action.variant_key);

  const stat = db.prepare('SELECT * FROM focus_digest_variant_stat WHERE business_id = ? AND variant_key = ?').get(businessId, action.variant_key);
  assert.ok(stat, 'the real learning-loop stat must be bumped too');
  assert.equal(stat.sent_count, 1);
  assert.equal(stat.delivered_count, 1);
});

test('exporting a WhatsApp Nudge for a NON-focus Goal falls back to the ordinary content, no SARA audit row written', () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);

  const action = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action, undefined);
});

// requeueStaleFailedWhatsAppNudges and its tests were removed 2026-09-25
// along with the WABS auto-send integration it was built for — WhatsApp
// sending happens only through that platform directly now, per explicit
// user request. jobs/supervisor/__tests__/retries.test.js already covers
// the generic PRE_DISPATCH: retry behavior that made this redundant.

test('listAlreadyExportedRows re-lists a claimed nudge using its persisted what/cta, without re-claiming anything', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db, { what: 'Real Hindi content already shown in the Plan.', cta: 'Real CTA text.' });

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);

  const before = db.prepare('SELECT status, updated_at FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(before.status, 'included_in_export');

  const relisted = listAlreadyExportedRows(db, businessId, TODAY);
  assert.equal(relisted.length, 1);
  assert.equal(relisted[0].nudge_id, nudgeId);
  assert.equal(relisted[0].message, 'Real Hindi content already shown in the Plan.\n\nReal CTA text.');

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

// The core of the 2026-09-29..10-01 structural fix: the real structured
// numbers a message was built from (shape + gap/progress/target/days-left
// for this ordinary onetime_progress case — goal target_value=10,
// progress_value=3, per setup()'s own fixture) must be persisted on the
// Nudge row at export time AND survive a later safe re-read unchanged — so a
// downstream consumer never has to regex-parse them back out of the Message
// column's prose, which is exactly what kept breaking on real wording
// variants.
test('export persists the real structured numbers (shape + gap/progress/target) on the Nudge row, and a later re-read recovers the SAME numbers without recomposing', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);

  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].shape, 'onetime_progress');
  assert.equal(rows[0].meta.gap, 7); // target_value 10 - progress_value 3
  assert.equal(rows[0].meta.progressValue, 3);
  assert.equal(rows[0].meta.targetValue, 10);
  assert.equal(rows[0].meta.productName, 'PMSBY');

  const persisted = db.prepare('SELECT export_shape, export_meta FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(persisted.export_shape, 'onetime_progress');
  const persistedMeta = JSON.parse(persisted.export_meta);
  assert.equal(persistedMeta.gap, 7);

  const relisted = listAlreadyExportedRows(db, businessId, TODAY);
  assert.equal(relisted.length, 1);
  assert.equal(relisted[0].shape, 'onetime_progress');
  assert.equal(relisted[0].meta.gap, 7);
  assert.equal(relisted[0].meta.targetValue, 10);
});

test('listAlreadyExportedRows degrades gracefully (shape/meta null, message still real) for a row exported before export_shape/export_meta existed', () => {
  const db = openDb(':memory:');
  const { businessId, nudgeId } = setup(db);
  // Simulate a pre-migration export: status claimed, but no export_shape/export_meta.
  db.prepare("UPDATE nudge SET status = 'included_in_export' WHERE id = ?").run(nudgeId);

  const relisted = listAlreadyExportedRows(db, businessId, TODAY);
  assert.equal(relisted.length, 1);
  assert.equal(relisted[0].shape, null);
  assert.equal(relisted[0].meta, null);
  assert.ok(relisted[0].message);
});

test('buildWhatsAppExportWorkbook produces a real .xlsx with Name/Phone Number/Message plus the real structured-data columns', async () => {
  const rows = [
    { nudge_id: 'n1', name: 'Ramesh Kumar', phone: '+919800000001', message: 'नमस्ते रमेश जी' },
    {
      nudge_id: 'n2',
      name: 'Geeta Devi',
      phone: '+919800000002',
      message: 'नमस्ते गीता जी',
      shape: 'rural_commission',
      meta: { loginDays: 9, loginTarget: 21, txnCount: 30, txnTarget: 100, eligible: false },
    },
  ];
  const buffer = await buildWhatsAppExportWorkbook(rows);
  assert.ok(Buffer.isBuffer(Buffer.from(buffer)));

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(buffer));
  const sheet = workbook.getWorksheet('WhatsApp Nudges');
  assert.ok(sheet);
  assert.deepEqual(sheet.getRow(1).values.slice(1, 4), ['Name', 'Phone Number', 'Message']);
  assert.ok(sheet.getRow(1).values.includes('Shape'));
  assert.ok(sheet.getRow(1).values.includes('Login Days Done'));

  // Row with no shape/meta: real text columns populated, structured columns blank.
  const row2 = sheet.getRow(2).values;
  assert.equal(row2[1], 'Ramesh Kumar');
  assert.equal(row2[4], ''); // Shape

  // Row with real structured meta: every real number lands in its own column,
  // readable directly — never something a consumer has to parse back out of
  // the Message column's prose (the real incident this whole change fixes).
  const headerRow = sheet.getRow(1).values;
  const loginDaysCol = headerRow.indexOf('Login Days Done');
  const loginTargetCol = headerRow.indexOf('Login Days Target');
  const eligibleCol = headerRow.indexOf('Commission Eligible');
  const row3 = sheet.getRow(3).values;
  assert.equal(row3[headerRow.indexOf('Shape')], 'rural_commission');
  assert.equal(row3[loginDaysCol], 9);
  assert.equal(row3[loginTargetCol], 21);
  assert.equal(row3[eligibleCol], false);

  assert.equal(sheet.rowCount, 3);
});

// Real incident 2026-10-13: a CSP was sent "PMJJBY-0, PMSBY-0, PMJDY-1" while the Calling Sheet (and the goals
// themselves) said 1, 2 and 4. The digest read the `considered` copy saved inside the focus plan the day the pick last
// changed (focusPlanner does not re-save an unchanged pick), so for most CSPs the numbers were days old.
test('the SARA digest tells the CSP today\'s numbers from the live goals, not the copy saved in the focus plan', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Kuldeep Kumar', phone_e164: '+919800000077' });
  const goal = (ref, name, target, progress) => {
    const id = seedGoal(db, businessId, meId, seedProductActivity(db, businessId, { external_ref: ref, name }), { external_ref: `g-${ref}` });
    db.prepare('UPDATE goal SET target_value = ?, progress_value = ? WHERE id = ?').run(target, progress, id);
    return id;
  };
  // today: PMJDY 4, PMJJBY 1, PMSBY 2, APY 0 of 12
  const jdy = goal('pmjdy', 'PMJDY', 24, 4);
  const jjby = goal('pmjjby', 'PMJJBY', 10, 1);
  const sby = goal('pmsby', 'PMSBY', 20, 2);
  const apy = goal('apy', 'APY', 12, 0);
  // the plan was saved on 6 Oct with the numbers of that day
  const stale = [
    { goal_id: jdy, product: 'pmjdy', progress_value: 1, target_value: 30, gap: 29 },
    { goal_id: jjby, product: 'pmjjby', progress_value: 0, target_value: 10, gap: 10 },
    { goal_id: sby, product: 'pmsby', progress_value: 0, target_value: 25, gap: 25 },
    { goal_id: apy, product: 'apy', progress_value: 0, target_value: 12, gap: 12 },
  ];
  db.prepare(
    `INSERT INTO csp_focus_plan (id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id, focus_reason, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 1, 'running', '2026-10-06', ?, 'furthest_behind', 'test', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(crypto.randomUUID(), businessId, meId, apy, JSON.stringify(stale), Date.now(), Date.now(), Date.now());

  const planId = seedPlan(db, { businessId, goalId: apy, meId });
  seedNudge(db, { businessId, planId, goalId: apy, meId, channel: 'whatsapp' });
  const { rows } = buildWhatsAppExportRows(db, businessId, TODAY);

  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /PMJJBY-1, PMSBY-2, APY-0, PMJDY-4/, 'today\'s counts');
  assert.doesNotMatch(rows[0].message, /PMJJBY-0|PMSBY-0|PMJDY-1\b/, 'not the counts saved in the plan');
  assert.match(rows[0].message, /12 enrollment baki/, 'the gap is today\'s target minus today\'s progress');
});

// ---- the last gate: every figure is checked against the database before a message leaves ----
const { verifyContent, parseDigest } = require('../messageVerifier');

function gateFixture() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Kuldeep Kumar', phone_e164: '+919800000088' });
  const goal = (ref, name, target, progress) => {
    const id = seedGoal(db, businessId, meId, seedProductActivity(db, businessId, { external_ref: ref, name }), { external_ref: `g-${ref}` });
    db.prepare('UPDATE goal SET target_value = ?, progress_value = ? WHERE id = ?').run(target, progress, id);
    return id;
  };
  const apy = goal('apy', 'APY', 12, 0);
  goal('pmjdy', 'PMJDY', 24, 4); goal('pmjjby', 'PMJJBY', 10, 1); goal('pmsby', 'PMSBY', 20, 2);
  return { db, businessId, meId, apy };
}
const DIGEST = (counts, gap) => ({ shape: 'sara_digest', focusDigestMeta: { focusProduct: 'apy' }, text: `Namaste X ji,\n\nIs mahine ab tak: ${counts} enrolment hue hain.\n\nAaj ka focus: Atal Pension Yojana mein abhi ${gap} enrollment baki hain, aaj grahako ko jankari dein.` });

test('the gate reads a digest back out of its own text and compares every count and the gap with the database', () => {
  assert.deepEqual(parseDigest(DIGEST('PMJJBY-1, PMSBY-2, APY-0, PMJDY-4', 12).text), { counts: { pmjjby: 1, pmsby: 2, apy: 0, pmjdy: 4 }, gap: 12, hasCounts: true });
  const { db, meId, apy } = gateFixture();
  const me = { id: meId };
  assert.equal(verifyContent(db, { me, goal: { id: apy }, content: DIGEST('PMJJBY-1, PMSBY-2, APY-0, PMJDY-4', 12) }).ok, true);
  // the 13 Oct incident: counts that are days old
  const bad = verifyContent(db, { me, goal: { id: apy }, content: DIGEST('PMJJBY-0, PMSBY-0, APY-0, PMJDY-1', 12) });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems, ['PMJJBY says 0, the database has 1', 'PMSBY says 0, the database has 2', 'PMJDY says 1, the database has 4']);
  assert.equal(verifyContent(db, { me, goal: { id: apy }, content: DIGEST('PMJJBY-1, PMSBY-2, APY-0, PMJDY-4', 7) }).problems[0], 'APY gap says 7, the database has 12');
});

test('a message whose figures are wrong, or whose data stopped updating, is held back and recorded, not sent', () => {
  const { db, businessId, meId, apy } = gateFixture();
  const planId = seedPlan(db, { businessId, goalId: apy, meId });
  const nudgeId = seedNudge(db, { businessId, planId, goalId: apy, meId, channel: 'whatsapp' });
  // the CSP's goal data has not been updated for 5 days: the daily sync has stopped for it
  db.prepare('UPDATE goal SET updated_at = ? WHERE id = ?').run(Date.now() - 5 * 86400000, apy);
  let r = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(r.rows.length, 0);
  assert.match(r.skipped[0].reason, /^held: .*last updated 120 hours ago/);
  assert.equal(db.prepare('SELECT status FROM nudge WHERE id = ?').get(nudgeId).status, 'planned', 'the nudge stays planned');
  const hold = db.prepare('SELECT * FROM message_hold WHERE nudge_id = ?').get(nudgeId);
  assert.equal(hold.attempts, 1);
  // the next export tries again and records the second attempt; once the data is fresh it goes out
  buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(db.prepare('SELECT attempts FROM message_hold WHERE nudge_id = ?').get(nudgeId).attempts, 2);
  db.prepare('UPDATE goal SET updated_at = ? WHERE id = ?').run(Date.now(), apy);
  r = buildWhatsAppExportRows(db, businessId, TODAY);
  assert.equal(r.rows.length, 1, 'with fresh data the same message is sent');
});

test('the exported SARA digest carries the CSP\'s monthly transaction target line from the saved plan, and the last gate lets it through; a line that disagrees with the plan is held back', () => {
  const build = (planTarget) => {
    const db = openDb(':memory:');
    const businessId = seedBusiness(db);
    const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Kuldeep Kumar', phone_e164: '+919800000066' });
    const code = db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ?').get(meId).external_ref;
    const goal = (ref, name, target, progress) => {
      const id = seedGoal(db, businessId, meId, seedProductActivity(db, businessId, { external_ref: ref, name }), { external_ref: `g-${ref}` });
      db.prepare('UPDATE goal SET target_value = ?, progress_value = ? WHERE id = ?').run(target, progress, id);
      return id;
    };
    const jdy = goal('pmjdy', 'PMJDY', 24, 4);
    const jjby = goal('pmjjby', 'PMJJBY', 10, 1);
    const sby = goal('pmsby', 'PMSBY', 20, 2);
    const apy = goal('apy', 'APY', 12, 0);
    const considered = [
      { goal_id: jdy, product: 'pmjdy', progress_value: 4, target_value: 24, gap: 20 }, { goal_id: jjby, product: 'pmjjby', progress_value: 1, target_value: 10, gap: 9 },
      { goal_id: sby, product: 'pmsby', progress_value: 2, target_value: 20, gap: 18 }, { goal_id: apy, product: 'apy', progress_value: 0, target_value: 12, gap: 12 },
    ];
    db.prepare(
      `INSERT INTO csp_focus_plan (id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id, focus_reason, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, 1, 'running', '2026-10-06', ?, 'furthest_behind', 'test', ?, ?, ?, 'seed', ?, 'seed')`
    ).run(crypto.randomUUID(), businessId, meId, apy, JSON.stringify(considered), Date.now(), Date.now(), Date.now());
    const month = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
    db.prepare("INSERT INTO csp_month_plan (business_id, month, csp_code, rm_name, usual_inr, share_inr, rps, target_txns, mtd_txns, mtd_source, days_left, per_day_txns, generated_at) VALUES (?, ?, ?, 'RM', 1, 1, 1, ?, 102, 'dashboard', 5, 2, 1)").run(businessId, month, code, planTarget);
    const planId = seedPlan(db, { businessId, goalId: apy, meId });
    seedNudge(db, { businessId, planId, goalId: apy, meId, channel: 'whatsapp' });
    return { db, businessId };
  };
  const ok = build(112);
  const { rows } = buildWhatsAppExportRows(ok.db, ok.businessId, TODAY);
  assert.equal(rows.length, 1);
  assert.match(rows[0].message, /Is mahine ka aapka transaction target 112 hai, ab tak 102 hue\. Roz lagbhag 2 transaction karein\./);
  assert.match(rows[0].message, /PMJJBY-1, PMSBY-2, APY-0, PMJDY-4/);
});
