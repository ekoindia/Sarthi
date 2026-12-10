'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateProduct, evaluateProductDeterministic } = require('../llmClient');
const { parseProductEvaluation } = require('../recommend');

function product(over = {}) {
  return {
    pace_status: 'on_track',
    progress_pct: 50,
    sent_total: 0,
    sent_by_channel: { sms: 0, whatsapp: 0, email: 0, call: 0 },
    priority: 'normal',
    ...over,
  };
}

test('evaluateProduct resolves with a { raw, text } shape whose text parses via parseProductEvaluation', async () => {
  const { raw, text } = await evaluateProduct({ product: product(), knowledgeHistory: [], existingFeedback: [] });
  assert.equal(raw, text);
  const parsed = parseProductEvaluation(text);
  assert.ok(parsed, 'the deterministic output must always be a valid evaluation');
});

test('on_track and achieved goals get a low-severity assessment and no recommendation', () => {
  const onTrack = evaluateProductDeterministic({ product: product({ pace_status: 'on_track' }), existingFeedback: [] });
  assert.equal(onTrack.severity, 'low');
  assert.equal(onTrack.recommendation, null);

  const achieved = evaluateProductDeterministic({ product: product({ pace_status: 'achieved' }), existingFeedback: [] });
  assert.equal(achieved.severity, 'low');
  assert.equal(achieved.recommendation, null);
});

test('a missed goal recommends raising priority, unless already high/urgent', () => {
  const missed = evaluateProductDeterministic({
    product: product({ pace_status: 'missed', sent_total: 3, progress_pct: 40 }),
    existingFeedback: [],
  });
  assert.equal(missed.severity, 'high');
  assert.equal(missed.recommendation.directive_type, 'priority_change');

  const alreadyHigh = evaluateProductDeterministic({
    product: product({ pace_status: 'missed', sent_total: 3, priority: 'high' }),
    existingFeedback: [],
  });
  assert.equal(alreadyHigh.recommendation, null);
});

test('an at-risk goal stuck on one channel after 3+ sends recommends a channel switch', () => {
  const r = evaluateProductDeterministic({
    product: product({ pace_status: 'at_risk', sent_total: 3, sent_by_channel: { sms: 0, whatsapp: 0, email: 3, call: 0 } }),
    existingFeedback: [],
  });
  assert.equal(r.recommendation.directive_type, 'tone');
  assert.match(r.recommendation.instruction, /email-only/);
});

test('an at-risk goal already carrying a tone directive falls back to a priority recommendation instead of repeating it', () => {
  const r = evaluateProductDeterministic({
    product: product({ pace_status: 'at_risk', sent_total: 3, sent_by_channel: { sms: 0, whatsapp: 0, email: 3, call: 0 } }),
    existingFeedback: [{ directive_type: 'tone' }],
  });
  assert.equal(r.recommendation.directive_type, 'priority_change');
});

test('an at-risk goal with fewer than 3 sends gets medium severity and no recommendation yet — not enough data', () => {
  const r = evaluateProductDeterministic({
    product: product({ pace_status: 'at_risk', sent_total: 1, sent_by_channel: { sms: 0, whatsapp: 0, email: 1, call: 0 } }),
    existingFeedback: [],
  });
  assert.equal(r.severity, 'medium');
  assert.equal(r.recommendation, null);
});

test('never re-recommends a directive type that is already active for this goal', () => {
  const r = evaluateProductDeterministic({
    product: product({ pace_status: 'at_risk', sent_total: 5, sent_by_channel: { sms: 0, whatsapp: 0, email: 5, call: 0 } }),
    existingFeedback: [{ directive_type: 'tone' }, { directive_type: 'priority_change' }],
  });
  assert.equal(r.recommendation, null);
});
