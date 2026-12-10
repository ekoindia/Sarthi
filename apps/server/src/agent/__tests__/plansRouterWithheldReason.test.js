'use strict';

// Real gap found 2026-08-31: rowToSummary (the HTTP GET /agent-plans
// serializer, api-contract §7-8) had its OWN independent regex-derivation
// of withheld_reason (publicWithheldReason(row.rationale)) — a second,
// parallel path to ports/sqliteDataStore.js#attachDerived's, and one that
// completely ignored the real `agent_plan.withheld_reason` column added by
// db/migrations/0039 even after it existed. This proves the HTTP-facing
// serializer now prefers that real column, with the regex-derivation kept
// only as a fallback for a historical row written before that migration.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rowToSummary } = require('../plansRouter');

function baseRow(overrides = {}) {
  return {
    id: 'plan-1',
    business_id: 'biz-1',
    goal_id: 'goal-1',
    goal_type: 'monthly_recurring',
    micro_entrepreneur_id: 'me-1',
    version: 1,
    status: 'failed',
    planned_for: '2026-08-30',
    rationale: 'Failed — no way to reach this partner: no consented, business-allowed, contactable channel for this partner. 24% of target, pace at risk, 1 day(s) left.',
    recommended_channel: 'sms',
    nudge_count_in_window: 0,
    is_new_since_review: 1,
    last_planned_at: Date.now(),
    nudge_count: 0,
    ...overrides,
  };
}

test('rowToSummary uses the real stored withheld_reason column when present, not the regex-derived guess', () => {
  const row = baseRow({ withheld_reason: 'missing_contact' });
  const summary = rowToSummary(row);
  assert.equal(summary.withheld_reason, 'missing_contact');
});

test('rowToSummary falls back to regex-deriving from rationale only for a historical row with no stored column', () => {
  // No `withheld_reason` column value at all (undefined) — the real shape of
  // a row written before db/migrations/0039, once the rationale ALSO carries
  // the trailing "(<token>)" marker planner.js#withheldRationale() writes.
  const row = baseRow({
    withheld_reason: undefined,
    rationale: 'Failed — no way to reach this partner: no consented, business-allowed, contactable channel for this partner. 24% of target, pace at risk, 1 day(s) left. (missing_contact)',
  });
  const summary = rowToSummary(row);
  assert.equal(summary.withheld_reason, 'missing_contact');
});

test('rowToSummary reports null for a plan that is not parked/failed, regardless of column value', () => {
  const row = baseRow({ status: 'verified', withheld_reason: 'missing_contact', rationale: 'You are close to your target.' });
  const summary = rowToSummary(row);
  assert.equal(summary.withheld_reason, null);
});

test('rowToSummary reports null (not a crash) for a failed row with neither a stored column nor a matching token in rationale', () => {
  const row = baseRow({ withheld_reason: null, rationale: 'Failed for a reason with no recognizable token.' });
  const summary = rowToSummary(row);
  assert.equal(summary.withheld_reason, null);
});
