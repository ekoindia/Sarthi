'use strict';

// Unit tests for the payments/messaging provider seam (apps/server/src/adapters.js,
// apps/server/src/adapters.d.ts). Maps to the "Delete or rewire adapters.js" requirement:
// this module was kept (REWIRE/RETAIN, not deleted) because it is the payments +
// messaging seam, a distinct concern from the LLM agent/reasoning/providers subsystem.
// These tests prove the seam's own exports behave correctly in isolation; see
// appAdaptersWiring.test.js for proof that app.js actually reaches this module.

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const {
  outboxSender,
  messageSender,
  resolveMessageSender,
  render,
  TEMPLATES,
} = require('../adapters');

test('adapters.js exports the message record seam', () => {
  assert.equal(typeof outboxSender, 'function');
  assert.equal(typeof messageSender, 'function');
  assert.equal(typeof resolveMessageSender, 'function');
  assert.equal(typeof render, 'function');
  assert.equal(typeof TEMPLATES, 'object');
});

test('render() substitutes vars into the named templates', () => {
  assert.equal(render('otp', { code: '1234' }), 'Your verification code is 1234.');
  assert.equal(render('receipt', { amount: '500', ref: 'mock_abc' }), 'Payment of 500 received. Ref: mock_abc.');
  assert.equal(render('reminder', { message: 'pay your dues' }), 'Reminder: pay your dues');
});

test('render() drops unresolved placeholders instead of throwing', () => {
  assert.equal(render('otp', {}), 'Your verification code is .');
});

test('render() falls back to treating an unknown template name as a literal body', () => {
  assert.equal(render('a custom {{thing}}', { thing: 'body' }), 'a custom body');
});

test('outboxSender(db).send records the message in the outbox table and returns ok+id', async () => {
  const db = openDb(':memory:');
  try {
    const sender = outboxSender(db);
    const result = await sender.send({ channel: 'sms', to: '+911234567890', template: 'otp', vars: { code: '9999' } });
    assert.equal(result.ok, true);
    assert.equal(typeof result.id, 'string');

    const row = db.prepare('SELECT * FROM outbox WHERE id = (SELECT MAX(id) FROM outbox)').get();
    assert.equal(row.channel, 'sms');
    assert.equal(row.recipient, '+911234567890');
    assert.equal(row.template, 'otp');
    assert.equal(row.body, 'Your verification code is 9999.');
    assert.equal(row.status, 'sent');
  } finally {
    db.close();
  }
});

test('messageSender(db) defaults to the local outbox sender (no MESSAGES_PROVIDER configured)', async () => {
  const db = openDb(':memory:');
  try {
    const sender = messageSender(db);
    const result = await sender.send({ channel: 'email', to: 'a@b.com', template: 'reminder', vars: { message: 'hi' } });
    assert.equal(result.ok, true);
    const row = db.prepare('SELECT * FROM outbox WHERE id = (SELECT MAX(id) FROM outbox)').get();
    assert.equal(row.recipient, 'a@b.com');
  } finally {
    db.close();
  }
});

// resolveMessageSender's fallback-to-outbox branches — every case that should
// behave identically to plain messageSender(db). The "found config, real secret,
// real SMTP send succeeds" branch is deliberately NOT unit-tested here: it needs
// a live SMTP server/credential, the same kind of thing this codebase leaves as a
// documented manual/integration concern rather than faking out nodemailer.
function seedBusinessForAdapters(db, id = 'biz-adapters-1') {
  const now = Date.now();
  db.prepare(
    `INSERT INTO business (id, external_ref, name, status, default_currency, default_timezone, default_locale, default_channels_allowed, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, 'Test Business', 'active', 'INR', 'Asia/Kolkata', 'en-IN', '[]', ?, 'seed', ?, 'seed')`
  ).run(id, `BIZ-${id}`, now, now);
  return id;
}

test('resolveMessageSender is always the local outbox record: TARA never sends WhatsApp or email itself', async () => {
  const db = openDb(':memory:');
  const sender = resolveMessageSender(db, { businessId: 'any' });
  const r = await sender.send({ channel: 'email', to: 'a@x.in', template: 'hello' });
  assert.equal(r.ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM outbox').get().n, 1);
});

test('the outbox record carries the business it was sent for', async () => {
  const db = openDb(':memory:');
  const t = Date.now();
  for (const id of ['b1', 'b2']) db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, 'x', ?, 'x')").run(id, id, id, t, t);
  await resolveMessageSender(db, { businessId: 'b1' }).send({ channel: 'email', to: 'a@x.in', template: 'hello' });
  await resolveMessageSender(db, { businessId: 'b2' }).send({ channel: 'email', to: 'b@x.in', template: 'hello' });
  await resolveMessageSender(db, { businessId: 'not-a-business' }).send({ channel: 'email', to: 'c@x.in', template: 'hello' });
  assert.deepEqual(db.prepare('SELECT recipient FROM outbox WHERE business_id = ? ORDER BY id').all('b1').map((r) => r.recipient), ['a@x.in']);
  assert.deepEqual(db.prepare('SELECT recipient FROM outbox WHERE business_id = ? ORDER BY id').all('b2').map((r) => r.recipient), ['b@x.in']);
  assert.equal(db.prepare("SELECT business_id FROM outbox WHERE recipient = 'c@x.in'").get().business_id, null, 'an unknown business is stored empty, never a failed send');
});
