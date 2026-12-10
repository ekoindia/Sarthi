'use strict';

// Internal data source: reads rows straight from this app's own tables, scoped to
// the job's business_id — no external credentials needed. Two entity types for now
// (enums.InternalEntity): 'goal' (enriched with the linked micro_entrepreneur's
// contact fields + a computed `days_inactive`, the direct analogue of E.Y.E.S.'s
// sheet-driven "Days" column) and 'micro_entrepreneur' (contact fields directly).
//
// Every row returned is a plain object keyed by column name (plus the computed/
// flattened fields below) so evaluator.js and the recipient/template renderer can
// reference any of them by name, e.g. {field: 'days_inactive', op: 'gt', value: 7}
// or a recipient channel {field: 'me_email'}.

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function fetchGoals(db, businessId, now) {
  const rows = db
    .prepare(
      `SELECT g.*, me.full_name AS me_full_name, me.phone_e164 AS me_phone,
              me.email AS me_email, me.tier AS me_tier
       FROM goal g
       JOIN micro_entrepreneur me ON me.id = g.micro_entrepreneur_id
       WHERE g.business_id = ? AND g.deleted_at IS NULL AND g.status = 'active'`
    )
    .all(businessId);

  return rows.map((row) => {
    const lastProgress = row.progress_updated_at ?? row.created_at;
    const days_inactive = Math.floor((now - lastProgress) / MS_PER_DAY);
    return { ...row, days_inactive };
  });
}

function fetchMicroEntrepreneurs(db, businessId, now) {
  const rows = db
    .prepare(
      `SELECT *, ? AS __now FROM micro_entrepreneur WHERE business_id = ? AND deleted_at IS NULL`
    )
    .all(now, businessId);
  return rows.map(({ __now, ...row }) => ({
    ...row,
    me_full_name: row.full_name,
    me_phone: row.phone_e164,
    me_email: row.email,
    me_tier: row.tier,
  }));
}

// fetch(config, ctx) -> Array<Record<string, any>>. config = {type:'internal', entity}.
// ctx = {db, businessId, now}.
async function fetch(config, ctx) {
  const now = ctx.now ?? Date.now();
  if (config.entity === 'goal') return fetchGoals(ctx.db, ctx.businessId, now);
  if (config.entity === 'micro_entrepreneur') return fetchMicroEntrepreneurs(ctx.db, ctx.businessId, now);
  throw new Error(`internalSource: unknown entity '${config.entity}'`);
}

module.exports = { fetch };
