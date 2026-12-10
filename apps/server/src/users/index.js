'use strict';

// Public surface of the user/role/permission change-recording module
// (docs/architecture/audit-trail-architecture.md). Two functions, one per mutation shape the existing
// `entities/users/repository.js` performs:
//
//   recordCreate(db, { actorUserId, actorRole, businessId, userId, role })
//   recordStatusChange(db, { actorUserId, actorRole, businessId, userId, from, to })
//
// Both write ONE row to the append-only `user_audit_log` table (db/migrations/0008) via the
// shared `apps/server/src/audit` writer and are safe to call inside a caller's already-open
// transaction (see recorder.js for the full contract). Wiring these into the two DML call
// sites in `entities/users/repository.js#create` / `#changeStatus`, and mounting the
// already-built read endpoint (`apps/server/src/audit`'s `GET /api/v1/audit-log` handler) into
// `apps/server/src/app.js`, are one-line assembly-step edits outside this module's file scope.

const { recordCreate, recordStatusChange } = require('./recorder');

module.exports = { recordCreate, recordStatusChange };
