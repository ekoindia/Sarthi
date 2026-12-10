'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('../../../entities/jobs/__tests__/helpers');
const { create: createWhatsAppTemplate } = require('../../../entities/whatsappTemplates/repository');
const {
  runFocusDigest,
  buildSchemeSummary,
  loadVariantStats,
  isoDayKey,
  TEMPLATE_NAME,
} = require('../runner');
const { VARIANTS_BY_KEY } = require('../variants');

// Never explores (always above EXPLORE_RATE) — with empty/tied stats,
// pickVariant's strict `>` comparison keeps the FIRST variant, so this
// makes variant selection deterministic for content assertions.
const NEVER_EXPLORE = () => 0.99;

function seedGoalMinimal(db, { businessId, meId, paId, targetValue, progressValue }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO goal (
      id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title,
      goal_type, metric, target_value, unit, direction, period, starts_on, status,
      current_period_start, current_period_end, progress_value, progress_pct, pace_status,
      progress_updated_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, 'Scheme target', 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2020-01-01', 'active', '2026-08-01', '2026-08-31', ?, 0, 'on_track', ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, `G-${id.slice(0, 8)}`, meId, paId, targetValue, progressValue, now, now, now);
  return id;
}

function seedFocusPlan(db, { businessId, meId, focusGoalId, considered, focusReason = 'furthest_behind' }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(
    `INSERT INTO csp_focus_plan (
      id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id,
      focus_reason, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by
    ) VALUES (?, ?, ?, 1, 'running', '2026-08-24', ?, ?, 'test rationale', ?, ?, ?, 'seed', ?, 'seed')`
  ).run(id, businessId, meId, focusGoalId, focusReason, JSON.stringify(considered), now, now, now);
  return id;
}

function registerTemplate(db, businessId) {
  return createWhatsAppTemplate(
    db,
    { name: TEMPLATE_NAME, template_id: '1790740', variables: ['CSP Name', 'Scheme Summary'] },
    businessId,
    'test'
  );
}

function setup(db, { phone = '+919800000001', optIn = true } = {}) {
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { phone_e164: phone });
  if (optIn) db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1 WHERE id = ?').run(meId);

  const pmjjbyPaId = seedProductActivity(db, businessId, { external_ref: 'pmjjby', name: 'PMJJBY', kind: 'activity' });
  const pmsbyPaId = seedProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY', kind: 'activity' });
  const apyPaId = seedProductActivity(db, businessId, { external_ref: 'apy', name: 'APY', kind: 'activity' });
  const pmjdyPaId = seedProductActivity(db, businessId, { external_ref: 'pmjdy', name: 'PMJDY', kind: 'activity' });

  const pmjjbyGoal = seedGoalMinimal(db, { businessId, meId, paId: pmjjbyPaId, targetValue: 5, progressValue: 2 });
  const pmsbyGoal = seedGoalMinimal(db, { businessId, meId, paId: pmsbyPaId, targetValue: 20, progressValue: 0 });
  const apyGoal = seedGoalMinimal(db, { businessId, meId, paId: apyPaId, targetValue: 12, progressValue: 0 });
  const pmjdyGoal = seedGoalMinimal(db, { businessId, meId, paId: pmjdyPaId, targetValue: 13, progressValue: 7 });

  const considered = [
    { goal_id: pmjjbyGoal, product: 'pmjjby', product_name: 'PMJJBY', progress_value: 2, target_value: 5, gap: 3 },
    { goal_id: pmsbyGoal, product: 'pmsby', product_name: 'PMSBY', progress_value: 0, target_value: 20, gap: 20 },
    { goal_id: apyGoal, product: 'apy', product_name: 'APY', progress_value: 0, target_value: 12, gap: 12 },
    { goal_id: pmjdyGoal, product: 'pmjdy', product_name: 'PMJDY', progress_value: 7, target_value: 13, gap: 6 },
  ];
  seedFocusPlan(db, { businessId, meId, focusGoalId: pmsbyGoal, considered });

  return { businessId, meId, considered };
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

const MONDAY = Date.UTC(2026, 7, 24, 8); // Aug 24, 2026 — any day works now, this is just a fixed reference point
const TUESDAY = Date.UTC(2026, 7, 25, 8);

test('isoDayKey renders a stable UTC calendar date', () => {
  assert.equal(isoDayKey(new Date(MONDAY)), '2026-08-24');
  assert.equal(isoDayKey(new Date(TUESDAY)), '2026-08-25');
});

test('the digest runs on ANY real day, not just a specific weekday — real user request: fully automatic, every day', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  registerTemplate(db, businessId);
  const result = await runFocusDigest(db, businessId, { now: TUESDAY, sender: fakeSender() });
  assert.equal(result.messaged, 1);
});

test('no registered template — a clear error, never a guessed send', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  const result = await runFocusDigest(db, businessId, { now: MONDAY, sender: fakeSender() });
  assert.match(result.error, /no WhatsApp template registered/);
});

test('a CSP whose current focus IS a DFS scheme gets the real digest with real numbers', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);

  const sender = fakeSender();
  const result = await runFocusDigest(db, businessId, { now: MONDAY, sender, rand: NEVER_EXPLORE });

  assert.equal(result.checked, 1);
  assert.equal(result.messaged, 1);
  assert.equal(sender.sent.length, 1);
  const [templateId, name, summary] = sender.sent[0].template.split('~');
  assert.equal(templateId, '1790740');
  assert.equal(name, 'Rekha Sharma');
  assert.match(summary, /PMJJBY-2/);
  assert.match(summary, /PMSBY-0/);
  assert.match(summary, /Aaj ka focus: Pradhan Mantri Jan Dhan Yojana mein abhi 6 enrollment baki hain/, 'Monday is PMJDY day');
  assert.ok(!summary.includes('\n'), 'the value actually sent must have no newlines — Meta rejects them in template params');

  const action = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.action, 'messaged');
  assert.equal(action.focus_product, 'pmjdy', 'what was actually talked about is what is recorded');
  assert.equal(action.day_key, '2026-08-24');
  assert.ok(action.variant_key, 'a real variant must be recorded on every send');
  assert.equal(action.progress_value_at_send, 7, 'the PMJDY count at send');
});

test('buildSchemeSummary keeps real newlines for the audit-log rendering, and uses the given variant\'s real wording', () => {
  const considered = [
    { goal_id: 'g1', product: 'pmsby', progress_value: 0, target_value: 20, gap: 20 },
  ];
  const variant = VARIANTS_BY_KEY.v3;
  const summary = buildSchemeSummary(considered, considered[0], variant);
  assert.ok(summary.includes('\n'));
  assert.match(summary, /PMSBY-0/);
  assert.match(summary, /Aaj ka focus: Pradhan Mantri Suraksha Bima Yojana mein abhi 20 enrollment baki hain/);
  assert.ok(summary.includes(variant.encouragement));
});

test('a CSP whose current focus is NOT a DFS scheme (e.g. Eric-territory) is skipped, not messaged about the wrong thing', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { phone_e164: '+919800000002' });
  db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1 WHERE id = ?').run(meId);
  registerTemplate(db, businessId);

  const loginPaId = seedProductActivity(db, businessId, { external_ref: 'login-days', name: 'Login Days', kind: 'activity' });
  const loginGoal = seedGoalMinimal(db, { businessId, meId, paId: loginPaId, targetValue: 21, progressValue: 5 });
  seedFocusPlan(db, {
    businessId,
    meId,
    focusGoalId: loginGoal,
    considered: [{ goal_id: loginGoal, product: 'login-days', progress_value: 5, target_value: 21, gap: 16 }],
  });

  const sender = fakeSender();
  const result = await runFocusDigest(db, businessId, { now: MONDAY, sender });
  assert.equal(result.not_scheme_focus, 1);
  assert.equal(result.messaged, 0);
  assert.equal(sender.sent.length, 0);
});

test('the same CSP is never messaged twice on the same real day, even if the job ticks again', async () => {
  const db = openDb(':memory:');
  const { businessId } = setup(db);
  registerTemplate(db, businessId);

  const sender = fakeSender();
  const first = await runFocusDigest(db, businessId, { now: MONDAY, sender });
  assert.equal(first.messaged, 1);

  const second = await runFocusDigest(db, businessId, { now: MONDAY + 3600_000, sender });
  assert.equal(second.messaged, 0);
  assert.equal(second.already_actioned, 1);
  assert.equal(sender.sent.length, 1);
});

test('the SAME CSP is messaged again automatically the very next real day, with that day\'s fresh real numbers — no manual re-trigger needed', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);

  const sender = fakeSender();
  await runFocusDigest(db, businessId, { now: MONDAY, sender, rand: NEVER_EXPLORE });

  // Real progress moved overnight (e.g. a fresh Sheet Sync run) — the next
  // day's send must reflect the NEW numbers, not repeat yesterday's.
  db.prepare('UPDATE goal SET progress_value = 5 WHERE micro_entrepreneur_id = ? AND target_value = 20').run(meId);
  const updatedConsidered = db.prepare('SELECT considered FROM csp_focus_plan WHERE micro_entrepreneur_id = ?').get(meId);
  const considered = JSON.parse(updatedConsidered.considered).map((c) => (c.product === 'pmsby' ? { ...c, progress_value: 5, gap: 15 } : c));
  db.prepare('UPDATE csp_focus_plan SET considered = ? WHERE micro_entrepreneur_id = ?').run(JSON.stringify(considered), meId);

  const result = await runFocusDigest(db, businessId, { now: TUESDAY, sender, rand: NEVER_EXPLORE });
  assert.equal(result.messaged, 1);
  assert.equal(sender.sent.length, 2);
  const [, , tuesdaySummary] = sender.sent[1].template.split('~');
  assert.match(tuesdaySummary, /PMSBY-5/);
  assert.match(tuesdaySummary, /Aaj ka focus: Pradhan Mantri Jeevan Jyoti Bima Yojana mein abhi 3 enrollment baki hain/, 'Tuesday is PMJJBY day');

  const actions = db.prepare('SELECT day_key FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ? ORDER BY day_key').all(meId);
  assert.deepEqual(actions.map((a) => a.day_key), ['2026-08-24', '2026-08-25']);
});

test('the real learning loop: progress increasing since the last send credits that PRIOR send\'s variant as "progressed"', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);

  const sender = fakeSender();
  await runFocusDigest(db, businessId, { now: MONDAY, sender, rand: NEVER_EXPLORE });
  const mondayAction = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(mondayAction.progress_value_at_send, 7);

  // Real progress increased since Monday's send on the scheme Monday's message was about (PMJDY): the LIVE goal moved (the copy saved in the focus plan is not what is read).
  db.prepare('UPDATE goal SET progress_value = 10 WHERE micro_entrepreneur_id = ? AND target_value = 13').run(meId);

  await runFocusDigest(db, businessId, { now: TUESDAY, sender, rand: NEVER_EXPLORE });

  const stats = loadVariantStats(db, businessId);
  assert.equal(stats[mondayAction.variant_key].progressed, 1, "Monday's variant must be credited with the real progress increase");
});

test('the real learning loop: progress NOT increasing since the last send does NOT credit that variant, and the bandit adapts away from it', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);

  const sender = fakeSender();
  await runFocusDigest(db, businessId, { now: MONDAY, sender, rand: NEVER_EXPLORE });
  const mondayAction = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);

  // No real change in progress since Monday — Monday's variant now scores
  // BELOW an untried variant's Laplace baseline (1/3 vs 1/2), so the
  // real greedy pick correctly moves away from it on Tuesday.
  await runFocusDigest(db, businessId, { now: TUESDAY, sender, rand: NEVER_EXPLORE });
  const tuesdayAction = db
    .prepare("SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ? AND day_key = '2026-08-25'")
    .get(meId);

  const stats = loadVariantStats(db, businessId);
  assert.equal(stats[mondayAction.variant_key].progressed, 0);
  assert.notEqual(tuesdayAction.variant_key, mondayAction.variant_key, 'an underperforming variant is correctly not repeated');
});

test('a CSP with no phone on file is recorded as skipped, never silently dropped', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId);
  db.prepare('UPDATE micro_entrepreneur SET phone_e164 = NULL, whatsapp_opt_in = 1 WHERE id = ?').run(meId);
  registerTemplate(db, businessId);

  const pmsbyPaId = seedProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY', kind: 'activity' });
  const goalId = seedGoalMinimal(db, { businessId, meId, paId: pmsbyPaId, targetValue: 20, progressValue: 0 });
  seedFocusPlan(db, {
    businessId,
    meId,
    focusGoalId: goalId,
    considered: [{ goal_id: goalId, product: 'pmsby', progress_value: 0, target_value: 20, gap: 20 }],
  });

  const result = await runFocusDigest(db, businessId, { now: MONDAY, sender: fakeSender() });
  assert.equal(result.skipped, 1);
  const action = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.action, 'skipped_no_contact');
});

test('a CSP with no WhatsApp consent is recorded as skipped for that reason specifically', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db, { optIn: false });
  registerTemplate(db, businessId);

  const result = await runFocusDigest(db, businessId, { now: MONDAY, sender: fakeSender() });
  assert.equal(result.skipped, 1);
  const action = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.action, 'skipped_no_consent');
});

test('a real send failure is recorded as send_failed with the real error, not silently swallowed', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);

  const result = await runFocusDigest(db, businessId, { now: MONDAY, sender: fakeSender({ throwOnSend: 'goinfinito rejected the message' }) });
  assert.equal(result.failed, 1);
  const action = db.prepare('SELECT * FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ?').get(meId);
  assert.equal(action.action, 'send_failed');
  assert.equal(action.detail, 'goinfinito rejected the message');
});

test('with a monthly plan saved, the scheme message carries the CSP\'s transaction target line, on one line like the rest; without it, or switched off, the message is what it was', async () => {
  const businessSettings = require('../../../businessSettings/store');
  const send = async (db, businessId) => {
    registerTemplate(db, businessId);
    const sender = fakeSender();
    await runFocusDigest(db, businessId, { now: MONDAY, sender, rand: NEVER_EXPLORE });
    return sender.sent.length ? sender.sent[0].template.split('~')[2] : null;
  };
  const mk = () => {
    const db = openDb(':memory:');
    const s = setup(db);
    const code = db.prepare('SELECT external_ref FROM micro_entrepreneur WHERE id = ?').get(s.meId).external_ref;
    db.prepare("INSERT INTO csp_month_plan (business_id, month, csp_code, rm_name, usual_inr, share_inr, rps, target_txns, mtd_txns, mtd_source, days_left, per_day_txns, generated_at) VALUES (?, '2026-08', ?, 'RM', 1, 1, 1, 112, 102, 'dashboard', 5, 2, 1)").run(s.businessId, code);
    return { db, businessId: s.businessId };
  };
  const a = mk();
  const withLine = await send(a.db, a.businessId);
  assert.match(withLine, /(Is mahine ab tak: PMJJBY-2, PMSBY-0, APY-0, PMJDY-7 enrolment hue hain|Ab tak ka hisaab: PMJJBY-2, PMSBY-0, APY-0, PMJDY-7|Aapki is mahine ki progress: PMJJBY-2, PMSBY-0, APY-0, PMJDY-7)\. Is mahine ka aapka transaction target 112 hai, ab tak 102 hue\. Roz lagbhag 2 transaction karein\. Aaj ka focus:/);
  assert.ok(!withLine.includes('\n'));
  const b = mk();
  businessSettings.set(b.db, b.businessId, { month_plan_in_digest: false }, 'op');
  assert.ok(!/transaction target/.test(await send(b.db, b.businessId)), 'switched off');
  const c = openDb(':memory:');
  const s = setup(c);
  assert.ok(!/transaction target/.test(await send(c, s.businessId)), 'no plan saved');
});


const DAY = (n) => Date.UTC(2026, 7, 24 + n, 8); // 0 = Monday 24 Aug 2026 ... 6 = Sunday 30 Aug

test('the message is different on every day of the week: a different scheme of the day, and a closing line that is never the one from the day before', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);
  const sender = fakeSender();
  for (let i = 0; i < 7; i += 1) await runFocusDigest(db, businessId, { now: DAY(i), sender, rand: NEVER_EXPLORE });
  const msgs = sender.sent.map((x) => x.template.split('~')[2]);
  assert.equal(msgs.length, 7);
  assert.equal(new Set(msgs).size, 7, 'no two days read the same');
  assert.match(msgs[0], /Jan Dhan Yojana mein abhi 6/, 'Monday is PMJDY day');
  assert.match(msgs[1], /Jeevan Jyoti Bima Yojana mein abhi 3/, 'Tuesday is PMJJBY day');
  assert.match(msgs[3], /Suraksha Bima Yojana mein abhi 20/, 'Thursday is PMSBY day');
  assert.match(msgs[2], /Atal Pension Yojana mein abhi 12 enrollment baki hain/, 'Wednesday is APY day');
  assert.match(msgs[4], /Suraksha Bima Yojana mein abhi 20/, 'Friday: the scheme furthest behind');
  const variants = db.prepare('SELECT variant_key FROM csp_focus_digest_action WHERE micro_entrepreneur_id = ? ORDER BY day_key').all(meId).map((r) => r.variant_key);
  for (let i = 1; i < variants.length; i += 1) assert.notEqual(variants[i], variants[i - 1], 'the closing line is never repeated two days running');
});

test('when the count on yesterday\'s scheme has gone up, today\'s message says so with the real number', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);
  const sender = fakeSender();
  await runFocusDigest(db, businessId, { now: DAY(0), sender, rand: NEVER_EXPLORE }); // Monday: PMJDY at 7
  db.prepare('UPDATE goal SET progress_value = 10 WHERE micro_entrepreneur_id = ? AND target_value = 13').run(meId);
  await runFocusDigest(db, businessId, { now: DAY(1), sender, rand: NEVER_EXPLORE });
  assert.match(sender.sent[1].template.split('~')[2], /Pichhle message ke baad PMJDY mein 3 naye enrolment hue/);
  await runFocusDigest(db, businessId, { now: DAY(2), sender, rand: NEVER_EXPLORE }); // Tuesday's scheme did not move: nothing is claimed
  assert.ok(!/Pichhle message ke baad/.test(sender.sent[2].template.split('~')[2]));
});

test('a scheme with nothing left to do is never the scheme of the day: the CSP gets the planner\'s focus instead', async () => {
  const db = openDb(':memory:');
  const { businessId, meId } = setup(db);
  registerTemplate(db, businessId);
  db.prepare('UPDATE goal SET progress_value = 5 WHERE micro_entrepreneur_id = ? AND target_value = 5').run(meId); // PMJJBY done
  const sender = fakeSender();
  await runFocusDigest(db, businessId, { now: DAY(1), sender, rand: NEVER_EXPLORE }); // Tuesday would be PMJJBY day
  assert.match(sender.sent[0].template.split('~')[2], /Suraksha Bima Yojana mein abhi 20 enrollment baki hain/);
});
