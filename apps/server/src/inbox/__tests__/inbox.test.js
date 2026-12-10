'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const inbox = require('..');

const NOW = Date.parse('2026-12-07T13:00:00Z');
const op = { userId: 'op', role: 'operator' };
const mail = (id, from, subject, body, extra = {}) => ({ id, thread_id: `t-${id}`, from, to: 'Tara Eko <tara@eko.co.in>', cc: '', subject, date: 'Mon, 7 Dec 2026', body, ...extra });

test('leaders and the kiosk team get a reply to everyone on the mail; others are only shown to Sumit; system mail is never answered', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const r = await inbox.route({ db, actor: op, now: NOW, llm: null }, 'POST', '/api/v1/inbox/ingest', { businessId }, { mails: [
    mail('a1', 'Abhishek Sinha <abhishek@eko.co.in>', 'Re: Daily report', 'How do you plan to strengthen your harness?'),
    mail('a2', 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', 'Delivery Status Notification (Failure)', 'inbox full'),
    mail('a3', 'Someone <x@gmail.com>', 'hello', 'hi', { cc: 'kiosk@eko.co.in' }),
    mail('a4', 'Ganesh Kumar <ganesh.kumar@eko.co.in>', 'Re: report', 'a leader'),
    mail('a5', 'Rahul <rahul@eko.co.in>', 'Re: report', 'at Eko, not a leader, not through the team list'),
    mail('a6', 'Rahul <rahul@eko.co.in>', 'Re: report', 'through the kiosk team list', { to: 'kiosk@eko.co.in, Tara Eko <tara@eko.co.in>' }),
  ] });
  assert.equal(r.status, 200);
  assert.equal(r.body.stored, 6);
  assert.equal(r.body.ai, false);
  const ack = r.body.todo.find((t) => t.id === 'a1');
  assert.equal(ack.action, 'ack');
  assert.equal(ack.to_sender_only, false, 'the reply goes to everyone on the mail');
  assert.match(ack.reply, /^Hi Abhishek,/);
  assert.match(ack.reply, /Calling Sheet and the dashboard database/);
  assert.equal(r.body.todo.find((t) => t.id === 'a4').action, 'ack', 'Ganesh is a leader');
  assert.equal(r.body.todo.find((t) => t.id === 'a6').action, 'ack', 'someone at Eko writing through kiosk@');
  assert.equal(r.body.todo.find((t) => t.id === 'a3').action, 'tell_sumit', 'outside Eko, even with kiosk@ copied: never answered by itself');
  assert.equal(r.body.todo.find((t) => t.id === 'a5').action, 'tell_sumit', 'at Eko but not a leader: only shown to Sumit');
  assert.ok(!r.body.todo.find((t) => t.id === 'a2'));
  assert.equal(db.prepare("SELECT kind, status FROM inbox_mail WHERE id = 'a2'").get().status, 'ignored');
});

test('a mail is stored once, acknowledged once, and flagged when it says a figure is wrong', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const m = mail('g1', 'Kavya Shukla <kavya.shukla@eko.co.in>', 'Re: report', 'The 11.25% inactive figure is wrong, our number is about 5%');
  const ctx = { db, actor: op, now: NOW, llm: null };
  const r1 = await inbox.route(ctx, 'POST', '/api/v1/inbox/ingest', { businessId }, { mails: [m] });
  assert.equal(r1.body.todo[0].flagged, true);
  await inbox.route(ctx, 'POST', '/api/v1/inbox/result', { businessId }, { id: 'g1', status: 'acknowledged' });
  const r2 = await inbox.route(ctx, 'POST', '/api/v1/inbox/ingest', { businessId }, { mails: [m] });
  assert.equal(r2.body.stored, 0);
  assert.equal(r2.body.todo.length, 0, 'no second acknowledgement');
});

test('once the AI writer is on, an acknowledged mail gets a full answer to everyone, written from checked facts', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const ctx0 = { db, actor: op, now: NOW, llm: null };
  await inbox.route(ctx0, 'POST', '/api/v1/inbox/ingest', { businessId }, { mails: [mail('q1', 'Abhinav <abhinav@eko.co.in>', 'Re: report', 'How many CSPs?')] });
  await inbox.route(ctx0, 'POST', '/api/v1/inbox/result', { businessId }, { id: 'q1', status: 'acknowledged' });
  let seen = null;
  const llm = async (req) => { seen = req; return { content: [{ type: 'text', text: 'Hi Abhinav,\n\nI checked the Calling Sheet and the dashboard database: the answer is below.\n\nRegards,\nTARA' }] }; };
  const r = await inbox.route({ db, actor: op, now: NOW + 3600e3, llm }, 'POST', '/api/v1/inbox/ingest', { businessId }, { mails: [] });
  assert.equal(r.body.todo.length, 1);
  assert.equal(r.body.todo[0].action, 'answer');
  assert.equal(r.body.todo[0].to_sender_only, false);
  assert.match(seen.system, /Use ONLY the facts given/);
  assert.match(seen.messages[0].content, /Calling Sheet/);
  await inbox.route({ db, actor: op, now: NOW }, 'POST', '/api/v1/inbox/result', { businessId }, { id: 'q1', status: 'answered', reply: 'x' });
  assert.equal(db.prepare("SELECT status FROM inbox_mail WHERE id = 'q1'").get().status, 'answered');
});

test('only the operator writes; a business admin may read the list', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const admin = { userId: 'u', role: 'business_admin', businessId };
  const w = await inbox.route({ db, actor: admin, now: NOW }, 'POST', '/api/v1/inbox/ingest', {}, { mails: [] });
  assert.equal(w.status, 403);
  const g = await inbox.route({ db, actor: admin, now: NOW }, 'GET', '/api/v1/inbox', {}, null);
  assert.equal(g.status, 200);
  assert.deepEqual(g.body.data, []);
});

test('the reply carries the checked figures when they pass the Watchdog recount, and none when they do not', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const now = Date.parse('2026-12-07T06:30:00Z');
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, status, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, 'X', 'active', 1, 'x', 1, 'x')");
  for (let i = 0; i < 20; i += 1) {
    const code = `1A85${String(i).padStart(4, '0')}`;
    me.run(`m${i}`, businessId, code);
    db.prepare('INSERT INTO csp_org (business_id, csp_code, micro_entrepreneur_id, synced_at) VALUES (?, ?, ?, 1)').run(businessId, code, `m${i}`);
    db.prepare('INSERT INTO sheet_csp (business_id, code, synced_at) VALUES (?, ?, 1)').run(businessId, code);
    for (const d of ['2026-11-01', '2026-12-04', '2026-12-05', '2026-12-06']) db.prepare('INSERT INTO src_daily (business_id, code, date, txn_count) VALUES (?, ?, ?, ?)').run(businessId, code, d, i < 2 && d > '2026-11-01' ? 0 : 10);
  }
  const good = inbox.dataReply(db, businessId, { from: 'Ganesh Kumar <ganesh.kumar@eko.co.in>', subject: 'Re: Daily report' }, now);
  assert.equal(good.checked, true, good.reasons.join(' '));
  assert.match(good.text, /^Hi Ganesh,/);
  assert.match(good.text, /CSPs: 20 /);
  assert.match(good.text, /No transaction for over 30 days: 2 of 20 CSPs \(10%\)/);
  assert.match(good.text, /2026-12-06, the latest day in the dashboard database: 180 transactions by 18 CSPs/);
  assert.match(good.text, /recalculated each one from the Calling Sheet and the dashboard database/);
  // a CSP in TARA that is on no sheet and never transacted: the recount disagrees, so no figure goes out
  me.run('mx', businessId, '1A859999');
  for (const [i, c] of ['1A859998', '1A859997', '1A859996', '1A859995'].entries()) me.run(`my${i}`, businessId, c);
  const bad = inbox.dataReply(db, businessId, { from: 'Ganesh Kumar <ganesh.kumar@eko.co.in>', subject: 'x' }, now);
  assert.equal(bad.checked, false);
  assert.doesNotMatch(bad.text, /CSPs: /);
  assert.match(bad.text, /rechecking my figures/);
});
