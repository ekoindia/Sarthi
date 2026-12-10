'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const { runInsightsAgent } = require('../runner');
const insightsView = require('../../../org/insightsView');
const { LOWERING } = require('../../../agent/insights/scenarios');

const NOW = Date.parse('2026-10-26T06:00:00Z');

// Three CSPs with a PMSBY goal behind pace and no message ever sent to any of them. A goes quiet on 12 Oct (a long stretch of working days since), B keeps working and
// sells PMSBY while its branch does not, C is the one whose branch sells.
function setup() {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const biz = seedBusiness(db);
  const pa = seedProductActivity(db, biz, { name: 'PMSBY', external_ref: 'pmsby' });
  const branch = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, 'n', 'BR1', 'B', 'D', 'S', 'R', 'Delhi', 't')");
  const daily = db.prepare('INSERT INTO src_daily (business_id, code, date, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm) VALUES (?, ?, ?, 0, ?, 0, 0, 0, ?, 0, 0)');
  const out = {};
  for (const [code, name] of [['A1', 'Quiet Anil'], ['B1', 'Busy Bala'], ['C1', 'Selling Chand'], ['C2', 'Selling Chitra'], ['C3', 'Selling Chetan'], ['C4', 'Selling Charu']]) {
    const me = seedMicroEntrepreneur(db, biz, { external_ref: code, full_name: name });
    const g = seedGoal(db, biz, me, pa, { external_ref: `G-${code}` });
    db.prepare("UPDATE goal SET target_value = 20, progress_value = 3, progress_pct = 15, current_period_start = '2026-10-01', current_period_end = '2026-10-31', pace_status = 'at_risk' WHERE id = ?").run(g);
    db.prepare('UPDATE micro_entrepreneur SET whatsapp_opt_in = 1 WHERE id = ?').run(me); // opted in, so a message could reach it
    branch.run(code);
    out[code] = { me, goal: g };
  }
  for (let d = 1; d <= 26; d++) {
    const date = `2026-10-${String(d).padStart(2, '0')}`;
    if (d <= 12) daily.run(biz, 'A1', date, 0, 10);                       // A stops after 12 Oct
    daily.run(biz, 'B1', date, 0, 12);                                    // B works every day and sells no PMSBY
    for (const c of ['C1', 'C2', 'C3', 'C4']) daily.run(biz, c, date, 1, 12); // the others sell one a day
  }
  return { db, biz, out };
}

test('the review names what it found for each CSP, keeps the evidence, and asks for the change that fits: a push for a CSP that stopped, a push for one far behind its branch', async () => {
  const { db, biz, out } = setup();
  const r = await runInsightsAgent(db, { now: NOW });
  assert.ok(r.considered >= 6);
  const row = (code) => db.prepare('SELECT scenario, severity, assessment, evidence, recommendation_instruction AS rec, recommendation_directive_type AS type FROM agent_insight_knowledge WHERE micro_entrepreneur_id = ?').get(out[code].me);
  const a = row('A1');
  assert.equal(a.scenario, 'quiet_not_working');
  assert.equal(a.severity, 'high');
  assert.match(JSON.parse(a.evidence)[0], /No transaction for \d+ working days \(last on 2026-10-12\)/);
  assert.equal(a.type, 'priority_change');
  assert.equal(LOWERING.test(a.rec), false, 'a push reads as a push');
  const b = row('B1');
  assert.equal(b.scenario, 'peer_gap', 'working every day, selling none, while the branch sells');
  assert.match(b.assessment, /Sold 0 PMSBY in 14 days against 14 for its branch/, 'it names the scheme by its own name');
  assert.match(JSON.parse(b.evidence)[0], /Sold 0 PMSBY in 14 days; the median of the 4 other CSPs in its branch sold 14/);
  // what it asked for was applied as ordinary goal-scoped feedback, which the planner already honours
  const fb = db.prepare("SELECT instruction, directive_type, scope FROM agent_feedback WHERE goal_id = ? AND created_by = 'system:insights-agent'").get(out.A1.goal);
  assert.equal(fb.scope, 'goal');
  assert.match(fb.instruction, /^Raise this goal to high priority: no transaction for \d+ working days/);
  assert.equal(LOWERING.test(fb.instruction), false);
});

test('a CSP with no outreach at all is still reviewed when its daily numbers show something, and the page counts every scenario with its examples', async () => {
  const { db, biz, out } = setup();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM nudge').get().n, 0, 'nobody has been messaged');
  await runInsightsAgent(db, { now: NOW });
  assert.equal(db.prepare('SELECT COUNT(DISTINCT micro_entrepreneur_id) n FROM agent_insight_knowledge').get().n, 6, 'and every one was reviewed anyway');
  const v = await insightsView.overview(db, biz, { scenario: 'quiet_not_working', nowMs: NOW + 3600e3 });
  assert.equal(v.available, true);
  assert.equal(v.csps_reviewed, 6);
  const quiet = v.scenarios.find((s) => s.key === 'quiet_not_working');
  assert.equal(quiet.count, 1);
  assert.equal(quiet.effect_words, 'Pushes it');
  assert.ok(v.scenarios.length >= 19, 'every scenario is listed, found or not');
  assert.equal(v.summary.push + v.summary.step_back + v.summary.needs_person + v.summary.nothing, v.diagnoses);
  assert.equal(v.examples.length, 1);
  assert.equal(v.examples[0].name, 'Quiet Anil');
  assert.ok(v.examples[0].evidence.length >= 1);
  assert.equal(insightsView.forCsp(db, biz, 'A1')[0].title, 'Has stopped transacting');
});

test('running the review again the next day replaces yesterday\'s feedback instead of piling it up', async () => {
  const { db, out } = setup();
  await runInsightsAgent(db, { now: NOW });
  await runInsightsAgent(db, { now: NOW + 26 * 3600e3 });
  const active = db.prepare("SELECT COUNT(*) n FROM agent_feedback WHERE goal_id = ? AND created_by = 'system:insights-agent' AND status = 'active'").get(out.A1.goal).n;
  assert.equal(active, 1);
});

test('before the daily review has written anything the page works the same findings out now, read-only, and says it is a preview', async () => {
  const { db, biz } = setup();
  const before = db.prepare('SELECT COUNT(*) n FROM agent_feedback').get().n;
  const v = await insightsView.overview(db, biz, { nowMs: NOW });
  assert.equal(v.preview, true);
  assert.equal(v.available, true);
  assert.equal(v.scenarios.find((s) => s.key === 'quiet_not_working').count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_insight_knowledge').get().n, 0, 'nothing was written');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM agent_feedback').get().n, before, 'and nothing was applied to any plan');
  const one = await insightsView.overview(db, biz, { scenario: 'peer_gap', nowMs: NOW });
  assert.equal(one.examples[0].name, 'Busy Bala');
  await runInsightsAgent(db, { now: NOW });
  const after = await insightsView.overview(db, biz, { nowMs: NOW + 3600e3 });
  assert.equal(after.preview, false, 'once the review has written, the page shows what it wrote');
});
