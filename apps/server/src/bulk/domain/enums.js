'use strict';

// Wire enum value sets, copied verbatim from docs/architecture/data-model.md §3 (and mirrored by the
// CHECK constraints in db/migrations/0002_entities_goals.sql). This module is the single
// place these lists live for the bulk-io track.

const BusinessStatus = ['active', 'suspended', 'archived'];
const MEStatus = ['active', 'inactive', 'suspended'];
const Channel = ['sms', 'whatsapp', 'email', 'call'];
const Cadence = ['daily', 'weekly', 'monthly', 'quarterly', 'one_time'];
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
const ProductKind = ['product', 'activity'];
const Direction = ['increase', 'decrease', 'maintain'];
const ValueKind = ['delta', 'absolute'];
const EventSource = ['manual', 'bulk_upload', 'system_feed'];
const Priority = ['low', 'normal', 'high', 'urgent'];
const GoalType = ['monthly_recurring', 'one_time'];
const GoalStatus = ['draft', 'active', 'achieved', 'missed', 'paused', 'cancelled'];
const PlanStatus = ['verified', 'running', 'parked', 'failed'];

// data-model §4.4's "unit must be consistent with metric" rule, made explicit
// (e.g. doc_submitted ⇒ boolean/count). `custom` metrics accept any Unit since the
// business defines their meaning themselves.
const METRIC_ALLOWED_UNITS = {
  txn_value: ['inr'],
  txn_count: ['count'],
  earnings: ['inr'],
  balance_amount: ['inr'],
  doc_submitted: ['boolean', 'count'],
  training_completed: ['boolean', 'count'],
  custom: Unit,
};

// functional-spec §4.6 lifecycle table.
const GOAL_ALLOWED_STATUSES_BY_TYPE = {
  monthly_recurring: ['draft', 'active', 'paused', 'cancelled'],
  one_time: ['draft', 'active', 'paused', 'achieved', 'missed', 'cancelled'],
};
const GOAL_TERMINAL_STATUSES = ['achieved', 'missed', 'cancelled'];

module.exports = {
  BusinessStatus,
  MEStatus,
  Channel,
  Cadence,
  Metric,
  Unit,
  ProductKind,
  Direction,
  ValueKind,
  EventSource,
  Priority,
  GoalType,
  GoalStatus,
  PlanStatus,
  METRIC_ALLOWED_UNITS,
  GOAL_ALLOWED_STATUSES_BY_TYPE,
  GOAL_TERMINAL_STATUSES,
};
