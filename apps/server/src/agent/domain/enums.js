'use strict';

// Enum wire-values the agent-planning track reads/writes, kept in sync with
// docs/architecture/data-model.md §3 and the CHECK constraints in db/migrations/0002_entities_goals.sql.
// The bulk-io track keeps its own copy in apps/server/src/bulk/domain/enums.js; these must
// agree on values (they are the same contract) — this file only lists the subset the
// engine actually branches on, plus engine-local orderings.

const Channel = ['sms', 'whatsapp', 'email', 'call'];
// Least → most intrusive (planning-spec §1.4). Escalation walks up this list.
const CHANNEL_INTRUSION_ORDER = ['sms', 'whatsapp', 'email', 'call'];

const PlanStatus = ['verified', 'running', 'parked', 'failed'];
const NudgeStatus = ['planned', 'included_in_export', 'withheld'];
const WithheldReason = [
  'fatigue_cap',
  'no_consent',
  'quiet_hours',
  'goal_already_achieved',
  'operator_suppressed',
  'missing_contact',
];
const Priority = ['low', 'normal', 'high', 'urgent'];
const PRIORITY_RANK = { low: 0, normal: 1, high: 2, urgent: 3 };

const PaceStatus = ['on_track', 'at_risk', 'achieved', 'missed'];
const GoalType = ['monthly_recurring', 'one_time'];
const DirectiveType = [
  'channel_restriction',
  'suppress_contact',
  'priority_change',
  'tone',
  'other',
];
// Hard directives are enforced in code before the model runs (Ring A); soft ones shape
// composition (agent-engine-architecture.md §7).
const HARD_DIRECTIVES = ['channel_restriction', 'suppress_contact'];
const SOFT_DIRECTIVES = ['priority_change', 'tone', 'other'];

const FeedbackScope = ['plan', 'goal', 'micro_entrepreneur', 'segment', 'global'];

// Channel → the ME contact field it needs present (data-model §1.2).
const CHANNEL_CONTACT_FIELD = {
  sms: 'phone_e164',
  whatsapp: 'phone_e164',
  call: 'phone_e164',
  email: 'email',
};

module.exports = {
  Channel,
  CHANNEL_INTRUSION_ORDER,
  PlanStatus,
  NudgeStatus,
  WithheldReason,
  Priority,
  PRIORITY_RANK,
  PaceStatus,
  GoalType,
  DirectiveType,
  HARD_DIRECTIVES,
  SOFT_DIRECTIVES,
  FeedbackScope,
  CHANNEL_CONTACT_FIELD,
};
