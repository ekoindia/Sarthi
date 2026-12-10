'use strict';

// Maps a DB row (+ joined tags) to the wire shape in docs/api-contract.md §2 /
// web/src/features/entities/types.ts `MicroEntrepreneur`.

function toIso(epochMs) {
  return epochMs === null || epochMs === undefined ? null : new Date(epochMs).toISOString();
}

function serializeRow(row, { tags = [], activeGoalCount } = {}) {
  const out = {
    id: row.id,
    business_id: row.business_id,
    external_ref: row.external_ref,
    full_name: row.full_name,
    phone_e164: row.phone_e164 ?? null,
    email: row.email ?? null,
    whatsapp_opt_in: !!row.whatsapp_opt_in,
    sms_opt_in: !!row.sms_opt_in,
    email_opt_in: !!row.email_opt_in,
    call_opt_in: !!row.call_opt_in,
    preferred_channel: row.preferred_channel ?? null,
    preferred_language: row.preferred_language ?? null,
    status: row.status,
    tenure_start: row.tenure_start ?? null,
    geo_state: row.geo_state ?? null,
    geo_city: row.geo_city ?? null,
    tier: row.tier ?? null,
    rm_name: row.rm_name ?? null,
    dc_name: row.dc_name ?? null,
    latest_achievement_summary: row.latest_achievement_summary ?? null,
    latest_achievement_at: row.latest_achievement_at ?? null,
    awards: row.awards ?? null,
    tags: [...tags].sort(),
    quiet_hours: row.quiet_hours ? JSON.parse(row.quiet_hours) : null,
    created_at: toIso(row.created_at),
    created_by: row.created_by ?? null,
    updated_at: toIso(row.updated_at),
    updated_by: row.updated_by ?? null,
    deleted_at: toIso(row.deleted_at),
  };
  if (activeGoalCount !== undefined) out.active_goal_count = activeGoalCount;
  return out;
}

module.exports = { serializeRow };
