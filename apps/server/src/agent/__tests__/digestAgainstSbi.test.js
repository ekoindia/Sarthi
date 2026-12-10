'use strict';

// Real incident, 26 Oct 2026: a CSP with PMJJBY 8, PMSBY 5, APY 4 and PMJDY 2 enrolments in SBI's report was sent a digest saying 0 for all four,
// because his goals never got progress (the sheet row had no target and was skipped) and the gate only compared the message with those same goals.
// Another CSP was told "22 still needed" for PMJDY (real target 20, done 3: 17) because the digest used the agent's stretch target of 25.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity } = require('../../entities/jobs/__tests__/helpers');
const { verifyContent } = require('../messageVerifier');
const { freshenConsidered, buildSchemeSummary } = require('../../jobs/focusDigest/runner');
const { VARIANTS_BY_KEY } = require('../../jobs/focusDigest/variants');

const NOW = Date.parse('2026-10-26T06:00:00Z'); // the month label SBI uses for it is Oct-26

function seedScheme(db, businessId, meId, ref, { target, progress, stretch = null }) {
  const paId = seedProductActivity(db, businessId, { external_ref: ref, name: ref.toUpperCase(), kind: 'product' });
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, direction, period, starts_on, status,
                       current_period_start, current_period_end, progress_value, progress_pct, pace_status, progress_updated_at, created_at, created_by, updated_at, updated_by,
                       agent_target_value, agent_target_effective_period)
     VALUES (?, ?, ?, ?, ?, ?, 'monthly_recurring', 'txn_count', ?, 'count', 'increase', 'monthly', '2020-01-01', 'active', '2026-10-01', '2026-10-31', ?, 0, 'on_track', ?, ?, 'seed', ?, 'seed', ?, ?)`
  ).run(id, businessId, `G-${id.slice(0, 8)}`, meId, paId, ref.toUpperCase(), target, progress, NOW, NOW, NOW, stretch, stretch ? '2026-10' : null);
  return id;
}

function setup({ code = '1A850466' } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const meId = seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: 'Abhishek Anand' });
  return { db, businessId, meId, code };
}

const digest = (counts, gap) => `Is mahine ab tak: ${counts} enrolment hue hain.\n\nAaj ka focus: Pradhan Mantri Jan Dhan Yojana mein abhi ${gap} enrollment baki hain, aaj grahako ko pradhan mantri jan dhan yojana ki jankari dein.\n\nShubhkamnayein`;
const verify = (db, meId, text) => verifyContent(db, { me: { id: meId }, goal: null, content: { shape: 'sara_digest', text, focusDigestMeta: { focusProduct: 'pmjdy' } }, now: NOW });

test('a digest that tells a CSP fewer enrolments than SBI already shows is held back, even when it matches his own (wrong) goals', () => {
  const { db, businessId, meId, code } = setup();
  for (const ref of ['pmjjby', 'pmsby', 'apy', 'pmjdy']) seedScheme(db, businessId, meId, ref, { target: 5, progress: 0 }); // goals stuck at 0
  db.prepare("INSERT INTO src_month_actual (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, 'Oct-26', 8, 5, 2, 4)").run(businessId, code);
  const r = verify(db, meId, digest('PMJJBY-0, PMSBY-0, APY-0, PMJDY-0', 5));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /PMJJBY says 0, SBI's report shows 8/.test(p)), r.problems.join(' | '));
  assert.ok(r.problems.some((p) => /PMJDY says 0, SBI's report shows 2/.test(p)));
});

test('a digest that agrees with SBI passes, and so does one when SBI has nothing for the CSP', () => {
  const { db, businessId, meId, code } = setup();
  for (const [ref, progress] of [['pmjjby', 8], ['pmsby', 5], ['apy', 4], ['pmjdy', 2]]) seedScheme(db, businessId, meId, ref, { target: 5, progress });
  const text = digest('PMJJBY-8, PMSBY-5, APY-4, PMJDY-2', 3);
  assert.equal(verify(db, meId, text).ok, true, 'no SBI row: nothing to compare with, the goal check alone applies');
  db.prepare("INSERT INTO src_month_actual (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, ?, 'Oct-26', 8, 5, 2, 4)").run(businessId, code);
  assert.equal(verify(db, meId, text).ok, true);
});

test('the remaining count is the real target minus what is done, never the stretch target', () => {
  const { db, businessId, meId } = setup({ code: '1A850473' });
  seedScheme(db, businessId, meId, 'pmjdy', { target: 20, progress: 3, stretch: 25 });
  assert.equal(verify(db, meId, digest('PMJDY-3', 22)).ok, false, '22 is measured against the stretch target of 25');
  assert.equal(verify(db, meId, digest('PMJDY-3', 17)).ok, true, '20 - 3 = 17');
});

test('the digest builder fills in the real gap from the live goal, not the stretch target or the stale copy', () => {
  const { db, businessId, meId } = setup({ code: '1A850473' });
  const goalId = seedScheme(db, businessId, meId, 'pmjdy', { target: 20, progress: 3, stretch: 25 });
  const stale = [{ goal_id: goalId, product: 'pmjdy', progress_value: 1, target_value: 10, gap: 9 }];
  const [fresh] = freshenConsidered(db, stale);
  assert.equal(fresh.progress_value, 3);
  assert.equal(fresh.target_value, 20);
  assert.equal(fresh.gap, 17);
  const text = buildSchemeSummary([fresh], fresh, Object.values(VARIANTS_BY_KEY)[0]);
  assert.match(text, /PMJDY-3/);
  assert.match(text, /abhi 17 enrollment baki/);
});

test('the last gate checks the target and what is left in the words of a target message, so a stretch target cannot reach a CSP', () => {
  const { db, businessId, meId } = setup({ code: '1A850247' });
  const goalId = seedScheme(db, businessId, meId, 'pmsby', { target: 20, progress: 12, stretch: 25 });
  const check = (text) => verifyContent(db, { me: { id: meId }, goal: { id: goalId }, content: { shape: 'target_gap', text }, now: NOW });
  const wrong = check("You're 13 short of this 2026-10 25 PMSBY target with 5 day(s) left.");
  assert.equal(wrong.ok, false);
  assert.ok(wrong.problems.some((p) => /target says 25, the goal's target is 20/.test(p)), wrong.problems.join(' | '));
  assert.ok(wrong.problems.some((p) => /it says 13 short, the goal has 8 left/.test(p)));
  assert.equal(check("You're 8 short of this 2026-10 20 PMSBY target with 5 day(s) left.").ok, true);
  assert.equal(check("You've hit this period's 25 PMSBY target - great work.").ok, false);
  assert.equal(check("You've hit this period's 20 PMSBY target - great work.").ok, true);
  // a goal that lags SBI's own report: the message agrees with the goal but not with the truth, so it is held
  db.prepare("INSERT INTO src_month_actual (business_id, code, month, pmjjby, pmsby, pmjdy, apy) VALUES (?, '1A850247', 'Oct-26', 0, 17, 0, 0)").run(businessId);
  const lagging = check("You're 8 short of this 2026-10 20 PMSBY target with 5 day(s) left.");
  assert.equal(lagging.ok, false);
  assert.ok(lagging.problems.some((p) => /the goal has 12 done, SBI's report shows 17/.test(p)), lagging.problems.join(' | '));
});

test('the last gate checks the monthly target line against the saved plan and the dashboard database\'s count', () => {
  const { db, businessId, meId, code } = setup({ code: '1A850466' });
  seedScheme(db, businessId, meId, 'pmsby', { target: 20, progress: 5 });
  db.prepare("INSERT INTO csp_month_plan (business_id, month, csp_code, rm_name, usual_inr, share_inr, rps, target_txns, mtd_txns, mtd_source, days_left, per_day_txns, generated_at) VALUES (?, '2026-10', ?, 'RM', 1, 1, 1, 112, 102, 'dashboard', 6, 2, 1)").run(businessId, code);
  db.prepare("INSERT INTO src_month_actual (business_id, code, month, pmsby, txn_count) VALUES (?, ?, 'Oct-26', 5, 102)").run(businessId, code);
  const text = (line) => `Is mahine ab tak: PMSBY-5 enrolment hue hain.\n\n${line}\n\nAaj ka focus: Pradhan Mantri Suraksha Bima Yojana mein abhi 15 enrollment baki hain, aaj grahako ko pradhan mantri suraksha bima yojana ki jankari dein.\n\nShubhkamnayein`;
  const check = (line) => verifyContent(db, { me: { id: meId }, goal: null, content: { shape: 'sara_digest', text: text(line), focusDigestMeta: { focusProduct: 'pmsby' } }, now: NOW });
  assert.equal(check('Is mahine ka aapka transaction target 112 hai, ab tak 102 hue. Roz lagbhag 2 transaction karein.').ok, true);
  const wrongTarget = check('Is mahine ka aapka transaction target 140 hai, ab tak 102 hue. Roz lagbhag 2 transaction karein.');
  assert.ok(wrongTarget.problems.some((p) => /monthly target says 140, the plan has 112/.test(p)), wrongTarget.problems.join(' | '));
  assert.ok(check('Is mahine ka aapka transaction target 112 hai, ab tak 102 hue. Roz lagbhag 9 transaction karein.').problems.some((p) => /a day says 9, the plan has 2/.test(p)));
  const stale = check('Is mahine ka aapka transaction target 112 hai, ab tak 80 hue. Roz lagbhag 2 transaction karein.');
  assert.ok(stale.problems.some((p) => /it says 80 transactions done, the dashboard database has 102/.test(stale.problems.join(' | '))), 'what is done must be the dashboard\'s count');
  // with no plan for the CSP, a quoted target is held back
  db.prepare('DELETE FROM csp_month_plan').run();
  assert.ok(check('Is mahine ka aapka transaction target 112 hai, ab tak 102 hue. Roz lagbhag 2 transaction karein.').problems.some((p) => /has no plan/.test(p)));
  // and a message with no such line is judged as before
  assert.equal(verifyContent(db, { me: { id: meId }, goal: null, content: { shape: 'sara_digest', text: 'Is mahine ab tak: PMSBY-5 enrolment hue hain.\n\nAaj ka focus: Pradhan Mantri Suraksha Bima Yojana mein abhi 15 enrollment baki hain, aaj grahako ko x.', focusDigestMeta: { focusProduct: 'pmsby' } }, now: NOW }).ok, true);
});
