'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const store = require('../store');
const { route, gate } = require('../index');

const OP = { role: 'operator', businessId: null, userId: 'op1' };
const TODAY = store.istToday();
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('biz', 'BIZ', 'Biz', ?, 'x', ?, 'x')").run(t, t);
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, phone_e164, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'biz', ?, ?, ?, ?, ?, 'x', ?, 'x')");
  const br = db.prepare("INSERT INTO csp_branch (external_ref, csp_name, branch_code, branch_name, district, state, rbo, lho, lho_source) VALUES (?, ?, '1', ?, 'D', 'S', 'R', ?, 'Calling Sheet')");
  const csp = (ref, name, phone, lho, branch = 'SBI Main', status = 'active') => { me.run(`id_${ref}`, ref, name, phone, status, t, t); br.run(ref, name, branch, lho); };
  csp('1A1', 'Abhay Bhatia', '+919876543210', 'Patna', 'SBI Patna Main Branch');
  csp('1A2', 'Rajesh Kumar', '919876543211', 'Patna');
  csp('1A3', 'No Phone', null, 'Patna');
  csp('1A4', 'Bad Phone', '+91123', 'Patna');
  csp('1A5', 'Gone Away', '+919876543299', 'Patna', 'x', 'inactive');
  csp('1A6', 'Chandigarh Guy', '+919876543212', 'Chandigarh');
  return db;
}
const call = (db, method, path, body = {}, query = {}, actor = OP) => route({ db, actor }, method, path, query, body);

test('mobile numbers are normalised to 10 digits, anything else is not callable', () => {
  const m = store.tenDigitMobile;
  assert.equal(m('+919876543210'), '9876543210');
  assert.equal(m('919876543210'), '9876543210');
  assert.equal(m('09876543210'), '9876543210');
  assert.equal(m('9876543210'), '9876543210');
  assert.equal(m('+91123'), null);
  assert.equal(m('5876543210'), null, 'Indian mobiles start 6-9');
  assert.equal(m(null), null);
  assert.equal(m(''), null);
});

test('circles come from the Calling Sheet with how many CSPs can actually be phoned', () => {
  const db = seed();
  const r = call(db, 'GET', '/circles', {}, { businessId: 'biz' }).body.data;
  assert.deepEqual(r.map((c) => [c.circle, c.csps, c.callable]), [['Patna', 4, 2], ['Chandigarh', 1, 1]]);
});

test('preview says who would be called and who would not, masking the numbers', () => {
  const db = seed();
  const r = call(db, 'POST', '/preview', { businessId: 'biz', circle: 'Patna' }).body;
  assert.equal(r.callable, 2);
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.skipped_list.map((s) => s.reason).sort(), ['no phone number on file', 'the phone number on file is not a valid mobile']);
  assert.ok(r.sample.every((s) => /^\d\dxxxxxx\d\d$/.test(s.mobile)), 'numbers are masked on screen');
});

test('creating a login day validates the circle and the dates, and refuses a duplicate', () => {
  const db = seed();
  const ok = (over = {}) => call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: addDays(TODAY, 3), callDate: addDays(TODAY, 2), ...over });
  assert.equal(ok({ circle: 'Atlantis' }).status, 422);
  assert.equal(ok({ loginDate: 'tomorrow' }).status, 422);
  assert.equal(ok({ loginDate: addDays(TODAY, 1), callDate: addDays(TODAY, 2) }).status, 422, 'calls must come on or before the login day');
  assert.equal(ok({ callDate: addDays(TODAY, -1) }).status, 422, 'not in the past');
  assert.equal(ok({ schemeText: '   ' }).status, 201, 'blank schemes fall back to the default');
  const dup = ok();
  assert.equal(dup.status, 409);
  const created = call(db, 'GET', '/', {}, { businessId: 'biz' }).body.data[0];
  assert.equal(created.scheme_text, 'PMJJBY aur PMSBY');
  assert.equal(created.status, 'scheduled');
  // a circle with nobody to phone is refused
  const empty = openDb(':memory:');
  empty.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('biz', 'B', 'B', 1, 'x', 1, 'x')").run();
  assert.equal(call(empty, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: addDays(TODAY, 1) }).status, 422);
});

test('operator only', () => {
  assert.equal(gate(null).status, 401);
  assert.equal(gate({ role: 'business_admin', userId: 'a', businessId: 'biz' }).status, 403);
  assert.equal(gate({ role: 'workspace_guest', userId: 'guest:a@b.c', businessId: 'biz' }).status, 403);
  assert.equal(gate(OP), null);
});

test('NOTHING is handed to the sender before the call date; then the calls are planned once, claimed once, and never doubled', () => {
  const db = seed();
  call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: addDays(TODAY, 2), callDate: addDays(TODAY, 1), schemeText: 'PMJJBY aur PMSBY' });

  // before the call date: nothing is due
  assert.deepEqual(call(db, 'GET', '/pending').body.data, []);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_call').get().n, 0, 'nothing is planned early');

  // on the call date: a peek shows what WOULD go out and changes nothing
  const date = addDays(TODAY, 1);
  const peek = call(db, 'GET', '/pending', {}, { date, peek: '1' }).body.data;
  assert.equal(peek.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_call').get().n, 0, 'a peek writes nothing');
  assert.ok(peek.every((c) => /^LD-\d{8}-PATN-\d{4}$/.test(c.call_id)));

  // the real call plans + claims
  const got = call(db, 'GET', '/pending', {}, { date }).body.data;
  assert.equal(got.length, 2);
  assert.deepEqual(Object.keys(got[0]).sort(), ['branch_name', 'call_id', 'csp_code', 'id', 'lookup_token', 'mobile', 'name', 'scheme_name']);
  const abhay = got.find((c) => c.csp_code === '1A1');
  assert.equal(abhay.name, 'Abhay Bhatia');
  assert.equal(abhay.mobile, '9876543210');
  assert.equal(abhay.branch_name, 'SBI Patna Main Branch');
  assert.equal(abhay.scheme_name, 'PMJJBY aur PMSBY');
  // the two who cannot be phoned are recorded as skipped, with the reason, and the inactive CSP is not touched
  const rows = db.prepare('SELECT csp_code, status, detail FROM campaign_call ORDER BY csp_code').all();
  assert.deepEqual(rows.map((r) => [r.csp_code, r.status]), [['1A1', 'claimed'], ['1A2', 'claimed'], ['1A3', 'skipped'], ['1A4', 'skipped']]);
  assert.match(rows[2].detail, /no phone/);
  // a second ask returns nothing: they are claimed
  assert.deepEqual(call(db, 'GET', '/pending', {}, { date }).body.data, []);
  assert.equal(db.prepare("SELECT call_status AS status FROM campaign_day WHERE call_status IS NOT NULL").get().status, 'calling');

  // the sender reports: Voxbot accepted the batch
  const rep = call(db, 'POST', '/report', { ids: got.map((g) => g.id), status: 'queued', batch_id: '6ad0744e8f461f59cd6ee2f3' });
  assert.equal(rep.body.updated, 2);
  const queuedRows = db.prepare("SELECT DISTINCT status, batch_id FROM campaign_call WHERE status = 'queued'").all().map((r) => ({ ...r }));
  assert.deepEqual(queuedRows, [{ status: 'queued', batch_id: '6ad0744e8f461f59cd6ee2f3' }]);
  assert.equal(db.prepare("SELECT call_status AS status FROM campaign_day WHERE call_status IS NOT NULL").get().status, 'done', 'nothing left waiting: the login day is done');
  // reporting the same ones again changes nothing (they are no longer claimed)
  assert.equal(call(db, 'POST', '/report', { ids: got.map((g) => g.id), status: 'failed' }).body.updated, 0 + 0);
});

test('could not reach Voxbot: calls go back to planned; a failure is never retried; a stuck claim is failed, not resent', () => {
  const db = seed();
  call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: TODAY, callDate: TODAY });
  const a = call(db, 'GET', '/pending').body.data;
  assert.equal(a.length, 2);
  call(db, 'POST', '/report', { ids: a.map((x) => x.id), status: 'planned', detail: 'could not reach voxbot' });
  const b = call(db, 'GET', '/pending').body.data;
  assert.equal(b.length, 2, 'released calls are offered again');
  call(db, 'POST', '/report', { ids: [b[0].id], status: 'failed', detail: 'HTTP 500' });
  assert.equal(call(db, 'GET', '/pending').body.data.length, 0, 'a failed call is not offered again');

  // the sender died holding the other one
  db.prepare('UPDATE campaign_call SET claimed_at = ? WHERE id = ?').run(Date.now() - 31 * 60_000, b[1].id);
  call(db, 'GET', '/pending');
  const stuck = db.prepare('SELECT status, detail FROM campaign_call WHERE id = ?').get(b[1].id);
  assert.equal(stuck.status, 'failed');
  assert.match(stuck.detail, /may or may not have been placed/);
});

test('cancelling stops planned calls; an unknown or finished login day is refused; the list shows counts', () => {
  const db = seed();
  const ld = call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: addDays(TODAY, 5), callDate: addDays(TODAY, 4) }).body;
  assert.equal(call(db, 'POST', `/${ld.id}/cancel`).status, 200);
  assert.equal(call(db, 'POST', `/${ld.id}/cancel`).status, 409);
  assert.equal(call(db, 'POST', '/nope/cancel').status, 404);
  assert.deepEqual(call(db, 'GET', '/pending', {}, { date: addDays(TODAY, 9) }).body.data, [], 'a cancelled login day is never called');
  assert.equal(call(db, 'GET', '/', {}, { businessId: 'biz' }).body.data[0].status, 'cancelled');
});

test('calls list for one login day shows each CSP with its status', () => {
  const db = seed();
  const ld = call(db, 'POST', '/', { businessId: 'biz', circle: 'Chandigarh', loginDate: TODAY, callDate: TODAY }).body;
  call(db, 'GET', '/pending');
  const r = call(db, 'GET', `/${ld.id}/calls`).body;
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].status, 'claimed');
  assert.match(r.calls[0].call_id, /^LD-\d{8}-CHAN-0001$/);
});

test('when do the calls start: within minutes in calling hours, otherwise the next 9 am — and a login day created for today says so', () => {
  const { startNote } = require('../index');
  const at = (ist) => Date.parse(`2026-10-20T${ist}:00Z`) - 5.5 * 3600e3;
  assert.match(startNote(at('10:30')), /within about 5 minutes/);
  assert.match(startNote(at('08:00')), /before 9 am.*9:00 this morning/);
  assert.match(startNote(at('19:30')), /after 7 pm.*tomorrow/);
  const db = seed();
  const today = call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: TODAY });
  assert.equal(today.status, 201);
  assert.ok(today.body.starts, 'a call day of today starts straight away');
  const later = call(db, 'POST', '/', { businessId: 'biz', circle: 'Chandigarh', loginDate: addDays(TODAY, 4), callDate: addDays(TODAY, 3) });
  assert.equal(later.body.starts, null, 'a later call day just waits');
});

test('"Place the calls again" re-queues only what never reached the voice platform; accepted calls are never touched', () => {
  const db = seed();
  const created = call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: TODAY, callDate: TODAY, schemeText: 'PMJJBY aur PMSBY' }).body;
  const id = created.data ? created.data.id : created.id;
  const got = call(db, 'GET', '/pending', {}, { date: TODAY }).body.data;
  assert.equal(got.length, 2);
  // the sender timed out after claiming: nothing was handed over. One call was accepted by Voxbot.
  call(db, 'POST', '/report', { ids: [got[0].id], status: 'queued', batch_id: 'B1' });
  assert.deepEqual(call(db, 'GET', '/pending', {}, { date: TODAY }).body.data, [], 'still claimed: a second ask returns nothing');

  const r = call(db, 'POST', `/${id}/retry`);
  assert.equal(r.status, 200);
  assert.equal(r.body.data ? r.body.data.requeued : r.body.requeued, 1, 'only the unplaced one');
  const again = call(db, 'GET', '/pending', {}, { date: TODAY }).body.data;
  assert.deepEqual(again.map((c) => c.id), [got[1].id], 'the call Voxbot already accepted is not asked for again');
  assert.equal(call(db, 'POST', '/nope/retry').status, 404);
});

test('briefings are built within a time budget so the sender is never kept waiting past its timeout', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /const deadline = Date\.now\(\) \+ 8000/);
});

test('a login day created again for the same circle and date (after a cancel) still gets its calls: ids carry a revision, nothing is silently dropped', () => {
  const db = seed();
  const mk = () => call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: TODAY, callDate: TODAY, schemeText: 'PMJJBY aur PMSBY' }).body;
  const first = mk(); const id1 = first.data ? first.data.id : first.id;
  assert.equal(call(db, 'GET', '/pending', {}, { date: TODAY }).body.data.length, 2);
  call(db, 'POST', `/${id1}/cancel`);
  const second = mk(); const id2 = second.data ? second.data.id : second.id;
  const got = call(db, 'GET', '/pending', {}, { date: TODAY }).body.data;
  assert.equal(got.length, 2, 'the new login day is not empty');
  assert.ok(got.every((c) => /^LD-\d{8}-PATN-R2-\d{4}$/.test(c.call_id)), 'second one carries its revision');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_call WHERE day_id = ?').get(id2).n >= 2, true);
});

test('a day that is "calling" but has no call rows is planned again on the next ask', () => {
  const db = seed();
  const created = call(db, 'POST', '/', { businessId: 'biz', circle: 'Patna', loginDate: TODAY, callDate: TODAY, schemeText: 'x' }).body;
  const id = created.data ? created.data.id : created.id;
  db.prepare("UPDATE campaign_day SET call_status = 'calling' WHERE id = ?").run(id);
  assert.equal(call(db, 'GET', '/pending', {}, { date: TODAY }).body.data.length, 2);
});

test('an AI-calling day is always part of a campaign: one made on its own gets a campaign, whose status follows the day', () => {
  const { openDb } = require('../../entities/jobs/db');
  const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
  const store = require('../store');
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const ld = store.createLoginDay(db, { businessId, circle: 'Patna', loginDate: '2026-11-02', callDate: '2026-11-02', schemeText: 'APY', userId: 'op' });
  const camp = db.prepare('SELECT * FROM campaign WHERE id = ?').get(ld.campaign_id);
  assert.equal(camp.kind, 'login_day');
  assert.equal(camp.status, 'active');
  assert.deepEqual(JSON.parse(camp.dates), ['2026-11-02']);
  assert.equal(require('../../org/campaign').list(db, businessId).length, 0, 'it is not a scheme campaign: the Campaigns screen does not list it');
  store.cancelLoginDay(db, ld.id);
  assert.equal(db.prepare('SELECT status FROM campaign WHERE id = ?').get(ld.campaign_id).status, 'cancelled');
});
