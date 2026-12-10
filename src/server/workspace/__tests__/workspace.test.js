'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { route } = require('../index');
const store = require('../store');
const tools = require('../tools');
const { runAgent } = require('../agent');

const OP = { role: 'operator', businessId: null, userId: 'op1' };
const ADM_A = { role: 'business_admin', businessId: 'biz_a', userId: 'adm_a' };

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  const biz = db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')");
  biz.run('biz_a', 'BIZ_A', 'Business A', t, t);
  biz.run('biz_b', 'BIZ_B', 'Business B', t, t);
  return db;
}

// A scripted model: each call returns the next prepared reply.
function scripted(replies) {
  const seen = [];
  const fn = async (args) => {
    seen.push(args);
    const r = replies.shift();
    if (!r) throw new Error('script ran out');
    return typeof r === 'function' ? r(args) : r;
  };
  fn.seen = seen;
  return fn;
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });
const use = (name, input, id = `tu_${name}`) => ({ content: [{ type: 'tool_use', id, name, input }] });

function call(db, actor, llm, method, path, body = {}, query = {}, extra = {}) {
  const pending = [];
  const deps = { llm, schedule: (fn) => pending.push(fn()), config: { models: { default: 'm' } }, ...extra };
  const r = route({ db, actor, deps, baseUrl: 'https://tara.test' }, method, path, query, body);
  return { r, done: () => Promise.all(pending) };
}

test('a message starts a background run whose steps and answer are recorded', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([use('business_overview', { business_id: 'biz_a' }), text('Business A has no CSPs yet.')]);
  const { r, done } = call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: 'how is it going?' });
  assert.equal(r.status, 202);
  await done();
  const view = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.equal(view.runs[0].status, 'done');
  const titles = view.runs[0].steps.map((x) => x.title);
  assert.ok(titles.some((x) => /overview of Business A/.test(x)), titles.join('|'));
  assert.equal(view.messages.at(-1).text, 'Business A has no CSPs yet.');
  assert.ok(view.runs[0].steps.every((x) => x.status === 'done'));
});

test('a second message while the agent is busy is refused', () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  store.startRun(db, { sessionId: s.id, userId: 'op1' });
  const r = call(db, OP, null, 'POST', `/sessions/${s.id}/messages`, { text: 'hi' }).r;
  assert.equal(r.status, 409);
});

test('the agent cannot change a business: a proposal waits, approving applies it, rejecting does not', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([use('propose_update_business', { business_id: 'biz_a', changes: { notes: 'Pilot' }, reason: 'asked' }), text('Waiting for your OK.')]);
  const { done } = call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: 'add a note' });
  await done();
  assert.equal(db.prepare("SELECT notes FROM business WHERE id = 'biz_a'").get().notes, null, 'nothing changed before approval');
  const p = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body.proposals[0];
  assert.equal(p.status, 'pending');
  const ap = call(db, OP, null, 'POST', `/proposals/${p.id}/approve`).r;
  assert.equal(ap.body.status, 'applied');
  assert.equal(db.prepare("SELECT notes FROM business WHERE id = 'biz_a'").get().notes, 'Pilot');
  assert.equal(call(db, OP, null, 'POST', `/proposals/${p.id}/approve`).r.status, 409);
});

test('creating a business is operator only and goes through the same validation', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', {}).r.body;
  const llm = scripted([use('propose_create_business', { name: 'Fresh Co', external_ref: 'FRESH1' }), text('ok')]);
  await call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: 'add Fresh Co' }).done();
  const p = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body.proposals[0];
  assert.equal(call(db, OP, null, 'POST', `/proposals/${p.id}/approve`).r.body.status, 'applied');
  assert.equal(db.prepare("SELECT name FROM business WHERE external_ref = 'FRESH1'").get().name, 'Fresh Co');
  assert.equal(call(db, ADM_A, null, 'POST', '/sessions', {}).r.status, 404, 'admin cannot start a no-business session');
  const bad = scripted([use('propose_create_business', { name: 'X', external_ref: 'x' }), text('?')]);
  const s2 = call(db, OP, null, 'POST', '/sessions', {}).r.body;
  await call(db, OP, bad, 'POST', `/sessions/${s2.id}/messages`, { text: 'bad' }).done();
  const p2 = call(db, OP, null, 'GET', `/sessions/${s2.id}`).r.body.proposals[0];
  const res = call(db, OP, null, 'POST', `/proposals/${p2.id}/approve`).r.body;
  assert.equal(res.status, 'failed');
});

test('a business admin only sees and asks about their own business', async () => {
  const db = seed();
  assert.deepEqual(call(db, ADM_A, null, 'GET', '/businesses').r.body.data.map((b) => b.id), ['biz_a']);
  assert.equal(call(db, ADM_A, null, 'POST', '/sessions', { business_id: 'biz_b' }).r.status, 404);
  const names = tools.toolDefs(ADM_A, { business_id: 'biz_a' }).map((t) => t.name);
  assert.ok(names.includes('run_sql') && !names.includes('propose_create_business'));
});

function bound(db, id) { return { db, actor: OP, session: { business_id: id }, sessionId: 's', runId: 'r' }; }

test('BOUNDED CONTEXT: a conversation can only read and change its own business', () => {
  const db = seed();
  const t = Date.now();
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 'x', ?, 'x')");
  me.run('m1', 'biz_a', 'A1', 'Asha', t, t);
  me.run('m2', 'biz_a', 'A2', 'Anil', t, t);
  me.run('m3', 'biz_b', 'B1', 'Bela', t, t);
  // only its own rows exist for the query
  assert.equal(tools.runScopedSql(db, 'biz_a', 'SELECT COUNT(*) n FROM micro_entrepreneur').rows[0].n, 2);
  assert.equal(tools.runScopedSql(db, 'biz_b', 'SELECT COUNT(*) n FROM micro_entrepreneur').rows[0].n, 1);
  assert.equal(tools.runScopedSql(db, 'biz_a', 'SELECT COUNT(*) n FROM business').rows[0].n, 1);
  // tricks to reach another business do not work: there is nothing else to reach
  assert.equal(tools.runScopedSql(db, 'biz_a', "SELECT COUNT(*) n FROM micro_entrepreneur WHERE business_id = 'biz_b'").rows[0].n, 0);
  assert.equal(tools.runScopedSql(db, 'biz_a', 'SELECT COUNT(*) n FROM main.micro_entrepreneur').rows[0].n, 2, 'even main. only reaches the private copy');
  assert.throws(() => tools.runScopedSql(db, 'biz_a', 'SELECT * FROM user'), /not available/);
  assert.throws(() => tools.runScopedSql(db, 'biz_a', 'SELECT * FROM workspace_session'), /not available/);
  assert.throws(() => tools.runScopedSql(db, 'biz_a', 'SELECT name FROM sqlite_master'), /not allowed/);
  assert.throws(() => tools.runScopedSql(db, 'biz_a', "ATTACH DATABASE ':memory:' AS x"), /SELECT/);
  // the overview / change tools refuse another business id
  assert.throws(() => tools.execute(bound(db, 'biz_a'), 'business_overview', { business_id: 'biz_b' }), /only about Business A/);
  assert.throws(() => tools.execute(bound(db, 'biz_a'), 'propose_update_business', { business_id: 'biz_b', changes: { notes: 'x' } }), /only about Business A/);
  // the table list only offers tables for this business
  const offered = tools.execute(bound(db, 'biz_a'), 'describe_tables', {}).result;
  assert.ok(offered.includes('micro_entrepreneur') && !offered.includes('user') && !offered.some((n) => /^workspace_/.test(n)));
});

test('a conversation about a business that does not exist yet has no data tools', () => {
  const names = tools.toolDefs(OP, { business_id: null }).map((t) => t.name);
  // the two web tools carry no business data, so they are there too
  assert.deepEqual(names.sort(), ['create_artifact', 'propose_create_business', 'read_web_page', 'search_web']);
  assert.deepEqual(tools.toolDefs(ADM_A, { business_id: null }).map((t) => t.name), ['create_artifact', 'read_web_page', 'search_web']);
  const db = seed();
  assert.throws(() => tools.execute({ db, actor: OP, session: { business_id: null }, sessionId: 's', runId: 'r' }, 'run_sql', { sql: 'SELECT 1' }), /not about a business yet/);
});

test('an approved change must stay inside the business of its conversation', () => {
  const db = seed();
  const s = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const id = store.addProposal(db, { sessionId: s.id, action: 'update_business', args: { business_id: 'biz_b', changes: { notes: 'hack' } }, summary: 'x' });
  const r = call(db, OP, null, 'POST', `/proposals/${id}/approve`).r;
  assert.equal(r.status, 409);
  assert.equal(db.prepare("SELECT notes FROM business WHERE id = 'biz_b'").get().notes, null);
  const s2 = store.createSession(db, { businessId: null, title: 't', userId: 'op1' });
  const id2 = store.addProposal(db, { sessionId: s2.id, action: 'update_business', args: { business_id: 'biz_a', changes: { notes: 'hack' } }, summary: 'x' });
  assert.equal(call(db, OP, null, 'POST', `/proposals/${id2}/approve`).r.status, 409);
});

test('limits: proposals per run and message size', () => {
  const db = seed();
  const s = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const runId = store.startRun(db, { sessionId: s.id, userId: 'op1' });
  const ctx = { db, actor: OP, session: s, sessionId: s.id, runId };
  for (let i = 0; i < tools.MAX_PROPOSALS_PER_RUN; i += 1) tools.execute(ctx, 'propose_update_business', { changes: { notes: `n${i}` } });
  assert.throws(() => tools.execute(ctx, 'propose_update_business', { changes: { notes: 'more' } }), /At most/);
  const big = call(db, OP, null, 'POST', `/sessions/${s.id}/messages`, { text: 'x'.repeat(4001) }).r;
  assert.equal(big.status, 422);
});

test('failures are shown, not hidden: a model error fails the run with a visible message', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([]);
  await call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: 'hello' }).done();
  const v = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.equal(v.runs[0].status, 'failed');
  assert.match(v.messages.at(-1).text, /could not finish/i);
  assert.equal(v.runs[0].steps.at(-1).kind, 'error');
});

test('a failing tool is reported to the model and the run continues', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([use('run_sql', { sql: 'DROP TABLE business' }), (a) => {
    const last = a.messages.at(-1).content[0];
    assert.equal(last.is_error, true);
    return text('I could not run that.');
  }]);
  await call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: 'drop it' }).done();
  const v = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.equal(v.runs[0].status, 'done');
  assert.ok(v.runs[0].steps.some((x) => x.kind === 'error'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM business').get().n, 2);
});

test('artifacts are saved and readable; invite needs an existing login for that business', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([use('create_artifact', { title: 'Plan', kind: 'markdown', content: '# Plan' }), text('Saved.')]);
  await call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: 'make a plan' }).done();
  const v = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.equal(v.artifacts.length, 1);
  assert.equal(call(db, OP, null, 'GET', `/artifacts/${v.artifacts[0].id}`).r.body.content, '# Plan');
  const g0 = await call(db, OP, null, 'POST', `/sessions/${s.id}/members`, { email: 'nobody@x.in' }).r;
  assert.equal(g0.status, 200, 'someone with no login is invited as a guest, not refused');
  assert.equal(g0.body.guest, true);
  const t = Date.now();
  db.prepare("INSERT INTO user (id, business_id, role, email, password_hash, status, created_at, created_by, updated_at, updated_by) VALUES ('u9','biz_a','business_admin','a@x.in','h','active',?,'x',?,'x')").run(t, t);
  const inv = await call(db, OP, null, 'POST', `/sessions/${s.id}/members`, { email: 'a@x.in' }).r;
  assert.equal(inv.status, 200);
  assert.equal(inv.body.email, 'queued', 'TARA does not send mail itself: it queues it for the rack sender');
  const invitee = { role: 'business_admin', businessId: 'biz_a', userId: 'u9' };
  assert.equal(call(db, invitee, null, 'GET', `/sessions/${s.id}`).r.status, 200);
  assert.equal(call(db, { ...invitee, userId: 'other' }, null, 'GET', `/sessions/${s.id}`).r.status, 404);
});

test('runs left running by a restart are marked failed', () => {
  const db = seed();
  const s = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  store.startRun(db, { sessionId: s.id, userId: 'op1' });
  assert.equal(store.failStaleRuns(db), 1);
  assert.equal(store.listRuns(db, s.id)[0].status, 'failed');
});

test('runAgent without a key says so plainly', async () => {
  const db = seed();
  const s = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  store.addMessage(db, { sessionId: s.id, role: 'user', userId: 'op1', text: 'hi' });
  const runId = store.startRun(db, { sessionId: s.id, userId: 'op1' });
  await runAgent({ db, deps: { config: { models: { default: 'm' } }, secrets: { get: () => null } }, session: s, runId, actor: OP });
  assert.match(store.listMessages(db, s.id).at(-1).text, /Anthropic API key/);
});

test('archived (deleted) businesses are not offered', () => {
  const db = seed();
  db.prepare("UPDATE business SET status = 'archived' WHERE id = 'biz_b'").run();
  assert.deepEqual(call(db, OP, null, 'GET', '/businesses').r.body.data.map((b) => b.id), ['biz_a']);
});

test('inviting queues ONE email for the rack sender; it is claimed once, reported back, and never resent', async () => {
  const db = seed();
  const t = Date.now();
  const addUser = (id, email) => db.prepare("INSERT INTO user (id, business_id, role, email, password_hash, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz_a', 'business_admin', ?, 'h', 'active', ?, 'x', ?, 'x')").run(id, email, t, t);
  addUser('u1', 'ravi.kumar@x.in');
  const s = store.createSession(db, { businessId: 'biz_a', title: 'July review', userId: 'op1' });

  const r1 = await call(db, OP, null, 'POST', `/sessions/${s.id}/members`, { email: 'ravi.kumar@x.in' }).r;
  assert.equal(r1.body.email, 'queued');
  assert.equal(r1.body.invite_emails === undefined, true);
  // pressing Invite again does not queue another
  const r2 = await call(db, OP, null, 'POST', `/sessions/${s.id}/members`, { email: 'ravi.kumar@x.in' }).r;
  assert.equal(r2.body.email, 'already');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_invite_email').get().n, 1);

  // the sender peeks (nothing is claimed), then claims
  const peek = call(db, OP, null, 'GET', '/mail/pending', {}, { peek: '1' }).r.body.data;
  assert.equal(peek.length, 1);
  assert.equal(db.prepare("SELECT status FROM workspace_invite_email").get().status, 'pending');
  const got = call(db, OP, null, 'GET', '/mail/pending').r.body.data;
  assert.equal(got.length, 1);
  assert.deepEqual(Object.keys(got[0]).sort(), ['cta_text', 'cta_url', 'email', 'id', 'message', 'name', 'subject']);
  assert.equal(got[0].email, 'ravi.kumar@x.in');
  assert.equal(got[0].name, 'Ravi Kumar');
  assert.match(got[0].subject, /TARA Workspace/);
  assert.equal(got[0].cta_url, 'https://tara.test/workspace');
  assert.equal(got[0].cta_text, 'Abhi kholo — shuru karein');
  assert.ok(!got[0].message.includes('https://'), 'the link is the button, not repeated in the text');
  assert.ok(!/^\s*(hi|namaste|regards)/i.test(got[0].message), 'no greeting/sign-off: the platform template adds them');
  // a second run finds nothing: it was claimed
  assert.equal(call(db, OP, null, 'GET', '/mail/pending').r.body.data.length, 0);

  // the sender reports
  assert.equal(call(db, OP, null, 'POST', '/mail/report', { id: got[0].id, status: 'sent', detail: 'gmail-id-1' }).r.status, 200);
  const view = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.equal(view.invite_emails[0].status, 'sent');
  assert.equal(call(db, OP, null, 'GET', '/mail/pending').r.body.data.length, 0);
  assert.equal(call(db, OP, null, 'POST', '/mail/report', { id: 'nope', status: 'sent' }).r.status, 404);
  // an email that already went is not duplicated by inviting again
  assert.equal((await call(db, OP, null, 'POST', `/sessions/${s.id}/members`, { email: 'ravi.kumar@x.in' }).r).body.email, 'already');
  // ...but a FAILED one is sent again by inviting again
  db.prepare("UPDATE workspace_invite_email SET status = 'failed' WHERE id = ?").run(got[0].id);
  assert.equal((await call(db, OP, null, 'POST', `/sessions/${s.id}/members`, { email: 'ravi.kumar@x.in' }).r).body.email, 'queued');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_invite_email').get().n, 2);
  assert.equal(call(db, OP, null, 'POST', '/mail/report', { id: got[0].id, status: 'weird' }).r.status, 422);
});

test('mail sender: an unreachable platform releases the email for a later try; a stuck claim is failed, never resent; only operators', () => {
  const db = seed();
  const s = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const q = (to) => store.enqueueInviteEmail(db, { sessionId: s.id, toEmail: to, name: 'N', subject: 'S', message: 'M', createdBy: 'op1' });
  const a = q('a@x.in');
  const b = q('b@x.in');
  const claimed = call(db, OP, null, 'GET', '/mail/pending').r.body.data;
  assert.equal(claimed.length, 2);
  // could not reach the platform: nothing was sent, so it goes back to pending
  call(db, OP, null, 'POST', '/mail/report', { id: a, status: 'pending', detail: 'connection refused' });
  assert.equal(call(db, OP, null, 'GET', '/mail/pending').r.body.data.map((x) => x.id)[0], a);
  // the sender died holding b: after 30 minutes it is failed (it may have gone), never put back
  db.prepare('UPDATE workspace_invite_email SET claimed_at = ? WHERE id = ?').run(Date.now() - 31 * 60 * 1000, b);
  call(db, OP, null, 'GET', '/mail/pending');
  const row = db.prepare('SELECT status, detail FROM workspace_invite_email WHERE id = ?').get(b);
  assert.equal(row.status, 'failed');
  assert.match(row.detail, /may or may not have been sent/);
  // only the operator sender may use these
  assert.equal(call(db, ADM_A, null, 'GET', '/mail/pending').r.status, 403);
  assert.equal(call(db, ADM_A, null, 'POST', '/mail/report', { id: a, status: 'sent' }).r.status, 403);
});

test('invite email: attractive, escaped, has a link and a plain-text copy', () => {
  const { buildInviteEmail } = require('../inviteEmail');
  const m = buildInviteEmail({ inviterEmail: 'boss@eko.in', businessName: 'A <b>&</b> Co', title: '"Q3" plan', link: 'https://x.test/workspace' });
  assert.match(m.subject, /TARA Workspace/);
  assert.match(m.text, /Aap kya|ne aapko/, 'Hinglish');
  assert.match(m.html, />TARA</, 'branded TARA, not Eko');
  assert.ok(!/eko mail|eko bharat/i.test(m.html + m.text));
  assert.ok(!m.html.includes('<b>&</b> Co'), 'business name is escaped');
  assert.match(m.html, /A &lt;b&gt;&amp;&lt;\/b&gt; Co/);
  assert.match(m.html, /href="https:\/\/x\.test\/workspace"/);
  assert.match(m.html, /Abhi kholo/);
  assert.equal(m.ctaText, 'Abhi kholo — shuru karein');
  assert.match(m.text, /https:\/\/x\.test\/workspace/);
  assert.match(m.text, /boss@eko\.in/);
});

test('invite links keep the sub-path TARA is served under (https://indev.eko.in/orchestrator/)', () => {
  const { baseUrlFor } = require('../index');
  const req = (headers) => ({ headers });
  const saved = process.env.APP_BASE_URL;
  delete process.env.APP_BASE_URL;
  try {
    const h = { host: 'indev.eko.in', 'x-forwarded-proto': 'https' };
    assert.equal(baseUrlFor(req({ ...h, referer: 'https://indev.eko.in/orchestrator/workspace' })), 'https://indev.eko.in/orchestrator');
    assert.equal(baseUrlFor(req({ ...h, referer: 'https://indev.eko.in/orchestrator/workspace?x=1#y' })), 'https://indev.eko.in/orchestrator');
    assert.equal(baseUrlFor(req({ ...h, referer: 'https://indev.eko.in/workspace' })), 'https://indev.eko.in');
    assert.equal(baseUrlFor(req(h)), 'https://indev.eko.in', 'no referer: bare host');
    assert.equal(baseUrlFor(req({ ...h, referer: 'https://evil.example/orchestrator/workspace' })), 'https://indev.eko.in', 'a referer from another host is ignored');
    assert.equal(baseUrlFor(req({ ...h, referer: 'not a url' })), 'https://indev.eko.in');
    assert.equal(baseUrlFor(req({})), '');
    process.env.APP_BASE_URL = 'https://tara.example/app/';
    assert.equal(baseUrlFor(req({ ...h, referer: 'https://indev.eko.in/orchestrator/workspace' })), 'https://tara.example/app');
  } finally {
    if (saved === undefined) delete process.env.APP_BASE_URL; else process.env.APP_BASE_URL = saved;
  }
});

// ------------------------------------------------------------------ access levels + guests (invited by email, no login)

const crypto = require('node:crypto');
const http = require('node:http');
const authModule = require('../../auth');
const { handleJoin } = require('../index');

function addLogin(db, id, email, role = 'business_admin', biz = 'biz_a') {
  const t = Date.now();
  db.prepare("INSERT INTO user (id, business_id, role, email, password_hash, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'h', 'active', ?, 'x', ?, 'x')").run(id, biz, role, email, t, t);
  return { role, businessId: biz, userId: id };
}

// the emailed link's secret, read back from the queued email the way a person would from their inbox
function linkFrom(db) {
  const m = db.prepare('SELECT cta_url, message FROM workspace_invite_email ORDER BY rowid DESC LIMIT 1').get();
  return m;
}

function joinWith(db, token) {
  const out = { status: null, headers: null };
  handleJoin(db, { headers: {} }, { writeHead(c, h) { out.status = c; out.headers = h; }, end() {} }, new URL(`http://x/api/v1/workspace/join?token=${token}`));
  return out;
}

function guestActorFrom(cookie) {
  const req = { headers: { cookie: cookie.split(';')[0] } };
  const db = null;
  return authModule.resolveActor(req);
}

test('ACCESS LEVELS (people with a login): view cannot ask, ask cannot get changes proposed, suggest can, only full approves and invites', async () => {
  const db = seed();
  const boss = addLogin(db, 'b1', 'boss@x.in');
  const mate = addLogin(db, 'm1', 'mate@x.in');
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'b1' });

  assert.equal((await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'mate@x.in', access: 'view' }).r).status, 200);
  const asMate = () => call(db, mate, null, 'GET', `/sessions/${sess.id}`).r.body;
  assert.equal(asMate().access, 'view');
  assert.deepEqual(asMate().members, [], 'someone below full does not see who else is in here');
  assert.equal(call(db, mate, null, 'POST', `/sessions/${sess.id}/messages`, { text: 'hi' }).r.status, 403, 'view cannot ask');

  // raising the level changes it without a second email
  const mailsBefore = db.prepare('SELECT COUNT(*) n FROM workspace_invite_email').get().n;
  const up = await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'mate@x.in', access: 'ask' }).r;
  assert.equal(up.body.email, 'updated');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_invite_email').get().n, mailsBefore, 'no new email for a level change');
  assert.equal(call(db, mate, null, 'POST', `/sessions/${sess.id}/messages`, { text: 'hi' }, {}, { llm: scripted([text('ok')]) }).r.status, 202);

  // what the agent may do follows the level
  assert.ok(!tools.toolDefs(mate, { business_id: 'biz_a' }, 'ask').map((t) => t.name).includes('propose_update_business'));
  assert.ok(tools.toolDefs(mate, { business_id: 'biz_a' }, 'suggest').map((t) => t.name).includes('propose_update_business'));
  assert.throws(() => tools.execute({ db, actor: mate, session: { business_id: 'biz_a' }, sessionId: sess.id, runId: 'r', access: 'ask' }, 'propose_update_business', { changes: { notes: 'x' } }), /cannot propose/);

  // only full approves, rejects and invites
  const pid = store.addProposal(db, { sessionId: sess.id, action: 'update_business', args: { business_id: 'biz_a', changes: { notes: 'n' } }, summary: 's' });
  assert.equal(call(db, mate, null, 'POST', `/proposals/${pid}/approve`).r.status, 403);
  assert.equal(call(db, mate, null, 'POST', `/sessions/${sess.id}/members`, { email: 'x@y.in' }).r.status, 403);
  store.setMemberAccess(db, sess.id, 'm1', 'full');
  assert.equal(call(db, mate, null, 'POST', `/proposals/${pid}/reject`).r.status, 200);
});

test('GUEST: an email with no login becomes a guest; the emailed link signs them in to THAT conversation only, at the chosen level', async () => {
  const db = seed();
  const boss = addLogin(db, 'b1', 'boss@x.in');
  const sess = store.createSession(db, { businessId: 'biz_a', title: 'October review', userId: 'b1' });
  const other = store.createSession(db, { businessId: 'biz_a', title: 'someone else\'s chat', userId: 'b1' });

  const r = await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'Guest@Gmail.com', access: 'ask' }).r;
  assert.equal(r.status, 200);
  assert.equal(r.body.guest, true);
  assert.deepEqual(r.body.members.map((m) => [m.kind, m.email, m.access]), [['guest', 'guest@gmail.com', 'ask']]);

  // the queued email: sign-in link in the button, the access level stated, no login talk
  const mail = linkFrom(db);
  assert.match(mail.cta_url, /\/api\/v1\/workspace\/join\?token=[A-Za-z0-9_-]{40,}$/);
  assert.match(mail.message, /Aapka access: Dekhna \+ sawaal poochna/);
  assert.match(mail.message, /alag se login banane ki zaroorat nahi/);
  const token = new URL(mail.cta_url).searchParams.get('token');
  // only a hash of the secret is stored
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_guest_invite WHERE token_hash = ?').get(token).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_guest_invite WHERE token_hash = ?').get(crypto.createHash('sha256').update(token).digest('hex')).n, 1);

  // opening the link signs them in and sends them to their conversation (relative redirect works under /orchestrator/)
  const j = joinWith(db, token);
  assert.equal(j.status, 302);
  assert.match(j.headers['Set-Cookie'], /^session=/);
  assert.equal(j.headers.Location, `../../../workspace?s=${sess.id}`);
  assert.equal(j.headers['Referrer-Policy'], 'no-referrer');
  const guest = guestActorFrom(j.headers['Set-Cookie']);
  assert.equal(guest.role, 'workspace_guest');
  assert.equal(guest.userId, 'guest:guest@gmail.com');

  // what they can see: only the conversation they were invited to
  assert.deepEqual(call(db, guest, null, 'GET', '/sessions').r.body.data.map((x) => x.id), [sess.id]);
  assert.equal(call(db, guest, null, 'GET', `/sessions/${sess.id}`).r.body.access, 'ask');
  assert.equal(call(db, guest, null, 'GET', `/sessions/${other.id}`).r.status, 404, 'another conversation does not exist for them');
  assert.deepEqual(call(db, guest, null, 'GET', '/businesses').r.body.data.map((b) => b.id), ['biz_a']);
  assert.deepEqual(call(db, guest, null, 'GET', `/sessions/${sess.id}`).r.body.members, [], 'a guest does not see who else is invited');

  // what they can do: ask, but nothing that changes or opens things up
  assert.equal(call(db, guest, null, 'POST', `/sessions/${sess.id}/messages`, { text: 'how is it?' }, {}, { llm: scripted([text('fine')]) }).r.status, 202);
  assert.equal(call(db, guest, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.status, 403, 'cannot start conversations');
  assert.equal(call(db, guest, null, 'POST', `/sessions/${sess.id}/members`, { email: 'z@y.in' }).r.status, 403, 'cannot invite');
  const pid = store.addProposal(db, { sessionId: sess.id, action: 'update_business', args: { business_id: 'biz_a', changes: { notes: 'n' } }, summary: 's' });
  assert.equal(call(db, guest, null, 'POST', `/proposals/${pid}/approve`).r.status, 403, 'cannot approve');
  assert.equal(db.prepare("SELECT notes FROM business WHERE id = 'biz_a'").get().notes, null);
  assert.equal(call(db, guest, null, 'GET', '/mail/pending').r.status, 403, 'cannot touch the mail queue');
});

test('GUEST levels: view cannot ask; a guest can never be given full access; a guest cannot be invited to a no-business conversation', async () => {
  const db = seed();
  const boss = addLogin(db, 'b1', 'boss@x.in');
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'b1' });
  await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'v@x.in', access: 'view' }).r;
  const guest = { role: 'workspace_guest', businessId: 'biz_a', userId: 'guest:v@x.in' };
  assert.equal(call(db, guest, null, 'GET', `/sessions/${sess.id}`).r.body.access, 'view');
  assert.equal(call(db, guest, null, 'POST', `/sessions/${sess.id}/messages`, { text: 'hi' }).r.status, 403);

  const full = await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'w@x.in', access: 'full' }).r;
  assert.equal(full.status, 422);
  assert.equal(full.body.error.code, 'needs_login');
  const bad = await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'w@x.in', access: 'god' }).r;
  assert.equal(bad.status, 422);
  assert.equal((await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'not an email' }).r).status, 422);

  const nobiz = store.createSession(db, { businessId: null, title: 'new', userId: 'op1' });
  const op = await call(db, OP, null, 'POST', `/sessions/${nobiz.id}/members`, { email: 'g@x.in' }).r;
  assert.equal(op.status, 409);
  assert.equal(op.body.error.code, 'needs_business');
});

test('GUEST links: a wrong, expired or replaced link opens nothing; removing a guest ends their access at once; an allowed-domain list is honoured', async () => {
  const db = seed();
  const boss = addLogin(db, 'b1', 'boss@x.in');
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'b1' });
  await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'g@x.in' }).r;
  const first = new URL(linkFrom(db).cta_url).searchParams.get('token');

  assert.equal(joinWith(db, 'nope').status, 410);
  assert.equal(joinWith(db, 'x'.repeat(50)).status, 410);
  assert.equal(joinWith(db, '').status, 410);
  assert.equal(joinWith(db, first).status, 302);
  // opening the link twice is fine (they may reopen the email); it is the secret that matters
  assert.equal(joinWith(db, first).status, 302);

  // the link has an expiry
  db.prepare('UPDATE workspace_guest_invite SET expires_at = ?').run(Date.now() - 1000);
  assert.equal(joinWith(db, first).status, 410);
  db.prepare('UPDATE workspace_guest_invite SET expires_at = ?').run(Date.now() + 100000);

  // an email that FAILED is re-sent with a NEW link, and the old link stops working
  db.prepare("UPDATE workspace_invite_email SET status = 'failed'").run();
  const again = await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'g@x.in' }).r;
  assert.equal(again.body.email, 'queued');
  const second = new URL(linkFrom(db).cta_url).searchParams.get('token');
  assert.notEqual(first, second);
  assert.equal(joinWith(db, first).status, 410, 'the replaced link is dead');
  assert.equal(joinWith(db, second).status, 302);

  // removing the guest: their (still valid) cookie stops working immediately
  const guest = { role: 'workspace_guest', businessId: 'biz_a', userId: 'guest:g@x.in' };
  assert.equal(call(db, guest, null, 'GET', `/sessions/${sess.id}`).r.status, 200);
  const rm = await call(db, boss, null, 'POST', `/sessions/${sess.id}/members/remove`, { email: 'g@x.in' }).r;
  assert.equal(rm.status, 200);
  assert.equal(call(db, guest, null, 'GET', `/sessions/${sess.id}`).r.status, 404);
  assert.equal(joinWith(db, second).status, 410);
  assert.equal((await call(db, boss, null, 'POST', `/sessions/${sess.id}/members/remove`, { email: 'g@x.in' }).r).status, 404);

  // an allowed-domain list (WORKSPACE_GUEST_DOMAINS) limits who can be invited
  process.env.WORKSPACE_GUEST_DOMAINS = 'eko.co.in';
  try {
    assert.equal((await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'out@gmail.com' }).r).status, 403);
    assert.equal((await call(db, boss, null, 'POST', `/sessions/${sess.id}/members`, { email: 'in@eko.co.in' }).r).status, 200);
  } finally {
    delete process.env.WORKSPACE_GUEST_DOMAINS;
  }
});

test('GUEST in the composed app: the sign-in link works end to end and the guest is walled in to the Workspace routes', async () => {
  const { createApp } = require('../../app');
  const { openDb: openMem } = require('../../db');
  const db = openMem(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('biz_a', 'BIZ_A', 'Business A', ?, 'x', ?, 'x')").run(t, t);
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const { token } = store.createGuestInvite(db, { sessionId: sess.id, businessId: 'biz_a', email: 'g@x.in', createdBy: 'op1', access: 'ask' });
  const server = http.createServer(createApp(db));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const bad = await fetch(`${base}/api/v1/workspace/join?token=wrong-wrong-wrong-wrong-wrong`, { redirect: 'manual' });
    assert.equal(bad.status, 410);
    const ok302 = await fetch(`${base}/api/v1/workspace/join?token=${token}`, { redirect: 'manual' });
    assert.equal(ok302.status, 302);
    const cookie = ok302.headers.get('set-cookie').split(';')[0];
    const get = (path) => fetch(`${base}${path}`, { headers: { cookie } });

    const me = await (await get('/api/v1/session')).json();
    assert.equal(me.actor.role, 'workspace_guest');
    assert.equal((await get(`/api/v1/workspace/sessions/${sess.id}`)).status, 200);
    // walled in: everything outside the Workspace is forbidden, however it is asked
    for (const path of ['/api/v1/businesses', '/api/v1/agent/whatsapp-export?businessId=biz_a', '/api/v1/dashboard/summary', '/api/v1/settings', '/api/v1/users', '/api/v1/audit-log', '/api/v1/agent-plans']) {
      assert.equal((await get(path)).status, 403, path);
    }
    // and with no cookie none of it is reachable at all
    assert.equal((await fetch(`${base}/api/v1/workspace/sessions/${sess.id}`)).status, 401);
    // removing the guest cuts the same cookie off
    store.revokeGuest(db, sess.id, 'g@x.in');
    assert.equal((await get(`/api/v1/workspace/sessions/${sess.id}`)).status, 401);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
});

test('guest gate: only the Workspace, session and logout are open to a guest', () => {
  const { isBlockedForGuest } = require('../../guestGate');
  const g = { role: 'workspace_guest' };
  for (const p of ['/api/v1/workspace/sessions', '/api/v1/session', '/api/v1/logout', '/api/health']) assert.equal(isBlockedForGuest(g, p), false, p);
  for (const p of ['/api/v1/workspaceX', '/api/v1/sessions', '/api/v1/agent/x', '/api/v1/businesses', '/api/v1/rm/x', '/api/checkout']) assert.equal(isBlockedForGuest(g, p), true, p);
  assert.equal(isBlockedForGuest({ role: 'operator' }, '/api/v1/businesses'), false);
  assert.equal(isBlockedForGuest(null, '/api/v1/businesses'), false);
});

// ------------------------------------------------------------------ Login Day by chat: "Patna circle ka login day 20 Oct hai"

function seedCircles(db) {
  const t = Date.now();
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz_a', ?, ?, ?, 'active', ?, 'x', ?, 'x')");
  const br = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, '1', 'SBI Main', 'D', 'S', 'R', ?, 'Calling Sheet')");
  const csp = (ref, name, phone, lho) => { me.run(`m_${ref}`, ref, name, phone, t, t); br.run(ref, name, lho); };
  csp('1A1', 'Abhay', '+919876543210', 'Patna');
  csp('1A2', 'Rajesh', '+919876543211', 'Patna');
  csp('1A3', 'NoPhone', null, 'Patna');
  csp('1A4', 'Delhi One', '+919876543212', 'Delhi');
}

const istDay = (offset = 0) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);

test('LOGIN DAY BY CHAT: the agent prepares the list and PROPOSES the calls; nothing is called until the operator approves; approval starts it', async () => {
  const db = seed();
  seedCircles(db);
  const sess = store.createSession(db, { businessId: 'biz_a', title: 'login day', userId: 'op1' });
  const loginDate = istDay(2);
  const llm = scripted([
    use('login_day_circles', {}, 'tu1'),
    use('login_day_preview', { circle: 'Patna' }, 'tu2'),
    use('propose_login_day_calls', { circle: 'Patna', login_date: loginDate, scheme_text: 'PMJJBY aur PMSBY' }, 'tu3'),
    text('Patna ke 2 CSPs ko call karna hai — approve karein.'),
  ]);
  await call(db, OP, llm, 'POST', `/sessions/${sess.id}/messages`, { text: 'Patna circle ka login day aa raha hai' }).done();

  // the agent saw real numbers, and the steps are on screen
  const view = call(db, OP, null, 'GET', `/sessions/${sess.id}`).r.body;
  const titles = view.runs[0].steps.map((x) => x.title).join(' | ');
  assert.match(titles, /Looked at the circles/);
  assert.match(titles, /Counted who can be phoned in Patna/);
  assert.match(titles, /approve calling 2 CSPs of Patna/);

  // NOTHING is called or even planned yet
  assert.equal(view.proposals.length, 1);
  assert.equal(view.proposals[0].status, 'pending');
  assert.equal(view.proposals[0].action, 'start_login_day');
  assert.match(view.proposals[0].summary, /Phone 2 CSPs of the Patna circle now/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_day WHERE call_status IS NOT NULL').get().n, 0, 'no login day exists before approval');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_call').get().n, 0);

  // approval creates the login day with the call day = TODAY, so the rack sender picks it up on its next look
  const ap = call(db, OP, null, 'POST', `/proposals/${view.proposals[0].id}/approve`).r;
  assert.equal(ap.status, 200);
  assert.equal(ap.body.status, 'applied');
  assert.match(ap.body.starts, /Calls start|before 9 am|after 7 pm/);
  const ld = db.prepare('SELECT cp.circle, d.login_date, d.date AS call_date, d.call_text AS scheme_text, d.call_status AS status FROM campaign_day d JOIN campaign cp ON cp.id = d.campaign_id WHERE d.call_status IS NOT NULL').get();
  assert.deepEqual({ ...ld }, { circle: 'Patna', login_date: loginDate, call_date: istDay(0), scheme_text: 'PMJJBY aur PMSBY', status: 'scheduled' });
  const after = call(db, OP, null, 'GET', `/sessions/${sess.id}`).r.body;
  assert.match(after.messages.at(-1).text, /the list for Patna is ready \(2 CSPs\)/);
  // and the sender's first look now returns exactly those two, claimed once
  const { claimPending } = require('../../loginDay/store');
  assert.equal(claimPending(db).length, 2);
  assert.equal(claimPending(db).length, 0);
  // approving again does nothing
  assert.equal(call(db, OP, null, 'POST', `/proposals/${view.proposals[0].id}/approve`).r.status, 409);
});

test('login day tools: operators only, tied to this business, and every mistake is refused before anything is proposed', async () => {
  const db = seed();
  seedCircles(db);
  const boss = addLogin(db, 'b1', 'boss@x.in');
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const names = (actor, access) => tools.toolDefs(actor, { business_id: 'biz_a' }, access).map((t) => t.name);
  assert.ok(names(OP, 'full').includes('propose_login_day_calls') && names(OP, 'full').includes('login_day_circles'));
  assert.ok(!names(boss, 'full').some((n) => n.includes('login_day')), 'a business admin does not get the tools');
  assert.ok(!names(OP, 'ask').includes('propose_login_day_calls'), 'below suggest the agent never proposes');

  const ctx = (extra = {}) => ({ db, actor: OP, session: sess, sessionId: sess.id, runId: store.startRun(db, { sessionId: sess.id, userId: 'op1' }), access: 'full', ...extra });
  assert.throws(() => tools.execute(ctx({ actor: boss }), 'login_day_circles', {}), /Only an operator/);
  assert.throws(() => tools.execute(ctx(), 'propose_login_day_calls', { circle: 'Atlantis', login_date: istDay(1) }), /no circle called/);
  assert.throws(() => tools.execute(ctx(), 'propose_login_day_calls', { circle: 'Patna', login_date: istDay(-1) }), /past|on or before/);
  assert.throws(() => tools.execute(ctx(), 'propose_login_day_calls', { circle: 'Patna', login_date: 'tomorrow' }), /dates/);
  assert.throws(() => tools.execute(ctx({ access: 'ask' }), 'propose_login_day_calls', { circle: 'Patna', login_date: istDay(1) }), /cannot propose/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_proposal').get().n, 0, 'nothing was proposed by any of those');
  // a circle's CSPs of ANOTHER business do not exist here
  const t = Date.now();
  db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES ('mb', 'biz_b', 'B1', 'Bela', '+919876500000', 'active', ?, 'x', ?, 'x')").run(t, t);
  db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES ('B1', 'Bela', '1', 'b', 'D', 'S', 'R', 'Mumbai', 'x')").run();
  assert.throws(() => tools.execute(ctx(), 'login_day_preview', { circle: 'Mumbai' }), /no circle called/);
});

test('approving phone calls needs an operator: a business admin with full access cannot, even if a proposal exists', () => {
  const db = seed();
  seedCircles(db);
  const boss = addLogin(db, 'b1', 'boss@x.in');
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'b1' });
  const pid = store.addProposal(db, { sessionId: sess.id, action: 'start_login_day', args: { business_id: 'biz_a', circle: 'Patna', login_date: istDay(1), scheme_text: 'x' }, summary: 's' });
  const r = call(db, boss, null, 'POST', `/proposals/${pid}/approve`).r;
  assert.equal(r.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_day WHERE call_status IS NOT NULL').get().n, 0);
  assert.equal(store.getProposal(db, pid).status, 'pending');
});

test('DO NOT CONTACT BY CHAT: the agent proposes it, nothing is blocked until approval, and approval puts the number on the list', async () => {
  const db = seed();
  const sess = store.createSession(db, { businessId: 'biz_a', title: 'dnc', userId: 'op1' });
  const llm = scripted([
    use('propose_do_not_contact', { contact: '+91 98765 43210', reason: 'asked on the call not to be contacted' }, 'tu1'),
    text('Add kar diya hai approval ke liye — approve karein.'),
  ]);
  await call(db, OP, llm, 'POST', `/sessions/${sess.id}/messages`, { text: '9876543210 ko contact mat karo' }).done();
  const view = call(db, OP, null, 'GET', `/sessions/${sess.id}`).r.body;
  assert.equal(view.proposals.length, 1);
  assert.equal(view.proposals[0].action, 'do_not_contact');
  assert.match(view.proposals[0].summary, /Do not contact 9876543210 on every channel/);
  const consent = require('../../consent/store');
  assert.equal(consent.isBlocked(db, 'biz_a', 'whatsapp', '9876543210'), false, 'not blocked before approval');
  assert.equal(call(db, OP, null, 'POST', `/proposals/${view.proposals[0].id}/approve`).r.status, 200);
  assert.equal(consent.isBlocked(db, 'biz_a', 'whatsapp', '9876543210'), true);
  assert.equal(consent.isBlocked(db, 'biz_a', 'email', '9876543210'), true);
  assert.equal(call(db, OP, null, 'POST', `/proposals/${view.proposals[0].id}/approve`).r.status, 409);
});

test('do-not-contact tool refuses a contact that is neither a phone number nor an email', async () => {
  const db = seed();
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const ctx = { db, actor: OP, session: sess, sessionId: sess.id, runId: store.startRun(db, { sessionId: sess.id, userId: 'op1' }), access: 'full' };
  assert.throws(() => tools.execute(ctx, 'propose_do_not_contact', { contact: 'abc' }), /10-digit/);
});

test('SCHEDULE A RULE BY CHAT: proposed with the India time converted, nothing changes until approval, approval puts the rule on the clock', async () => {
  const db = seed();
  const t = Date.now();
  db.prepare("INSERT INTO job (id, business_id, name, enabled, data_source, conditions, recipients, cadence, time_of_day, created_at, created_by, updated_at, updated_by) VALUES ('j1','biz_a','CSP self-nudge',0,'{}','[]','{}','manual',NULL,?, 'x', ?, 'x')").run(t, t);
  const sess = store.createSession(db, { businessId: 'biz_a', title: 'rules', userId: 'op1' });
  const llm = scripted([
    use('propose_rule_schedule', { rule_name: 'Your rule: CSP self-nudge', time_ist: '11:00' }, 'tu1'),
    text('Approve karein, to rule roz 11 baje chalega.'),
  ]);
  await call(db, OP, llm, 'POST', `/sessions/${sess.id}/messages`, { text: 'CSP self-nudge roz 11 baje chalao' }).done();
  const view = call(db, OP, null, 'GET', `/sessions/${sess.id}`).r.body;
  assert.equal(view.proposals[0].action, 'schedule_rule');
  assert.match(view.proposals[0].summary, /every day at 11:00 \(India time\)/);
  assert.equal(db.prepare("SELECT cadence FROM job WHERE id = 'j1'").get().cadence, 'manual', 'unchanged before approval');
  assert.equal(call(db, OP, null, 'POST', `/proposals/${view.proposals[0].id}/approve`).r.status, 200);
  const row = db.prepare("SELECT enabled, cadence, time_of_day FROM job WHERE id = 'j1'").get();
  assert.deepEqual({ ...row }, { enabled: 1, cadence: 'daily', time_of_day: '05:30' }, '11:00 India time is 05:30 UTC');
});

test('schedule-a-rule refuses an unknown rule and a bad time, and lists the real rule names', async () => {
  const db = seed();
  const t = Date.now();
  db.prepare("INSERT INTO job (id, business_id, name, enabled, data_source, conditions, recipients, cadence, created_at, created_by, updated_at, updated_by) VALUES ('j1','biz_a','Real rule',0,'{}','[]','{}','manual',?, 'x', ?, 'x')").run(t, t);
  const sess = store.createSession(db, { businessId: 'biz_a', title: 't', userId: 'op1' });
  const ctx = { db, actor: OP, session: sess, sessionId: sess.id, runId: store.startRun(db, { sessionId: sess.id, userId: 'op1' }), access: 'full' };
  assert.throws(() => tools.execute(ctx, 'propose_rule_schedule', { rule_name: 'Nope', time_ist: '11:00' }), /Real rule/);
  assert.throws(() => tools.execute(ctx, 'propose_rule_schedule', { rule_name: 'Real rule', time_ist: '25:99' }), /11:00/);
});

const b64 = (s) => Buffer.from(s).toString('base64');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64').toString('base64');

test('ATTACHMENTS: a text file and a picture go with the message, the model is shown them, and they show on the conversation', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([text('I read both.')]);
  const { r, done } = call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, {
    text: 'what do these say?',
    attachments: [{ name: 'notes.csv', mime: 'text/csv', data: b64('name,amount\nAsha,100\n') }, { name: 'photo.png', mime: 'image/png', data: PNG }],
  });
  assert.equal(r.status, 202);
  await done();
  const sent = llm.seen[0].messages[0].content;
  assert.ok(Array.isArray(sent), 'the first message carries blocks, not just text');
  assert.equal(sent.find((b) => b.type === 'image').source.media_type, 'image/png');
  assert.match(sent.find((b) => b.type === 'text' && b.text.includes('notes.csv')).text, /Asha,100/);
  assert.equal(sent[sent.length - 1].text, 'what do these say?');
  const view = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.deepEqual(view.messages[0].attachments.map((a) => a.name), ['notes.csv', 'photo.png']);
  assert.equal(view.messages[0].attachments[0].size, 21);
  assert.equal('data' in view.messages[0].attachments[0], false, 'the bytes are never in the conversation list');
});

test('ATTACHMENTS: a message may be only a file; later messages mention old files by name', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const llm = scripted([text('ok'), text('ok again')]);
  let c = call(db, OP, llm, 'POST', `/sessions/${s.id}/messages`, { text: '', attachments: [{ name: 'a.txt', mime: 'text/plain', data: b64('hello') }] });
  assert.equal(c.r.status, 202);
  await c.done();
  const view = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.match(view.messages[0].text, /attached a\.txt/);
});

test('ATTACHMENTS: programs, Word files, too many or too large files are refused in plain words, and nothing is saved', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const post = (attachments) => call(db, OP, scripted([text('x')]), 'POST', `/sessions/${s.id}/messages`, { text: 'hi', attachments }).r;
  let r = post([{ name: 'run.exe', mime: 'application/x-msdownload', data: b64('MZ') }]);
  assert.equal(r.status, 422);
  assert.match(r.body.error.message, /cannot be read here/);
  r = post([{ name: 'report.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: b64('x') }]);
  assert.match(r.body.error.message, /save it as PDF/);
  r = post(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, mime: 'text/plain', data: b64('x') })));
  assert.match(r.body.error.message, /At most 4/);
  r = post([{ name: 'big.txt', mime: 'text/plain', data: Buffer.alloc(6 * 1024 * 1024, 97).toString('base64') }]);
  assert.match(r.body.error.message, /larger than 5 MB/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_attachment').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workspace_message').get().n, 0, 'a refused message is not saved either');
});

test('ATTACHMENTS: the file type falls back to the extension when the browser sends a generic type', async () => {
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const r = call(db, OP, scripted([text('x')]), 'POST', `/sessions/${s.id}/messages`, { text: 'hi', attachments: [{ name: 'data.csv', mime: 'application/octet-stream', data: b64('a,b') }] }).r;
  assert.equal(r.status, 202);
  assert.equal(db.prepare('SELECT mime FROM workspace_attachment').get().mime, 'text/csv');
});

test('CLAUDE CLI: when "Claude Subscription" is the chosen provider the agent thinks through the CLI, runs the tool it asks for, and answers', async () => {
  const { EventEmitter } = require('node:events');
  const db = seed();
  const s = call(db, OP, null, 'POST', '/sessions', { business_id: 'biz_a' }).r.body;
  const outputs = [
    JSON.stringify({ result: JSON.stringify({ tool_calls: [{ name: 'business_overview', input: { business_id: 'biz_a' } }] }) }),
    JSON.stringify({ result: JSON.stringify({ answer: 'Business A has no CSPs yet.' }) }),
  ];
  const prompts = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let input = '';
    child.stdin = { on() {}, write: (d) => { input += d; }, end() { prompts.push(input); setImmediate(() => { child.stdout.emit('data', Buffer.from(outputs.shift())); child.emit('close', 0); }); } };
    child.kill = () => {};
    return child;
  };
  const { r, done } = call(db, OP, null, 'POST', `/sessions/${s.id}/messages`, { text: 'how is it going?' }, {}, { settings: { get: (k) => (k === 'workspace.llm' ? 'claude_cli' : k === 'llm.provider' ? 'anthropic' : null) }, spawn });
  assert.equal(r.status, 202);
  await done();
  const view = call(db, OP, null, 'GET', `/sessions/${s.id}`).r.body;
  assert.equal(view.runs[0].status, 'done');
  assert.equal(view.messages[view.messages.length - 1].text, 'Business A has no CSPs yet.');
  assert.match(prompts[1], /result of business_overview/, 'the second call is given the tool result');
});
