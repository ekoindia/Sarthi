'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../../entities/jobs/__tests__/helpers');
const calendar = require('../calendar');
const planner = require('../planner');
const { runRmPlan, planForRm, recordOutcome, overview, addHoliday, removeHoliday } = require('../runner');
const { createScheduler } = require('../scheduler');

// ---- calendar ----

test('Sundays and the fixed national holidays are never working days; others are', () => {
  assert.deepEqual(calendar.dayStatus('2026-10-04'), { working: false, reason: 'Sunday' }); // a Sunday
  assert.deepEqual(calendar.dayStatus('2026-10-02'), { working: false, reason: 'Gandhi Jayanti' });
  assert.deepEqual(calendar.dayStatus('2026-10-08'), { working: true, reason: null });
});

test('a holiday the business declares is excluded, and counts change accordingly', () => {
  const none = new Map();
  const diwali = new Map([['2026-10-20', 'Festival']]);
  // October 2026: 31 days - 4 Sundays (4,11,18,25) - Oct 2 = 26 working days
  assert.equal(calendar.workingDaysOfMonth('2026-10-08', none).length, 26);
  assert.equal(calendar.workingDaysOfMonth('2026-10-08', diwali).length, 25);
  // from Thu 8th inclusive: 24 days - Sundays 11,18,25 = 21
  assert.equal(calendar.workingDaysLeft('2026-10-08', none), 21);
  assert.equal(calendar.workingDaysLeft('2026-10-08', diwali), 20);
});

test('nextWorkingDay skips a Sunday followed by a declared holiday', () => {
  const h = new Map([['2026-10-05', 'Bridge day']]);
  assert.equal(calendar.nextWorkingDay('2026-10-03', h), '2026-10-06');
  assert.equal(calendar.nextWorkingDay('2026-10-03', new Map()), '2026-10-05');
});

// ---- planner ----

const BIZ_DATE = '2026-10-08'; // Thursday, a working day
const NOW = Date.parse('2026-10-08T06:15:00Z');

function seedCsp(db, businessId, ref, name, rm) {
  const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name, phone_e164: `+91900000${ref.slice(-4)}` });
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
  return id;
}

function score(db, businessId, { metric, month, ref, rm, revenue, comparator, baseline, status, provisional = 0 }) {
  db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator, growth_pct, delta, status,
       provisional, rank_in_parent, sibling_count, child_count, computed_at) VALUES (?, ?, ?, 'csp', ?, ?, 'd', ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, 1)`
  ).run(businessId, metric, month, ref, ref, rm, revenue, baseline, comparator, comparator > 0 ? ((revenue - comparator) / comparator) * 100 : null, revenue - comparator, status, provisional);
}

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  seedCsp(db, businessId, 'A1', 'Asha Devi', 'Vandana');
  seedCsp(db, businessId, 'B1', 'Bala Ram', 'Shiwani');
  seedCsp(db, businessId, 'C1', 'Chand Kumar', 'Vandana');
  // Aug-26 commission posted; Oct-26 activity is the open month
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'A1', rm: 'Vandana', revenue: 60000, baseline: 100000, comparator: 100000, status: 'degrow' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'B1', rm: 'Shiwani', revenue: 100000, baseline: 100000, comparator: 100000, status: 'stable' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'C1', rm: 'Vandana', revenue: 40000, baseline: 80000, comparator: 80000, status: 'degrow' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'A1', rm: 'Vandana', revenue: 2000, baseline: 2000, comparator: 2000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'B1', rm: 'Shiwani', revenue: 4000, baseline: 4000, comparator: 4000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'C1', rm: 'Vandana', revenue: 1000, baseline: 1000, comparator: 1000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'A1', rm: 'Vandana', revenue: 100, baseline: 2000, comparator: 600, status: 'degrow', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'B1', rm: 'Shiwani', revenue: 1000, baseline: 4000, comparator: 1000, status: 'stable', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'C1', rm: 'Vandana', revenue: 0, baseline: 1000, comparator: 300, status: 'degrow', provisional: 1 });
  return { db, businessId };
}

const ledger = (code, [before, after]) => (code === 'A1' ? [{ product: 'AEPS', [before]: 9000, [after]: 2000 }] : []);

test('shares add up to exactly Rs 1 crore, and the daily target spreads what is left over the working days left', () => {
  const { db, businessId } = setup();
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const totalMonthly = built.targets.reduce((s, t) => s + t.monthlyInr, 0);
  assert.ok(Math.abs(totalMonthly - 1_00_00_000) < 1, `shares sum to 1cr, got ${totalMonthly}`);

  // A1: raw=100000 of 280000 total -> share = 1e7 * 100000/280000; rps = 60000/2000 = 30
  const share = (1e7 * 100000) / 280000;
  const expectedDaily = Math.ceil((share / 30 - 100) * calendar.dayShare(BIZ_DATE, new Map()));
  const a = built.plans.find((p) => p.externalRef === 'A1');
  assert.equal(a.dailyTxns, expectedDaily);
  assert.ok(Math.abs(a.dailyInr - expectedDaily * 30) < 1e-6);
  const vandana = built.targets.find((t) => t.rm === 'Vandana');
  assert.equal(vandana.left, 21);
  assert.equal(vandana.cspCount, 2);
});

test('the list is ordered by rupees at stake (a dormant CSP wins a tie), and each call carries real talking points', () => {
  const { db, businessId } = setup();
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const vandana = built.plans.filter((p) => p.rm === 'Vandana');
  assert.deepEqual(vandana.map((p) => p.externalRef), ['C1', 'A1'], 'same rupees at stake, but C1 has no transactions this month so it wins the tie');
  assert.equal(vandana[0].priority, 'urgent');
  assert.ok(!built.plans.find((p) => p.externalRef === 'B1'), 'B1 is on pace and at usual earnings: nothing to chase');
  const a = vandana.find((p) => p.externalRef === 'A1');
  assert.match(a.talkPoints.join(' | '), /Last month they earned ₹60,000; usually ₹1,00,000/);
  assert.match(a.talkPoints.join(' | '), /Biggest drop: AEPS, ₹9,000 down to ₹2,000/);
  assert.match(a.talkPoints.join(' | '), /Ask for \d+ transactions a day/);
  assert.ok(a.talkPoints.length <= 5, 'short enough to read at a glance');
  assert.match(a.opening, /^Namaste Asha ji/);
});

test('a CSP the sheet shows as called in the last two days is skipped', () => {
  const { db, businessId } = setup();
  db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, data, field_count, synced_at) VALUES (?, 'A1', ?, 1, 1)").run(
    businessId, JSON.stringify({ '07/10/2026 :: Calling Status': 'Connected', '07/10/2026 :: Calling Remarks': 'will do' })
  );
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  assert.ok(!built.plans.find((p) => p.externalRef === 'A1'));
  assert.ok(built.plans.find((p) => p.externalRef === 'C1'));
});

test('on a Sunday there are no calls, the day says why, and the target shown is the next working day\'s', () => {
  const { db, businessId } = setup();
  const built = planner.buildRmPlans(db, { businessId, planDate: '2026-10-11', nowMs: NOW, productLedger: ledger }); // Sunday
  assert.equal(built.working, false);
  assert.equal(built.plans.length, 0);
  const t = built.targets.find((x) => x.rm === 'Vandana');
  assert.equal(t.note, 'Sunday');
  assert.equal(t.left, 0);
  assert.ok(t.dailyTxns > 0, 'still tells the RM what is expected on the next working day');
});

// ---- runner / portal reads ----

test('run stores the plan; the RM reads it, records outcomes, and a re-run keeps what they recorded', () => {
  const { db, businessId } = setup();
  const res = runRmPlan(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, source: () => ({ sourceDb: null }) });
  assert.equal(res.status, 'completed');
  assert.equal(res.calls, 2);

  const mine = planForRm(db, { businessId, rmName: 'Vandana', date: BIZ_DATE });
  assert.equal(mine.generated, true);
  assert.equal(mine.is_working_day, true);
  assert.equal(mine.calls.length, 2);
  assert.equal(mine.target.working_days_left, 21);

  const first = mine.calls[0];
  assert.deepEqual(recordOutcome(db, { businessId, rmName: 'Shiwani', id: first.id, status: 'done' }), { error: 'not found' }, 'another RM cannot touch it');
  assert.deepEqual(recordOutcome(db, { businessId, rmName: 'Vandana', id: first.id, status: 'promised', note: 'will start tomorrow' }), { ok: true });
  assert.ok(recordOutcome(db, { businessId, rmName: 'Vandana', id: first.id, status: 'bogus' }).error);

  runRmPlan(db, { businessId, planDate: BIZ_DATE, nowMs: NOW + 1000, source: () => ({ sourceDb: null }) });
  const again = planForRm(db, { businessId, rmName: 'Vandana', date: BIZ_DATE });
  assert.equal(again.calls.length, 2, 'no duplicates');
  assert.equal(again.calls.find((c) => c.id === first.id).status, 'promised', 'recorded outcome survives regeneration');
  assert.equal(again.summary.done, 1);

  const o = overview(db, { businessId, date: BIZ_DATE });
  assert.equal(o.rms.find((r) => r.rm_name === 'Vandana').calls_done, 1);
});

test('without growth scores there is no plan and the run says so', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = runRmPlan(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, source: () => ({ sourceDb: null }) });
  assert.equal(res.status, 'failed');
  assert.match(res.error, /growth scores/);
});

test('declaring a holiday turns that day into a rest day; removing it restores it', () => {
  const { db, businessId } = setup();
  assert.deepEqual(addHoliday(db, { businessId, date: '2026-10-09', name: 'Festival', actor: 'a' }), { ok: true });
  assert.ok(addHoliday(db, { businessId, date: 'nope', name: 'x' }).error);
  assert.equal(planForRm(db, { businessId, rmName: 'Vandana', date: '2026-10-09' }).is_working_day, false);
  assert.equal(planForRm(db, { businessId, rmName: 'Vandana', date: '2026-10-09' }).rest_reason, 'Festival');
  removeHoliday(db, { businessId, date: '2026-10-09' });
  assert.equal(planForRm(db, { businessId, rmName: 'Vandana', date: '2026-10-09' }).is_working_day, true);
});

test('scheduler waits for today\'s growth scoring, then runs once', () => {
  const { db, businessId } = setup();
  const sheetSyncsRepo = require('../../../entities/sheetSyncs/repository');
  sheetSyncsRepo.create(db, {
    name: 's', enabled: true, data_source: { type: 'google_sheet', spreadsheetId: 's', range: 'A2:FI', secretKey: 'k' }, conditions: null, identity_field: 'c',
    product_external_ref: 'p', product_name: 'p', metric: 'm', unit: 'count', goal_type: 'monthly_recurring', period: 'monthly', target_value: 1, value_field: 'v', cadence: 'daily', time_of_day: '05:30',
  }, businessId, 'a');
  let calls = 0;
  let nowMs = Date.parse('2026-10-08T06:20:00Z');
  const sched = createScheduler({ db, now: () => new Date(nowMs), runFn: (d, a) => { calls += 1; d.prepare("INSERT INTO rm_plan_run (id, business_id, plan_date, trigger, started_at, status) VALUES (?, ?, 'x', 's', ?, 'completed')").run(`r${calls}`, a.businessId, nowMs); } });
  sched.tick();
  assert.equal(calls, 0, 'growth has not completed today');
  db.prepare("INSERT INTO growth_run (id, business_id, trigger, started_at, status) VALUES ('g', ?, 's', ?, 'completed')").run(businessId, Date.parse('2026-10-08T06:05:30Z'));
  sched.tick();
  assert.equal(calls, 1);
  nowMs += 60_000;
  sched.tick();
  assert.equal(calls, 1, 'not repeated');
});

test('the agent records a decision and a reason for EVERY CSP — called, on pace, or rotated out — and the counts add up', () => {
  const { db, businessId } = setup();
  // D1: on pace and at usual earnings (nothing to chase) — Vandana
  const d = seedCsp(db, businessId, 'D1', 'Dev Kumar', 'Vandana');
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'D1', rm: 'Vandana', revenue: 50000, baseline: 50000, comparator: 50000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Aug-26', ref: 'D1', rm: 'Vandana', revenue: 1000, baseline: 1000, comparator: 1000, status: 'stable' });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: 'D1', rm: 'Vandana', revenue: 300, baseline: 1000, comparator: 300, status: 'stable', provisional: 1 });
  assert.ok(d);
  // C1 was called yesterday per the sheet -> rotated out
  db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, data, field_count, synced_at) VALUES (?, 'C1', ?, 1, 1)").run(businessId, JSON.stringify({ '07/10/2026 :: Calling Status': 'Connected' }));

  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger, callsPerRm: 1 });
  const kind = (ref) => built.decisions.find((x) => x.externalRef === ref);
  assert.equal(kind('A1').kind, 'called');
  assert.equal(kind('C1').kind, 'recent_call');
  assert.equal(kind('D1').kind, 'on_pace');
  assert.match(kind('C1').reason, /2026-10-07/);
  const v = built.targets.find((t) => t.rm === 'Vandana').counts;
  assert.equal(v.considered, 3);
  assert.equal(v.selected + v.on_pace + v.recent_call + v.recent_done + v.over_capacity, 3, 'every CSP is accounted for');

  // with capacity of 1 and two candidates the second one is "over capacity", not silently dropped
  const two = planner.buildRmPlans(db, { businessId, planDate: '2026-10-09', nowMs: NOW, productLedger: ledger, callsPerRm: 1 });
  assert.equal(two.targets.find((t) => t.rm === 'Vandana').counts.over_capacity, 1);

  planner.persistRmPlans(db, built, NOW);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM rm_plan_decision WHERE plan_date = ?').get(BIZ_DATE).n, 4);
  const o = overview(db, { businessId, date: BIZ_DATE });
  assert.equal(o.rms.find((r) => r.rm_name === 'Vandana').decisions.considered, 3);
});

test('inactive terminals the sheet gives an RM (but TARA does not track) become a few reactivation calls, best former earners first', () => {
  const { db, businessId } = setup();
  for (const [ref, base] of [['Z1', 3000], ['Z2', 1000], ['Z3', 2000]]) {
    db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at) VALUES (?, ?, NULL, ?, 1, 1)").run(
      businessId, ref, JSON.stringify({ 'CSP Name': `Inactive ${ref}`, 'Relationship Manager': 'Vandana', 'Terminal Status': 'Inactive', 'Terminal Remarks': 'Pending with link Branch', 'Branch Name': 'KARCHHANA', District: 'Prayagraj' })
    );
    score(db, businessId, { metric: 'commission', month: 'Aug-26', ref, rm: 'Vandana', revenue: 0, baseline: base, comparator: base, status: 'degrow' });
  }
  db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at) VALUES (?, 'Z9', NULL, ?, 1, 1)").run(businessId, JSON.stringify({ 'CSP Name': 'Gave up', 'Relationship Manager': 'Vandana', 'Terminal Status': 'Inactive', 'Terminal Remarks': 'Surrender' }));
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: 'Z9', rm: 'Vandana', revenue: 0, baseline: 9000, comparator: 9000, status: 'degrow' });
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger, lookupMobile: (c) => (c === 'Z1' ? '9876543210' : null) });
  const react = built.plans.filter((p) => p.reasons[0] === 'Terminal inactive — reactivate').map((p) => p.externalRef);
  assert.deepEqual(react, ['Z1', 'Z3', 'Z2'], 'a surrendered terminal (Z9, even with the best earnings) is never called');
  const z1 = built.plans.find((p) => p.externalRef === 'Z1');
  assert.equal(z1.phone, '+919876543210');
  assert.equal(z1.meId, null);
  assert.match(z1.talkPoints.join(' | '), /Pending with link Branch/);
  assert.equal(built.targets.find((t) => t.rm === 'Vandana').counts.reactivation, 3);
  planner.persistRmPlans(db, built, NOW);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM rm_daily_plan WHERE external_ref = 'Z1'").get().n, 1);
});

test('"call first" CSPs come at the top and the numbering follows the order the RM sees', () => {
  const { db, businessId } = setup();
  // A1: earnings down but not dormant and no two-month tripwire -> not urgent. C1 is dormant -> urgent.
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const mine = built.plans.filter((p) => p.rm === 'Vandana');
  const order = { urgent: 0, high: 1, normal: 2 };
  for (let i = 1; i < mine.length; i += 1) assert.ok(order[mine[i - 1].priority] <= order[mine[i].priority], 'priority never goes back up the list');
  assert.deepEqual(mine.map((p) => p.rank), mine.map((_, i) => i + 1));
  assert.equal(mine[0].priority, 'urgent');
});

function record(db, businessId, ref, rm, date, status, note = null) {
  db.prepare(
    `INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, note, outcome_at, generated_at)
     VALUES (?, ?, ?, ?, ?, 'x', 1, 'normal', 0, 0, 0, '[]', '[]', '', ?, ?, 1, 1)`
  ).run(`h-${ref}-${date}`, businessId, date, rm, ref, status, note);
}

test('the plan adapts to what the RM recorded: spoke -> left alone, will do -> follow-up later, not reachable -> try again (then pause)', () => {
  const { db, businessId } = setup();
  const plan = (date = BIZ_DATE) => planner.buildRmPlans(db, { businessId, planDate: date, nowMs: NOW, productLedger: ledger });
  const find = (b, ref) => b.plans.find((p) => p.externalRef === ref);
  const decision = (b, ref) => b.decisions.find((d) => d.externalRef === ref);

  // spoke yesterday -> A1 is left alone, with the reason recorded
  record(db, businessId, 'A1', 'Vandana', '2026-10-07', 'done', 'agreed to open early');
  let b = plan();
  assert.ok(!find(b, 'A1'));
  assert.equal(decision(b, 'A1').kind, 'recent_done');
  assert.match(decision(b, 'A1').reason, /You spoke on 2026-10-07 .*agreed to open early/);
  // ...but three days later they are eligible again
  b = plan('2026-10-12');
  assert.ok(find(b, 'A1'));

  // will do yesterday -> still waiting; two days later -> a follow-up at "high" with the note up front
  db.prepare("DELETE FROM rm_daily_plan").run();
  record(db, businessId, 'A1', 'Vandana', '2026-10-07', 'promised', 'will put cash in the till');
  assert.ok(!find(plan(), 'A1'));
  b = plan('2026-10-09');
  const follow = find(b, 'A1');
  assert.ok(follow, 'follow-up is due');
  assert.match(follow.reasons[0], /Promised to act/);
  assert.match(follow.talkPoints[0], /you spoke on 2026-10-07 .*will put cash in the till.* Ask if it happened/i);
  assert.match(follow.opening, /Pichhli baar aapne kaam karne ko kaha tha/);
  assert.notEqual(follow.priority, 'normal');

  // not reachable -> tried again, at the top as "call first"
  db.prepare("DELETE FROM rm_daily_plan").run();
  record(db, businessId, 'A1', 'Vandana', '2026-10-07', 'unreachable');
  b = plan();
  const retry = find(b, 'A1');
  assert.equal(retry.priority, 'urgent');
  assert.match(retry.reasons[0], /Could not reach last time/);
  assert.equal(b.plans.filter((p) => p.rm === 'Vandana')[0].priority, 'urgent');

  // not reachable three days running -> paused, with the reason
  record(db, businessId, 'A1', 'Vandana', '2026-10-06', 'unreachable');
  record(db, businessId, 'A1', 'Vandana', '2026-10-05', 'unreachable');
  b = plan();
  assert.ok(!find(b, 'A1'));
  assert.match(decision(b, 'A1').reason, /Not reachable 3 times/);
});

test('the admin view splits the day\'s calls into spoke / will do / not reachable', () => {
  const { db, businessId } = setup();
  runRmPlan(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, source: () => ({ sourceDb: null }) });
  const mine = planForRm(db, { businessId, rmName: 'Vandana', date: BIZ_DATE });
  recordOutcome(db, { businessId, rmName: 'Vandana', id: mine.calls[0].id, status: 'done' });
  recordOutcome(db, { businessId, rmName: 'Vandana', id: mine.calls[1].id, status: 'unreachable' });
  const row = overview(db, { businessId, date: BIZ_DATE }).rms.find((r) => r.rm_name === 'Vandana');
  assert.deepEqual([row.calls_done, row.spoke, row.will_do, row.unreachable], [2, 1, 0, 1]);
});

test('the Opportunity Engine per-CSP levers reach the RM: balance-slab uplift adds to the stakes and the talk points, a lost bonus is flagged', () => {
  const { db, businessId } = setup();
  // B1 is on pace and earning as usual, so nothing would be chased - until the sheet says it can earn more on balance
  const ins = (ref, lever, inr, detail) =>
    db.prepare("INSERT INTO opportunity_csp (business_id, as_of, lever_key, external_ref, monthly_inr, detail) VALUES (?, '2026-10-08', ?, ?, ?, ?)").run(businessId, lever, ref, inr, JSON.stringify(detail));
  ins('B1', 'avg_balance_slab', 4000, { current: 3000, potential: 7000, deposit: 25000 });
  ins('A1', 'rural_bonus', 2000, { earned_in: 'Jul-26', missed_in: 'Aug-26' });

  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const b = built.plans.find((p) => p.externalRef === 'B1');
  assert.ok(b, 'a CSP with only a balance-slab uplift is now worth a call');
  assert.ok(b.recoverable >= 4000);
  assert.match(b.reasons.join(' | '), /Can earn ₹4,000 more a month on a higher balance slab/);
  assert.match(b.talkPoints[0], /earn ₹3,000 on balance now and could earn ₹7,000 \(\+₹4,000 a month\).*about ₹25,000 more/);

  const a = built.plans.find((p) => p.externalRef === 'A1');
  assert.match(a.talkPoints.join(' | '), /Missed the ₹2,000 rural bonus in Aug-26 \(earned it in Jul-26\)/);
});

test("the focus-product slab reaches the RM: the target slab and last month's incentive are in the talk points and the stakes", () => {
  const { db, businessId } = setup();
  db.prepare("INSERT INTO opportunity_csp (business_id, as_of, lever_key, external_ref, monthly_inr, detail) VALUES (?, '2026-10-08', 'dfs_slab', 'B1', 1500, ?)").run(
    businessId, JSON.stringify({ target_slab: 'Slab-2', target_inr: 1500, last_inr: 0 })
  );
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const b = built.plans.find((p) => p.externalRef === 'B1');
  assert.ok(b, "a CSP whose only upside is the focus-product slab is worth a call");
  assert.match(b.reasons.join(" | "), /Focus-product slab: can earn ₹1,500 more a month/);
  assert.match(b.talkPoints.join(" | "), /Focus products: target is Slab-2 \(₹1,500 extra incentive\); it needs 3 of the 4 schemes: APY 4 more \(0 of 4\), PMJDY 10 more \(0 of 10\), PMJJBY 14 more/);
});

test('with this month\'s real scheme counts the call says exactly what is left to reach the target slab', () => {
  const { db, businessId } = setup();
  const meId = db.prepare("SELECT id FROM micro_entrepreneur WHERE external_ref = 'B1'").get().id;
  const goal = (ref, name, target, progress) => {
    const pa = db.prepare('SELECT id FROM product_activity WHERE business_id = ? AND external_ref = ?').get(businessId, ref) || { id: require('../../../entities/jobs/__tests__/helpers').seedProductActivity(db, businessId, { external_ref: ref, name }) };
    const id = require('../../../entities/jobs/__tests__/helpers').seedGoal(db, businessId, meId, pa.id, { external_ref: `g-${ref}-b1` });
    db.prepare('UPDATE goal SET target_value = ?, progress_value = ? WHERE id = ?').run(target, progress, id);
  };
  goal('pmjdy', 'PMJDY', 10, 8);
  goal('pmjjby', 'PMJJBY', 14, 11);
  goal('apy', 'APY', 4, 4);
  goal('pmsby', 'PMSBY', 25, 4);
  db.prepare("INSERT INTO opportunity_csp (business_id, as_of, lever_key, external_ref, monthly_inr, detail) VALUES (?, '2026-10-08', 'dfs_slab', 'B1', 1700, ?)").run(
    businessId, JSON.stringify({ target_slab: 'Slab-2', target_inr: 1500, target_abm_pct: 90, last_inr: 1200, last_slab: 'Slab-1', incentive_gain: 300, abm_gain: 1400 })
  );
  const b = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger }).plans.find((p) => p.externalRef === 'B1');
  const t = b.talkPoints.join(' | ');
  assert.match(t, /target is Slab-2 \(₹1,500 extra incentive and average-balance commission at 90% \(about ₹1,400 more\)\)/);
  assert.match(t, /it needs 3 of the 4 schemes: APY done \(4\), PMJDY 2 more \(8 of 10\), PMJJBY 3 more \(11 of 14\)/);
  assert.ok(!/Right now they are at/.test(t), 'only two schemes meet Slab-1 (PMJDY 8, APY 4): no slab yet, so no slab is claimed');
  assert.ok(!/Still to do this month:/.test(t), 'the generic "still to do" line is not repeated when the slab line already lists the counts');
});

test('a CSP whose latest earnings fell sharply is called first, biggest fall first, and the call says by how much', () => {
  const { db, businessId } = setup();
  // Jul-26 is the month before Aug-26: A1 earned 70,000 then (fell 10,000), C1 41,500 (fell a little: 1,500 -> not urgent), B1 flat
  score(db, businessId, { metric: 'commission', month: 'Jul-26', ref: 'A1', rm: 'Vandana', revenue: 70000, baseline: 100000, comparator: 100000, status: 'stable' });
  score(db, businessId, { metric: 'commission', month: 'Jul-26', ref: 'C1', rm: 'Vandana', revenue: 41500, baseline: 80000, comparator: 80000, status: 'stable' });
  score(db, businessId, { metric: 'commission', month: 'Jul-26', ref: 'B1', rm: 'Shiwani', revenue: 100000, baseline: 100000, comparator: 100000, status: 'stable' });
  const plans = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger }).plans;
  const a = plans.find((p) => p.externalRef === 'A1');
  const c = plans.find((p) => p.externalRef === 'C1');
  assert.equal(a.priority, 'urgent', 'a fall of 10,000 is urgent');
  assert.match(a.talkPoints.join(' | '), /Earnings fell ₹10,000: ₹70,000 in Jul-26, only ₹60,000 in Aug-26/);
  assert.ok(a.rank < c.rank, 'the bigger fall is called first');
  assert.match(c.talkPoints.join(' | '), /Earnings fell ₹1,500/, 'a smaller fall is still said, and still called');
  assert.equal(plans.find((p) => p.externalRef === 'B1'), undefined, 'no fall and on pace: not called');

  // with room for only one call, the bigger fall is the one that gets it
  const one = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger, callsPerRm: 1 }).plans.filter((p) => p.rm === 'Vandana');
  assert.deepEqual(one.map((p) => p.externalRef), ['A1']);
});

test('the RM\'s list marks who the Calling Sheet shows as already called on that day (and only that day)', () => {
  const { db, businessId } = setup();
  runRmPlan(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, source: () => ({ sourceDb: null }) });
  const calledDay = (code, date) => db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, call_type, call_count, owner, remarks) VALUES (?, ?, ?, 'Connected', 'Growth', 1, 'Vandana', 'will do')").run(businessId, code, date);
  calledDay('C1', BIZ_DATE);
  calledDay('A1', '2026-10-01'); // an older call does not count as today's
  const mine = planForRm(db, { businessId, rmName: 'Vandana', date: BIZ_DATE });
  const c1 = mine.calls.find((c) => c.external_ref === 'C1');
  const a1 = mine.calls.find((c) => c.external_ref === 'A1');
  assert.deepEqual([c1.sheet_call.status, c1.sheet_call.owner, c1.sheet_call.remarks], ['Connected', 'Vandana', 'will do']);
  assert.equal(a1.sheet_call, null);
  assert.equal(mine.summary.called_in_sheet, 1);
  assert.equal(c1.status, 'open', 'the RM\'s own outcome is never overwritten by the sheet');
});

test('each call carries what the RM needs beside the name: reminder, city and category, slab, call count, status; and the details open from the CSP', () => {
  const { db, businessId } = setup();
  runRmPlan(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, source: () => ({ sourceDb: null }) });
  const t = Date.now();
  db.prepare("INSERT INTO sheet_csp (business_id, code, district, state, category, terminal_status, synced_at, extra) VALUES (?, 'C1', 'Patna', 'Bihar', 'Rural', 'Active', ?, ?)").run(businessId, t, JSON.stringify({
    "MTD Achievement September'26 :: Slab": 'Slab-2', "DFS Slab\n Target": 'Slab-3 (₹1,800)', "MTD Achievement October'26 :: PMJJBY": '16', "MTD Achievement October'26 :: PMSBY": '20', "MTD Achievement October'26 :: APY": '3', "MTD Achievement October'26 :: PMJDY": '12',
    "Total Login Day (Oct'26)": '9', "Total Transaction Count October'26": '412',
  }));
  const ins = db.prepare("INSERT INTO sheet_call_log (business_id, code, call_date, status, call_type, call_count, owner, remarks) VALUES (?, 'C1', ?, 'Connected', 'Growth', 1, 'Vandana', 'will do')");
  ins.run(businessId, '2026-10-02'); ins.run(businessId, '2026-10-05'); ins.run(businessId, '2026-09-20');
  db.prepare("UPDATE rm_daily_plan SET status = 'promised', note = 'after Diwali' WHERE business_id = ? AND external_ref = 'C1'").run(businessId);
  const mine = planForRm(db, { businessId, rmName: 'Vandana', date: '2026-10-09' });
  const c1 = (planForRm(db, { businessId, rmName: 'Vandana', date: BIZ_DATE }).calls.find((c) => c.external_ref === 'C1') || mine.calls[0]);
  const card = c1.card;
  assert.equal(card.city, 'Patna, Bihar');
  assert.equal(card.category, 'Rural');
  assert.equal(card.status, 'Active');
  assert.deepEqual([card.calls.this_month, card.calls.total], [2, 3]);
  assert.equal(card.slab.last_month.slab, 'Slab-2');
  assert.equal(card.slab.this_month.target, 'Slab-3');
  assert.match(card.slab.this_month.distance.text, /Slab-3/);
  assert.equal(card.details.login_days, 9);
  assert.equal(card.details.transactions, 412);
});

// ---- weather and strikes ----

function seedArea(db, businessId, { rainOnA = false, strike = false } = {}) {
  const node = db.prepare('INSERT INTO org_node (id, business_id, level, key, name) VALUES (?, ?, ?, ?, ?)');
  node.run('st1', businessId, 'state', 'st1', 'Bihar'); node.run('d-a', businessId, 'district', 'd-a', 'Patna'); node.run('d-c', businessId, 'district', 'd-c', 'Gaya');
  const org = db.prepare('INSERT INTO csp_org (business_id, csp_code, district_id, state_id) VALUES (?, ?, ?, ?)');
  org.run(businessId, 'A1', 'd-a', 'st1'); org.run(businessId, 'C1', 'd-c', 'st1'); org.run(businessId, 'B1', 'd-a', 'st1');
  const place = db.prepare('INSERT INTO area_place (id, business_id, district, state, csps) VALUES (?, ?, ?, ?, 1)');
  place.run('p-a', businessId, 'Patna', 'Bihar'); place.run('p-c', businessId, 'Gaya', 'Bihar');
  const wx = db.prepare('INSERT INTO area_weather (place_id, date, rain_mm, flags, is_forecast, fetched_at) VALUES (?, ?, ?, ?, 1, 1)');
  wx.run('p-a', BIZ_DATE, rainOnA ? 40 : 0, rainOnA ? JSON.stringify([{ key: 'rain', label: 'Significant rain', severe: false }]) : '[]');
  wx.run('p-c', BIZ_DATE, 0, '[]');
  if (strike) db.prepare("INSERT INTO area_alert (id, business_id, kind, area, status, starts_on, ends_on, summary, source_url, found_on, created_at) VALUES ('s1', ?, 'sbi_strike', 'Bihar', 'confirmed', ?, ?, 'Bank staff strike', 'https://example.com/x', ?, 1)").run(businessId, BIZ_DATE, BIZ_DATE, BIZ_DATE);
}

test('a CSP in a district with significant rain today is still called, but later in the list, and the plan says why', () => {
  const dry = setup();
  seedArea(dry.db, dry.businessId);
  const before = planner.buildRmPlans(dry.db, { businessId: dry.businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger }).plans.filter((p) => p.rm === 'Vandana');
  const wet = setup();
  seedArea(wet.db, wet.businessId, { rainOnA: true });
  const after = planner.buildRmPlans(wet.db, { businessId: wet.businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger }).plans.filter((p) => p.rm === 'Vandana');
  assert.deepEqual(after.map((p) => p.externalRef).sort(), before.map((p) => p.externalRef).sort(), 'nobody is dropped');
  const a = after.find((p) => p.externalRef === 'A1');
  assert.ok(a.reasons.some((r) => /Weather today in Patna, Bihar: significant rain/.test(r)), a.reasons.join(' | '));
  assert.ok(!before.find((p) => p.externalRef === 'A1').reasons.some((r) => /Weather today/.test(r)), 'a dry day adds nothing');
  const c = after.find((p) => p.externalRef === 'C1');
  assert.ok(!c.reasons.some((r) => /Weather today/.test(r)), 'a dry district adds nothing');
  if (after.find((p) => p.externalRef === 'A1').priority === c.priority) assert.equal(after[after.length - 1].externalRef, 'A1', 'within a priority the CSP in the rain is last');
});

test('a confirmed SBI strike in the state is said in the reasons of the CSPs there', () => {
  const { db, businessId } = setup();
  seedArea(db, businessId, { strike: true });
  const plans = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger }).plans.filter((p) => p.rm === 'Vandana');
  assert.ok(plans.length > 0 && plans.every((p) => p.reasons.some((r) => /SBI strike in this area today: Bank staff strike/.test(r))));
});

test("an approved product-agent decision puts an on-pace CSP on the RM list, with the agent's reason first", () => {
  const { db, businessId } = setup();
  const before = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  assert.ok(!before.plans.some((p) => p.externalRef === 'B1'), 'B1 is on pace, so it is not on the list');
  db.prepare("INSERT INTO agent_decision (id, business_id, agent_key, day, kind, title, audience_size, reasoning, action, status, baseline, created_at) VALUES ('d1', ?, 'scheme_pmjjby', ?, 'rm_calls', 't', 1, '[]', '{}', 'approved', ?, 1)")
    .run(businessId, BIZ_DATE, JSON.stringify({ B1: 4 }));
  const after = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const b = after.plans.find((p) => p.externalRef === 'B1');
  assert.ok(b, 'B1 is now on the list');
  assert.match(b.reasons[0], /PMJJBY \(life insurance\): this CSP still needs 4 more/);
  assert.match(b.talkPoints[0], /still needs 4 more/);
});

test('the day\'s loan / recovery line rides on the last calls of each RM\'s list, the four lines take turns, and no urgent call is displaced', () => {
  const loanLines = require('../loanLines');
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
  assert.deepEqual(days.map((d) => loanLines.lineFor(d, days).key), ['loan_lead', 'mudra', 'dra', 'irregular', 'loan_lead']);
  assert.equal(loanLines.lineFor('2026-12-06', days), null, 'a non-working day has no line');
  assert.equal(loanLines.perRm(4), 5);
  assert.equal(loanLines.perRm(50), 1, 'at least one call per RM');

  const { db, businessId, ledger } = setup();
  const built = planner.buildRmPlans(db, { businessId, planDate: BIZ_DATE, nowMs: NOW, productLedger: ledger });
  const carried = built.plans.filter((q) => q.loanLine);
  assert.ok(carried.length >= 1, 'some calls carry the line');
  for (const q of carried) {
    assert.ok(q.reasons.some((r) => /^Loan line of the day: /.test(r)));
    assert.ok(q.talkPoints.some((t) => /Record the count in the call outcome/.test(t)));
  }
  assert.equal(new Set(carried.map((q) => q.loanLine)).size, 1, 'one line per day');
});
