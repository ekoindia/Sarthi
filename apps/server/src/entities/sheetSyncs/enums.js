'use strict';

// Wire enum value sets for `sheet_sync`/`sheet_sync_run`/`sheet_sync_run_detail`,
// mirrored by the CHECK constraints in db/migrations/0016_sheet_syncs.sql. See
// entities/jobs/enums.js for the pattern this follows.

const Cadence = ['daily', 'hourly', 'manual'];
const ConditionOp = ['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'contains'];
const FieldTransformParser = ['inactivity_days_text', 'passthrough'];
const GoalType = ['monthly_recurring', 'one_time'];
// Same enums entities/products/domain/validation.js already constrains to —
// duplicated here (not imported) so this module stays independently testable,
// same rationale entities/jobs/enums.js gives for not importing goals/products enums.
const Metric = ['txn_value', 'txn_count', 'earnings', 'balance_amount', 'doc_submitted', 'training_completed', 'custom'];
const Unit = ['inr', 'count', 'percent', 'boolean', 'days'];
// Same two values entities/products' own `product_activity.kind` CHECK constrains
// to (db/migrations/0002) — duplicated here for the same independent-module reason
// every other enum in this file is.
const ProductKind = ['product', 'activity'];
const RunTrigger = ['scheduled', 'manual'];
const RunStatus = ['running', 'completed', 'failed'];
const DetailStatus = ['ok', 'skipped', 'failed'];

module.exports = {
  Cadence,
  ConditionOp,
  FieldTransformParser,
  GoalType,
  Metric,
  Unit,
  ProductKind,
  RunTrigger,
  RunStatus,
  DetailStatus,
};
