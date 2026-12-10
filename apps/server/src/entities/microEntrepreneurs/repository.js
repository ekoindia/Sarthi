'use strict';

const crypto = require('node:crypto');

const TABLE_COLUMNS = [
  'id', 'business_id', 'external_ref', 'full_name', 'phone_e164', 'email',
  'whatsapp_opt_in', 'sms_opt_in', 'email_opt_in', 'call_opt_in', 'preferred_channel',
  'preferred_language', 'status', 'tenure_start', 'geo_state', 'geo_city', 'tier', 'rm_name', 'dc_name',
  // Background context the operator records about the partner (migration 0010) — read by
  // the planner's completeness check + evidence chips.
  'latest_achievement_summary', 'latest_achievement_at', 'awards',
  'quiet_hours', 'created_at', 'created_by', 'updated_at', 'updated_by', 'deleted_at',
];

function newId() {
  return crypto.randomUUID();
}

function findById(db, id) {
  return db.prepare(`SELECT ${TABLE_COLUMNS.join(', ')} FROM micro_entrepreneur WHERE id = ?`).get(id) || null;
}

function findByExternalRef(db, businessId, externalRef) {
  return (
    db
      .prepare(`SELECT ${TABLE_COLUMNS.join(', ')} FROM micro_entrepreneur WHERE business_id = ? AND external_ref = ?`)
      .get(businessId, externalRef) || null
  );
}

function tagsFor(db, meId) {
  return db.prepare('SELECT tag FROM me_tag WHERE micro_entrepreneur_id = ? ORDER BY tag').all(meId).map((r) => r.tag);
}

function activeGoalCountFor(db, meId) {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM goal WHERE micro_entrepreneur_id = ? AND status = 'active' AND deleted_at IS NULL")
    .get(meId);
  return row ? row.n : 0;
}

function replaceTags(db, meId, businessId, tags) {
  db.prepare('DELETE FROM me_tag WHERE micro_entrepreneur_id = ?').run(meId);
  const insert = db.prepare('INSERT INTO me_tag (micro_entrepreneur_id, business_id, tag) VALUES (?, ?, ?)');
  for (const tag of tags) insert.run(meId, businessId, tag);
}

// normalized: output of domain/validation.js#validateCreate (all writable columns set).
function create(db, { businessId, normalized, actorId }) {
  const id = newId();
  const now = Date.now();
  const { tags, ...columns } = normalized;

  db.prepare(
    `INSERT INTO micro_entrepreneur
       (id, business_id, external_ref, full_name, phone_e164, email,
        whatsapp_opt_in, sms_opt_in, email_opt_in, call_opt_in, preferred_channel,
        preferred_language, status, tenure_start, geo_state, geo_city, tier, rm_name, dc_name,
        latest_achievement_summary, latest_achievement_at, awards, quiet_hours,
        created_at, created_by, updated_at, updated_by)
     VALUES
       (@id, @business_id, @external_ref, @full_name, @phone_e164, @email,
        @whatsapp_opt_in, @sms_opt_in, @email_opt_in, @call_opt_in, @preferred_channel,
        @preferred_language, @status, @tenure_start, @geo_state, @geo_city, @tier, @rm_name, @dc_name,
        @latest_achievement_summary, @latest_achievement_at, @awards, @quiet_hours,
        @created_at, @created_by, @updated_at, @updated_by)`
  ).run({
    id,
    business_id: businessId,
    external_ref: columns.external_ref,
    full_name: columns.full_name,
    phone_e164: columns.phone_e164 ?? null,
    email: columns.email ?? null,
    whatsapp_opt_in: columns.whatsapp_opt_in ? 1 : 0,
    sms_opt_in: columns.sms_opt_in ? 1 : 0,
    email_opt_in: columns.email_opt_in ? 1 : 0,
    call_opt_in: columns.call_opt_in ? 1 : 0,
    preferred_channel: columns.preferred_channel ?? null,
    preferred_language: columns.preferred_language ?? null,
    status: columns.status,
    tenure_start: columns.tenure_start ?? null,
    geo_state: columns.geo_state ?? null,
    geo_city: columns.geo_city ?? null,
    tier: columns.tier ?? null,
    rm_name: columns.rm_name ?? null,
    dc_name: columns.dc_name ?? null,
    latest_achievement_summary: columns.latest_achievement_summary ?? null,
    latest_achievement_at: columns.latest_achievement_at ?? null,
    awards: columns.awards ?? null,
    quiet_hours: columns.quiet_hours ? JSON.stringify(columns.quiet_hours) : null,
    created_at: now,
    created_by: actorId,
    updated_at: now,
    updated_by: actorId,
  });

  replaceTags(db, id, businessId, tags || []);
  return findById(db, id);
}

const BOOL_COLUMNS = new Set(['whatsapp_opt_in', 'sms_opt_in', 'email_opt_in', 'call_opt_in']);
const JSON_COLUMNS = new Set(['quiet_hours']);

// patch: output of domain/validation.js#validatePatch (only columns that change).
function update(db, { existing, patch, actorId }) {
  const { tags, ...columns } = patch;
  const sets = [];
  const params = { id: existing.id };

  for (const [field, value] of Object.entries(columns)) {
    sets.push(`${field} = @${field}`);
    if (BOOL_COLUMNS.has(field)) params[field] = value ? 1 : 0;
    else if (JSON_COLUMNS.has(field)) params[field] = value ? JSON.stringify(value) : null;
    else params[field] = value;
  }

  if (sets.length) {
    sets.push('updated_at = @updated_at', 'updated_by = @updated_by');
    params.updated_at = Date.now();
    params.updated_by = actorId;
    db.prepare(`UPDATE micro_entrepreneur SET ${sets.join(', ')} WHERE id = @id`).run(params);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'tags')) {
    replaceTags(db, existing.id, existing.business_id, tags || []);
  }

  return findById(db, existing.id);
}

function softDelete(db, { existing, actorId }) {
  const now = Date.now();
  db.prepare(
    "UPDATE micro_entrepreneur SET status = 'inactive', deleted_at = @deleted_at, updated_at = @updated_at, updated_by = @updated_by WHERE id = @id"
  ).run({ id: existing.id, deleted_at: now, updated_at: now, updated_by: actorId });
  return findById(db, existing.id);
}

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ created_at: row.created_at, id: row.id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const obj = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof obj.created_at !== 'number' || typeof obj.id !== 'string') return null;
    return obj;
  } catch {
    return null;
  }
}

// filters: { businessIds: string[], status, tier, geoState, geoCity, tags: string[],
//            preferredChannel, rmName, q, cursor, limit, sortDesc }
function list(db, filters) {
  // Soft-deleted (archived) rows remain listable by design (parity with Business
  // archive — api-contract §1) since deactivating an ME must not hide its history.
  const where = [];
  const params = {};

  if (filters.businessIds && filters.businessIds.length) {
    const placeholders = filters.businessIds.map((_, i) => `@business_id_${i}`);
    filters.businessIds.forEach((id, i) => {
      params[`business_id_${i}`] = id;
    });
    where.push(`me.business_id IN (${placeholders.join(', ')})`);
  }
  if (filters.status) {
    where.push('me.status = @status');
    params.status = filters.status;
  }
  if (filters.tier) {
    where.push('me.tier = @tier');
    params.tier = filters.tier;
  }
  if (filters.geoState) {
    where.push('me.geo_state = @geo_state');
    params.geo_state = filters.geoState;
  }
  if (filters.geoCity) {
    where.push('me.geo_city = @geo_city');
    params.geo_city = filters.geoCity;
  }
  if (filters.preferredChannel) {
    where.push('me.preferred_channel = @preferred_channel');
    params.preferred_channel = filters.preferredChannel;
  }
  if (filters.rmName) {
    where.push('me.rm_name = @rm_name');
    params.rm_name = filters.rmName;
  }
  if (filters.q) {
    where.push('(me.full_name LIKE @q OR me.external_ref LIKE @q OR me.phone_e164 LIKE @q OR me.email LIKE @q)');
    params.q = `%${filters.q}%`;
  }
  if (filters.tags && filters.tags.length) {
    const placeholders = filters.tags.map((_, i) => `@tag_${i}`);
    filters.tags.forEach((t, i) => {
      params[`tag_${i}`] = t;
    });
    where.push(
      `me.id IN (SELECT micro_entrepreneur_id FROM me_tag WHERE tag IN (${placeholders.join(', ')}) GROUP BY micro_entrepreneur_id HAVING COUNT(DISTINCT tag) = ${filters.tags.length})`
    );
  }

  const cursor = filters.cursor ? decodeCursor(filters.cursor) : null;
  const desc = !!filters.sortDesc;
  if (cursor) {
    if (desc) {
      where.push('(me.created_at < @cursor_created_at OR (me.created_at = @cursor_created_at AND me.id < @cursor_id))');
    } else {
      where.push('(me.created_at > @cursor_created_at OR (me.created_at = @cursor_created_at AND me.id > @cursor_id))');
    }
    params.cursor_created_at = cursor.created_at;
    params.cursor_id = cursor.id;
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = filters.limit || 50;

  const countRow = db.prepare(`SELECT COUNT(*) AS n FROM micro_entrepreneur me ${whereSql}`).get(params);
  const totalCount = countRow ? countRow.n : 0;

  const orderSql = desc ? 'me.created_at DESC, me.id DESC' : 'me.created_at ASC, me.id ASC';
  const rows = db
    .prepare(`SELECT me.${TABLE_COLUMNS.join(', me.')} FROM micro_entrepreneur me ${whereSql} ORDER BY ${orderSql} LIMIT @limit`)
    .all({ ...params, limit: limit + 1 });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;

  return { rows: page, totalCount, limit, nextCursor };
}

module.exports = {
  newId,
  findById,
  findByExternalRef,
  tagsFor,
  activeGoalCountFor,
  create,
  update,
  softDelete,
  list,
};
