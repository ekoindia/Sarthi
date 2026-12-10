'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../../jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../jobs/__tests__/helpers');
const usersRepository = require('../../users/repository');
const password = require('../../users/password');
const controller = require('../controller');
const { findCsp, detectIntents, detectPortfolio, editDistanceAtMostOne } = require('../ask');

const TODAY = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

function csp(db, businessId, ref, name, rm, phone) {
  const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name, phone_e164: phone });
  db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
  return id;
}

function score(db, businessId, { metric, month, ref, rm, revenue, comparator, status, provisional = 0, rank = 3, of = 40 }) {
  db.prepare(
    `INSERT INTO growth_score (business_id, metric, month, level, node_key, node_name, parent_key, rm_name, revenue, baseline, comparator, growth_pct, delta, status, provisional, rank_in_parent, sibling_count, child_count, computed_at)
     VALUES (?, ?, ?, 'csp', ?, ?, 'd', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`
  ).run(businessId, metric, month, ref, ref, rm, revenue, comparator, comparator, comparator > 0 ? ((revenue - comparator) / comparator) * 100 : null, revenue - comparator, status, provisional, rank, of);
}

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const gaj = csp(db, businessId, '1A850247', 'Gajender Singh', 'Vandana', '+919034258428');
  csp(db, businessId, '1A850300', 'Asha Devi', 'Vandana', '+919000000002');
  csp(db, businessId, '1A850400', 'Rajesh Kumar', 'Vandana', '+919000000003');
  csp(db, businessId, '1A850500', 'Suresh Kumar', 'Vandana', '+919000000004');
  csp(db, businessId, '1A850600', 'Bala Ram', 'Shiwani', '+919000000005'); // another RM's CSP
  usersRepository.create(db, { id: 'rm-1', businessId, role: 'rm', email: 'rm.v@x', passwordHash: password.hash('x'), actorId: 'seed', rmName: 'Vandana' });
  const rm = { role: 'rm', userId: 'rm-1', businessId };

  for (const [m, rev] of [['Jun-26', 5000], ['Jul-26', 5400], ['Aug-26', 1141]]) score(db, businessId, { metric: 'commission', month: m, ref: '1A850247', rm: 'Vandana', revenue: rev, comparator: 5682, status: m === 'Aug-26' ? 'degrow' : 'stable' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: '1A850300', rm: 'Vandana', revenue: 9000, comparator: 6000, status: 'grow' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: '1A850400', rm: 'Vandana', revenue: 100, comparator: 4000, status: 'degrow' });
  score(db, businessId, { metric: 'commission', month: 'Aug-26', ref: '1A850600', rm: 'Shiwani', revenue: 777777, comparator: 1, status: 'grow' });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: '1A850247', rm: 'Vandana', revenue: 24, comparator: 28, status: 'stable', provisional: 1 });
  score(db, businessId, { metric: 'activity', month: 'Oct-26', ref: '1A850300', rm: 'Vandana', revenue: 0, comparator: 30, status: 'degrow', provisional: 1 });

  db.prepare("INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at) VALUES (?, '1A850247', ?, ?, 1, 1)").run(
    businessId, gaj,
    JSON.stringify({ 'Terminal Status': 'Active', 'Last login date': '05/10/2026', 'mATM Status (Yes/No)': 'No', 'Branch Name': 'KARCHHANA', District: 'Prayagraj', '21/09/2026 :: Calling Status': 'Connect', '21/09/2026 :: Calling Remarks': 'Growth related', '21/09/2026 :: Calling Owner': 'Vandana', Message: 'Namaste' })
  );
  const pa = seedProductActivity(db, businessId, { external_ref: 'pmsby', name: 'PMSBY' });
  const g = seedGoal(db, businessId, gaj, pa, { external_ref: 'g-pmsby-gaj' });
  db.prepare('UPDATE goal SET target_value = 25, progress_value = 5 WHERE id = ?').run(g);

  const plan = (ref, name, date, status, note, rank = 1) =>
    db.prepare(
      `INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, phone, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, note, outcome_at, generated_at)
       VALUES (?, ?, ?, 'Vandana', ?, ?, '+91', ?, 'urgent', 25, 294, 5000, '["Earnings below usual two months running"]', '["Last month they earned ₹1,141; usually ₹5,682.","Ask for 25 transactions a day."]', 'Namaste Gajender ji', ?, ?, 1, 1)`
    ).run(`p-${ref}-${date}`, businessId, date, ref, name, rank, status, note);
  plan('1A850247', 'Gajender Singh', '2026-10-05', 'promised', 'will open the kiosk daily');
  plan('1A850247', 'Gajender Singh', TODAY, 'open', null);
  db.prepare("INSERT INTO opportunity_csp (business_id, as_of, lever_key, external_ref, monthly_inr, detail) VALUES (?, '2026-10-07', 'avg_balance_slab', '1A850300', 4000, ?)").run(businessId, JSON.stringify({ current: 3000, potential: 7000, deposit: 0 }));
  return { db, businessId, rm };
}

const noSource = () => ({ sourceDb: null });
const ask = (ctx, question, lastRef) => controller.ask({ ...ctx, openSource: noSource }, { question, last_ref: lastRef }).body;
const text = (r) => r.answer.flatMap((s) => [s.heading, ...s.lines]).join(' | ');

test('name matching tolerates a typo, a code, honorifics and an other-RM name', () => {
  const list = [{ external_ref: 'A1', full_name: 'Gajender Singh' }, { external_ref: 'A2', full_name: 'Rajesh Kumar' }, { external_ref: 'A3', full_name: 'Suresh Kumar' }];
  assert.equal(findCsp(list, 'Gajendar singh ji ki kamai').csp.external_ref, 'A1'); // spelling slip
  assert.equal(findCsp(list, 'what is the status of a3').csp.external_ref, 'A3'); // code
  assert.equal(findCsp(list, 'Kumar ka phone number').ambiguous.length, 2);
  assert.ok(findCsp(list, 'Rajesh Kumar').csp, 'full name beats the shared surname');
  assert.equal(findCsp(list, 'and his phone?', 'A2').csp.external_ref, 'A2');
  assert.ok(findCsp(list, 'hello there').none);
  assert.ok(editDistanceAtMostOne('gajender', 'gajendar') && !editDistanceAtMostOne('gajender', 'gajanan'));
});

test('intents are read from normal English and Hinglish words', () => {
  assert.ok(detectIntents('Gajender ki kamai kitni hai').includes('earnings'));
  assert.ok(detectIntents('how many transactions this month').includes('pace'));
  assert.ok(detectIntents('Asha ka phone number').includes('phone'));
  assert.ok(detectIntents('what should I say to him').includes('whatToSay'));
  assert.ok(detectIntents('slab kya hai').includes('slab'));
  assert.ok(detectIntents('pmsby apy kitna baaki').includes('schemes'));
  assert.ok(detectIntents('when did I last call').includes('calls'));
  assert.equal(detectPortfolio('which of my csps have not done any transaction this month'), 'idle');
  assert.equal(detectPortfolio('mere top earners batao'), 'top');
  assert.equal(detectPortfolio('kaun kam kama raha hai'), 'less');
});

test('"Gajender Singh ki kamai kitni hai?" answers with the stored commission, usual, trend and rank', () => {
  const { db, rm } = setup();
  const r = ask({ db, auth: rm }, 'Gajender Singh ki kamai kitni hai?');
  assert.equal(r.kind, 'csp');
  assert.equal(r.csp.external_ref, '1A850247');
  const t = text(r);
  assert.match(t, /In Aug-26 \(the latest month SBI has posted\) they earned ₹1,141; their usual is ₹5,682/);
  assert.match(t, /earning less than usual/);
  assert.match(t, /Rank 3 of 40 in their district/);
  assert.match(t, /Jun-26 ₹5,000, Jul-26 ₹5,400, Aug-26 ₹1,141/);
  assert.ok(!/Pace|This month so far/.test(r.answer.map((a) => a.heading).join(' ')), 'only what was asked');
});

test('transactions, phone, call history, terminal and "what to say" come straight from the data', () => {
  const { db, rm } = setup();
  assert.match(text(ask({ db, auth: rm }, 'Gajender Singh ne is mahine kitne transaction kiye')), /24 transactions so far in Oct-26; about 28 should be done by now/);
  assert.match(text(ask({ db, auth: rm }, 'Gajender Singh daily target kya hai')), /daily target from now is 25 transactions \(about ₹294 a day\)/);
  assert.equal(text(ask({ db, auth: rm }, 'Gajender Singh ka phone number')), 'Phone | +919034258428');
  const calls = text(ask({ db, auth: rm }, 'When did I last speak to Gajender Singh?'));
  assert.match(calls, /5 Oct: Said they will do it — "will open the kiosk daily"/);
  assert.match(calls, /Last call in the Calling Sheet: 21 Sept? \(Connect\) by Vandana — "Growth related"/);
  assert.match(text(ask({ db, auth: rm }, 'Gajender Singh ka terminal active hai?')), /Terminal: Active[\s\S]*Last login: 05\/10\/2026[\s\S]*mATM No[\s\S]*KARCHHANA, Prayagraj/);
  const say = text(ask({ db, auth: rm }, 'What should I say to 1A850247?'));
  assert.match(say, /Earnings below usual two months running/);
  assert.match(say, /Ask for 25 transactions a day/);
  assert.match(say, /You could open with: "Namaste Gajender ji"/);
});

test('balance slab and schemes show the engine figures; no data means a plain "none", not a guess', () => {
  const { db, rm } = setup();
  assert.match(text(ask({ db, auth: rm }, 'Asha Devi slab balance')), /earn ₹3,000 on average balance now and could earn ₹7,000 — ₹4,000 more a month/);
  assert.match(text(ask({ db, auth: rm }, 'Gajender Singh pmsby kitna hua')), /PMSBY 5 of 25/);
  assert.match(text(ask({ db, auth: rm }, 'Gajender Singh slab')), /no higher balance slab/);
});

test('follow-ups use the CSP just discussed; an ambiguous name asks which one', () => {
  const { db, rm } = setup();
  assert.equal(text(ask({ db, auth: rm }, 'and his phone number?', '1A850247')), 'Phone | +919034258428');
  const which = ask({ db, auth: rm }, 'Kumar ki kamai');
  assert.equal(which.kind, 'which');
  assert.deepEqual(which.answer[0].lines.sort(), ['Rajesh Kumar (1A850400)', 'Suresh Kumar (1A850500)']);
});

test('an RM can never read another RM\'s CSP: it simply is not in their list', () => {
  const { db, rm } = setup();
  for (const q of ['Bala Ram ki kamai', 'what did 1A850600 earn', 'Bala Ram phone number']) {
    const r = ask({ db, auth: rm }, q);
    assert.equal(r.kind, 'not_understood', q);
    assert.ok(!JSON.stringify(r).includes('777777') && !JSON.stringify(r).includes('+919000000005'), 'nothing of hers leaks');
  }
});

test('whole-portfolio questions: idle CSPs, earning less, top earners, calls left today', () => {
  const { db, rm } = setup();
  assert.match(text(ask({ db, auth: rm }, 'Which of my CSPs have not done any transaction this month?')), /1 of your CSPs: Asha Devi/);
  const less = text(ask({ db, auth: rm }, 'kaun kam kama raha hai'));
  assert.match(less, /Rajesh Kumar — ₹100 \(usual ₹4,000\)/);
  assert.match(less, /Gajender Singh — ₹1,141 \(usual ₹5,682\)/);
  assert.match(text(ask({ db, auth: rm }, 'mere top earners')), /Asha Devi — ₹9,000/);
  assert.match(text(ask({ db, auth: rm }, 'how many calls pending')), /1 of 1 calls are still to do today/);
});

test('a question it cannot place says so and shows examples; an empty one shows the help; only RMs may ask', () => {
  const { db, rm, businessId } = setup();
  const r = ask({ db, auth: rm }, 'what is the weather');
  assert.equal(r.kind, 'not_understood');
  assert.ok(r.suggestions.length >= 3);
  assert.equal(ask({ db, auth: rm }, '   ').kind, 'help');
  assert.equal(controller.ask({ db, auth: { role: 'business_admin', userId: 'a', businessId }, openSource: noSource }, { question: 'x' }).status, 403);
  assert.equal(controller.ask({ db, auth: rm, openSource: noSource }, {}).status, 422);
});

test('product lines come from the source database when it is available (top earners and what fell)', () => {
  const { db, rm } = setup();
  const src = new DatabaseSync(':memory:');
  src.exec('CREATE TABLE bc_products (code TEXT, month TEXT, product TEXT, commission REAL, txns INT)');
  const row = (m, p, c) => src.prepare('INSERT INTO bc_products VALUES (?, ?, ?, ?, 0)').run('1A850247', m, p, c);
  row('Jul-26', 'AEPS ACQUIRER WITHDRAWAL', 4000);
  row('Aug-26', 'AEPS ACQUIRER WITHDRAWAL', 500);
  row('Aug-26', 'MONEY TRANSFER', 641);
  const r = controller.ask({ db, auth: rm, openSource: () => ({ sourceDb: src }) }, { question: 'Gajender Singh earnings' }).body;
  const t = text(r);
  assert.match(t, /Biggest earners in Aug-26: money transfer ₹641, aeps acquirer withdrawal ₹500/);
  assert.match(t, /Fell the most since Jul-26: aeps acquirer withdrawal \(₹4,000 to ₹500\)/);
});
