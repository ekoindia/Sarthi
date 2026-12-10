'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const ev = require('../eval');

const DAY = 86400000;
const NOW = Date.parse('2026-10-20T06:00:00Z');

function fixture() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const mk = (ref, name, rm, geo) => {
    const id = seedMicroEntrepreneur(db, businessId, { external_ref: ref, full_name: name });
    db.prepare('UPDATE micro_entrepreneur SET rm_name = ? WHERE id = ?').run(rm, id);
    db.prepare('INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, rbo, lho) VALUES (?, ?, ?, ?, ?, ?)').run(ref, name, ...geo);
    return id;
  };
  // A and B share branch 1 / RBO Ambala / LHO Chandigarh; C is in Patna.
  const a = mk('A', 'Asha', 'Amuda', ['1', 'BR1', 'Ambala', 'Chandigarh']);
  const b = mk('B', 'Bala', 'Amuda', ['1', 'BR1', 'Ambala', 'Chandigarh']);
  const c = mk('C', 'Chand', 'Vandana', ['9', 'BR9', 'Saharsa', 'Patna']);
  return { db, businessId, a, b, c };
}

function nudge(db, businessId, meId, id, at, status, shape, goal = 'g') {
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, language, status, export_shape, sent_at, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'p', ?, ?, 'whatsapp', 'm', 'w', '', '2026-10-01', 'hi', ?, ?, ?, ?, 't', ?, 't')`
  ).run(id, businessId, goal, meId, status, shape, at, at, at);
  db.exec('PRAGMA foreign_keys = ON');
}
function progress(db, businessId, meId, id, at, value = 1, kind = 'delta', goal = 'g', day = '2026-10-01') {
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO progress_event (id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind, unit, period_key, source, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'count', '2026-10', 'system_feed', ?, 't', ?, 't')`
  ).run(id, businessId, goal, meId, day, at, value, kind, at, at);
  db.exec('PRAGMA foreign_keys = ON');
}

test('only matured messages are judged, and "acted" means progress within 7 days after the send', () => {
  const { db, businessId, a, b } = fixture();
  nudge(db, businessId, a, 'n1', NOW - 12 * DAY, 'included_in_export', 'target_gap_short'); // matured, acted
  progress(db, businessId, a, 'p1', NOW - 10 * DAY);
  nudge(db, businessId, b, 'n2', NOW - 12 * DAY, 'included_in_export', 'target_gap_short'); // matured, no progress
  nudge(db, businessId, b, 'n3', NOW - 2 * DAY, 'included_in_export', 'slab_push'); // too recent to judge
  nudge(db, businessId, b, 'n4', NOW - 3 * DAY, 'send_failed', null); // failed, never judged
  const r = ev.computeEval(db, { businessId, nowMs: NOW });
  const biz = r.nodes.find((n) => n.level === 'business');
  assert.deepEqual([biz.sent, biz.failed, biz.matured, biz.acted], [3, 1, 2, 1]);
  const v = Object.fromEntries(r.versions.map((x) => [x.template, [x.sent, x.matured, x.acted]]));
  assert.deepEqual(v, { tara_target_gap_v1: [2, 2, 1], tara_slab_push_v1: [1, 0, 0] });
});

test('every level is the exact sum of what is under it: CSP > Branch > RBO > LHO > business, and RM separately', () => {
  const { db, businessId, a, b, c } = fixture();
  nudge(db, businessId, a, 'n1', NOW - 12 * DAY, 'included_in_export', 'commission');
  nudge(db, businessId, c, 'n2', NOW - 12 * DAY, 'included_in_export', 'commission');
  progress(db, businessId, c, 'p1', NOW - 11 * DAY);
  const { nodes } = ev.computeEval(db, { businessId, nowMs: NOW });
  const get = (level, key) => nodes.find((n) => n.level === level && n.node_key === key);
  assert.deepEqual([get('lho', 'Chandigarh').csps, get('lho', 'Chandigarh').matured, get('lho', 'Chandigarh').acted], [2, 1, 0]);
  assert.deepEqual([get('lho', 'Patna').csps, get('lho', 'Patna').matured, get('lho', 'Patna').acted], [1, 1, 1]);
  assert.equal(get('rbo', 'Chandigarh|Ambala').parent_key, 'Chandigarh');
  assert.equal(get('branch', 'Chandigarh|Ambala|1').csps, 2);
  assert.equal(get('rm', 'Amuda').matured, 1);
  assert.equal(get('csp', 'A').parent_key, 'Chandigarh|Ambala|1');
  const sumLho = nodes.filter((n) => n.level === 'lho').reduce((s, n) => s + n.matured, 0);
  assert.equal(sumLho, get('business', 'all').matured);
});

test('the baseline only counts 7-day windows with no message before them, per goal, so lift is message rate minus baseline', () => {
  const grew = new Map([['g', [NOW - 10 * DAY]]]);
  const j = ev.judgeCsp({ sent: [{ at: NOW - 12 * DAY, goal: 'g', template: 't' }], failed: 0 }, grew, ['g'], NOW);
  assert.deepEqual([j.matured, j.acted], [1, 1]);
  // the 7 days after the message are excluded from the baseline, so fewer than 28 windows remain
  assert.ok(j.base_windows < 28 && j.base_windows > 15, `windows ${j.base_windows}`);
  const none = ev.judgeCsp(undefined, undefined, ['g1', 'g2'], NOW);
  assert.deepEqual([none.sent, none.base_windows, none.base_acted], [0, 56, 0], 'no message at all: every goal, 28 windows each');
  const onlyMessaged = ev.judgeCsp({ sent: [{ at: NOW - 50 * DAY, goal: 'g1', template: 't' }], failed: 0 }, undefined, ['g1', 'g2', 'g3'], NOW);
  assert.equal(onlyMessaged.base_windows, 28, 'only the messaged goal g1 is compared with itself, not g2/g3');
  const every = new Map([['g1', Array.from({ length: 60 }, (_, i) => NOW - i * DAY + 1)]]);
  const always = ev.judgeCsp(undefined, every, ['g1'], NOW);
  assert.equal(always.base_acted, always.base_windows, 'a goal that grows every day has a 100% baseline');
});

test('a message is judged on the goal it was about: growth in another goal does not count', () => {
  const m = { sent: [{ at: NOW - 12 * DAY, goal: 'pmjdy', template: 't' }], failed: 0 };
  const other = ev.judgeCsp(m, new Map([['loginDays', [NOW - 10 * DAY]]]), ['pmjdy', 'loginDays'], NOW);
  assert.deepEqual([other.matured, other.acted], [1, 0]);
  const same = ev.judgeCsp(m, new Map([['pmjdy', [NOW - 10 * DAY]]]), ['pmjdy', 'loginDays'], NOW);
  assert.deepEqual([same.matured, same.acted], [1, 1]);
  const goalless = ev.judgeCsp({ sent: [{ at: NOW - 12 * DAY, goal: null, template: 'tara_feed_v1' }], failed: 0 }, new Map([['loginDays', [NOW - 10 * DAY]]]), ['loginDays'], NOW);
  assert.equal(goalless.acted, 1, 'a Feed message with no goal counts growth in any goal');
});

test('a run is stored as a daily snapshot with telemetry; reading gives the level, the node trend and the versions', () => {
  const { db, businessId, a } = fixture();
  nudge(db, businessId, a, 'n1', NOW - 12 * DAY, 'included_in_export', 'target_gap_short');
  progress(db, businessId, a, 'p1', NOW - 10 * DAY);
  const r = ev.runAgentEval(db, { businessId, trigger: 'manual', nowMs: NOW });
  assert.equal(r.status, 'completed');
  ev.runAgentEval(db, { businessId, trigger: 'manual', nowMs: NOW + DAY });
  const o = ev.overview(db, { businessId, level: 'lho' });
  assert.equal(o.as_of, '2026-10-21');
  assert.deepEqual(o.nodes.map((n) => n.name).sort(), ['Chandigarh', 'Patna']);
  assert.equal(o.nodes.find((n) => n.name === 'Chandigarh').acted_rate, 100);
  assert.equal(o.versions[0].template, 'tara_target_gap_v1');
  assert.equal(o.last_run.status, 'completed');
  const d = ev.nodeDetail(db, { businessId, level: 'csp', key: 'A' });
  assert.deepEqual(d.history.map((h) => h.as_of), ['2026-10-20', '2026-10-21']);
  assert.equal(ev.nodeDetail(db, { businessId, level: 'csp', key: 'nope' }), null);
  const kids = ev.overview(db, { businessId, level: 'rbo', parent: 'Chandigarh' });
  assert.deepEqual(kids.nodes.map((n) => n.name), ['Ambala']);
});

test('a daily running-total record with no increase is not progress; an increase is', () => {
  const { db, businessId, a, b } = fixture();
  nudge(db, businessId, a, 'n1', NOW - 12 * DAY, 'included_in_export', 'target_gap_short', 'gA');
  nudge(db, businessId, b, 'n2', NOW - 12 * DAY, 'included_in_export', 'target_gap_short', 'gB');
  // A: the total sits at 5 every day after the message (the sync keeps writing it): no progress
  for (let i = 0; i < 6; i += 1) progress(db, businessId, a, `a${i}`, NOW - (14 - i) * DAY, 5, 'absolute', 'gA', `2026-10-0${i + 1}`);
  // B: the total goes 5 -> 6 the day after the message: progress
  progress(db, businessId, b, 'b0', NOW - 13 * DAY, 5, 'absolute', 'gB', '2026-10-01');
  progress(db, businessId, b, 'b1', NOW - 11 * DAY, 6, 'absolute', 'gB', '2026-10-02');
  const { nodes } = ev.computeEval(db, { businessId, nowMs: NOW });
  const csp = (k) => nodes.find((n) => n.level === 'csp' && n.node_key === k);
  assert.deepEqual([csp('A').matured, csp('A').acted], [1, 0]);
  assert.deepEqual([csp('B').matured, csp('B').acted], [1, 1]);
});

test('the overview names the agent behind each message version, lists the runs, and can list one RM\'s CSPs', () => {
  const { db, businessId, a, c } = fixture();
  nudge(db, businessId, a, 'n1', NOW - 12 * DAY, 'included_in_export', 'sara_digest');
  nudge(db, businessId, c, 'n2', NOW - 12 * DAY, 'included_in_export', 'commission');
  ev.runAgentEval(db, { businessId, trigger: 'manual', nowMs: NOW });
  const o = ev.overview(db, { businessId, level: 'lho' });
  assert.deepEqual(o.versions.map((v) => [v.template, v.agent]).sort(), [['SARA weekly focus digest', 'SARA · scheme digest'], ['tara_commission_v1', 'Eric · rural commission']]);
  assert.equal(o.runs.length, 1);
  assert.equal(o.runs[0].status, 'completed');
  const amuda = ev.overview(db, { businessId, level: 'csp', rm: 'Amuda' });
  assert.deepEqual(amuda.nodes.map((n) => n.key).sort(), ['A', 'B']);
  const rms = ev.overview(db, { businessId, level: 'rm' });
  assert.deepEqual(rms.nodes.map((n) => n.name).sort(), ['Amuda', 'Vandana']);
});

test('one CSP, agent by agent: each product agent, the focus agent, the sender and the insights agent are judged on their own work', () => {
  const { db, businessId, a } = fixture();
  const goal = (ref, name) => seedGoal(db, businessId, a, seedProductActivity(db, businessId, { external_ref: ref, name }), { external_ref: `g-${ref}` });
  const gJdy = goal('pmjdy', 'PMJDY');
  const gJjby = goal('pmjjby', 'PMJJBY');
  // two messages about PMJDY (one worked, one not) and one about PMJJBY (pending)
  nudge(db, businessId, a, 'n1', NOW - 14 * DAY, 'included_in_export', 'target_gap_short', gJdy);
  nudge(db, businessId, a, 'n2', NOW - 9 * DAY, 'included_in_export', 'target_gap_short', gJdy);
  nudge(db, businessId, a, 'n3', NOW - 1 * DAY, 'included_in_export', 'target_gap_short', gJjby);
  nudge(db, businessId, a, 'n4', NOW - 3 * DAY, 'send_failed', null, gJjby);
  // PMJDY goes up the day after the first message only (5 -> 6)
  progress(db, businessId, a, 'p0', NOW - 15 * DAY, 5, 'absolute', gJdy, '2026-10-01');
  progress(db, businessId, a, 'p1', NOW - 13 * DAY, 6, 'absolute', gJdy, '2026-10-02');
  progress(db, businessId, a, 'p2', NOW - 5 * DAY, 6, 'absolute', gJdy, '2026-10-10');
  // focus plan picked PMJDY 14.5 days ago; an insight run applied 14.5 days ago
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare("INSERT INTO csp_focus_plan (id, business_id, micro_entrepreneur_id, version, status, planned_for, focus_goal_id, rationale, considered, last_planned_at, created_at, created_by, updated_at, updated_by) VALUES ('f1', ?, ?, 1, 'verified', '2026-10-08', ?, 'r', '[]', ?, ?, 't', ?, 't')").run(businessId, a, gJdy, NOW - 14.5 * DAY, NOW - 14.5 * DAY, NOW - 14.5 * DAY);
  db.prepare("INSERT INTO agent_insight_run (id, business_id, micro_entrepreneur_id, run_at, status, summary_json, created_at, created_by) VALUES ('i1', ?, ?, ?, 'applied', '{}', ?, 't')").run(businessId, a, NOW - 14.5 * DAY, NOW - 14.5 * DAY);
  db.exec('PRAGMA foreign_keys = ON');

  const { agents } = ev.agentEffectForCsp(db, { businessId, meId: a, nowMs: NOW });
  assert.deepEqual(Object.keys(agents).sort(), ['focus', 'insights', 'planner:pmjdy', 'planner:pmjjby', 'sender']);
  const jdy = agents['planner:pmjdy'];
  assert.deepEqual([jdy.sent, jdy.matured, jdy.acted], [2, 2, 1]);
  assert.deepEqual(jdy.events.map((e) => e.status), ['no', 'worked'], 'newest first');
  const jjby = agents['planner:pmjjby'];
  assert.deepEqual([jjby.sent, jjby.matured, jjby.events[0].status], [1, 0, 'pending']);
  assert.deepEqual([agents.sender.sent, agents.sender.failed, agents.sender.matured], [3, 1, 2]);
  assert.deepEqual([agents.focus.matured, agents.focus.acted], [1, 1], 'it picked PMJDY and PMJDY went up');
  assert.deepEqual([agents.insights.matured, agents.insights.acted], [1, 1]);
  assert.equal(ev.agentEffectForCsp(db, { businessId, meId: 'missing', nowMs: NOW }), null);
});
