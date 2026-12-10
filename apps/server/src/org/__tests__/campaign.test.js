'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedCallDay } = require('../../entities/jobs/__tests__/helpers');
const campaign = require('../campaign');

const TODAY_MS = Date.parse('2026-10-27T06:00:00Z');   // Tuesday
const TARGETS = { apy: 1, pmjjby: 2, pmsby: 3 };

// Five Delhi CSPs and one in Patna. D1 meets every target each day, D2 oversells APY but misses PMSBY, D3 transacts but sells nothing, D4 does nothing and has no
// WhatsApp opt-in, D5 has no phone number.
function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const branch = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, '1', 'B', 'D', 'DELHI', 'R', ?, 'test')");
  const who = [['DEL1', 'Delhi', '+919811100001', 1], ['DEL2', 'Delhi', '+919811100002', 1], ['DEL3', 'Delhi', '+919811100003', 1], ['DEL4', 'Delhi', '+919811100004', 0], ['DEL5', 'Delhi', null, 1], ['PAT1', 'Patna', '+919811100009', 1]];
  const ids = {};
  for (const [code, circle, phone, wa] of who) {
    ids[code] = seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: `Csp ${code}`, phone_e164: phone || '+910000000000' });
    db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = ?, phone_e164 = ? WHERE id = ?').run(wa, phone, ids[code]);
    branch.run(code, `Csp ${code}`, circle);
  }
  return { db, businessId, ids };
}
const daily = (db, businessId, code, date, apy, pmjjby, pmsby, txns) => db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?, 0, 0)').run(businessId, code, date, pmjjby, pmsby, apy, txns);
const make = (db, businessId, over = {}) => campaign.create(db, { businessId, actor: 'op', nowMs: TODAY_MS, body: { circle: 'Delhi', startDate: '2026-10-28', days: 4, targets: TARGETS, ...over } });

test('four working days from the start date, skipping Sundays', () => {
  assert.deepEqual(campaign.datesFor('2026-10-28', 4), ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31']);
  assert.deepEqual(campaign.datesFor('2026-10-30', 4), ['2026-10-30', '2026-10-31', '2026-11-02', '2026-11-03'], '1 Nov is a Sunday');
  assert.deepEqual(campaign.datesFor('2026-10-30', 3, false), ['2026-10-30', '2026-10-31', '2026-11-01']);
});

test('a draft is made first, says who it would reach, and nothing goes out', () => {
  const { db, businessId } = setup();
  const r = make(db, businessId);
  assert.ok(!r.error, r.error);
  assert.equal(r.campaign.status, 'draft');
  assert.deepEqual(r.campaign.targets, TARGETS);
  assert.deepEqual(r.campaign.dates, ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31']);
  assert.equal(r.preview.csps, 5, 'only the Delhi CSPs');
  assert.equal(r.preview.whatsapp_opted_in, 4);
  assert.equal(r.preview.callable, 4, 'one has no phone number');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_day WHERE call_status IS NOT NULL').get().n, 0, 'no calls are scheduled by a draft');
  assert.equal(campaign.lineFor(db, ids0(db), { nowMs: Date.parse('2026-10-28T06:00:00Z') }), null, 'a draft puts nothing in any message');
});
const ids0 = (db) => db.prepare("SELECT id FROM micro_entrepreneur WHERE external_ref = 'DEL1'").get().id;

test('a bad campaign is refused with the reason', () => {
  const { db, businessId } = setup();
  assert.match(make(db, businessId, { startDate: '2026-10-20' }).error, /past/);
  assert.match(make(db, businessId, { targets: { apy: 0, pmjjby: 0, pmsby: 0 } }).error, /at least one scheme/);
  assert.match(make(db, businessId, { circle: 'Atlantis' }).error, /no circle called/);
  assert.match(make(db, businessId, { days: 0 }).error, /1 to 14 days/);
  assert.match(make(db, businessId, { channels: ['pigeon'] }).error, /whatsapp, ai_call or both/);
});

test('activating schedules one AI-call day per campaign day with the day\'s target in what the AI is told, and cannot be done twice', () => {
  const { db, businessId } = setup();
  const { campaign: c } = make(db, businessId);
  const r = campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  assert.ok(!r.error, r.error);
  assert.equal(r.campaign.status, 'active');
  assert.equal(r.ai_call_days.length, 4);
  const days = db.prepare('SELECT cp.circle, d.date AS call_date, d.call_status AS status, d.call_text AS scheme_text FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE d.call_status IS NOT NULL ORDER BY d.date').all();
  assert.deepEqual(days.map((d) => d.call_date), c.dates);
  assert.ok(days.every((d) => d.circle === 'Delhi' && d.status === 'scheduled'));
  assert.match(days[0].scheme_text, /APY 1, PMJJBY 2, PMSBY 3/);
  assert.equal(campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS }).status, 409);
});

test('a day that already has Delhi calls planned is skipped and said so, not doubled', () => {
  const { db, businessId } = setup();
  seedCallDay(db, { id: 'x', businessId, circle: 'Delhi', loginDate: '2026-10-29', callDate: '2026-10-29', schemeText: 'PMJJBY', status: 'scheduled' });
  const { campaign: c } = make(db, businessId);
  const r = campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  assert.equal(r.ai_call_days.length, 3);
  assert.deepEqual(r.ai_call_days_skipped.map((s) => s.date), ['2026-10-29']);
});

test('the message line carries the day, the targets and what the dashboard database says was done, only on campaign days and only for the circle', () => {
  const { db, businessId, ids } = setup();
  const { campaign: c } = make(db, businessId);
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  const day = (d) => Date.parse(`${d}T06:00:00Z`);
  assert.match(campaign.lineFor(db, ids.DEL1, { nowMs: day('2026-10-28') }), /^Campaign Din 1\/4: aaj aapko APY 1, PMJJBY 2, PMSBY 3 karna hai\. Kal tak aapne APY 0, PMJJBY 0, PMSBY 0 kiya\. 4 din ka target APY 4, PMJJBY 8, PMSBY 12\.$/);
  daily(db, businessId, 'DEL1', '2026-10-28', 1, 2, 3, 20);
  assert.match(campaign.lineFor(db, ids.DEL1, { nowMs: day('2026-10-29') }), /Campaign Din 2\/4.*Kal tak aapne APY 1, PMJJBY 2, PMSBY 3 kiya/);
  assert.equal(campaign.lineFor(db, ids.PAT1, { nowMs: day('2026-10-29') }), null, 'another circle is not in the campaign');
  assert.equal(campaign.lineFor(db, ids.DEL1, { nowMs: day('2026-11-02') }), null, 'after the campaign');
  assert.equal(campaign.lineFor(db, ids.DEL1, { nowMs: day('2026-10-27') }), null, 'before it');
});

test('the last check passes the right line and holds one with a wrong target or a wrong count', () => {
  const { db, businessId, ids } = setup();
  const { campaign: c } = make(db, businessId);
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  daily(db, businessId, 'DEL1', '2026-10-28', 1, 2, 3, 20);
  const nowMs = Date.parse('2026-10-29T06:00:00Z');
  const good = campaign.lineFor(db, ids.DEL1, { nowMs });
  assert.deepEqual(campaign.verifyLine(db, { text: `x\n${good}\ny`, meId: ids.DEL1, nowMs }), { present: true, problems: [] });
  assert.equal(campaign.verifyLine(db, { text: 'no campaign here', meId: ids.DEL1, nowMs }).present, false);
  const wrongTarget = campaign.verifyLine(db, { text: good.replace('APY 1, PMJJBY 2', 'APY 5, PMJJBY 2'), meId: ids.DEL1, nowMs });
  assert.match(wrongTarget.problems.join(' '), /APY target says 5, the campaign has 1/);
  const wrongDone = campaign.verifyLine(db, { text: good.replace('Kal tak aapne APY 1', 'Kal tak aapne APY 9'), meId: ids.DEL1, nowMs });
  assert.match(wrongDone.problems.join(' '), /APY done says 9, the dashboard database has 1/);
  assert.match(campaign.verifyLine(db, { text: good, meId: ids.PAT1, nowMs }).problems.join(' '), /no campaign is active for this CSP/);
});

test('progress counts a CSP on target for a day only when every scheme is met, credits no more than the target, and says why each CSP is behind', () => {
  const { db, businessId } = setup();
  const { campaign: c } = make(db, businessId);
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  // day 1 (28 Oct) counted: the dashboard database has run to 28 Oct
  daily(db, businessId, 'DEL1', '2026-10-28', 1, 2, 3, 30);
  daily(db, businessId, 'DEL2', '2026-10-28', 5, 2, 1, 30);   // oversells APY, short on PMSBY
  daily(db, businessId, 'DEL3', '2026-10-28', 0, 0, 0, 25);   // transacts, sells none of the three
  const p = campaign.progress(db, c.id, { nowMs: Date.parse('2026-10-29T06:00:00Z') });
  assert.equal(p.csps, 5);
  const d1 = p.days[0];
  assert.equal(d1.data_ready, true);
  assert.equal(d1.met_all, 1, 'only DEL1 met every target');
  assert.equal(d1.per_scheme.apy.done, 6);
  assert.equal(d1.per_scheme.apy.credited, 2, 'DEL1 and DEL2 are credited 1 each, not 5');
  assert.equal(p.days[1].data_ready, false, 'the dashboard database has not got 29 Oct');
  assert.equal(p.totals.apy.target, 5, '5 CSPs x 1 a day x 1 counted day');
  assert.equal(p.totals.apy.pct, 40);
  assert.equal(p.on_track, 1);
  assert.equal(p.behind_count, 4);
  const why = Object.fromEntries(p.behind.map((b) => [b.code, b.reasons.join(' | ')]));
  assert.match(why.DEL2, /PMSBY: 1 of 3/);
  assert.match(why.DEL3, /Transacting \(25\) but sold no APY/);
  assert.match(why.DEL4, /Did no transactions at all/);
  assert.match(why.DEL4, /Not opted in to WhatsApp/);
  assert.match(why.DEL5, /No phone number on file, so the AI could not call/);
  assert.match(p.headline, /1 of 5 CSPs met every target/);
});

test('with no campaign day in the dashboard database yet it says there is nothing to measure, and refresh writes the per-day rows and closes a finished campaign', () => {
  const { db, businessId } = setup();
  const { campaign: c } = make(db, businessId);
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  const before = campaign.progress(db, c.id, { nowMs: TODAY_MS });
  assert.match(before.headline, /none of the campaign days yet/);
  for (const d of c.dates) daily(db, businessId, 'DEL1', d, 1, 2, 3, 10);
  campaign.refreshAll(db, businessId, { nowMs: Date.parse('2026-11-02T06:00:00Z') });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_day WHERE campaign_id = ?').get(c.id).n, 4);
  assert.equal(db.prepare('SELECT status FROM campaign WHERE id = ?').get(c.id).status, 'done', 'closed once every day\'s figures are in');
});

test('cancelling stops the calls that have not started', () => {
  const { db, businessId } = setup();
  const { campaign: c } = make(db, businessId);
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  assert.equal(campaign.cancel(db, { id: c.id }).campaign.status, 'cancelled');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM campaign_day WHERE call_status = 'scheduled'").get().n, 0);
  assert.equal(campaign.cancel(db, { id: c.id }).status, 409);
});

test('the AI caller\'s briefing for a CSP carries the day\'s campaign target and what it has done, when the campaign uses AI calls', () => {
  const { db, businessId, ids } = setup();
  const { campaign: c } = make(db, businessId, { channels: ['ai_call'] });
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  const nowMs = Date.parse('2026-10-29T06:00:00Z');
  assert.match(campaign.lineFor(db, ids.DEL1, { nowMs, channel: 'ai_call' }), /Campaign Din 2\/4/);
  assert.equal(campaign.lineFor(db, ids.DEL1, { nowMs }), null, 'an AI-call-only campaign adds nothing to the WhatsApp message');
});

test('a running campaign points each CSP of the circle at the scheme it is furthest short on, so every one of them gets the message that carries the campaign line', () => {
  const { db, businessId } = setup();
  const { campaign: c } = make(db, businessId);
  const day = (d) => Date.parse(`${d}T06:00:00Z`);
  assert.equal(campaign.focusFor(db, businessId, 'DEL1', { nowMs: day('2026-10-28') }), null, 'a draft points nowhere');
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  // day 1: nothing done yet, so the biggest ask (PMSBY 3) is the furthest short
  assert.equal(campaign.focusFor(db, businessId, 'DEL1', { nowMs: day('2026-10-28') }).product, 'pmsby');
  // day 2: DEL1 did PMSBY 3 and PMJJBY 0 and APY 0 on day 1 -> PMJJBY is 4 short (2 x 2 days), PMSBY 3, APY 2
  daily(db, businessId, 'DEL1', '2026-10-28', 0, 0, 3, 10);
  const f = campaign.focusFor(db, businessId, 'DEL1', { nowMs: day('2026-10-29') });
  assert.equal(f.product, 'pmjjby');
  assert.match(f.text, /Campaign day 2 of 4: PMJJBY is furthest short \(4 still to do\)/);
  assert.equal(campaign.focusFor(db, businessId, 'PAT1', { nowMs: day('2026-10-29') }), null, 'another circle');
  assert.equal(campaign.focusFor(db, businessId, 'DEL1', { nowMs: day('2026-11-03') }), null, 'after the campaign');
});

test('a part of the hierarchy sees the campaign for just the CSPs under it, and one CSP sees its own days: what was asked, what it did, the message line it carried, the call it was handed to', () => {
  const { db, businessId, ids } = setup();
  const { campaign: c } = make(db, businessId);
  campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  daily(db, businessId, 'DEL1', '2026-10-28', 1, 2, 3, 20);
  daily(db, businessId, 'DEL3', '2026-10-28', 0, 0, 1, 20);
  const nowMs = Date.parse('2026-10-29T06:00:00Z');
  // a branch holding two of the five Delhi CSPs, and a CSP of another circle that is not in the campaign at all
  const node = campaign.forNode(db, businessId, ['DEL1', 'DEL3', 'PAT1'], { nowMs });
  assert.equal(node.length, 1);
  assert.equal(node[0].csps, 2, 'only the two Delhi CSPs under it are measured');
  assert.equal(node[0].days[0].met_all, 1);
  assert.equal(campaign.forNode(db, businessId, ['PAT1'], { nowMs }).length, 0, 'a part with no Delhi CSP sees no campaign');

  db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, scheme_name, call_id, status, planned_at) SELECT 'lc1', id, ?, ?, 'DEL1', 'n', '9811100001', 's', 'LD-X-1', 'queued', 1 FROM campaign_day WHERE campaign_id = ? AND date = '2026-10-28'").run(businessId, ids.DEL1, c.id);
  const mine = campaign.forCsp(db, businessId, 'DEL1', { nowMs });
  assert.equal(mine.length, 1);
  const d1 = mine[0].days[0];
  assert.deepEqual(d1.targets, TARGETS);
  assert.deepEqual(d1.done, { apy: 1, pmjjby: 2, pmsby: 3 });
  assert.equal(d1.met, true);
  assert.equal(d1.call.status, 'queued');
  assert.equal(mine[0].days[1].done, null, '29 Oct is not counted yet');
  assert.match(mine[0].days[1].message.line, /Campaign Din 2\/4.*Kal tak aapne APY 1, PMJJBY 2, PMSBY 3 kiya/, 'the exact line that day\'s message carries');
  assert.equal(campaign.forCsp(db, businessId, 'PAT1', { nowMs }).length, 0);
});

// a circle agent called "New Delhi" (the name the hierarchy gives Delhi), one RM who works two of its CSPs and one outside it
function hierarchy(db, businessId, ids) {
  const node = db.prepare("INSERT INTO org_node (id, business_id, level, key, name, parent_id, status, csp_count, synced_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 1)");
  node.run('circ', businessId, 'circle', 'New Delhi', 'New Delhi', null, 5);
  node.run('branch1', businessId, 'branch', 'B1', 'Branch One', 'circ', 2);
  node.run('rm1', businessId, 'rm', 'Rina', 'Rina', null, 3);
  const path = db.prepare('INSERT INTO org_path (business_id, node_id, ancestor_id, depth) VALUES (?, ?, ?, ?)');
  path.run(businessId, 'circ', 'circ', 0); path.run(businessId, 'branch1', 'circ', 1); path.run(businessId, 'branch1', 'branch1', 0);
  const co = db.prepare('INSERT INTO csp_org (business_id, csp_code, micro_entrepreneur_id, circle_id, branch_id, rm_id, synced_at) VALUES (?, ?, ?, ?, ?, ?, 1)');
  co.run(businessId, 'DEL1', ids.DEL1, 'circ', 'branch1', 'rm1'); co.run(businessId, 'DEL2', ids.DEL2, 'circ', 'branch1', 'rm1'); co.run(businessId, 'PAT1', ids.PAT1, null, null, 'rm1');
}

test('starting a campaign gives it to the circle agent like an instruction, so every agent under it and the RM who works those CSPs holds it; running again adds nothing; cancelling takes it back', () => {
  const { db, businessId, ids } = setup();
  hierarchy(db, businessId, ids);
  const { campaign: c } = make(db, businessId);
  const started = campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  assert.equal(started.fed_to_circle_agent.fed, true);
  assert.equal(started.fed_to_circle_agent.node, 'New Delhi');
  const item = db.prepare("SELECT id, scope_node_id, payload, valid_until FROM context_item WHERE kind = 'instruction' AND business_id = ?").get(businessId);
  assert.equal(item.scope_node_id, 'circ');
  const payload = JSON.parse(item.payload);
  assert.match(payload.text, /Campaign "Delhi 4-day campaign" for Delhi, 28 Oct to 31 Oct \(4 days\): every CSP is asked for APY 1, PMJJBY 2, PMSBY 3 each day, worked through a WhatsApp message and an AI call/);
  assert.equal(payload.campaign_id, c.id);
  assert.equal(payload.directive, 'info');
  const holders = db.prepare('SELECT node_id FROM agent_input WHERE context_item_id = ? ORDER BY node_id').all(item.id).map((r) => r.node_id);
  assert.deepEqual(holders, ['branch1', 'circ', 'rm1'], 'the circle, the branch under it, and the RM who works its CSPs');
  assert.equal(db.prepare("SELECT csp_count FROM agent_input WHERE context_item_id = ? AND node_id = 'rm1'").get(item.id).csp_count, 2, 'the RM holds it for the 2 Delhi CSPs, not all 3 of its CSPs');

  assert.equal(campaign.feedHierarchy(db, c.id, { nowMs: TODAY_MS }).already, true, 'already held: nothing is added');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE kind = 'instruction' AND business_id = ?").get(businessId).n, 1);

  // the feed went missing: the daily refresh puts it back
  db.prepare('UPDATE context_item SET valid_until = 1 WHERE id = ?').run(item.id);
  campaign.refreshAll(db, businessId, { nowMs: TODAY_MS });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE kind = 'instruction' AND business_id = ? AND valid_until > ?").get(businessId, TODAY_MS).n, 1, 'repaired');

  campaign.cancel(db, { id: c.id, nowMs: TODAY_MS + 1000 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM context_item WHERE kind = 'instruction' AND business_id = ? AND valid_until > ?").get(businessId, TODAY_MS + 2000).n, 0, 'withdrawn with the campaign');
});

test('with no circle agent of that name the feed says so instead of pretending', () => {
  const { db, businessId } = setup();
  const { campaign: c } = make(db, businessId);
  const r = campaign.activate(db, { id: c.id, actor: 'op', nowMs: TODAY_MS });
  assert.equal(r.fed_to_circle_agent.fed, false);
  assert.match(r.fed_to_circle_agent.reason, /no circle agent called Delhi/);
});
