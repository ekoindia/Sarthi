'use strict';

// Wire enum value sets touched by the Achievements (`progress_event`) resource,
// copied verbatim from docs/architecture/data-model.md §1.5/§3 and mirrored by the CHECK
// constraints in db/migrations/0002_entities_goals.sql. Kept local to this module
// (rather than imported from another track's folder) so this entity can be
// built/tested in isolation, per the parallel-track split.

const ValueKind = ['delta', 'absolute'];
const Unit = ['inr', 'count', 'percent', 'boolean', 'days'];
const EventSource = ['manual', 'bulk_upload', 'system_feed'];

// Goal statuses (read-only here — Goal CRUD is owned by a different track) that
// gate whether an Achievement may be recorded/edited against a Goal.
const OpenGoalStatuses = ['active', 'paused'];
const TerminalOneTimeStatuses = ['achieved', 'missed', 'cancelled'];
const PaceStatus = ['on_track', 'at_risk', 'achieved', 'missed'];

module.exports = { ValueKind, Unit, EventSource, OpenGoalStatuses, TerminalOneTimeStatuses, PaceStatus };
