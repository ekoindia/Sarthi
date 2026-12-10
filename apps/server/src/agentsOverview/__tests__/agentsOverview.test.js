'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedCallDay } = require('../../entities/jobs/__tests__/helpers');
const overview = require('..');

const NOW = Date.parse('2026-10-19T08:00:00Z'); // 13:30 IST, 19 Oct 2026
const OP = { role: 'operator', userId: 'op1', businessId: null };
const T0 = overview.istDayStart(NOW);

function seed() {
  const db = openDb(':memory:');
  const t = NOW;
  for (const id of ['biz', 'other']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('me1', 'biz', '1A1', 'Abhay', '+919876543210', 'active', ?, 'x', ?, 'x')").run(t, t);
  return db;
}
const byKey = (d, k) => d.agents.find((a) => a.key === k);

test('every agent is listed once, in plain groups, each with a link to its own page', () => {
  const d = overview.build(seed(), 'biz', NOW);
  assert.deepEqual(d.agents.map((a) => a.key), ['planner', 'sara', 'eric', 'eyes', 'senders', 'voice', 'rm_plan', 'growth', 'forecast', 'opportunities', 'watchdog', 'focus', 'verifier', 'hierarchy', 'insights', 'workspace', 'area_watch', 'retention']);
  assert.ok(d.agents.every((a) => a.link.startsWith('/') && a.purpose && a.name));
  assert.deepEqual([...new Set(d.agents.map((a) => a.group))], ['Messaging', 'Calling', 'Planning', 'Health', 'Hierarchy', 'People']);
  assert.equal(d.summary.need_attention, 0);
  assert.match(d.summary.headline, /All 18 agents are running normally/);
});

test('today\'s activity is counted per agent, and only today\'s', () => {
  const db = seed();
  const act = db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES (?, 'biz', 'me1', ?, 'PMJJBY', ?, ?, 'x')");
  act.run('a1', '2026-10-19', 'messaged', T0 + 3600e3);
  act.run('a2', '2026-10-18', 'messaged', T0 - 3600e3); // yesterday
  const d = overview.build(db, 'biz', NOW);
  assert.equal(byKey(d, 'sara').today.done, 1);
  assert.equal(byKey(d, 'sara').headline, '1 scheme messages sent today');
  assert.equal(byKey(d, 'sara').health, 'ok');
});

test('a failed send or a failed run marks the agent as needing attention, with the reason', () => {
  const db = seed();
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, detail, created_at, created_by) VALUES ('a1', 'biz', 'me1', '2026-10-19', 'APY', 'send_failed', 'x', ?, 'x')").run(T0 + 1000);
  db.prepare("INSERT INTO growth_run (id, business_id, trigger, started_at, finished_at, status, error) VALUES ('g1', 'biz', 'cron', ?, ?, 'failed', 'sheet missing')").run(T0, T0 + 5);
  const d = overview.build(db, 'biz', NOW);
  assert.equal(byKey(d, 'sara').health, 'attention');
  assert.match(byKey(d, 'sara').problem, /1 did not go out today/);
  assert.match(byKey(d, 'growth').problem, /last run failed: sheet missing/);
  assert.equal(d.summary.need_attention, 2);
  assert.match(d.summary.headline, /2 of 18 agents need attention/);
});

test('Login Day calls and open system problems show up under their own agents', () => {
  const db = seed();
  seedCallDay(db, { id: 'ld1', businessId: 'biz', circle: 'Patna', loginDate: '2026-10-19', callDate: '2026-10-19', status: 'calling' });
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('me2', 'biz', '1A2', 'Rajesh', '+919876543211', 'active', 1, 'x', 1, 'x')").run();
  const call = db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, mobile, branch_name, scheme_name, call_id, status, planned_at, handed_at) VALUES (?, 'ld1', 'biz', ?, ?, 'A', '9876543210', 'B', 'S', ?, ?, 1, ?)");
  call.run('c1', 'me1', '1A1', 'LD-1', 'queued', T0 + 1000);
  call.run('c2', 'me2', '1A2', 'LD-2', 'planned', null);
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('f1', 'biz', 'k', 'crit', 'Email did not send', '', 1, 1)").run();
  const d = overview.build(db, 'biz', NOW);
  assert.equal(byKey(d, 'voice').headline, '1 calls handed over today · 1 waiting');
  assert.equal(byKey(d, 'watchdog').health, 'attention');
});

test('another business\'s activity never counts', () => {
  const db = seed();
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('f9', 'other', 'k', 'crit', 'Other', '', 1, 1)").run();
  assert.equal(byKey(overview.build(db, 'biz', NOW), 'watchdog').health, 'quiet');
});

test('access: operator names a business, admin is pinned to their own, everyone else is refused', () => {
  const db = seed();
  const r = (actor, q) => overview.route({ db, actor, now: NOW }, q);
  assert.equal(r(OP, { businessId: 'biz' }).status, 200);
  assert.equal(r(OP, {}).status, 400);
  assert.equal(r(OP, { businessId: 'nope' }).status, 404);
  assert.equal(r({ userId: 'a', role: 'business_admin', businessId: 'other' }, { businessId: 'biz' }).body.business.id, 'other');
  for (const role of ['rm', 'standard_user', 'workspace_guest']) assert.equal(r({ userId: 'u', role, businessId: 'biz' }, { businessId: 'biz' }).status, 403);
  assert.equal(r(null, {}).status, 401);
});

test('"what it did and why": each agent lists its latest actions with the reason, only for that business', () => {
  const db = seed();
  const t = NOW;
  db.prepare("INSERT INTO csp_focus_digest_action (id, business_id, micro_entrepreneur_id, day_key, focus_product, action, created_at, created_by) VALUES ('a1', 'biz', 'me1', '2026-10-19', 'PMJJBY', 'messaged', ?, 'x')").run(t);
  db.prepare("INSERT INTO csp_inactivity_action (id, business_id, micro_entrepreneur_id, checkpoint_days, days_inactive, action, created_at, created_by) VALUES ('i1', 'biz', 'me1', 5, 6, 'messaged', ?, 'x')").run(t);
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('f1', 'biz', 'k', 'crit', 'Email did not send', 'No email went out today', 1, ?)").run(t);
  db.prepare("INSERT INTO ops_finding (id, business_id, check_key, severity, title, detail, first_seen_at, last_seen_at) VALUES ('f2', 'other', 'k', 'crit', 'Other business problem', 'x', 1, ?)").run(t);
  const sara = overview.recent(db, 'biz', 'sara').items[0];
  assert.equal(sara.who, 'Abhay');
  assert.match(sara.title, /focus on PMJJBY/);
  assert.match(sara.why, /most room/);
  const eyes = overview.recent(db, 'biz', 'eyes').items[0];
  assert.match(eyes.why, /No transactions for 6 days, which crossed the 5-day mark/);
  const wd = overview.recent(db, 'biz', 'watchdog').items;
  assert.deepEqual(wd.map((x) => x.title), ['Email did not send']);
  assert.equal(wd[0].why, 'No email went out today');
  assert.deepEqual(overview.recent(db, 'biz', 'growth'), { items: [], note: "This agent's activity is shown on its own page." });
  assert.deepEqual(overview.recent(db, 'biz', 'nonsense').items, []);
});

test('the recent-actions route follows the same access rules', () => {
  const db = seed();
  const r = (actor, q) => overview.route({ db, actor, now: NOW, sub: 'recent' }, q);
  assert.equal(r(OP, { businessId: 'biz', agent: 'sara' }).status, 200);
  assert.equal(r(OP, { agent: 'sara' }).status, 400);
  assert.equal(r(OP, { businessId: 'nope', agent: 'sara' }).status, 404);
  assert.equal(r({ userId: 'u', role: 'rm', businessId: 'biz' }, { businessId: 'biz', agent: 'sara' }).status, 403);
});

test('the agents\' tables are counted for one business only, with what was made today', () => {
  const db = seed();
  const t = overview.tables(db, 'biz', NOW);
  assert.equal(t.micro_entrepreneur.total, 1);
  assert.equal(t.micro_entrepreneur.today, 1);
  assert.equal(t.business.total, 1);
  assert.deepEqual(Object.keys(t).length, 20);
  assert.equal(overview.tables(db, 'other', NOW).micro_entrepreneur.total, 0);
  assert.equal(t.micro_entrepreneur.mode, 'added');
  assert.equal(t.org_node.mode, 'refreshed', 'a daily-synced table says refreshed, not new');
  assert.equal(t.csp_org.mode, 'refreshed');
  const r = overview.route({ db, actor: OP, now: NOW, sub: 'tables' }, { businessId: 'biz' });
  assert.equal(r.status, 200);
  assert.equal(r.body.tables.goal.total, 0);
});

test('every agent of the "How they connect" page has a recent-activity reader that runs', () => {
  const db = seed();
  for (const k of ['planner', 'focus', 'verifier', 'hierarchy', 'insights', 'rm_plan', 'workspace', 'area_watch', 'retention']) assert.deepEqual(overview.recent(db, 'biz', k).note, null, k);
});

test('the history that could be pruned is reported as a dry run, deleting nothing', () => {
  const db = seed();
  const r = overview.route({ db, actor: OP, now: NOW, sub: 'prunable' }, { businessId: 'biz' });
  assert.equal(r.status, 200);
  assert.equal(r.body.plans, 0);
  assert.equal(r.body.snapshots, 0);
  assert.equal(r.body.rules.plan_days, 30);
});

test('the page can say how many agents there are and how the day flows through them', () => {
  const d = overview.build(seed(), 'biz', NOW);
  assert.equal(d.fleet.job_agents, 18);
  assert.equal(d.fleet.csp_agents, 1);
  assert.equal(d.fleet.total, d.fleet.job_agents + d.fleet.hierarchy_agents + d.fleet.csp_agents);
  assert.deepEqual(d.flow.map((s) => s.key), ['data', 'plan', 'focus', 'verify', 'send', 'learn']);
  assert.ok(d.flow.every((s) => s.label && s.value && s.detail && ['ok', 'quiet', 'attention'].includes(s.health)));
});

test('every address of the page is answered by the real handler (a path the server never hands over shows up as "No such agent route")', async () => {
  const db = seed();
  const handle = overview.createHandler(db);
  for (const path of ['', '/recent', '/tables', '/prunable']) {
    assert.equal(overview.matches(`${overview.BASE_PATH}${path}`), true, path);
    const res = { status: null, body: '', writeHead(s) { this.status = s; return this; }, end(b) { this.body = b; } };
    const req = { method: 'GET', url: `${overview.BASE_PATH}${path}?businessId=biz&agent=planner`, auth: OP };
    assert.equal(await handle(req, res), true, path);
    assert.equal(res.status, 200, path);
  }
  assert.equal(overview.matches(`${overview.BASE_PATH}/nope`), false);
});
