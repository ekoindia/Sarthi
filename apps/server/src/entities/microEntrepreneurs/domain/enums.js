'use strict';

// Wire enum value sets for this entity, copied verbatim from docs/architecture/data-model.md §3
// (mirrored by the CHECK constraints in db/migrations/0002_entities_goals.sql). Kept local
// to this track's folder rather than imported from apps/server/src/bulk (a different,
// independently-owned track) so this module has no cross-track file dependency.

const MEStatus = ['active', 'inactive', 'suspended'];
const Channel = ['sms', 'whatsapp', 'email', 'call'];

module.exports = { MEStatus, Channel };
