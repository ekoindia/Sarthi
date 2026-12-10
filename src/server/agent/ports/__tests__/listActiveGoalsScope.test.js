'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { SqliteAgentDataStore } = require('../sqliteDataStore');

function seed() {
  const db = openDb(':memory:');
  const t = Date.now();
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1','B1','B1',?, 'x', ?, 'x')").run(t, t);
  const me = db.prepare("INSERT INTO micro_entrepreneur (id, business_id, external_ref, full_name, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', ?, ?, ?, 'x', ?, 'x')");
  me.run('m1', 'A1', 'Asha', t, t);
  me.run('m2', 'A2', 'Anil', t, t);
  db.prepare("INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, created_at, created_by, updated_at, updated_by) VALUES ('p1','b1','pmjdy','PMJDY','product','txn_count','count',?, 'x', ?, 'x')").run(t, t);
  return db;
}

test('listActiveGoals can be narrowed to one CSP in SQL', () => {
  const db = seed();
  const t = Date.now();
  const g = db.prepare("INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, starts_on, period, status, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', ?, ?, 'p1', 't', 'monthly_recurring', ?, 10, 'count', '2026-10-01', 'monthly', 'active', ?, 'x', ?, 'x')");
  g.run('g1', 'G1', 'm1', 'txn_count', t, t);
  g.run('g2', 'G2', 'm1', 'txn_value', t, t);
  g.run('g3', 'G3', 'm2', 'txn_count', t, t);
  const store = new SqliteAgentDataStore(db, 'b1', 'test');
  assert.equal(store.listActiveGoals().length, 3);
  assert.deepEqual(store.listActiveGoals({ micro_entrepreneur_id: 'm1' }).map((x) => x.id).sort(), ['g1', 'g2']);
  assert.equal(store.listActiveGoals({ micro_entrepreneur_id: 'nobody' }).length, 0);
});
