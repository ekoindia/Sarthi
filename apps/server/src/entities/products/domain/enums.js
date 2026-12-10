'use strict';

// Wire enum value sets for ProductActivity, copied verbatim from docs/architecture/data-model.md
// §3.7-3.9 (mirrored by the CHECK constraints in db/migrations/0002_entities_goals.sql).
// Kept local to this track on purpose — self-contained, no cross-track require.

const ProductKind = ['product', 'activity'];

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

module.exports = { ProductKind, Metric, Unit };
