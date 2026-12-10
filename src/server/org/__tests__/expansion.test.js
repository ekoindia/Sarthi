'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../db');
const expansion = require('../expansion');

function setup() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'SBI Kiosk', 1, 'x', 1, 'x')").run();
  return db;
}
const csp = (db, code, district, state) => db.prepare("INSERT INTO src_csp (business_id, code, name, district, state, synced_at) VALUES ('b1', ?, ?, ?, ?, 1)").run(code, code, district, state);
const pay = (db, code, month, comm) => db.prepare("INSERT INTO src_bc_payment (business_id, code, month, total_comm) VALUES ('b1', ?, ?, ?)").run(code, month, comm);
const day = (db, code, date, n) => db.prepare("INSERT INTO src_daily (business_id, code, date, txn_count) VALUES ('b1', ?, ?, ?)").run(code, date, n);
const place = (db, district, state, lat, lon) => db.prepare("INSERT INTO area_place (id, business_id, district, state, lat, lon, csps, located_at) VALUES (?, 'b1', ?, ?, ?, ?, 0, 1)").run(`${district}`, district, state, lat, lon);

test('the latest month is found by date, strong districts are proven, and a thin district near one is named with its distance', () => {
  const db = setup();
  place(db, 'Rich', 'Bihar', 25.0, 85.0); place(db, 'Poor', 'Bihar', 25.2, 85.0); place(db, 'Thin', 'Bihar', 25.3, 85.0); place(db, 'Far', 'Kerala', 10.0, 76.0);
  let n = 0;
  const add = (district, state, count, comm, active) => { for (let i = 0; i < count; i += 1) { n += 1; const c = `C${n}`; csp(db, c, district, state); pay(db, c, 'Oct-26', comm); pay(db, c, 'Sep-26', 1); if (active) day(db, c, '2026-11-20', 5); } };
  add('Rich', 'Bihar', 6, 40000, true);
  add('Poor', 'Bihar', 20, 5000, true);
  add('Thin', 'Bihar', 1, 3000, true);
  add('Far', 'Kerala', 1, 3000, true);
  day(db, 'C1', '2026-12-01', 1);
  const r = expansion.build(db, 'b1');
  assert.equal(r.month, 'Oct-26', 'Oct-26 is later than Sep-26 whatever the load order');
  assert.deepEqual(r.add_here.map((d) => d.district), ['Rich']);
  assert.match(r.add_here[0].why, /6 CSPs here earn ₹40,000 each/);
  const thin = r.near.find((d) => d.district === 'Thin');
  assert.ok(thin && thin.near === 'Rich' && thin.km > 0 && thin.km < 120);
  assert.ok(!r.near.find((d) => d.district === 'Far'), 'a district hundreds of km away is not "near"');
  assert.match(r.note, /does not know how many people live there/);
});

test('with no commission month loaded it says so and returns nothing', () => {
  const r = expansion.build(setup(), 'b1');
  assert.equal(r.month, null);
  assert.deepEqual(r.add_here, []);
});
