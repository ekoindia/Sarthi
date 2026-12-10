'use strict';

// Wire enum value sets for `goal`, copied verbatim from docs/architecture/data-model.md §3 / §1.4
// and mirrored by the CHECK constraints in db/migrations/0002_entities_goals.sql. Kept
// local to this module (rather than imported from another track's folder) so this
// entity can be built/tested in isolation, per the parallel-track split.

const GoalType = ['monthly_recurring', 'one_time'];
const GoalStatus = ['draft', 'active', 'achieved', 'missed', 'paused', 'cancelled'];
const PaceStatus = ['on_track', 'at_risk', 'achieved', 'missed'];
const Metric = [
  'txn_value',
  'txn_count',
  'earnings',
  'balance_amount',
  'doc_submitted',
  'training_completed',
  'custom',
];
const Unit = ['inr', 'count', 'percent', 'boolean', 'days'];
const Direction = ['increase', 'decrease', 'maintain'];
const Cadence = ['daily', 'weekly', 'monthly', 'quarterly', 'one_time'];
const Priority = ['low', 'normal', 'high', 'urgent'];

// Which units are compatible with which metric (data-model §4.4 cross-field rule
// example: "doc_submitted ⇒ boolean/count"). `custom` accepts any unit since the
// business defines its own meaning for a custom metric.
const METRIC_UNIT_COMPAT = {
  txn_value: ['inr'],
  txn_count: ['count'],
  earnings: ['inr'],
  balance_amount: ['inr'],
  doc_submitted: ['boolean', 'count'],
  training_completed: ['boolean', 'percent'],
  custom: Unit,
};

// Terminal Goal statuses — no further field edits once reached (functional-spec §4.6).
const TERMINAL_STATUSES = ['achieved', 'missed', 'cancelled'];

module.exports = {
  GoalType,
  GoalStatus,
  PaceStatus,
  Metric,
  Unit,
  Direction,
  Cadence,
  Priority,
  METRIC_UNIT_COMPAT,
  TERMINAL_STATUSES,
};
