'use strict';

// Wire enum value sets for `job`/`job_run`/`job_run_alert`, mirrored by the CHECK
// constraints in db/migrations/0011_jobs.sql. See entities/goals/enums.js for the
// pattern this follows.

const Cadence = ['daily', 'hourly', 'manual'];
const DataSourceType = ['internal', 'google_sheet'];
const InternalEntity = ['goal', 'micro_entrepreneur'];
const ConditionOp = ['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'contains'];
const Channel = ['whatsapp', 'sms', 'email'];
const RunTrigger = ['scheduled', 'manual'];
const RunStatus = ['running', 'completed', 'failed'];
// 'skipped' = deliberately withheld by a guardrail (see SkipReason below),
// never sent but not a failure either — db/migrations/0013_job_recipient_state.sql.
const AlertStatus = ['sent', 'failed', 'skipped'];
const SkipReason = ['suppressed', 'cooldown', 'nudge_cap'];
// Named parsers a google_sheet data source's fieldTransforms may reference —
// see jobs/playbooks/dataSources/fieldTransforms.js for the implementation.
const FieldTransformParser = ['inactivity_days_text', 'passthrough'];

module.exports = {
  Cadence,
  DataSourceType,
  InternalEntity,
  ConditionOp,
  Channel,
  RunTrigger,
  RunStatus,
  AlertStatus,
  SkipReason,
  FieldTransformParser,
};
