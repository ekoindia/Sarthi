'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness } = require('../../entities/jobs/__tests__/helpers');
const rmMails = require('../rmMails');
const http = require('../rmMailsHttp');

const NOW = Date.parse('2026-12-03T06:30:00Z'); // 12:00 IST Thursday 3 Dec

function setup() {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  db.prepare("INSERT INTO src_month_target (business_id, code, month, matm) VALUES (?, 'S1', 'Nov-26', 7800)").run(businessId);
  db.prepare("INSERT INTO src_csp (business_id, code, name, district) VALUES (?, 'S1', 'Shop One', 'Patna')").run(businessId);
  for (const d of ['2026-11-20', '2026-11-21', '2026-11-22']) db.prepare('INSERT INTO src_daily (business_id, code, date, passbook, matm, txn_count) VALUES (?, ?, ?, 6, 7, 1)').run(businessId, 'S1', d);
  db.prepare('INSERT INTO src_daily (business_id, code, date, passbook, matm, txn_count) VALUES (?, ?, ?, 20, 30, 1)').run(businessId, 'S2', '2026-12-02');
  return { db, businessId };
}
const owners = [{ email: 'amit@example.com', name: 'Amit' }];

test('the product owner gets a morning mail on MATM and passbook printer from the bank\'s daily counts, with the target and who has gone quiet', () => {
  const { db, businessId } = setup();
  const r = rmMails.build(db, businessId, Date.parse('2026-12-03T04:30:00Z'), { kind: 'morning', baseUrl: 'https://x.test/o', owners });
  const a = r.mails.find((m) => m.email === 'amit@example.com');
  assert.ok(a, 'Amit gets a mail even though no RM plan exists');
  assert.match(a.html, /MATM \(micro ATM\)/);
  assert.match(a.html, /uses Nov-26&#39;s \(7,800\)/, 'December has no posted target yet, and it says so');
  assert.match(a.html, /no passbook target/);
  assert.match(a.html, /Shop One/, 'a CSP that was active and has gone quiet is named');
  assert.match(a.html, /mail-reply\?t=/);
});

test('the noon mail gives yesterday\'s MATM and passbook against the aim and asks why', () => {
  const { db, businessId } = setup();
  const r = rmMails.build(db, businessId, NOW, { kind: 'noon', baseUrl: 'https://x.test/o', owners });
  const n = r.mails.find((m) => m.email === 'amit@example.com');
  assert.match(n.html, /Wednesday 2 Dec/);
  assert.match(n.html, /<b>30<\/b>/, 'yesterday\'s MATM');
  assert.match(n.html, /<b>20<\/b>/, 'yesterday\'s passbook');
  assert.match(n.html, /Please tell me why/);
  assert.match(n.subject, /MATM 30, passbook 20/);
});

test('with no figures for yesterday the mail says so rather than showing zeros', () => {
  const { db, businessId } = setup();
  const r = rmMails.build(db, businessId, Date.parse('2026-12-10T06:30:00Z'), { kind: 'noon', baseUrl: 'https://x.test/o', owners });
  assert.match(r.mails[0].html, /have not reached me yet/);
});

test('the route accepts owners from the sender, only for an operator, and ignores a bad address', () => {
  const { db, businessId } = setup();
  const ctx = (role) => ({ db, actor: role ? { userId: 'u', role } : null, now: NOW });
  assert.equal(http.route(ctx(null), { businessId, kind: 'noon' }).status, 401);
  assert.equal(http.route(ctx('business_admin'), { businessId, kind: 'noon' }).status, 403);
  assert.equal(http.route(ctx('operator'), { businessId, kind: 'weekly' }).status, 400);
  const ok = http.route(ctx('operator'), { businessId, kind: 'noon', owners: 'amit@example.com|Amit;not-an-address|X' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.mails.map((m) => m.email), ['amit@example.com']);
});
