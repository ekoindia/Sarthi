'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur } = require('../../entities/jobs/__tests__/helpers');
const impact = require('../impact');

const ASOF = '2026-10-20'; // the latest day of daily data in the fixture
const NOW = Date.parse('2026-10-26T06:00:00Z');

// 100 active CSPs, sizes 110..1100 transactions in the earlier 14 days. Every one is messaged except five; every odd one is also on an RM list.
// The RM-listed ones grow 10% and the rest stay flat, in every size group, so an RM call adds 10 points.
function setup({ rmEffect = 0.1, messageEveryone = true, noise = 0 } = {}) {
  const db = openDb(':memory:');
  db.pragma ? db.pragma('foreign_keys = OFF') : db.exec('PRAGMA foreign_keys = OFF');
  const businessId = seedBusiness(db);
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0)');
  const nudge = db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
                            VALUES (?, ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', ?, 'normal', 'hi', 'included_in_export', ?, 'x', ?, 'x')`);
  const plan = db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at)
                           VALUES (?, ?, ?, 'R1', ?, 'n', 1, 'normal', 0, 0, 0, '[]', '[]', 'hi', ?, ?)`);
  for (let i = 1; i <= 100; i++) {
    const code = `C${String(i).padStart(3, '0')}`;
    const meId = seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: `Csp ${i}`, phone_e164: `+9190000${String(i).padStart(5, '0')}` });
    const pre = 100 + i * 10;
    const rmListed = i % 2 === 1;
    daily.run(businessId, code, '2026-10-05', 3, pre);
    const wobble = 1 + noise * (((i * 7) % 11) - 5) / 5; // each CSP moves its own way when there is noise
    daily.run(businessId, code, '2026-10-20', 2, Math.round((rmListed ? pre * (1 + rmEffect) : pre) * wobble));
    if (messageEveryone ? i > 5 : false) nudge.run(`n${i}`, businessId, meId, '2026-10-20', NOW, NOW);
    if (rmListed) plan.run(`r${i}`, businessId, '2026-10-20', code, i % 10 === 1 ? 'done' : 'open', NOW);
  }
  // the two 14-day windows of the fixture (23 Sep - 6 Oct and 7 - 20 Oct) must have the same number of working days, or every change is scaled: 2 Oct and a Monday holiday make it 11 and 11
  db.prepare("INSERT INTO working_holiday (business_id, date, name, created_at, created_by) VALUES (?, '2026-10-12', 'Fixture holiday', 1, 'x')").run(businessId);
  return { db, businessId };
}

test('an RM call that adds ten points is found inside every size group, and judged as helping with high confidence', () => {
  const { db, businessId } = setup();
  const r = impact.compute(db, businessId, { nowMs: NOW });
  assert.equal(r.available, true);
  assert.equal(r.as_of, ASOF);
  const both = r.lanes.find((l) => l.lane === 'tara_rm');
  assert.equal(both.verdict, 'helping');
  assert.equal(both.confidence, 'high');
  assert.ok(Math.abs(r.stratified.txn_pts - 10) < 0.5, `${r.stratified.txn_pts}`);
  assert.equal(r.stratified.consistent, r.stratified.used);
  assert.match(both.headline, /adding about \+10 points/);
  assert.ok(both.reasons.some((x) => x.title === 'What could make this misleading'), 'the selection caveat is always given');
});

test('lanes are placed by what the CSP got: messages only, messages and an RM call, an RM call only, or nothing', () => {
  const { db, businessId } = setup();
  const r = impact.compute(db, businessId, { nowMs: NOW });
  const by = Object.fromEntries(r.lanes.map((l) => [l.lane, l]));
  assert.equal(by.tara_only.csps + by.tara_rm.csps + by.rm_only.csps + by.neither.csps, 100);
  assert.equal(by.tara_rm.csps, 47, 'odd CSPs above the first five, which were messaged');
  assert.equal(by.rm_only.csps, 3, 'odd CSPs among the five that were not messaged');
  assert.equal(by.neither.csps, 2);
  assert.equal(by.rm_only.verdict, 'unknown', 'a handful is not judged');
  assert.match(by.neither.headline, /too few and too different/);
});

test('with no RM effect the verdict is not proven, and the page does not credit TARA from a missing control group', () => {
  const { db, businessId } = setup({ rmEffect: 0 });
  const r = impact.compute(db, businessId, { nowMs: NOW });
  assert.equal(r.lanes.find((l) => l.lane === 'tara_rm').verdict, 'no_effect');
  const ai = r.lanes.find((l) => l.lane === 'tara_only');
  assert.equal(ai.verdict, 'unknown', 'no before-and-after here, and no untouched group: nothing is credited');
  assert.ok(ai.reasons.some((x) => /cannot be proved/.test(x.title)));
  assert.match(r.summary.caution, /not an experiment/);
});

test('refresh writes one row per lane for the latest day and rewrites in place; overview reads it back with the history', () => {
  const { db, businessId } = setup();
  assert.equal(impact.refresh(db, businessId, { nowMs: NOW }).saved, 5);
  impact.refresh(db, businessId, { nowMs: NOW + 1000 });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM impact_daily WHERE business_id = ?').get(businessId).n, 5, 'rewritten, not piled up');
  const o = impact.overview(db, businessId, { nowMs: NOW + 2000 });
  assert.equal(o.lanes.length, 4);
  assert.equal(o.lanes.find((l) => l.lane === 'tara_rm').verdict, 'helping');
  assert.ok(o.lanes.every((l) => l.reasons.length > 0), 'every lane keeps the reasons it was judged on');
  assert.ok(o.history.length >= 4);
  assert.ok(o.assumptions.some((a) => /counted as called/.test(a)));
});

test('the first look after new daily numbers arrive writes that day\'s judgement', () => {
  const { db, businessId } = setup();
  impact.refresh(db, businessId, { nowMs: NOW });
  db.prepare("INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, 'C050', '2026-10-26', 0, 0, 0, 0, 0, 5, 0, 0)").run(businessId);
  const o = impact.overview(db, businessId, { nowMs: NOW + 86400e3 });
  assert.equal(o.as_of, '2026-10-26');
  assert.equal(db.prepare('SELECT COUNT(DISTINCT as_of) n FROM impact_daily WHERE business_id = ?').get(businessId).n, 2, 'the old day is kept as history');
});

test('with too few CSPs it says there is nothing to judge instead of guessing', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  assert.equal(impact.compute(db, businessId, { nowMs: NOW }).available, false);
  assert.equal(impact.overview(db, businessId, { nowMs: NOW }).available, false);
});

test('a CSP picked for an RM call because it had just dropped is compared with similar dropped CSPs, so a bounce-back is not credited to the call', () => {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const businessId = seedBusiness(db);
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 1, 0, 0, 0, 0, ?, 0, 0)');
  const nudge = db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
                            VALUES (?, ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', ?, 'normal', 'hi', 'included_in_export', ?, 'x', ?, 'x')`);
  const plan = db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at)
                           VALUES (?, ?, ?, 'R1', ?, 'n', 1, 'normal', 0, 0, 0, '[]', '[]', 'hi', 'open', ?)`);
  // g 0,1: RM-listed and had dropped, then bounce back 20%. g 2: RM-listed, steady. g 3: TARA only, had dropped, bounce back 20%. g 4: TARA only, steady.
  for (let i = 1; i <= 250; i++) {
    const code = `D${String(i).padStart(3, '0')}`;
    const meId = seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: `Csp ${i}`, phone_e164: `+9180000${String(i).padStart(5, '0')}` });
    const g = i % 5; const pre = 100 + i * 10; const dropped = g <= 1 || g === 3;
    daily.run(businessId, code, '2026-09-15', Math.round(dropped ? pre * 1.5 : pre));
    daily.run(businessId, code, '2026-10-05', pre);
    daily.run(businessId, code, '2026-10-20', Math.round(dropped ? pre * 1.2 : pre));
    nudge.run(`m${i}`, businessId, meId, '2026-10-20', NOW, NOW);
    if (g <= 2) plan.run(`p${i}`, businessId, '2026-10-20', code, NOW);
  }
  const r = impact.compute(db, businessId, { nowMs: NOW });
  const both = r.lanes.find((l) => l.lane === 'tara_rm'); const alone = r.lanes.find((l) => l.lane === 'tara_only');
  assert.ok(both.txn_change_pct - alone.txn_change_pct > 2, `a plain comparison would credit the call: ${both.txn_change_pct} against ${alone.txn_change_pct}`);
  assert.ok(Math.abs(r.stratified.txn_pts) < 1, `matched on size and recent history the call adds nothing: ${r.stratified.txn_pts}`);
  assert.equal(both.verdict, 'no_effect');
  assert.ok(r.stratified.bands.some((b) => b.slipping) && r.stratified.bands.some((b) => !b.slipping), 'both kinds of group were compared');
});

test('every group carries its working: what was looked at, who is in it, what happened, and how the judgement was made, with the numbers and thresholds', () => {
  const { db, businessId } = setup();
  const r = impact.compute(db, businessId, { nowMs: NOW });
  for (const lane of r.lanes) {
    const titles = lane.working.map((s) => s.title);
    assert.deepEqual(titles.slice(0, 4), ['What we looked at', 'Where every number comes from', 'Who is in this group', 'What happened to them'], lane.lane);
    const who = lane.working[2].table.rows;
    assert.equal(who.reduce((a, row) => a + Number(String(row[2]).replace(/,/g, '')), 0), 100, 'the four groups add up to every CSP');
  }
  const rm = r.lanes.find((l) => l.lane === 'tara_rm').working.find((s) => s.title === 'How an RM call is separated from TARA');
  assert.equal(rm.table.rows.length, 10, '5 sizes x slipping or steady');
  assert.ok(rm.table.rows.some((row) => row[8] === 'yes'));
  assert.ok(rm.formula.includes('='), 'the weighted average is written out');
  assert.deepEqual(rm.checks.map((c) => c.test), ['Groups with enough CSPs on both sides', 'Size of the difference', 'Groups pointing the same way', 'More than chance']);
  assert.ok(rm.checks.every((c) => c.pass === true), 'a 10 point lift in every group passes all three checks');
  assert.match(rm.note, /helping/);
});

test('a group that was skipped says why, and the headline says how its two parts are added', () => {
  const { db, businessId } = setup();
  const r = impact.compute(db, businessId, { nowMs: NOW });
  const cells = r.lanes.find((l) => l.lane === 'tara_rm').working.find((s) => s.title === 'How an RM call is separated from TARA').table.rows;
  const skipped = cells.filter((row) => row[8] !== 'yes');
  assert.ok(skipped.every((row) => /needs at least 8 CSPs on each side|no transactions/.test(row[8])));
  const head = r.summary.working[0];
  assert.equal(head.title, 'How the headline is built');
  assert.deepEqual(head.facts.map((f) => f.label), ['TARA alone', 'An RM call on top', 'TARA + RM']);
  assert.match(head.note, /rough guide/);
  assert.equal(r.summary.thresholds.min_group, 8);
});

test('TARA alone shows the before-and-after it rests on and the check that no untouched group exists; groups too small to judge say so', () => {
  const { db, businessId } = setup();
  const r = impact.compute(db, businessId, { nowMs: NOW });
  const only = r.lanes.find((l) => l.lane === 'tara_only').working.find((s) => /own effect/.test(s.title));
  assert.equal(only.checks[0].pass, false, 'five CSPs are not an untouched group of 30');
  const small = r.lanes.find((l) => l.lane === 'neither').working.find((s) => s.title === 'Why this group cannot be judged');
  assert.equal(small.checks[0].pass, false);
  assert.match(small.note, /cannot tell/);
});

test('the stored day is rewritten when it was saved before the working existed', () => {
  const { db, businessId } = setup();
  impact.refresh(db, businessId, { nowMs: NOW });
  const old = JSON.parse(db.prepare("SELECT detail FROM impact_daily WHERE lane = 'network'").get().detail);
  delete old.summary.v; delete old.summary.working;
  db.prepare("UPDATE impact_daily SET detail = ? WHERE lane = 'network'").run(JSON.stringify(old));
  const o = impact.overview(db, businessId, { nowMs: NOW });
  assert.ok(o.summary.working.length >= 1, 'the old row was refreshed on first look');
  assert.ok(o.lanes.every((l) => l.working.length >= 3));
});

test('the data behind each number is listed with its source and rule, with the counts of this business', () => {
  const { db, businessId } = setup();
  const src = impact.compute(db, businessId, { nowMs: NOW }).lanes[0].working.find((s) => s.title === 'Where every number comes from');
  const names = src.table.rows.map((r) => r[0]);
  assert.deepEqual(names, ['Transactions, enrolments', 'Active CSPs', 'A TARA message', 'An AI call', 'An RM call', 'Size of a CSP', 'Slipping', 'Working day', 'Rising / falling most']);
  assert.match(src.table.rows[1][2], /100 CSPs/);
  assert.match(src.table.rows[2][2], /95 CSPs/, 'five of the hundred got no message');
  assert.match(src.table.rows[4][2], /50 CSPs/, 'every odd CSP is on an RM list');
});

test('TARA alone also shows the context that can mislead a before-and-after: the weeks, the holidays the calendar knows and those entered, and how messaging started', () => {
  const { db, businessId } = setup();
  // a stretch of days before and since TARA began (a Monday, 7 Sep), for one CSP; Sundays and the 2 Oct holiday are rest days
  const ins = db.prepare('INSERT OR IGNORE INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0)');
  for (let d = Date.parse('2026-07-20'); d <= Date.parse('2026-10-19'); d += 86400e3) ins.run(businessId, 'C001', new Date(d).toISOString().slice(0, 10), 100);
  const me = db.prepare("SELECT id FROM micro_entrepreneur WHERE external_ref = 'C010'").get().id;
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('first', ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', '2026-09-07', 'normal', 'hi', 'included_in_export', ?, 'x', ?, 'x')`).run(businessId, me, NOW, NOW);
  db.prepare("INSERT OR REPLACE INTO working_holiday (business_id, date, name, created_at, created_by) VALUES (?, '2026-10-12', 'Dussehra', ?, 'x')").run(businessId, NOW);
  const r = impact.compute(db, businessId, { nowMs: NOW });
  const ctx = r.lanes.find((l) => l.lane === 'tara_only').working.find((s) => /What else was going on/.test(s.title));
  assert.ok(ctx, 'the context step is there once a before-and-after exists');
  assert.ok(ctx.table.rows.length >= 10, 'one row per week');
  assert.ok(ctx.table.rows.some((row) => /began this week/.test(row[5])), 'the week messaging began is marked');
  const facts = Object.fromEntries(ctx.facts.map((f) => [f.label, f.value]));
  assert.match(facts['Holidays entered by the business'], /Dussehra/);
  assert.match(facts['Holidays the calendar knows'], /2026-10-02 Gandhi Jayanti/);
  assert.ok(r.summary.working.some((s) => /What else was going on/.test(s.title)), 'the headline shows it too');
  // with no holiday entered, it says so and why that matters
  db.prepare('DELETE FROM working_holiday').run();
  const none = impact.compute(db, businessId, { nowMs: NOW }).lanes.find((l) => l.lane === 'tara_only').working.find((s) => /What else was going on/.test(s.title)).facts.find((f) => f.label === 'Holidays entered by the business');
  assert.match(none.value, /NO holidays/);
  assert.match(none.note, /festival weeks/);
});

test('a gap is called a lift only when it is also more than chance: a clean 10 point gap is, the same gap buried in noise is not', () => {
  const clean = impact.compute(...(() => { const { db, businessId } = setup(); return [db, businessId, { nowMs: NOW }]; })());
  const rmClean = clean.lanes.find((l) => l.lane === 'tara_rm');
  assert.equal(rmClean.verdict, 'helping');
  assert.equal(rmClean.confidence, 'high');
  const chance = rmClean.working.find((s) => s.title === 'Is it more than chance?');
  assert.ok(chance, 'the test is shown with its range');
  assert.equal(chance.checks[0].pass, true);
  assert.ok(chance.facts.find((f) => f.label === 'Range in 95 of 100 draws').value.includes('to'));

  // an RM effect of two points while every CSP also moves by up to +-40% on its own: a gap of this size is easily luck
  const { db, businessId } = setup({ rmEffect: 0.02, noise: 0.4 });
  const noisy = impact.compute(db, businessId, { nowMs: NOW });
  const rm = noisy.lanes.find((l) => l.lane === 'tara_rm');
  assert.equal(rm.verdict, 'no_effect', 'not claimed: the gap could be luck');
  assert.ok(['medium', 'low'].includes(rm.confidence));
  assert.match(rm.reasons.find((r) => r.title === 'Is it more than chance?').text, /could be luck|does not include zero/);
});

test('the same data always gives the same chance test, and the headline says what was tested and how', () => {
  const a = impact.compute(...(() => { const { db, businessId } = setup({ rmEffect: 0.05, noise: 0.2 }); return [db, businessId, { nowMs: NOW }]; })());
  const b = impact.compute(...(() => { const { db, businessId } = setup({ rmEffect: 0.05, noise: 0.2 }); return [db, businessId, { nowMs: NOW }]; })());
  const rng = (r) => r.lanes.find((l) => l.lane === 'tara_rm').working.find((s) => s.title === 'Is it more than chance?').facts.map((f) => f.value);
  assert.deepEqual(rng(a), rng(b));
  const head = a.summary.working.find((s) => s.title === 'Is it more than chance?');
  assert.deepEqual(head.facts.map((f) => f.label), ['TARA alone', 'An RM call on top']);
  assert.equal(a.summary.thresholds.chance_draws, 1000);
  assert.equal(a.summary.thresholds.chance_level, 95);
});

test('TARA alone is tested too: against day-to-day noise, against the business own swings before TARA, and without the weeks that look like a slump', () => {
  const { db, businessId } = setup();
  const ins = db.prepare('INSERT OR IGNORE INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0)');
  // 100 a day before TARA began on 7 Sep, 130 a day since; a slump week (40 a day) on 14 Sep
  for (let d = Date.parse('2026-07-20'); d <= Date.parse('2026-10-19'); d += 86400e3) { const date = new Date(d).toISOString().slice(0, 10); ins.run(businessId, 'C001', date, date < '2026-09-07' ? 100 + (d / 86400e3) % 7 : date >= '2026-09-14' && date < '2026-09-21' ? 40 : 130 + (d / 86400e3) % 7); }
  const me = db.prepare("SELECT id FROM micro_entrepreneur WHERE external_ref = 'C010'").get().id;
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('first', ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', '2026-09-07', 'normal', 'hi', 'included_in_export', ?, 'x', ?, 'x')`).run(businessId, me, NOW, NOW);
  const r = impact.compute(db, businessId, { nowMs: NOW });
  const only = r.lanes.find((l) => l.lane === 'tara_only');
  const sec = only.working.find((s) => /more than chance/.test(s.title) && /swings/.test(s.title));
  assert.ok(sec, 'the three tests are shown');
  assert.deepEqual(sec.checks.map((c) => c.test), ['More than day-to-day noise', "Bigger than the business's own swings", 'Holds without the slump weeks']);
  assert.equal(sec.checks[0].pass, true, 'a 30% rise is not day-to-day noise');
  assert.ok(sec.facts.some((f) => f.label === 'Weeks that look like a slump' && /2026-09-14/.test(f.value)), 'the slump week is named');
  assert.ok(only.reasons.some((x) => x.title === 'Is it more than chance?'));
  assert.ok(!JSON.stringify(r).includes('__raw'), 'the CSPs behind each group are used for the test but never saved');
  assert.ok(JSON.stringify(r).length < 400000, 'the saved answer stays small');
});

test('once the daily Area watch has weather history, the context shows how much of each week had rain and whether the two periods differ', () => {
  const { db, businessId } = setup();
  const ins = db.prepare('INSERT OR IGNORE INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0)');
  for (let d = Date.parse('2026-07-20'); d <= Date.parse('2026-10-19'); d += 86400e3) ins.run(businessId, 'C001', new Date(d).toISOString().slice(0, 10), 100);
  const me = db.prepare("SELECT id FROM micro_entrepreneur WHERE external_ref = 'C010'").get().id;
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('first', ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', '2026-09-07', 'normal', 'hi', 'included_in_export', ?, 'x', ?, 'x')`).run(businessId, me, NOW, NOW);
  const noWeather = impact.compute(db, businessId, { nowMs: NOW }).lanes.find((l) => l.lane === 'tara_only').working.find((s) => /What else was going on/.test(s.title));
  assert.equal(noWeather.table.head.length, 6, 'no weather history yet: no weather column');
  // 100 CSPs in one district; it rained 40 mm every day from 14 Sep and never before
  db.prepare("INSERT INTO area_place (id, business_id, district, state, lat, lon, csps) VALUES ('pl', ?, 'Patna', 'Bihar', 25.6, 85.1, 100)").run(businessId);
  const w = db.prepare('INSERT INTO area_weather (place_id, date, rain_mm, tmax, tmin, gust_kmh, code, flags, is_forecast, fetched_at) VALUES (?, ?, ?, 30, 20, 10, 1, ?, 0, 1)');
  for (let d = Date.parse('2026-07-20'); d <= Date.parse('2026-10-19'); d += 86400e3) { const date = new Date(d).toISOString().slice(0, 10); w.run('pl', date, date >= '2026-09-14' ? 40 : 0, '[]'); }
  const sec = impact.compute(db, businessId, { nowMs: NOW }).lanes.find((l) => l.lane === 'tara_only').working.find((s) => /What else was going on/.test(s.title));
  assert.equal(sec.table.head[5], 'CSPs in a rain-hit district');
  const rowOf = (week) => sec.table.rows.find((r) => r[0] === week);
  assert.equal(rowOf('2026-08-03')[5], '0%');
  assert.equal(rowOf('2026-09-21')[5], '100%');
  const fact = sec.facts.find((f) => f.label === 'Weather in the two periods');
  assert.match(fact.value, /0% of CSPs .* before, \d+(\.\d+)?% since/);
});

test('windows with different numbers of working days are compared per working day: a window with a festival does not look like a fall', () => {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const businessId = seedBusiness(db);
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0)');
  // 30 CSPs, each doing 100 a working day in both windows. The judged window (7 - 20 Oct) loses 3 days to a festival, so its raw total is lower.
  const rest = new Set(['2026-10-11', '2026-10-18', '2026-10-04', '2026-09-27', '2026-10-02', '2026-10-14', '2026-10-15', '2026-10-16']);
  for (let i = 1; i <= 30; i += 1) {
    const code = `W${String(i).padStart(3, '0')}`;
    seedMicroEntrepreneur(db, businessId, { external_ref: code, full_name: `Csp ${i}`, phone_e164: `+9190001${String(i).padStart(5, '0')}` });
    for (let d = Date.parse('2026-08-05'); d <= Date.parse('2026-10-20'); d += 86400e3) { const date = new Date(d).toISOString().slice(0, 10); daily.run(businessId, code, date, rest.has(date) ? 0 : 100); }
  }
  const hol = db.prepare("INSERT INTO working_holiday (business_id, date, name, created_at, created_by) VALUES (?, ?, 'Festival', 1, 'x')");
  for (const d of ['2026-10-14', '2026-10-15', '2026-10-16']) hol.run(businessId, d);
  const r = impact.compute(db, businessId, { nowMs: NOW });
  assert.equal(r.working_days.pre, 11, '23 Sep - 6 Oct: 14 days less 2 Sundays and Gandhi Jayanti');
  assert.equal(r.working_days.post, 9, '7 - 20 Oct: 14 days less 2 Sundays and the 3 festival days');
  assert.equal(r.working_days.scale, 1.222, 'the judged window is multiplied by 11/9');
  assert.equal(r.network.txns_pre, 33000);
  assert.equal(r.network.txns_post, 33000, '30 CSPs x 9 working days x 100, scaled to 11 working days');
  assert.equal(r.network.txn_change_pct, 0, 'every CSP did exactly the same per working day, so nothing changed (raw totals would say -18.2%)');
  const lane = r.lanes.find((l) => l.csps > 0);
  const table = lane.working.find((s) => s.title === 'What happened to them').table;
  assert.match(table.head[1], /11 working days/);
  assert.match(table.head[2], /scaled to 11 working days/);
  assert.match(lane.working[0].facts.find((f) => f.label === 'Scaled to the same working days').note, /11\/9/);
});

test('every group says in one plain sentence what its verdict means, with the numbers and without overclaiming', () => {
  const clean = impact.compute(...(() => { const { db, businessId } = setup(); return [db, businessId, { nowMs: NOW }]; })());
  const rm = clean.lanes.find((l) => l.lane === 'tara_rm');
  assert.match(rm.plain, /adds \+?\d/);
  assert.match(rm.plain, /more than chance/);
  const small = clean.lanes.find((l) => l.lane === 'neither');
  assert.match(small.plain, /Not judged/);
  const noisy = impact.compute(...(() => { const { db, businessId } = setup({ rmEffect: 0.02, noise: 0.4 }); return [db, businessId, { nowMs: NOW }]; })());
  const unproven = noisy.lanes.find((l) => l.lane === 'tara_rm');
  assert.equal(unproven.verdict, 'no_effect');
  assert.match(unproven.plain, /includes zero, so it could be luck\. Neither a benefit nor a harm is shown/);
  assert.ok(noisy.lanes.every((l) => typeof l.plain === 'string' && l.plain.length > 20));
  assert.ok(!JSON.stringify(noisy).includes('No visible lift'), 'the old wording is gone');
});

test('three periods: before TARA, TARA alone, TARA + RM, each against the one before, and RM alone is reported with its reason, not a number', () => {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const businessId = seedBusiness(db);
  const me = seedMicroEntrepreneur(db, businessId, { external_ref: 'C1', full_name: 'One', phone_e164: '+919000000001' });
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 1, 0, 0, 0, 0, ?, 0, 0)');
  const day = (n) => new Date(Date.UTC(2026, 7, 1) + n * 86400e3).toISOString().slice(0, 10); // 1 Aug + n
  // 1 Aug .. 20 Sep: 100 a day; 21 Sep .. 4 Oct (TARA only): 110; 5 Oct .. 25 Oct (TARA + RM): 132. Sundays are left out by the calendar.
  for (let n = 0; n < 86; n++) { const d = day(n); daily.run(businessId, 'C1', d, d < '2026-09-21' ? 100 + (n % 3) : d < '2026-10-05' ? 110 + (n % 3) : 132 + (n % 3)); }
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('n1', ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', '2026-09-21', 'normal', 'hi', 'included_in_export', 1, 'x', 1, 'x')`).run(businessId, me);
  db.prepare(`INSERT INTO rm_daily_plan (id, business_id, plan_date, rm_name, external_ref, csp_name, rank, priority, daily_target_txns, daily_target_inr, recoverable_inr, reasons, talk_points, opening_line, status, generated_at)
              VALUES ('r1', ?, '2026-10-05', 'R1', 'C1', 'n', 1, 'normal', 0, 0, 0, '[]', '[]', 'hi', 'open', 1)`).run(businessId);
  const e = impact.eras(db, businessId, '2026-10-25', new Map(), 1, { csps: 16, txns_pre: 0, txns_post: 0 });
  const by = Object.fromEntries(e.periods.map((p) => [p.key, p]));
  assert.deepEqual(e.periods.map((p) => p.key), ['before', 'tara_only', 'tara_rm']);
  assert.ok(Math.abs(by.tara_only.vs_before.change_pct - 10) < 1.5, `${by.tara_only.vs_before.change_pct}`);
  assert.ok(Math.abs(by.tara_rm.vs_before.change_pct - 32) < 2, `${by.tara_rm.vs_before.change_pct}`);
  assert.ok(Math.abs(by.tara_rm.vs_previous.change_pct - 20) < 2, 'the RM period against TARA alone');
  assert.equal(by.tara_rm.vs_previous.against, 'TARA alone');
  assert.deepEqual(by.tara_rm.coverage, { on_rm_list: 1, active: 1, share_pct: 100 });
  assert.match(by.tara_rm.plain, /date range for every CSP/);
  assert.equal(by.tara_rm.vs_previous.significant, true);
  assert.equal(e.rm_alone.available, false);
  assert.match(e.rm_alone.reason, /never a period with RMs and no TARA/);
  const p = (era, k) => by[era].params.find((x) => x.key === k);
  assert.deepEqual(by.tara_rm.params.map((x) => x.key), ['t', 'g', 'e', 'a'], 'every parameter is judged, not only transactions');
  assert.equal(p('tara_rm', 'e').ok, true);
  assert.ok(Math.abs(p('tara_rm', 't').change_pct - by.tara_rm.vs_previous.change_pct) < 0.01, 'the transactions row is the same judgement');
  assert.equal(by.before.params.find((x) => x.key === 't').per_day > 90, true);
  assert.ok(e.months.length >= 2 && e.months.every((m) => m.working_days > 0), 'a month-by-month path is given');
});

test('a period with too few working days is not read', () => {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const businessId = seedBusiness(db);
  const me = seedMicroEntrepreneur(db, businessId, { external_ref: 'C1', full_name: 'One', phone_e164: '+919000000001' });
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 1, 0, 0, 0, 0, 100, 0, 0)');
  for (let n = 0; n < 40; n++) daily.run(businessId, 'C1', new Date(Date.UTC(2026, 7, 1) + n * 86400e3).toISOString().slice(0, 10));
  db.prepare(`INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, priority, language, status, created_at, created_by, updated_at, updated_by)
              VALUES ('n1', ?, 'p', 'g', ?, 'whatsapp', 'w', 'y', 'c', '2026-09-08', 'normal', 'hi', 'included_in_export', 1, 'x', 1, 'x')`).run(businessId, me);
  const e = impact.eras(db, businessId, '2026-09-10', new Map(), 1, { csps: 0, txns_pre: 0, txns_post: 0 });
  assert.equal(e.periods.find((p) => p.key === 'tara_only').vs_before.ok, false);
});

test('the three groups are compared in the same window, and the TARA + RM change is taken apart into market, TARA and the RM call, adding up to the whole', () => {
  const { db, businessId } = setup();
  const r = impact.compute(db, businessId, { nowMs: NOW });
  assert.deepEqual(r.groups.map((g) => g.lane), ['tara_only', 'tara_rm', 'rm_only']);
  const both = r.groups.find((g) => g.lane === 'tara_rm');
  assert.deepEqual(both.params.map((p) => p.key), ['t', 'g', 'e', 'a'], 'every parameter, not only transactions');
  const b = both.breakdown;
  assert.deepEqual(b.parts.map((x) => x.key), ['market', 'tara', 'rm']);
  assert.ok(Math.abs(b.parts[2].pts - 10) < 0.5, `the RM part: ${b.parts[2].pts}`);
  const sum = b.parts.reduce((a, x) => a + x.pts, 0);
  assert.ok(Math.abs(sum - b.total_pct) < 0.3, `${sum} against ${b.total_pct}`);
  assert.match(both.plain, /Taking apart/);
  const ra = r.groups.find((g) => g.lane === 'rm_only');
  assert.equal(ra.tone_word, 'Too few to judge');
  assert.match(ra.plain, /cannot be separated/);
  assert.ok(!JSON.stringify(r.groups).match(/\b20\d\d-\d\d-\d\d\b/), 'no dates in the group comparison');
});

test('the judgement starts from the month TARA began, not the last two fortnights, once enough days have passed; before that it falls back to 14 days', () => {
  const { db, businessId } = setup();
  const short = impact.compute(db, businessId, { nowMs: NOW });
  assert.equal(short.window.mode, 'last_fortnight', 'the fixture has only days since the first message: too few');
  // move TARA's first message back to the previous month: now a baseline month and a judged span exist
  db.prepare("UPDATE nudge SET scheduled_for = '2026-09-23' WHERE scheduled_for = '2026-10-20'").run();
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 1, 0, 0, 0, 0, ?, 0, 0)');
  for (let i = 1; i <= 100; i++) { const code = `C${String(i).padStart(3, '0')}`; daily.run(businessId, code, '2026-09-10', 100 + i * 10); }
  const long = impact.compute(db, businessId, { nowMs: NOW });
  assert.equal(long.window.mode, 'from_start_month');
  assert.deepEqual(long.window.pre, ['2026-09-01', '2026-09-30']);
  assert.deepEqual(long.window.post, ['2026-10-01', '2026-10-20']);
  assert.match(long.window.text, /against September 2026, the month TARA began/);
  assert.equal(long.window_days, 20);
});
