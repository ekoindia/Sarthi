'use strict';

// The Sheet Sync runner — reads a Google Sheet (reusing Jobs' own
// dataSources/googleSheetSource.js + evaluator.js as-is) and, per matched
// row, upserts a Micro-entrepreneur, ensures one Product/Activity + Goal
// exist, and records today's absolute metric reading as an Achievement —
// which recomputes the Goal's own progress/pace in the same transaction
// (entities/achievements/repository.js#upsert -> rollup.recomputeGoalRollup).
// A DELIBERATELY SEPARATE module from jobs/playbooks/runner.js: this performs
// a fundamentally different action (entity upserts, not sending a message).
//
// async runSheetSync(db, sync, {trigger}) ->
//   { run_id, status: 'completed'|'failed', matched_count, created_me_count,
//     updated_me_count, created_goal_count, recorded_count, details: [...] }

const crypto = require('node:crypto');
const repository = require('../../entities/sheetSyncs/repository');
const { fetchRows } = require('../playbooks/dataSources');
const { matches } = require('../playbooks/evaluator');
const { createSecretStore } = require('../../settings/secrets');

const meRepo = require('../../entities/microEntrepreneurs/repository');
const meValidation = require('../../entities/microEntrepreneurs/domain/validation');
const productsRepo = require('../../entities/products/repository');
const goalsRepo = require('../../entities/goals/repository');
const achievementsRepo = require('../../entities/achievements/repository');
const rollup = require('../../entities/achievements/rollup');

let _secretStore = null;
function getSecretStore() {
  if (!_secretStore) _secretStore = createSecretStore();
  return _secretStore;
}

function todayIso(d) {
  return new Date(d).toISOString().slice(0, 10);
}

// Real sheets (e.g. SBI Kiosk's Calling Sheet) store plain 10-digit Indian
// mobile numbers ("9876543210"), sometimes with a second number appended
// after a slash/comma — not the E.164 format micro_entrepreneur.phone_e164
// requires. A bare 10-digit number is assumed Indian (+91) since this data
// source is India-only; anything else that isn't already E.164 is dropped
// (empty phone, same as an omitted column) rather than failing the whole row.
function normalizeIndianPhone(raw) {
  const first = String(raw ?? '').trim().split(/[/,]/)[0].replace(/[\s-]/g, '');
  if (/^\+\d{8,15}$/.test(first)) return first;
  if (/^\d{10}$/.test(first)) return `+91${first}`;
  return '';
}

// Deterministic, short, stable-per-(sync,ME) — goal.external_ref just needs
// to be unique within the Business; lookup for "does a Goal already exist"
// always goes through findActiveTriple (micro_entrepreneur+product+metric),
// never through this ref.
// SBI's own monthly targets (src_month_target) cover every CSP. When the Calling Sheet row has no usable target (it is blank or 0 while the
// sheet is being restructured), the row used to be skipped, so that CSP's progress was never recorded and its goals sat at 0: on 26 Oct 2026
// a CSP with 8 PMJJBY, 5 PMSBY, 4 APY and 2 PMJDY enrolments was told 0 for all four. SBI's target is used instead; with none, the row is skipped as before.
const SBI_TARGET_COLUMNS = new Set(['pmjjby', 'pmsby', 'pmjdy', 'apy', 'passbook', 'rd', 'fd', 'matm']);
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function sbiTargetFor(db, { businessId, code, productRef, today }) {
  const col = String(productRef || '').toLowerCase();
  if (!SBI_TARGET_COLUMNS.has(col)) return null;
  try {
    const month = `${MONTH_ABBR[Number(today.slice(5, 7)) - 1]}-${today.slice(2, 4)}`;
    const r = db.prepare(`SELECT ${col} AS t FROM src_month_target WHERE business_id = ? AND code = ? AND month = ?`).get(businessId, code, month);
    return r && Number(r.t) > 0 ? Number(r.t) : null;
  } catch { return null; }
}

function goalExternalRef(syncId, meId) {
  return 'gs-' + crypto.createHash('sha1').update(`${syncId}:${meId}`).digest('hex').slice(0, 20);
}

// `fetchRowsFn` is injectable (defaults to the real dataSources.fetchRows)
// purely so tests can feed fake rows without hitting the real Google Sheets
// API — the upsert pipeline below is the part worth testing directly.
async function runSheetSync(db, sync, { trigger } = { trigger: 'manual' }, fetchRowsFn = fetchRows) {
  const startedAt = Date.now();
  const runId = repository.createRun(db, { syncId: sync.id, businessId: sync.business_id, trigger, startedAt });
  const details = [];
  const counts = { createdMeCount: 0, updatedMeCount: 0, createdGoalCount: 0, recordedCount: 0 };

  try {
    const rows = await fetchRowsFn(sync.data_source, {
      db,
      businessId: sync.business_id,
      secrets: getSecretStore(),
      now: startedAt,
    });
    const matchedRows = sync.conditions && sync.conditions.length ? rows.filter((r) => matches(r, sync.conditions)) : rows;

    // One stable Product/Activity for this sync, across every run — never
    // duplicated (upsert is keyed on business_id + external_ref).
    const { row: product } = productsRepo.upsert(
      db,
      sync.business_id,
      {
        external_ref: sync.product_external_ref,
        name: sync.product_name,
        kind: sync.product_kind || 'activity',
        default_metric: sync.metric,
        default_unit: sync.unit,
        description: null,
        is_active: true,
      },
      sync.updated_by,
      startedAt
    );

    const today = todayIso(startedAt);

    for (const row of matchedRows) {
      const externalRef = sync.identity_field ? String(row[sync.identity_field] ?? '').trim() : '';
      if (!externalRef) {
        details.push(recordDetail(db, runId, '(missing identity)', 'skipped', `field '${sync.identity_field}' is empty for this row`));
        continue;
      }

      const fullName = sync.full_name_field ? String(row[sync.full_name_field] ?? '').trim() : externalRef;
      const phone = sync.phone_field ? normalizeIndianPhone(row[sync.phone_field]) : '';
      const email = sync.email_field ? String(row[sync.email_field] ?? '').trim() : '';
      const tier = sync.tier_field ? String(row[sync.tier_field] ?? '').trim() : '';
      const geoState = sync.geo_state_field ? String(row[sync.geo_state_field] ?? '').trim() : '';
      // Real RM/DC assignment, straight from the business's own Calling
      // Sheet — added 2026-09-17, same shape as tier/geoState above.
      const rmName = sync.rm_name_field ? String(row[sync.rm_name_field] ?? '').trim() : '';
      const dcName = sync.dc_name_field ? String(row[sync.dc_name_field] ?? '').trim() : '';

      let me;
      const existingMe = meRepo.findByExternalRef(db, sync.business_id, externalRef);
      // a CSP deleted in TARA on purpose is left alone: not updated, no goal made or moved for it
      if (existingMe && db.prepare('SELECT deleted_at FROM micro_entrepreneur WHERE id = ?').get(existingMe.id).deleted_at) {
        details.push(recordDetail(db, runId, fullName || externalRef, 'skipped', 'this CSP was deleted in TARA'));
        continue;
      }
      try {
        if (!existingMe) {
          // Only include phone_e164/email when non-blank — the validation
          // layer treats an explicitly-present-but-undefined key as "user
          // provided an invalid value" (fails), not "omitted" (defaults to
          // null), so a blank mapped field must be left out of the body
          // entirely, not set to undefined.
          const createBody = { external_ref: externalRef, full_name: fullName || externalRef, status: 'active' };
          if (phone) {
            createBody.phone_e164 = phone;
            // A Sheet Sync's whole population is the business's own existing
            // partners (the Calling Sheet IS how this business already
            // contacts them) — not a cold-scraped list — so a contact field
            // synced from that sheet implies that channel is already in use.
            createBody.whatsapp_opt_in = true;
          }
          if (email) {
            createBody.email = email;
            createBody.email_opt_in = true;
          }
          if (tier) createBody.tier = tier;
          if (geoState) createBody.geo_state = geoState;
          if (rmName) createBody.rm_name = rmName;
          if (dcName) createBody.dc_name = dcName;
          const { errors, normalized } = meValidation.validateCreate(createBody);
          if (errors.length) {
            details.push(recordDetail(db, runId, fullName || externalRef, 'failed', errors.map((e) => `${e.field}: ${e.reason}`).join('; ')));
            continue;
          }
          me = meRepo.create(db, { businessId: sync.business_id, normalized, actorId: sync.updated_by });
          counts.createdMeCount += 1;
        } else {
          const patchBody = {};
          if (fullName) patchBody.full_name = fullName;
          if (phone) {
            patchBody.phone_e164 = phone;
            if (!existingMe.whatsapp_opt_in) patchBody.whatsapp_opt_in = true;
          }
          if (email) {
            patchBody.email = email;
            if (!existingMe.email_opt_in) patchBody.email_opt_in = true;
          }
          if (tier && tier !== existingMe.tier) patchBody.tier = tier;
          if (geoState && geoState !== existingMe.geo_state) patchBody.geo_state = geoState;
          if (rmName && rmName !== existingMe.rm_name) patchBody.rm_name = rmName;
          if (dcName && dcName !== existingMe.dc_name) patchBody.dc_name = dcName;
          if (Object.keys(patchBody).length) {
            const { errors, patch } = meValidation.validatePatch(existingMe, patchBody);
            if (errors.length) {
              me = existingMe;
            } else if (Object.keys(patch).length) {
              me = meRepo.update(db, { existing: existingMe, patch, actorId: sync.updated_by });
              counts.updatedMeCount += 1;
            } else {
              me = existingMe;
            }
          } else {
            me = existingMe;
          }
        }
      } catch (err) {
        details.push(recordDetail(db, runId, fullName || externalRef, 'failed', `micro-entrepreneur upsert failed: ${err.message}`));
        continue;
      }

      // Resolve this row's target: either the one fixed number every ME
      // shares (sync.target_value), or a per-row reading from the sheet
      // itself (sync.target_field) — real sheets like SBI Kiosk's Calling
      // Sheet carry a per-CSP target column (e.g. "Aug'26 Target") that
      // varies row to row, which a single fixed number can't express.
      // Validation guarantees exactly one of the two is configured.
      let targetValue;
      if (sync.target_field) {
        const rawTarget = row[sync.target_field];
        targetValue = Number(rawTarget);
        if (!Number.isFinite(targetValue) || targetValue <= 0) {
          const sbiTarget = sbiTargetFor(db, { businessId: sync.business_id, code: externalRef, productRef: sync.product_external_ref, today });
          if (sbiTarget === null) {
            details.push(recordDetail(db, runId, fullName || externalRef, 'skipped', `target field '${sync.target_field}' is not a positive number for this row`));
            continue;
          }
          targetValue = sbiTarget;
        }
      } else {
        targetValue = sync.target_value;
      }

      // One Goal per (Micro-entrepreneur, Product/Activity, metric) — created
      // once, never recreated on later runs. Always monthly_recurring for
      // now (see the plan's known-limitation note: one_time isn't wired up
      // here, since it needs a due_date this config doesn't collect).
      let goal;
      try {
        goal = goalsRepo.findActiveTriple(db, { microEntrepreneurId: me.id, productActivityId: product.id, metric: sync.metric });
        if (!goal) {
          goal = goalsRepo.create(
            db,
            {
              external_ref: goalExternalRef(sync.id, me.id),
              micro_entrepreneur_id: me.id,
              product_activity_id: product.id,
              title: `${sync.product_name} — ${me.full_name}`,
              goal_type: 'monthly_recurring',
              metric: sync.metric,
              target_value: targetValue,
              unit: sync.unit,
              baseline_value: null,
              baseline_as_of: null,
              direction: 'increase',
              period: sync.period || 'monthly',
              period_anchor_day: 1,
              recurs_until: null,
              due_date: null,
              starts_on: today,
              status: 'active',
              priority: 'normal',
            },
            sync.business_id,
            sync.updated_by
          );
          counts.createdGoalCount += 1;
        } else if (goal.target_value !== targetValue) {
          // The sync's own target can drift — either a per-row target_field
          // value changing (e.g. next month's per-CSP target), or a fixed
          // target_value being edited in Settings (e.g. the real bank
          // condition changing from "100 transactions" to some other
          // number) — keep the Goal's own target_value in step before
          // recomputing progress below, either way, same as the sheet/config
          // is treated as the source of truth every run. Real bug found live
          // 2026-09-04: this used to be gated on `sync.target_field` alone,
          // so a sync using a fixed target_value NEVER reconciled an
          // existing Goal when that fixed number changed — only brand-new
          // Goals ever picked it up. This is also the real "the
          // sheet's own value changed" signal planner.js#maybeReviseTarget's
          // agent-set override (db/migrations/0040) defers to — a genuine new
          // target from the sheet always wins outright, clearing whatever
          // the agent had revised it to.
          goal = goalsRepo.update(
            db,
            goal.id,
            { target_value: targetValue, agent_target_value: null, agent_target_effective_period: null },
            sync.updated_by
          );
        }
      } catch (err) {
        details.push(recordDetail(db, runId, me.full_name, 'failed', `goal upsert failed: ${err.message}`));
        continue;
      }

      const rawValue = sync.value_field ? row[sync.value_field] : undefined;
      const value = Number(rawValue);
      if (!Number.isFinite(value)) {
        details.push(recordDetail(db, runId, me.full_name, 'skipped', `field '${sync.value_field}' is not a number for this row`));
        continue;
      }
      if (!['active', 'paused'].includes(goal.status)) {
        details.push(recordDetail(db, runId, me.full_name, 'skipped', `goal status '${goal.status}' is not open`));
        continue;
      }
      if (sync.unit !== goal.unit) {
        details.push(recordDetail(db, runId, me.full_name, 'skipped', `sync unit '${sync.unit}' does not match goal unit '${goal.unit}'`));
        continue;
      }
      if (rollup.isPeriodClosed(goal, today, today)) {
        details.push(recordDetail(db, runId, me.full_name, 'skipped', "today's period is already closed for this goal"));
        continue;
      }

      try {
        achievementsRepo.upsert(
          db,
          goal,
          {
            value,
            value_kind: 'absolute',
            unit: sync.unit,
            period_key: rollup.periodKeyFor(goal, today),
            occurred_on: today,
            source: 'system_feed',
            note: null,
            external_ref: null,
          },
          sync.updated_by,
          startedAt
        );
        counts.recordedCount += 1;
        details.push(recordDetail(db, runId, me.full_name, 'ok', null));
      } catch (err) {
        details.push(recordDetail(db, runId, me.full_name, 'failed', `achievement upsert failed: ${err.message}`));
      }
    }

    repository.finishRun(db, runId, { status: 'completed', matchedCount: matchedRows.length, finishedAt: Date.now(), ...counts });
    repository.setLastRunStartedAt(db, sync.id, startedAt);

    return { run_id: runId, status: 'completed', matched_count: matchedRows.length, ...toSnakeCounts(counts), details };
  } catch (err) {
    repository.finishRun(db, runId, { status: 'failed', error: err.message, finishedAt: Date.now(), ...counts });
    repository.setLastRunStartedAt(db, sync.id, startedAt);
    return { run_id: runId, status: 'failed', error: err.message, ...toSnakeCounts(counts), details };
  }
}

// Internal counts are camelCase (matching repository.finishRun's param names);
// the API/return shape is snake_case, matching every other response in this app.
function toSnakeCounts(counts) {
  return {
    created_me_count: counts.createdMeCount,
    updated_me_count: counts.updatedMeCount,
    created_goal_count: counts.createdGoalCount,
    recorded_count: counts.recordedCount,
  };
}

function recordDetail(db, runId, label, status, error) {
  repository.addDetail(db, { runId, recipientLabel: label, status, error });
  return { recipient_label: label, status, error };
}

module.exports = { runSheetSync };
