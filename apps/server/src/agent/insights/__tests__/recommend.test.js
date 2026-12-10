'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProductEvaluation, MAX_TEXT_LENGTH } = require('../recommend');

test('parses a well-formed evaluation with a recommendation', () => {
  const raw = JSON.stringify({
    assessment: 'Stalled at 40% with no sends in 2 weeks',
    severity: 'high',
    recommendation: { directive_type: 'priority_change', instruction: 'Raise priority', rationale: 'at_risk, stalled' },
  });
  const out = parseProductEvaluation(raw);
  assert.equal(out.severity, 'high');
  assert.equal(out.recommendation.directive_type, 'priority_change');
});

test('parses a well-formed evaluation with recommendation: null', () => {
  const raw = JSON.stringify({ assessment: 'On track, no change needed', severity: 'low', recommendation: null });
  const out = parseProductEvaluation(raw);
  assert.equal(out.severity, 'low');
  assert.equal(out.recommendation, null);
});

test('unwraps a ```json fenced object', () => {
  const raw = '```json\n{"assessment":"Improving","severity":"medium","recommendation":null}\n```';
  const out = parseProductEvaluation(raw);
  assert.equal(out.severity, 'medium');
});

test('unparseable or empty text yields null, never throws', () => {
  assert.equal(parseProductEvaluation('not json at all'), null);
  assert.equal(parseProductEvaluation(''), null);
  assert.equal(parseProductEvaluation(undefined), null);
  assert.equal(parseProductEvaluation('[]'), null); // an array is not a valid evaluation shape
});

test('rejects a missing or out-of-enum severity', () => {
  assert.equal(parseProductEvaluation(JSON.stringify({ assessment: 'x', recommendation: null })), null);
  assert.equal(parseProductEvaluation(JSON.stringify({ assessment: 'x', severity: 'critical', recommendation: null })), null);
});

test('rejects an out-of-enum recommendation directive_type — whole evaluation is discarded', () => {
  const raw = JSON.stringify({
    assessment: 'x',
    severity: 'high',
    recommendation: { directive_type: 'channel_restriction', instruction: 'drop email', rationale: 'y' },
  });
  assert.equal(parseProductEvaluation(raw), null);
});

test('rejects an over-length assessment, instruction, or rationale', () => {
  const overLongAssessment = JSON.stringify({ assessment: 'x'.repeat(MAX_TEXT_LENGTH + 1), severity: 'low', recommendation: null });
  assert.equal(parseProductEvaluation(overLongAssessment), null);

  const overLongInstruction = JSON.stringify({
    assessment: 'ok',
    severity: 'low',
    recommendation: { directive_type: 'tone', instruction: 'x'.repeat(MAX_TEXT_LENGTH + 1), rationale: 'ok' },
  });
  assert.equal(parseProductEvaluation(overLongInstruction), null);
});
