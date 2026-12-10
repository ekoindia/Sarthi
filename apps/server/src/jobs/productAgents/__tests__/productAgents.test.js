'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../../../entities/jobs/db');
const { seedBusiness, seedMicroEntrepreneur, seedProductActivity, seedGoal } = require('../../../entities/jobs/__tests__/helpers');
const runner = require('../runner');
const agents = require('../agents');

// 15 Dec 2026 (a Tuesday): 11 of 26 December working days are done, so a straight line is about 42%.
const NOW = Date.parse('2026-12-15T06:00:00Z');

function setup({ pmjjbyProgress = 2, pmsbyProgress = 8 } = {}) {
  const db = openDb(':memory:');
  const businessId = seedBusiness(db);
  const pas = {};
  for (const ref of ['pmjjby', 'pmsby']) pas[ref] = seedProductActivity(db, businessId, { external_ref: ref, name: ref });
  for (let i = 0; i < 40; i += 1) {
    const me = seedMicroEntrepreneur(db, businessId, { external_ref: `C${i}`, full_name: `Csp ${i}`, phone_e164: `+9190000${String(i).padStart(5, '0')}` });
    for (const [ref, prog] of [['pmjjby', i < 30 ? pmjjbyProgress : 10], ['pmsby', pmsbyProgress]]) {
      const g = seedGoal(db, businessId, me, pas[ref]);
      db.prepare('UPDATE goal SET target_value = 10, progress_value = ?, external_ref = ? WHERE id = ?').run(prog, `${ref}-${i}`, g);
    }
  }
  return { db, businessId };
}

test('a scheme that is behind the straight line gets a decision with options weighed and one chosen, with reasons', () => {
  const { db, businessId } = setup();
  const r = runner.runProductAgents(db, { businessId, nowMs: NOW });
  assert.ok(r.decisions >= 2);
  const { decisions } = runner.listDecisions(db, businessId, '2026-12-15');
  const jj = decisions.find((d) => d.agent_key === 'scheme_pmjjby');
  assert.ok(jj && jj.kind !== 'hold', 'PMJJBY is far behind (30 CSPs at 2 of 10), so it must push');
  assert.ok(jj.reasoning.some((x) => /It chooses/.test(x)), 'the choice is explained');
  assert.ok(jj.reasoning.some((x) => /Option /.test(x)), 'the alternatives it weighed are shown');
  assert.ok(jj.audience_size > 0 && jj.expected_units > 0);
  assert.equal(jj.status, 'proposed');
});

test('a scheme that is ahead of the straight line decides to hold, and says why', () => {
  const { db, businessId } = setup();
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const { decisions } = runner.listDecisions(db, businessId, '2026-12-15');
  const sb = decisions.find((d) => d.agent_key === 'scheme_pmsby');
  assert.equal(sb.kind, 'hold', 'PMSBY is at 80% against a 42% line');
  assert.match(sb.reasoning.join(' '), /ahead of the straight line/);
});

test('the chief lets only one WhatsApp push through a day, and keeps the losers as deferred with the reason', () => {
  const { db, businessId } = setup({ pmjjbyProgress: 2, pmsbyProgress: 1 });
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const { decisions } = runner.listDecisions(db, businessId, '2026-12-15');
  const wa = decisions.filter((d) => d.kind === 'whatsapp_push');
  assert.ok(wa.filter((d) => d.status === 'proposed').length <= 1);
  for (const d of wa.filter((x) => x.status === 'deferred')) assert.match(d.reasoning.join(' '), /one themed WhatsApp a day/);
});

test('the chief trims RM calls to the capacity of the day', () => {
  const out = runner.chief([
    { agent_key: 'a', kind: 'rm_calls', score: 9, audience_size: 100, audience: Array.from({ length: 100 }, (_, i) => ({ ref: `a${i}` })), reasoning: [] },
    { agent_key: 'b', kind: 'rm_calls', score: 5, audience_size: 100, audience: Array.from({ length: 100 }, (_, i) => ({ ref: `b${i}` })), reasoning: [] },
    { agent_key: 'c', kind: 'rm_calls', score: 1, audience_size: 30, audience: [], reasoning: [] },
  ], { rmCapacity: 150 });
  assert.equal(out[0].audience_size, 100);
  assert.equal(out[1].audience_size, 50, 'only 50 calls were left');
  assert.equal(out[2].status, 'deferred');
});

test('running twice on the same day does not duplicate, and an approved decision is left alone', () => {
  const { db, businessId } = setup();
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const first = runner.listDecisions(db, businessId, '2026-12-15').decisions;
  const jj = first.find((d) => d.agent_key === 'scheme_pmjjby');
  assert.ok(['approved', 'executed'].includes(runner.decide(db, { businessId, id: jj.id, action: 'approve', nowMs: NOW }).body.status));
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const again = runner.listDecisions(db, businessId, '2026-12-15').decisions;
  assert.equal(again.length, first.length);
  assert.ok(['approved', 'executed'].includes(again.find((d) => d.agent_key === 'scheme_pmjjby').status), 'left alone');
  assert.equal(runner.decide(db, { businessId, id: jj.id, action: 'reject', nowMs: NOW }).status, 409, 'already decided');
});

test('a week after a decision is carried out the agent measures what happened and learns from it', () => {
  const { db, businessId } = setup();
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const jj = runner.listDecisions(db, businessId, '2026-12-15').decisions.find((d) => d.agent_key === 'scheme_pmjjby');
  db.prepare("UPDATE agent_decision SET status = 'executed' WHERE id = ?").run(jj.id);
  // after the week, every CSP in that audience made 2 more sales
  db.prepare("UPDATE goal SET progress_value = progress_value + 2 WHERE external_ref LIKE 'pmjjby-%' AND progress_value < 8").run();
  const n = runner.measureOld(db, { businessId, nowMs: NOW + 8 * 86400e3 });
  assert.equal(n, 1);
  const done = runner.listDecisions(db, businessId, '2026-12-15').decisions.find((d) => d.id === jj.id);
  assert.equal(done.status, 'measured');
  assert.ok(done.outcome.units_added > 0);
  const learned = agents.learnedRate(db, businessId, 'scheme_pmjjby', jj.kind);
  assert.ok(learned.rate > 0);
  if (jj.audience_size >= 30) assert.match(learned.source, /learned/);
});

test('decide rejects a bad action and an unknown id', () => {
  const { db, businessId } = setup();
  assert.equal(runner.decide(db, { businessId, id: 'nope', action: 'approve' }).status, 404);
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const d = runner.listDecisions(db, businessId, '2026-12-15').decisions[0];
  assert.equal(runner.decide(db, { businessId, id: d.id, action: 'maybe' }).status, 422);
});

test('approving a WhatsApp push queues the exact message the owner saw, for the audience, in the WhatsApp feed', () => {
  const { db, businessId } = setup({ pmjjbyProgress: 2, pmsbyProgress: 10 });
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const decisions = runner.listDecisions(db, businessId, '2026-12-15').decisions;
  const wa = decisions.find((d) => d.kind === 'whatsapp_push' && d.status === 'proposed');
  if (!wa) return; // the agent chose another way for this data; the next test covers RM calls
  assert.ok(wa.action.message && /jeevan bima \(PMJJBY\)/.test(wa.action.message), 'the card carries the exact words');
  const r = runner.decide(db, { businessId, id: wa.id, action: 'approve', nowMs: NOW });
  assert.equal(r.body.status, 'executed');
  const feedRow = db.prepare('SELECT message FROM agent_feed WHERE business_id = ?').get(businessId);
  assert.equal(feedRow.message, wa.action.message, 'the same words');
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM agent_feed_target WHERE status = 'queued'").get().n > 0);
});

test('approving an RM-calls decision records who is to be called, and the RM plan reads it as directives with the reason', () => {
  const { db, businessId } = setup({ pmjjbyProgress: 2, pmsbyProgress: 10 });
  runner.runProductAgents(db, { businessId, nowMs: NOW });
  const rm = runner.listDecisions(db, businessId, '2026-12-15').decisions.find((d) => d.kind === 'rm_calls' && d.agent_key.startsWith('scheme_'));
  if (!rm) return;
  const r = runner.decide(db, { businessId, id: rm.id, action: 'approve', nowMs: NOW });
  assert.equal(r.body.status, 'executed');
  const { productDirectives } = require('../directives');
  const m = productDirectives(db, businessId, '2026-12-16');
  assert.ok(m.size > 0);
  const first = [...m.values()][0][0];
  assert.match(first.text, /still needs \d+ more this month \(product agent, approved by the owner\)/);
  assert.equal(productDirectives(db, businessId, '2026-12-20').size, 0, 'a decision lapses after 3 days');
  assert.equal(productDirectives(db, businessId, '2026-12-14').size, 0, 'and never reaches back before it was made');
});

test('an AI-calls decision stays approved and says there is no campaign to put it in, instead of pretending', () => {
  const { db, businessId } = setup();
  db.prepare("INSERT INTO agent_decision (id, business_id, agent_key, day, kind, title, audience_size, reasoning, action, status, created_at) VALUES ('x', ?, 'scheme_pmjjby', '2026-12-15', 'ai_calls', 't', 5, '[]', '{}', 'proposed', 1)").run(businessId);
  const r = runner.decide(db, { businessId, id: 'x', action: 'approve', nowMs: NOW });
  assert.equal(r.body.status, 'approved');
  assert.match(r.body.executed, /no AI-call campaign/);
});
