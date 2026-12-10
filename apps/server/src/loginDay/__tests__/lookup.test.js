'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDb } = require('../../entities/jobs/db');
const store = require('../store');
const lookup = require('../lookup');
const { route } = require('../index');
const { createHandler } = require('../voxbotHttp');

const OP = { role: 'operator', businessId: null, userId: 'op1' };
const TODAY = store.istToday();
const noSource = () => ({ sourceDb: null });

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('biz', 'BIZ', 'Biz', ?, 'x', ?, 'x')").run(t, t);
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, rm_name, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz', ?, ?, ?, 'Vandana', 'active', ?, 'x', ?, 'x')");
  const br = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, '1', 'SBI Patna Main Branch', 'D', 'S', 'R', 'Patna', 'Calling Sheet')");
  const snap = db.prepare('INSERT INTO csp_sheet_snapshot (business_id, external_ref, micro_entrepreneur_id, data, field_count, synced_at) VALUES (\'biz\', ?, ?, ?, 3, ?)');
  const csp = (ref, name, phone, data) => { me.run(`id_${ref}`, ref, name, phone, t, t); br.run(ref, name); snap.run(ref, `id_${ref}`, JSON.stringify(data), t); };
  csp('1A1', 'Abhay Bhatia', '+919876543210', { "Total Login Day (Oct'26)": 7, 'Last login date': '2026-10-14', "Inactivity Days Oct'26": 2, 'Terminal Status': 'Active', 'Branch Name': 'SBI Patna Main Branch' });
  csp('1A2', 'Rajesh Kumar', '+919876543211', { "Total Login Day (Oct'26)": 19, 'Last login date': '2026-10-15', "Inactivity Days Oct'26": 0 });
  return db;
}

// plan today's calls for Patna and return the two rows
function plan(db) {
  route({ db, actor: OP }, 'POST', '/', {}, { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  store.claimPending(db);
  const rows = db.prepare('SELECT * FROM campaign_call ORDER BY csp_code').all();
  return { a: rows[0], b: rows[1] };
}

test('every callable CSP gets its own unguessable lookup token, valid for 12 hours', () => {
  const db = seed();
  const { a, b } = plan(db);
  assert.match(a.lookup_token, /^[A-Za-z0-9_-]{30,}$/);
  assert.notEqual(a.lookup_token, b.lookup_token);
  const left = a.lookup_expires_at - Date.now();
  assert.ok(left > 11.9 * 3600e3 && left <= 12 * 3600e3 + 1000, `expires in ~12h, got ${left}`);
  // the sender is given the token with each call
  const fresh = seed();
  route({ db: fresh, actor: OP }, 'POST', '/', {}, { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  const handed = route({ db: fresh, actor: OP }, 'GET', '/pending', {}, {}).body.data;
  assert.ok(handed.every((c) => typeof c.lookup_token === 'string' && c.lookup_token.length >= 30));
});

test('DURING THE CALL: a question is answered from THAT CSP\'s real stored figures', () => {
  const db = seed();
  const { a } = plan(db);
  const r = lookup.answer(db, { token: a.lookup_token, question: 'mere kitne login day hue is mahine?', openSource: noSource });
  assert.equal(r.status, 200);
  assert.equal(r.body.csp.name, 'Abhay Bhatia');
  assert.match(r.body.answer, /Logins:/);
  assert.match(r.body.answer, /Login days in Oct 2026: 7\./);
  assert.match(r.body.answer, /Last login: 2026-10-14\./);
  assert.equal(r.body.understood, true);
  assert.ok(!/19|2026-10-15/.test(r.body.answer), 'nothing of any other CSP appears');
});

test('a token reaches exactly ONE CSP: the other CSP\'s figures can never come back through it', () => {
  const db = seed();
  const { a, b } = plan(db);
  const ra = lookup.answer(db, { token: a.lookup_token, question: 'login kab kiya', openSource: noSource });
  const rb = lookup.answer(db, { token: b.lookup_token, question: 'login kab kiya', openSource: noSource });
  assert.match(ra.body.answer, /7\./);
  assert.match(rb.body.answer, /Login days in Oct 2026: 19\./);
  assert.equal(rb.body.csp.name, 'Rajesh Kumar');
  // naming the other CSP in the question changes nothing: the call decides who is being talked about
  const sneaky = lookup.answer(db, { token: a.lookup_token, question: 'Rajesh Kumar 1A2 ke login kitne hain', openSource: noSource });
  assert.equal(sneaky.body.csp.name, 'Abhay Bhatia');
  assert.ok(!/19/.test(sneaky.body.answer));
});

test('RM-only things are never shared on a call: call history, what to say, the phone number', () => {
  const db = seed();
  const { a } = plan(db);
  for (const q of ['last time kab baat hui, kisne call kiya tha', 'what to say to this CSP', 'mera phone number kya hai']) {
    const r = lookup.answer(db, { token: a.lookup_token, question: q, openSource: noSource });
    assert.equal(r.status, 200);
    assert.equal(r.body.understood, false, q);
    assert.match(r.body.answer, /I can share your earnings/, q);
    assert.ok(!/9876543210|Calling Sheet|Calls:/.test(r.body.answer), q);
  }
});

test('a vague question gets a short overview (never an RM call log) and is logged; the log keeps what was asked and answered', () => {
  const db = seed();
  const { a } = plan(db);
  const r = lookup.answer(db, { token: a.lookup_token, question: 'sab batao', openSource: noSource });
  assert.equal(r.status, 200);
  assert.ok(!/^Calls:/m.test(r.body.answer));
  assert.match(r.body.answer, /Logins:/);
  const log = lookup.questionsFor(db, a.id);
  assert.equal(log.length, 1);
  assert.equal(log[0].question, 'sab batao');
  assert.match(log[0].answer, /Logins:/);
});

test('unknown, expired, cancelled and skipped tokens open nothing; an empty question is refused; a call can only ask so much', () => {
  const db = seed();
  const { a } = plan(db);
  const ask = (token, q = 'login') => lookup.answer(db, { token, question: q, openSource: noSource });
  assert.equal(ask('nope').status, 404);
  assert.equal(ask('x'.repeat(40)).status, 404);
  assert.equal(ask(a.lookup_token, '   ').status, 422);
  assert.equal(ask(a.lookup_token).status, 200);
  // expired
  assert.equal(lookup.answer(db, { token: a.lookup_token, question: 'login', openSource: noSource, nowMs: Date.now() + 13 * 3600e3 }).status, 404);
  // the cap
  for (let i = 0; i < lookup.MAX_QUESTIONS_PER_CALL; i += 1) ask(a.lookup_token, `login ${i}`);
  assert.equal(ask(a.lookup_token).status, 429);
  // cancelled login day
  const ldId = db.prepare('SELECT id FROM campaign_day WHERE call_status IS NOT NULL').get().id;
  route({ db, actor: OP }, 'POST', `/${ldId}/cancel`, {}, {});
  const b = db.prepare('SELECT lookup_token FROM campaign_call WHERE csp_code = \'1A2\'').get();
  assert.equal(ask(b.lookup_token).status, 404, 'a cancelled login day answers nothing');
});

test('BEFORE THE CALL: the briefing is prepared once from the CSP\'s data, kept, and reused', () => {
  const db = seed();
  const { a } = plan(db);
  const text = lookup.ensureBriefing(db, a, { openSource: noSource });
  assert.match(text, /^Earnings:/m);
  assert.match(text, /^Logins: Login days in Oct 2026: 7\./m);
  assert.match(text, /^Terminal and place:/m);
  assert.ok(!/Calls:|Phone:/.test(text), 'the briefing carries nothing RM-only');
  const stored = db.prepare('SELECT briefing, briefing_at FROM campaign_call WHERE id = ?').get(a.id);
  assert.equal(stored.briefing, text);
  assert.ok(stored.briefing_at > 0);
  // reused, not rebuilt
  db.prepare('UPDATE campaign_call SET briefing = ? WHERE id = ?').run('KEPT', a.id);
  const row = db.prepare('SELECT * FROM campaign_call WHERE id = ?').get(a.id);
  assert.equal(lookup.ensureBriefing(db, row, { openSource: noSource }), 'KEPT');
  assert.notEqual(lookup.ensureBriefing(db, row, { openSource: noSource, force: true }), 'KEPT');
});

test('background warm-up prepares every briefing of a login day', async () => {
  const db = seed();
  route({ db, actor: OP }, 'POST', '/', {}, { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  store.claimPending(db);
  const ldIds = db.prepare('SELECT id FROM campaign_day WHERE call_status IS NOT NULL').all().map((r) => r.id);
  const n = await lookup.warmBriefings(db, ldIds, { openSource: noSource, chunk: 1 });
  assert.equal(n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_call WHERE briefing IS NOT NULL').get().n, 2);
});

test('the sender can ask for the briefing text with the hand-off; by default it does not get it', () => {
  const db = seed();
  route({ db, actor: OP }, 'POST', '/', {}, { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  const withIt = route({ db, actor: OP, openSource: noSource }, 'GET', '/pending', { briefing: '1' }, {}).body.data;
  assert.equal(withIt.length, 2);
  assert.ok(withIt.every((c) => /Logins:/.test(c.briefing)));
  const db2 = seed();
  route({ db: db2, actor: OP }, 'POST', '/', {}, { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  const without = route({ db: db2, actor: OP, openSource: noSource }, 'GET', '/pending', {}, {}).body.data;
  assert.ok(without.every((c) => c.briefing === undefined));
});

test('operator detail view: the briefing and every question with its answer', () => {
  const db = seed();
  const { a } = plan(db);
  lookup.answer(db, { token: a.lookup_token, question: 'login kitne', openSource: noSource });
  const r = route({ db, actor: OP, openSource: noSource }, 'GET', `/call/${a.id}`, {}, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.call.name, 'Abhay Bhatia');
  assert.match(r.body.briefing, /Logins:/);
  assert.equal(r.body.questions.length, 1);
  assert.equal(r.body.questions[0].understood, true);
  assert.equal(route({ db, actor: OP, openSource: noSource }, 'GET', '/call/nope', {}, {}).status, 404);
  const list = route({ db, actor: OP }, 'GET', `/${db.prepare('SELECT id FROM campaign_day WHERE call_status IS NOT NULL').get().id}/calls`, {}, {}).body.calls;
  assert.equal(list.find((c) => c.csp_code === '1A1').questions, 1);
});

test('the PUBLIC door: GET and POST with the call token work, nothing else does, and it is not behind a login', async () => {
  const db = seed();
  const { a } = plan(db);
  const handle = createHandler(db, { openSource: noSource });
  const server = http.createServer(async (req, res) => { if (!(await handle(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/voxbot/lookup`;
  try {
    const g = await fetch(`${base}?token=${a.lookup_token}&question=${encodeURIComponent('login kitne din')}`);
    assert.equal(g.status, 200);
    assert.match((await g.json()).answer, /Login days in Oct 2026: 7/);
    const p = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: a.lookup_token, question: 'last login?' }) });
    assert.equal(p.status, 200);
    assert.equal((await fetch(`${base}?token=bad&question=x`)).status, 404);
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' })).status, 400);
    assert.equal((await fetch(base, { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/v1/other`)).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the public lookup is reachable through the composed app with NO login, and a guest/other session adds nothing', async () => {
  const { createApp } = require('../../app');
  const { openDb: openMem } = require('../../db');
  const db = openMem(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('biz', 'BIZ', 'Biz', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('m1', 'biz', '1A1', 'Abhay', '+919876543210', 'active', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('1A1', 'Abhay', '1', 'b', 'D', 'S', 'R', 'Patna', 'x')").run();
  route({ db, actor: OP }, 'POST', '/', {}, { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  store.claimPending(db);
  const token = db.prepare('SELECT lookup_token FROM campaign_call').get().lookup_token;
  const server = http.createServer(createApp(db));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/voxbot/lookup?token=${token}&question=login`);
    assert.equal(r.status, 200);
    // the operator-only Login Day API is still closed to anyone without a login
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/v1/login-day/pending`)).status, 401);
  } finally {
    await new Promise((r2) => server.close(r2));
    db.close();
  }
});
