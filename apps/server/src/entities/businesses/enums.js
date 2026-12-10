'use strict';

// Wire enum value sets for `business`, copied verbatim from docs/architecture/data-model.md §3 /
// §1.1 and mirrored by the CHECK constraints in db/migrations/0002_entities_goals.sql.
// Kept local to this module (rather than imported from another track's folder) so
// this entity can be built/tested in isolation, per the parallel-track split.

const BusinessStatus = ['active', 'suspended', 'archived'];
const Channel = ['sms', 'whatsapp', 'email', 'call'];

module.exports = { BusinessStatus, Channel };
