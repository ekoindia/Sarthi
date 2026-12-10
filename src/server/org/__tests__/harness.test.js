'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../entities/jobs/db');
const { seedBusiness, seedCallDay } = require('../../entities/jobs/__tests__/helpers');
const harness = require('../harness');
const { route } = require('../index');

const cols = (db, t) => new Set(db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((c) => c.name));

test('every table and column the harness page names exists, so a rename cannot leave the page wrong', () => {
  const db = openDb(':memory:');
  for (const s of harness.STORES) {
    const c = cols(db, s.table);
    assert.ok(c.size > 0, `table ${s.table} exists`);
    if (s.biz) assert.ok(c.has('business_id'), `${s.table} has business_id`);
    if (s.at) assert.ok(c.has(s.at), `${s.table}.${s.at} exists`);
    if (s.breakdown) assert.ok(c.has(s.breakdown.by), `${s.table}.${s.breakdown.by} exists`);
  }
  const known = new Set(harness.STORES.map((s) => s.table));
  for (const l of harness.LAYERS) for (const t of l.stores) assert.ok(known.has(t), `layer ${l.n} names ${t}`);
  for (const s of harness.STORES) assert.ok(harness.CLASSES[s.cls], `${s.table} has a known class`);
  assert.equal(new Set(harness.STORES.map((s) => s.table)).size, harness.STORES.length, 'no store is listed twice');
});

test('the page is read from the database now: live row counts, last write, what was added in the last day, and a breakdown by kind', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const now = Date.now();
  const ins = db.prepare(`INSERT INTO context_item (id, business_id, csp_code, source_agent, kind, payload, priority, valid_from, created_by, created_at) VALUES (?, ?, 'T1', 'sheet_call', ?, '{}', 'normal', ?, 'signal', ?)`);
  ins.run('c1', businessId, 'last_call', now, now);
  ins.run('c2', businessId, 'last_call', now, now - 3 * 24 * 3600e3);
  ins.run('c3', businessId, 'growth_status', now, now);
  const d = harness.describe(db, businessId, now);
  const ctx = d.stores.find((s) => s.table === 'context_item');
  assert.equal(ctx.rows, 3);
  assert.equal(ctx.added_24h, 2, 'one of the three is three days old');
  assert.equal(ctx.last_at, now);
  assert.deepEqual(ctx.breakdown, [{ key: 'last_call', rows: 2 }, { key: 'growth_status', rows: 1 }]);
  assert.equal(d.stores.find((s) => s.table === 'nudge').rows, 0, 'an empty store says 0, not nothing');
  assert.equal(d.layers.length, 7);
  assert.equal(d.layers[2].stores.find((s) => s.table === 'context_item').rows, 3, 'a layer shows the size of what it saves');
  assert.ok(d.gaps.length >= 5);
  assert.ok(d.gaps.some((g) => /model call/.test(g.title)));
  assert.equal(d.totals.stores, harness.STORES.length);
  // another business's rows are not counted
  const other = seedBusiness(db, { name: 'Other' });
  assert.equal(harness.describe(db, other, now).stores.find((s) => s.table === 'context_item').rows, 0);
});

test('the endpoint answers a business admin with the same page, and a second request is served from the five-minute copy', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const res = await route({ db, actor: { userId: 'u', role: 'business_admin', businessId } }, 'GET', '/harness', {});
  assert.equal(res.status, 200);
  assert.equal(res.body.layers.length, 7);
  assert.ok(res.body.stores.length > 20);
  const again = await route({ db, actor: { userId: 'u', role: 'business_admin', businessId } }, 'GET', '/harness', {});
  assert.strictEqual(again.body, res.body, 'the same object: not read again');
  assert.equal((await route({ db, actor: { userId: 'u', role: 'standard_user', businessId } }, 'GET', '/harness', {})).status, 403);
});

test('every kind of thing a person can hand to TARA has one owner, says what it does and where to see it, and says plainly where nothing owns it yet', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const owners = harness.describeOwners(db, businessId, Date.now());
  assert.deepEqual(owners.map((o) => o.key), ['target', 'data', 'document', 'instruction', 'feed', 'rm_outcome', 'correction']);
  for (const o of owners) {
    assert.ok(o.give && o.goes_to && o.does && o.see && o.how_to_give, `${o.key} is fully described`);
    assert.equal(typeof o.live, 'string');
  }
  const unowned = owners.filter((o) => !o.built);
  assert.deepEqual(unowned.map((o) => o.key), ['correction'], 'the one input nothing owns is said to have no route');
  assert.equal(owners.find((o) => o.key === 'target').live, 'No monthly plan saved yet');
  db.prepare("INSERT INTO csp_month_plan (business_id, month, csp_code, rm_name, usual_inr, share_inr, rps, target_txns, mtd_txns, mtd_source, days_left, per_day_txns, generated_at) VALUES (?, '2026-10', 'T1', 'Amuda', 100, 250000, 30, 8333, 0, 'none', 20, 417, 1)").run(businessId);
  assert.equal(harness.describeOwners(db, businessId, Date.now()).find((o) => o.key === 'target').live, '1 CSPs planned for 2026-10, shares adding up to Rs 2,50,000');
  assert.equal(harness.describe(db, businessId, Date.now()).owners.length, 7);
});

test('a feature\'s own screen gets its harness: the layers behind it and what it keeps, with live counts, scoped to the business, including a table with no business column of its own', () => {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF'); // this test writes made-up rows
  const a = seedBusiness(db);
  const b = seedBusiness(db, { name: 'Other' });
  const now = Date.now();
  seedCallDay(db, { id: 'd1', businessId: a, circle: 'Patna', loginDate: '2026-10-26', callDate: '2026-10-26', schemeText: 'APY', status: 'done', createdBy: 'x', createdAt: now, updatedAt: now });
  seedCallDay(db, { id: 'd2', businessId: b, circle: 'Patna', loginDate: '2026-10-26', callDate: '2026-10-26', schemeText: 'APY', status: 'done', createdBy: 'x', createdAt: now, updatedAt: now });
  const call = db.prepare("INSERT INTO campaign_call (id, day_id, business_id, micro_entrepreneur_id, csp_code, name, scheme_name, call_id, status, planned_at) VALUES (?, ?, ?, ?, ?, 'n', 'APY', ?, 'queued', ?)");
  call.run('c1', 'd1', a, 'm1', 'T1', 'LD-1', now); call.run('c2', 'd1', a, 'm2', 'T2', 'LD-2', now); call.run('c3', 'd2', b, 'm3', 'T3', 'LD-3', now);
  const q = db.prepare("INSERT INTO campaign_call_question (id, call_row_id, asked_at, question, understood, answer) VALUES (?, ?, ?, 'login kitne din', 1, 'x')");
  q.run('q1', 'c1', now); q.run('q2', 'c3', now);

  const ld = harness.describeArea(db, a, 'login_day', now);
  assert.equal(ld.title, 'Login Day calls');
  assert.equal(ld.layers.length, 5);
  assert.deepEqual(ld.stores.map((s) => s.table).sort(), ['campaign_call', 'campaign_call_question', 'campaign_day']);
  const rows = (t) => ld.stores.find((s) => s.table === t).rows;
  assert.equal(rows('campaign_day'), 1, 'only the campaign days of this business');
  assert.equal(rows('campaign_call'), 2);
  assert.equal(rows('campaign_call_question'), 1, 'the question that belongs to the other business\'s call is not counted');
  assert.equal(ld.stores.find((s) => s.table === 'campaign_call').added_24h, 2);
  assert.ok(ld.gaps.some((g) => /not saved as an outcome/.test(g.title)));
  assert.equal(ld.layers[4].stores.find((s) => s.table === 'campaign_call_question').rows, 1);

  const rm = harness.describeArea(db, a, 'rm_calls', now);
  assert.equal(rm.layers.length, 4);
  assert.ok(rm.stores.every((s) => s.present && !s.error), 'every table behind the RM calls screen exists and reads');
  assert.equal(harness.describeArea(db, a, 'nonsense', now), null);
});

test('the area endpoint answers an admin, and says so for an area that does not exist', async () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const ctx = { db, actor: { userId: 'u', role: 'business_admin', businessId } };
  const ok = await route(ctx, 'GET', '/harness', { area: 'login_day' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.key, 'login_day');
  assert.equal((await route(ctx, 'GET', '/harness', { area: 'nope' })).status, 404);
  assert.equal((await route(ctx, 'GET', '/harness', {})).body.layers.length, 7, 'without an area it is still the whole-system page');
});

test('the four pillars answer what TARA can see, may do, stops and remembers, each item with a status and live numbers', () => {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const d = harness.describe(db, businessId, Date.now());
  assert.deepEqual(d.pillars.map((p) => p.key), ['see', 'may', 'stops', 'remembers']);
  for (const p of d.pillars) {
    assert.ok(p.items.length >= 5, `${p.key} lists real parts`);
    for (const i of p.items) {
      assert.ok(['live', 'partial', 'not_yet'].includes(i.status), `${i.key} has a status`);
      assert.ok(i.name && i.what && i.where !== undefined, `${i.key} says what it is`);
      assert.ok(Array.isArray(i.live));
    }
    assert.equal(p.tally.live + p.tally.partial + p.tally.not_yet, p.items.length);
  }
  const may = d.pillars.find((p) => p.key === 'may');
  assert.match(may.items.find((i) => i.key === 'frequency').name, /cap of 3 planned messages per CSP in 7 days/, 'the cap shown is the cap in the config');
  const stops = d.pillars.find((p) => p.key === 'stops');
  assert.ok(stops.items.find((i) => i.key === 'last_gate').live.some((l) => l.label === 'messages held' && l.value === '0'), 'an empty hold list says 0');
  assert.ok(d.pillars.find((p) => p.key === 'see').items.some((i) => i.status === 'not_yet'), 'the blind spots are listed');
});
