'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../db');
const holdout = require('../holdout');

const DAY = 86400e3;
const NOW = Date.parse('2026-12-10T06:00:00Z'); // a Thursday

function setup() {
  const db = openDb(':memory:');
  db.exec('PRAGMA foreign_keys = OFF'); // the rows here need no real goal or CSP behind them
  db.prepare("INSERT INTO business (id, external_ref, name, created_at, created_by, updated_at, updated_by) VALUES ('b1', 'b1', 'SBI Kiosk', 1, 'x', 1, 'x')").run();
  return db;
}
function nudge(db, id, meId, goalId, { status = 'planned', shape = null, at = NOW } = {}) {
  db.prepare("INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, language, status, export_shape, created_at, created_by, updated_at, updated_by, priority) VALUES (?, 'b1', 'p1', ?, ?, 'whatsapp', 'w', 'y', 'c', '2026-12-10', 'hi', ?, ?, ?, 'x', ?, 'x', 'normal')").run(id, goalId, meId, status, shape, at, at);
}
const grow = (db, id, goalId, at) => db.prepare("INSERT INTO progress_event (id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at, value, value_kind, unit, period_key, source, created_at, created_by, updated_at, updated_by) VALUES (?, 'b1', ?, 'm', '2026-12-01', ?, 1, 'delta', 'count', 'p', 'system_feed', ?, 'x', ?, 'x')").run(id, goalId, at, at, at);

test('about the set share of CSPs is held out, the same CSP stays held out for the whole week, and the choice is not the same every week', () => {
  const wk1 = '2026-12-07'; const wk2 = '2026-12-14';
  let h1 = 0; let both = 0; let same = 0;
  for (let i = 0; i < 5000; i += 1) {
    const a = holdout.inHoldout('b1', `m${i}`, wk1); const b = holdout.inHoldout('b1', `m${i}`, wk2);
    if (a) h1 += 1;
    if (a && b) both += 1;
    if (a === holdout.inHoldout('b1', `m${i}`, wk1)) same += 1;
  }
  assert.ok(h1 > 400 && h1 < 600, `about 10% of 5000, got ${h1}`);
  assert.equal(same, 5000, 'the same CSP and week always give the same answer');
  assert.ok(both < h1, 'a different week holds out a different group');
  assert.equal(holdout.mondayOf(NOW), '2026-12-07');
});

test('only the routine monthly-progress message is ever held back; an alert or a reward never is', () => {
  const db = setup();
  let heldProgress = 0;
  for (let i = 0; i < 300; i += 1) {
    nudge(db, `n${i}`, `m${i}`, `g${i}`);
    if (holdout.apply(db, { businessId: 'b1', nudge: { id: `n${i}`, micro_entrepreneur_id: `m${i}`, goal_id: `g${i}` }, shape: 'monthly_progress', now: NOW })) heldProgress += 1;
    nudge(db, `e${i}`, `m${i}`, `g${i}`);
    assert.equal(holdout.apply(db, { businessId: 'b1', nudge: { id: `e${i}`, micro_entrepreneur_id: `m${i}`, goal_id: `g${i}` }, shape: i % 2 ? 'eyes_inactivity' : 'sara_digest', now: NOW }), false);
  }
  assert.ok(heldProgress > 10 && heldProgress < 60, `got ${heldProgress}`);
  const row = db.prepare("SELECT status, withheld_reason, because FROM nudge WHERE id IN (SELECT nudge_id FROM nudge_holdout) LIMIT 1").get();
  assert.equal(row.status, 'withheld');
  assert.match(row.because, /Hold-out group/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM nudge_holdout').get().n, heldProgress);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM nudge WHERE status = 'withheld' AND id LIKE 'e%'").get().n, 0);
});

test('measure: before there is enough data it says it is collecting; with a real gap between the groups it says the message works', () => {
  const db = setup();
  assert.equal(holdout.measure(db, 'b1', NOW).verdict, 'collecting');
  const then = NOW - 20 * DAY;
  // 400 messaged goals: 60% grew within 7 days. 400 held-out goals: 30% grew.
  for (let i = 0; i < 400; i += 1) {
    nudge(db, `s${i}`, `ms${i}`, `gs${i}`, { status: 'included_in_export', shape: 'monthly_progress', at: then });
    if (i % 10 < 6) grow(db, `ps${i}`, `gs${i}`, then + 2 * DAY);
    db.prepare('INSERT INTO nudge_holdout (nudge_id, business_id, micro_entrepreneur_id, goal_id, shape, week, held_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`h${i}`, 'b1', `mh${i}`, `gh${i}`, 'monthly_progress', '2026-11-16', then);
    if (i % 10 < 3) grow(db, `ph${i}`, `gh${i}`, then + 2 * DAY);
  }
  const m = holdout.measure(db, 'b1', NOW);
  assert.equal(m.sent, 400);
  assert.equal(m.held, 400);
  assert.equal(Math.round(m.sent_rate * 100), 60);
  assert.equal(Math.round(m.held_rate * 100), 30);
  assert.equal(m.verdict, 'works');
  assert.match(m.text, /works/);
});

test('measure: equal results in both groups are reported as no clear effect, with a proposal to send less', () => {
  const db = setup();
  const then = NOW - 20 * DAY;
  for (let i = 0; i < 300; i += 1) {
    nudge(db, `s${i}`, `ms${i}`, `gs${i}`, { status: 'included_in_export', shape: 'monthly_progress', at: then });
    db.prepare('INSERT INTO nudge_holdout (nudge_id, business_id, micro_entrepreneur_id, goal_id, shape, week, held_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`h${i}`, 'b1', `mh${i}`, `gh${i}`, 'monthly_progress', '2026-11-16', then);
    if (i % 2) { grow(db, `ps${i}`, `gs${i}`, then + DAY); grow(db, `ph${i}`, `gh${i}`, then + DAY); }
  }
  const m = holdout.measure(db, 'b1', NOW);
  assert.equal(m.verdict, 'no clear effect');
  assert.match(m.text, /send|sent/);
});
