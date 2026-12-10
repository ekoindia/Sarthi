'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const overlay = require('../overlay');

test('an adjustment is clamped to 3% and dropped when no sourced event stands behind it', () => {
  const ev = { what: 'Bank strike on 6 Nov', effect: 'branches shut, fewer cash-outs', source_url: 'https://example.com/a' };
  assert.equal(overlay.clean(JSON.stringify({ adjust_pct: -9, summary: 'x', events: [ev] })).adjust_pct, -3);
  assert.equal(overlay.clean(JSON.stringify({ adjust_pct: 2, summary: 'x', events: [] })).adjust_pct, 0);
  assert.equal(overlay.clean(JSON.stringify({ adjust_pct: 2, summary: 'x', events: [{ ...ev, source_url: 'not a link' }] })).adjust_pct, 0);
  assert.equal(overlay.clean('no json here'), null);
});

test('a month that is over gets no overlay, and a running month stores the cleaned answer', async () => {
  const rows = [];
  const db = { prepare: () => ({ run: (...a) => rows.push(a) }) };
  const runClaude = async () => JSON.stringify({ adjust_pct: -1.5, summary: 'A strike is announced.', events: [{ what: 'Strike on 6 Nov', effect: 'fewer transactions that day', source_url: 'https://example.com/s' }] });
  assert.equal(await overlay.refreshMonth(db, { businessId: 'b', month: 'Oct-26', today: '2026-11-02', estimateInr: 8e6, daysLeft: 0, states: ['Bihar'], runClaude }), null);
  assert.equal(rows.length, 0);
  const out = await overlay.refreshMonth(db, { businessId: 'b', month: 'Nov-26', today: '2026-11-02', estimateInr: 8e6, daysLeft: 28, states: ['Bihar'], runClaude });
  assert.equal(out.adjust_pct, -1.5);
  assert.equal(rows.length, 1);
});
