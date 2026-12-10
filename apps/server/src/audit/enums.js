'use strict';

// Shared vocabulary for the user/role/permission audit trail. Kept in one place so the
// repository (write validation), the controller (filter validation), and the tests all
// agree on exactly which values are legal — the same strings the DB CHECK constraints in
// db/migrations/0008_user_audit_log.sql already enforce at the engine layer.

// The three mutations captured today (docs/product/audit-trail-prd.md §0.2, §3.1–§3.3): M1 create
// (role assigned), M2 deactivate, M3 reactivate. `role_change`/`remove` are forward-compat
// values the schema leaves room for but which no mutation path emits yet — a filter naming
// them is a 422, not a silently empty page (docs/specs/audit-api-contract.md §3).
const AUDIT_ACTIONS = ['create', 'deactivate', 'reactivate'];

// Only the `user` entity is audited today (docs/product/audit-trail-prd.md §2.2). Present, not
// omitted, so a future entity type needs no shape change (§3.4).
const AUDIT_ENTITY_TYPES = ['user'];

// Actor roles the write path may record. `standard_user` can never actually perform an
// audited mutation today (only a business_admin calls /api/v1/users*), but the column's
// CHECK admits it so the schema does not have to change if that ever becomes possible.
const ACTOR_ROLES = ['operator', 'business_admin', 'standard_user'];

module.exports = { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES, ACTOR_ROLES };
