'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const catchment = require('..');
const capabilities = require('../../workspace/capabilities');

const NOW = Date.parse('2026-12-08T06:00:00Z'); // Tuesday 8 Dec, IST

function csp(db, b, ref, name, rm) {
  const id = seedMicroEntrepreneur(db, b, { external_ref: ref, full_name: name, phone_e164: `+91900000${ref.slice(-4).padStart(4, '0')}` });
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
}
function daily(db, b, code, perDay, days = 30, pmjdy = 0) {
  const ins = db.prepare('INSERT INTO src_daily (business_id, code, date, txn_count, pmjdy) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < days; i++) ins.run(b, code, new Date(Date.parse('2026-12-07') - i * 86400e3).toISOString().slice(0, 10), perDay, pmjdy);
}
function setup() {
  const db = openDb(':memory:');
  const b = seedBusiness(db);
  csp(db, b, 'W1', 'Weak One', 'Vandana');     // weak: 2 a day against a typical 20
  csp(db, b, 'S1', 'Strong One', 'Vandana');
  csp(db, b, 'S2', 'Strong Two', 'Shiwani');
  csp(db, b, 'S3', 'Strong Three', 'Shiwani');
  daily(db, b, 'W1', 2); daily(db, b, 'S1', 20, 30, 1); daily(db, b, 'S2', 22); daily(db, b, 'S3', 25);
  return { db, b };
}
const rows = [
  { our: 'S1', name: 'Ram Store', org: 'Airtel Payments Bank', village: 'Rampur', pincode: '201009', km: 1.2 },
  { our: 'W1', name: 'Shyam CSP', org: 'Canara Bank', village: 'Shyampur', pincode: '201010', km: 3.5 },
  { our: 'W1', name: 'Gita CSP', org: 'Fino', village: 'Gitapur', pincode: '201011', km: 0.8 },
  { our: 'W1', name: 'Gita CSP', org: 'Fino', village: 'Gitapur', pincode: '201011', km: 0.8 }, // the same place twice
  { our: 'XX9', name: 'Not ours', village: 'Nowhere', km: 1 },
];

test('weak means well below the typical CSP or closed most days', () => {
  assert.equal(catchment.standing({ txns: 5, days: 25 }, 100).group, 'weak');
  assert.equal(catchment.standing({ txns: 90, days: 10 }, 100).group, 'weak');
  assert.equal(catchment.standing({ txns: 90, days: 25 }, 100).group, 'strong');
  assert.equal(catchment.standing(undefined, 100).group, 'weak');
});

test('the schemes done least lately are pushed first', () => {
  assert.match(catchment.pushList({ pmjdy: 9, pmjjby: 0, pmsby: 3, apy: 1 }).en, /^Life insurance \(PMJJBY\), Pension \(APY\)/);
});

test('import: unknown codes and repeats are set aside; weak CSPs camp first, nearest place first; working days only', () => {
  const { db, b } = setup();
  const r = catchment.importAndPlan(db, b, rows, { by: 'test', nowMs: NOW, start: '2026-12-12', weeks: 2, perCspWeek: 1, perRmDay: 1 });
  assert.equal(r.saved, 3);
  assert.deepEqual(r.notMatched.map((n) => n.reason).sort(), ['not one of our CSP codes', 'same CSP and place already listed']);
  const camps = db.prepare('SELECT external_ref, camp_date, place, standing, rm_name FROM csp_camp WHERE business_id = ? ORDER BY camp_date, external_ref').all(b);
  assert.equal(camps.length, 3);
  // Sat 12 Dec: one camp per RM per day, and the weak CSP (W1, Vandana) goes before S1 (Vandana); its nearest place (0.8 km) first
  assert.deepEqual({ ...camps[0] }, { external_ref: 'W1', camp_date: '2026-12-12', place: 'Gitapur, 201011', standing: 'weak', rm_name: 'Vandana' });
  assert.ok(camps.every((c) => new Date(`${c.camp_date}T00:00:00Z`).getUTCDay() !== 0), 'never on a Sunday');
  // one camp per CSP per week: W1's second place is in the next week
  const w1 = camps.filter((c) => c.external_ref === 'W1').map((c) => c.camp_date);
  assert.equal(w1.length, 2);
  assert.ok(Date.parse(w1[1]) - Date.parse(w1[0]) >= 2 * 86400e3);
});

test('importing again replaces the list and the camps not yet held, and keeps the ones already done', () => {
  const { db, b } = setup();
  catchment.importAndPlan(db, b, rows, { by: 'test', nowMs: NOW, start: '2026-12-09' });
  const first = db.prepare("SELECT id FROM csp_camp WHERE business_id = ? AND external_ref = 'S1'").get(b);
  assert.deepEqual(catchment.recordCamp(db, b, 'Vandana', { id: first.id, status: 'done', accounts: 7, enrolments: 3 }), { ok: true });
  catchment.importAndPlan(db, b, rows.slice(1, 2), { by: 'test', nowMs: NOW, start: '2026-12-09' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM nearby_point WHERE business_id = ?').get(b).n, 1);
  const left = db.prepare('SELECT external_ref, status FROM csp_camp WHERE business_id = ? ORDER BY external_ref').all(b);
  assert.deepEqual(left.map((x) => ({ ...x })), [{ external_ref: 'S1', status: 'done' }, { external_ref: 'W1', status: 'planned' }]);
});

test('an RM sees today\'s camps and the next working day\'s, and records only their own', () => {
  const { db, b } = setup();
  catchment.importAndPlan(db, b, rows, { by: 'test', nowMs: NOW, start: '2026-12-12', weeks: 2, perCspWeek: 1, perRmDay: 1 });
  const fri = catchment.campsForRm(db, b, 'Vandana', '2026-12-11');
  assert.equal(fri.today.length, 0);
  assert.equal(fri.tomorrow.length, 1, 'Saturday\'s camp: call the CSP on Friday');
  assert.match(fri.tomorrow[0].task, /call the CSP today/);
  const sat = catchment.campsForRm(db, b, 'Vandana', '2026-12-12');
  assert.equal(sat.today[0].external_ref, 'W1');
  assert.equal(sat.today[0].csp_name, 'Weak One');
  assert.deepEqual(catchment.recordCamp(db, b, 'Shiwani', { id: sat.today[0].id, status: 'done', accounts: 4 }), { error: 'not found' }, 'another RM\'s camp');
  assert.deepEqual(catchment.recordCamp(db, b, 'Vandana', { id: sat.today[0].id, status: 'held' }), { error: 'bad status' });
  assert.deepEqual(catchment.recordCamp(db, b, 'Vandana', { id: sat.today[0].id, status: 'done', accounts: 4, enrolments: '2' }), { ok: true });
});

test('the Workspace agent can look it up: results, next camps, and weak CSPs still without a camp', () => {
  const { db, b } = setup();
  let s = catchment.summary(db, b, {}, NOW);
  assert.match(s.note, /No list of nearby CSPs/);
  catchment.importAndPlan(db, b, rows, { by: 'test', nowMs: NOW, start: '2026-12-09', coverage: [{ id: 'W1', district: 'Patna', status: 'Screened', pin: '800001', csps_5km: 12, csps_20km: 80, services_20km: 95, nearest_csp_km: 0.8 }] });
  const id = db.prepare("SELECT id FROM csp_camp WHERE business_id = ? AND external_ref = 'S1'").get(b).id;
  catchment.recordCamp(db, b, 'Vandana', { id, status: 'done', accounts: 6, enrolments: 2 });
  s = catchment.summary(db, b, {}, NOW);
  assert.equal(s.nearby_points, 3);
  assert.deepEqual(s.camp_results, { accounts: 6, enrolments: 2, camps_with_results: 1 });
  assert.match(s.how_to_grow, /camps in the area of a nearby CSP/);
  const one = catchment.summary(db, b, { csp: 'w1' }, NOW);
  assert.equal(one.points.length, 2);
  assert.equal(one.surroundings.csps_5km, 12);
  assert.equal(catchment.summary(db, b, { rm: 'shiwani' }, NOW).nearby_points, 0);
  // and through the Workspace tool itself
  assert.ok(capabilities.READ.some((t) => t.name === 'catchment'));
  const out = capabilities.execute({ db, nowMs: NOW }, 'catchment', {}, { business: { id: b } });
  assert.equal(out.result.nearby_points, 3);
  assert.match(out.step.detail, /3 nearby points/);
});

test('the WhatsApp reads in Hindi with the place, the PIN and whose point it is', () => {
  const m = catchment.message({ name: 'Asha', shop: 'Ram Store', pin: '201009', bank: 'Airtel Payments Bank', push: 'नए खाते', rm: 'Vandana', date: '2026-12-10' });
  assert.match(m, /गुरुवार 10-12-2026 को Ram Store के पास \(पिन 201009\) कैंप लगाइए/);
  assert.match(m, /Airtel Payments Bank का CSP पॉइंट/);
  assert.match(m, /Vandana जी/);
});

test('camp invites: the day before, once each, with the place; opted-out and blocked CSPs are left to the RM', () => {
  const { db, b } = setup();
  db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1 WHERE business_id = ?').run(b);
  catchment.importAndPlan(db, b, rows, { by: 'test', nowMs: NOW, start: '2026-12-12', weeks: 2, perCspWeek: 1, perRmDay: 1 });
  // Friday 11 Dec: Saturday 12 Dec's camps (W1 for Vandana; S2/S3 have no point, so none for Shiwani)
  const blocked = new Set();
  const got = catchment.claimCampInviteRows(db, b, '2026-12-11', NOW, { isBlocked: (p) => blocked.has(p) });
  assert.equal(got.length, 1);
  assert.equal(got[0].shape, 'camp_invite');
  assert.equal(got[0].meta.cspCode, 'W1');
  assert.equal(got[0].meta.campPlace, 'Gita CSP (पिन 201011)');
  assert.equal(got[0].meta.campBank, 'Fino');
  assert.equal(got[0].meta.campRm, 'Vandana');
  assert.match(got[0].message, /शनिवार 12-12-2026 को Gita CSP \(पिन 201011\) के पास कैंप लगाइए/);
  assert.ok(!/\{\{/.test(got[0].message), 'every slot filled');
  for (const v of Object.values(got[0].meta)) assert.ok(String(v).trim() && !/\n/.test(v), 'no blank or multi-line slot');
  // once only; the recovery path re-reads the same day's
  assert.equal(catchment.claimCampInviteRows(db, b, '2026-12-11', NOW).length, 0);
  assert.equal(catchment.listCampInvitesClaimed(db, b, '2026-12-11').length, 1);
  // Saturday 12 Dec looks to Monday 14 Dec (Sunday skipped); a CSP that opted out gets no WhatsApp
  db.prepare("UPDATE micro_entrepreneur SET whatsapp_opt_in = 0 WHERE external_ref = 'S1'").run();
  const mon = db.prepare("SELECT external_ref FROM csp_camp WHERE business_id = ? AND camp_date = '2026-12-14'").all(b).map((r) => r.external_ref);
  const sat = catchment.claimCampInviteRows(db, b, '2026-12-12', NOW);
  assert.deepEqual(sat.map((r) => r.meta.cspCode).sort(), mon.filter((c) => c !== 'S1').sort());
});
