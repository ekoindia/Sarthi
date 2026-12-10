'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const {
  runInactivityControl,
  checkNewCheckpoint,
  highestNewCheckpoint,
  escalationTargetsFor,
  CHECKPOINTS,
  ESCALATION_THRESHOLD_DAYS,
  listActiveCspsWithLastActivity,
  escalate,
  fetchEscalationContacts,
  toWhatsAppNumber,
} = require('../runner');

const DAY_MS = 24 * 60 * 60 * 1000;

function isoDateDaysAgo(daysAgo, now = Date.now()) {
  return new Date(now - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

// A real progress_event ('delta', nonzero — the simplest real-activity
// shape) dated `daysAgo` days ago. This is what listActiveCspsWithLastActivity
// actually reads now (a real ledger entry, not goal.progress_updated_at,
// which Sheet Sync touches for every CSP on every daily sync regardless of
// real activity — see runner.js's header for the incident this replaced).
function seedRealActivity(db, { businessId, goalId, meId, daysAgo, now = Date.now(), value = 1, valueKind = 'delta' }) {
  const id = crypto.randomUUID();
  const at = now - daysAgo * DAY_MS;
  db.prepare(
    `INSERT INTO progress_event (
      id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind,
      unit, period_key, source, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inr', 'lifetime', 'system_feed', ?, 'seed', ?, 'seed')`
  ).run(id, businessId, goalId, meId, isoDateDaysAgo(daysAgo, now), at, value, valueKind, at, at);
  return id;
}

function setup(db, { email = 'partner@example.com', optIn = true } = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { email });
  if (optIn) db.prepare('UPDATE micro_entrepreneur SET email_opt_in = 1 WHERE id = ?').run(meId);
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  return { businessId, meId, paId, goalId };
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

test('a repeated, unchanged sync-sourced reading is never mistaken for real activity', () => {
  // The exact bug found live: Sheet Sync re-writes the SAME absolute value
  // every day for a CSP doing nothing new — that must not look "active".
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 40, now, value: 500, valueKind: 'absolute' });
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 20, now, value: 500, valueKind: 'absolute' }); // unchanged
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 1, now, value: 500, valueKind: 'absolute' }); // still unchanged, "today"

  const rows = listActiveCspsWithLastActivity(db, businessId);
  assert.equal(rows.length, 1);
  // Real last activity is 40 days ago (the first reading), not 1 day ago —
  // the two later re-syncs reported no real change.
  assert.equal(rows[0].last_real_activity_on, isoDateDaysAgo(40, now));
});

test('an absolute reading that actually changes IS real activity, at the date it changed', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 40, now, value: 500, valueKind: 'absolute' });
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 5, now, value: 620, valueKind: 'absolute' }); // real growth

  const rows = listActiveCspsWithLastActivity(db, businessId);
  assert.equal(rows[0].last_real_activity_on, isoDateDaysAgo(5, now));
});

// The CSP-facing checkpoint email itself no longer sends from
// runInactivityControl — per 2026-09-07's real Plan-pipeline unification
// (see runner.js's own header), it's sent through agent_plan/nudge instead
// (covered by plannerSaraEric.test.js and nudgeSender's emailTemplate/runner
// tests). What runInactivityControl still owns, synchronously, is
// advancing csp_inactivity_state — verified directly here.
test('a CSP inactive for exactly 3 real days advances the checkpoint state pointer to 3', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 3, now });

  const result = await runInactivityControl(db, businessId, { now, sender: fakeSender() });

  assert.equal(result.checked, 1);
  const state = db.prepare('SELECT * FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(state.last_checkpoint_days, 3);
  // No CSP-facing send/audit row here anymore — that's the Plan pipeline's job now.
  assert.equal(db.prepare('SELECT * FROM csp_inactivity_action').all().length, 0);
});

test('a CSP with real activity just 1 day ago is not checkpointed at all', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 1, now });

  const result = await runInactivityControl(db, businessId, { now, sender: fakeSender() });

  assert.equal(result.checked, 1);
  assert.equal(db.prepare('SELECT * FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId), undefined);
});

test('the same checkpoint is never advanced twice for one inactivity episode', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 7, now });

  await runInactivityControl(db, businessId, { now, sender: fakeSender() });
  const afterFirst = db.prepare('SELECT last_checkpoint_days, updated_at FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(afterFirst.last_checkpoint_days, 7);

  const second = await runInactivityControl(db, businessId, { now, sender: fakeSender() });
  const afterSecond = db.prepare('SELECT last_checkpoint_days, updated_at FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(afterSecond.last_checkpoint_days, 7);
  assert.equal(afterSecond.updated_at, afterFirst.updated_at, 'state untouched on the second run — nothing new to checkpoint');
  assert.equal(second.escalated, 0, 'no repeat escalation either');
});

test('a CSP whose real activity resumes has their checkpoint cleared, re-arming the ladder for the next episode', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 10, now });

  const sender = fakeSender();
  await runInactivityControl(db, businessId, { now, sender });
  assert.equal(db.prepare('SELECT last_checkpoint_days FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId).last_checkpoint_days, 7);

  // Real new activity today.
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 0, now, value: 2 });
  const result = await runInactivityControl(db, businessId, { now, sender });
  assert.equal(result.rearmed, 1);
  assert.equal(db.prepare('SELECT last_checkpoint_days FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId).last_checkpoint_days, null);
});

test('a checkpoint at or past the 5-day escalation threshold advances state AND fires a real escalation', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  const result = await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: new Map() });

  assert.equal(result.escalated, 1);
  const state = db.prepare('SELECT last_checkpoint_days FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(state.last_checkpoint_days, 5);
  const esc = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(esc.checkpoint_days, 5);
  assert.equal(esc.escalated_to, 'dc');
});

// Contact-availability/consent skipping for the CSP-facing message is no
// longer this module's concern — it's now handled generically by the whole
// Nudge pipeline (jobs/nudgeSender/runner.js#getRecipientAddress marks a
// Nudge with no contact address send_failed; channel-consent is checked
// upstream in the Goal-planning gate, same as every other Nudge, SARA's and
// Eric's included — neither of those is tested at this layer either).

test('highestNewCheckpoint only ever returns one tier, never backfills the whole ladder in one run', () => {
  assert.equal(highestNewCheckpoint(10, null), 7);
  assert.equal(highestNewCheckpoint(10, 5), 7);
  assert.equal(highestNewCheckpoint(10, 7), null);
  assert.equal(highestNewCheckpoint(4, null), 3);
  assert.deepEqual(CHECKPOINTS, [3, 5, 7]);
});

test('escalationTargetsFor: 3 days is CSP-only (no escalation), 5 days is DC only, 7 days is DC and RM together', () => {
  assert.deepEqual(escalationTargetsFor(3), []);
  assert.deepEqual(escalationTargetsFor(5), ['dc']);
  assert.deepEqual(escalationTargetsFor(7), ['dc', 'rm']);
  assert.equal(ESCALATION_THRESHOLD_DAYS, 5);
});

test('a CSP with an active Goal but zero progress_event history is skipped — no real data to judge inactivity against', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);

  const result = await runInactivityControl(db, businessId, { sender: fakeSender() });
  assert.equal(result.checked, 0);
});

// checkNewCheckpoint — the read-only, per-ME version of the same
// checkpoint-crossing logic, added for planner.js's Plan preview and
// nudgeSender/emailTemplate.js's real-send content builder to share
// (2026-09-07's Plan-pipeline unification). Never mutates csp_inactivity_state.
test('checkNewCheckpoint returns null for a CSP with no real activity history at all', () => {
  const db = openDb(':memory:');
  const { meId } = setup(db);
  assert.equal(checkNewCheckpoint(db, meId, Date.now()), null);
});

test('checkNewCheckpoint returns null when real activity is too recent to cross the first checkpoint', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 1, now });
  assert.equal(checkNewCheckpoint(db, meId, now), null);
});

test('checkNewCheckpoint returns the real checkpoint crossed, without touching csp_inactivity_state', () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  const result = checkNewCheckpoint(db, meId, now);
  assert.deepEqual(result, { daysInactive: 6, checkpointDays: 5 });
  assert.equal(db.prepare('SELECT * FROM csp_inactivity_state WHERE micro_entrepreneur_id = ?').get(meId), undefined, 'read-only — no state row written');
});

test('checkNewCheckpoint returns null once already checkpointed at this tier or higher', async () => {
  const db = openDb(':memory:');
  const { businessId, meId, goalId } = setup(db);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: new Map() }); // advances state to 5
  assert.equal(checkNewCheckpoint(db, meId, now), null, 'same day, same checkpoint — nothing new');
});

// Real DC/RM escalation (2026-08-27): "it checks inactivity and send
// messages accordingly to them then dc and then to rm if they are not
// doing [anything about it]" — see runner.js's header for the real
// Calling-Sheet contact fields this reads from. `escalationContacts` is a
// plain Map override so these tests never touch a live Google Sheet.

function contactsMap(entries) {
  return new Map(Object.entries(entries));
}

test('the 5-day checkpoint escalates to the DC (District Coordinator) only, not the RM', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'CSP-001' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  const contacts = contactsMap({
    'CSP-001': { dcName: 'Ravi DC', dcEmail: 'ravi.dc@example.com', dcMobile: '9000000001', rmName: 'Meena RM', rmEmail: 'meena.rm@example.com', rmMobile: '9000000002' },
  });

  await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: contacts });

  const escRows = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ?').all(meId);
  assert.equal(escRows.length, 1, 'exactly one escalation — DC only, not RM');
  assert.equal(escRows[0].checkpoint_days, 5);
  assert.equal(escRows[0].escalated_to, 'dc');
  assert.equal(escRows[0].contact_email, 'ravi.dc@example.com');
  assert.equal(escRows[0].action, 'messaged');
});

test('the 7-day checkpoint escalates to BOTH the DC and the RM, as two separate real rows', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'CSP-002' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 8, now });

  const contacts = contactsMap({
    'CSP-002': { dcName: 'Ravi DC', dcEmail: 'ravi.dc@example.com', rmName: 'Meena RM', rmEmail: 'meena.rm@example.com', dcMobile: '9000000001', rmMobile: '9000000002' },
  });

  await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: contacts });

  const escRows = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ? ORDER BY escalated_to').all(meId);
  assert.equal(escRows.length, 2, 'both DC and RM get their own real row');
  assert.equal(escRows[0].escalated_to, 'dc');
  assert.equal(escRows[0].checkpoint_days, 7);
  assert.equal(escRows[0].contact_email, 'ravi.dc@example.com');
  assert.equal(escRows[1].escalated_to, 'rm');
  assert.equal(escRows[1].checkpoint_days, 7);
  assert.equal(escRows[1].contact_email, 'meena.rm@example.com');
});

test('a real DC/RM contact missing from the sheet (blank cell) is recorded as skipped, never guessed at', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'CSP-003' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  const contacts = contactsMap({ 'CSP-003': { dcName: null, dcEmail: null, rmName: null, rmEmail: null } });

  await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: contacts });

  const esc = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(esc.action, 'skipped_no_contact');
});

test('a CSP with no row at all in the escalation contacts map is recorded as skipped, not silently dropped', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'CSP-UNKNOWN' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 6, now });

  await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: new Map() });

  const esc = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(esc.action, 'skipped_no_contact');
});

test('escalate() hands a WhatsApp alert to the sender for the DC (queued once, with the CSP and the days)', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Test CSP', external_ref: 'CSP-004' });
  const contacts = contactsMap({ 'CSP-004': { dcName: 'Ravi DC', dcMobile: '98765 43210' } });
  const args = { businessId, me: { me_id: meId, full_name: 'Test CSP', external_ref: 'CSP-004' }, daysInactive: 6, checkpointDays: 5, escalatedTo: 'dc', contacts, now: Date.now() };

  assert.equal(await escalate(db, args), 'messaged');
  assert.equal(await escalate(db, args), 'messaged'); // asked twice the same day: still one alert
  const rows = db.prepare('SELECT * FROM staff_alert').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mobile, '919876543210');
  assert.equal(rows[0].audience, 'dc');
  assert.equal(rows[0].status, 'queued');
  assert.equal(rows[0].csp_code, 'CSP-004');
  assert.equal(rows[0].days_inactive, 6);
});

test('escalate() with no mobile number is recorded as not sent, with the reason, and queues nothing', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Test CSP', external_ref: 'CSP-005' });
  const contacts = contactsMap({ 'CSP-005': { dcName: 'Ravi DC', dcEmail: 'ravi.dc@example.com' } });
  const action = await escalate(db, { businessId, me: { me_id: meId, full_name: 'Test CSP', external_ref: 'CSP-005' }, daysInactive: 6, checkpointDays: 5, escalatedTo: 'dc', contacts, now: Date.now() });
  assert.equal(action, 'skipped_no_contact');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_alert').get().n, 0);
  const esc = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ?').get(meId);
  assert.match(esc.detail, /no mobile number/);
});

test('toWhatsAppNumber accepts the usual ways a mobile is written and refuses the rest', () => {
  assert.equal(toWhatsAppNumber('9876543210'), '919876543210');
  assert.equal(toWhatsAppNumber('+91 98765-43210'), '919876543210');
  assert.equal(toWhatsAppNumber('09876543210'), '919876543210');
  assert.equal(toWhatsAppNumber('12345'), null);
  assert.equal(toWhatsAppNumber(null), null);
});

test('fetchEscalationContacts reads the DC and RM from the hierarchy', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const n = (id, level, name) => db.prepare("INSERT INTO org_node (id, business_id, level, key, name, status, synced_at) VALUES (?, ?, ?, ?, ?, 'active', 1)").run(id, businessId, level, name, name);
  n('dc1', 'dc', 'Ravi'); n('rm1', 'rm', 'Meena');
  db.prepare("INSERT INTO org_contact (business_id, node_id, role, name, email, mobile) VALUES (?, 'dc1', 'dc', 'Ravi', 'r@x.in', '9000000001')").run(businessId);
  db.prepare("INSERT INTO org_contact (business_id, node_id, role, name, email, mobile) VALUES (?, 'rm1', 'rm', 'Meena', NULL, '9000000002')").run(businessId);
  db.prepare('INSERT INTO csp_org (business_id, csp_code, rm_id, dc_id, synced_at) VALUES (?, ?, ?, ?, 1)').run(businessId, 'C1', 'rm1', 'dc1');
  const m = await fetchEscalationContacts(db, businessId);
  assert.deepEqual(m.get('C1'), { dcName: 'Ravi', dcEmail: 'r@x.in', dcMobile: '9000000001', rmName: 'Meena', rmEmail: null, rmMobile: '9000000002' });
});

test('the WhatsApp export carries a queued DC alert once, as shape eyes_escalation, and recovers it if the file was lost', async () => {
  const whatsappExport = require('../../../agent/whatsappExport');
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { full_name: 'Test CSP', external_ref: 'CSP-006' });
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  await escalate(db, { businessId, me: { me_id: meId, full_name: 'Test CSP', external_ref: 'CSP-006' }, daysInactive: 7, checkpointDays: 7, escalatedTo: 'rm', contacts: contactsMap({ 'CSP-006': { rmName: 'Meena', rmMobile: '9000000002' } }), now: Date.now() });

  const first = whatsappExport.buildWhatsAppExportRows(db, businessId, day).rows.filter((r) => r.shape === 'eyes_escalation');
  assert.equal(first.length, 1);
  assert.equal(first[0].phone, '919000000002');
  assert.equal(first[0].name, 'Meena');
  assert.equal(first[0].meta.cspCode, 'CSP-006');
  assert.equal(first[0].meta.daysInactive, 7);

  const second = whatsappExport.buildWhatsAppExportRows(db, businessId, day).rows.filter((r) => r.shape === 'eyes_escalation');
  assert.equal(second.length, 0, 'claimed once, never twice');
  const recovered = whatsappExport.listAlreadyExportedRows(db, businessId, day).filter((r) => r.shape === 'eyes_escalation');
  assert.equal(recovered.length, 1, 'a lost file can be recovered');
});

test('fetchEscalationContacts returns an empty Map (never throws) when this business has no Sheet Sync configured', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const contacts = await fetchEscalationContacts(db, businessId);
  assert.equal(contacts.size, 0);
});

test('a CSP inactive but NOT past the 5-day escalation threshold gets no escalation row at all', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: 'CSP-005' });
  const paId = seedProductActivity(db, businessId);
  const goalId = seedGoal(db, businessId, meId, paId);
  const now = Date.now();
  seedRealActivity(db, { businessId, goalId, meId, daysAgo: 3, now });

  await runInactivityControl(db, businessId, { now, sender: fakeSender(), escalationContacts: new Map() });

  const esc = db.prepare('SELECT * FROM csp_inactivity_escalation WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(esc, undefined);
});
