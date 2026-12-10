'use strict';

// Produces today's `daily-plan.v1` .md artifact and records the DailyPlanExport row
// (data-model §1.10, §5; planning-spec §5). The engine assembles + filters the eligible
// Nudges (assembleDailyPlan) and delegates the fixed document shape to the bulk-io track's
// renderer (frozen contract). A zero-eligible-nudge day still yields a valid, finalized
// export distinguishable from a failure (§5.2 step 6, api-contract §10.3).

const crypto = require('node:crypto');
const { buildDailyPlanMarkdown, validateDailyPlanMarkdown } = require('../../bulk');
const { assembleDailyPlan } = require('./assembleDailyPlan');

function generateDailyExport(store, opts) {
  const { planDate, scope = 'platform', businessId = null } = opts;
  const assembled = assembleDailyPlan(store, { planDate, scope, businessId });

  const business = businessId ? store.getBusiness(businessId) : null;
  const exportId = opts.exportId || crypto.randomUUID();
  const generatedAt = opts.generatedAt || `${planDate}T00:00:00Z`;

  const { markdown, checksum, totals } = buildDailyPlanMarkdown({
    exportId,
    planDate,
    generatedAt,
    scope,
    businessRef: business ? business.external_ref : null,
    entrepreneurs: assembled.entrepreneurs,
    withheld: assembled.withheld,
    notes: opts.notes,
  });

  // Round-trip integrity check before persisting (data-model §5.5).
  const check = validateDailyPlanMarkdown(markdown);
  if (!check.ok) {
    throw new Error(`generated daily plan failed self-validation: ${check.errors.join('; ')}`);
  }

  store.markNudgesIncluded(assembled.includedNudgeIds);
  const exportRow = store.insertExport(
    {
      id: exportId,
      business_id: businessId,
      plan_date: planDate,
      generated_at: opts.generatedAtTs || undefined,
      status: 'finalized',
      nudge_count: totals.nudges,
      channel_breakdown: totals.by_channel,
      md_document: markdown,
      md_schema_version: 'daily-plan.v1',
      checksum,
    },
    assembled.includedNudgeIds
  );

  return {
    export: exportRow,
    markdown,
    checksum,
    totals,
    includedNudgeIds: assembled.includedNudgeIds,
    withheld: assembled.withheld,
  };
}

module.exports = { generateDailyExport };
