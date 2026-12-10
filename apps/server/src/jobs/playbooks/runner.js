'use strict';

// The Job runner — ties data source -> evaluator -> messaging together (the direct
// analogue of E.Y.E.S.'s dailyJob.ts: ingest -> filter -> notification fan-out ->
// audit log), but generic over *any* job's data source/conditions/recipients
// instead of one hardcoded pipeline.
//
// async runJob(db, job, {trigger}) ->
//   { run_id, status: 'completed'|'failed', matched_count, alerts: [...] }

const repository = require('../../entities/jobs/repository');
const { fetchRows } = require('./dataSources');
const { matches } = require('./evaluator');
const { resolveMessageSender } = require('../../adapters');
const { createSecretStore } = require('../../settings/secrets');

let _secretStore = null;
function getSecretStore() {
  if (!_secretStore) _secretStore = createSecretStore();
  return _secretStore;
}

async function runJob(db, job, { trigger } = { trigger: 'manual' }) {
  const startedAt = Date.now();
  const runId = repository.createRun(db, {
    jobId: job.id,
    businessId: job.business_id,
    trigger,
    startedAt,
  });

  const alerts = [];
  try {
    const rows = await fetchRows(job.data_source, {
      db,
      businessId: job.business_id,
      secrets: getSecretStore(),
      now: startedAt,
    });

    const matchedRows = rows.filter((row) => matches(row, job.conditions));
    const sender = resolveMessageSender(db, { businessId: job.business_id });

    for (const row of matchedRows) {
      for (const recipient of job.recipients) {
        for (const channel of recipient.channels) {
          const to = row[channel.field];
          if (to === undefined || to === null || to === '') {
            alerts.push(
              recordAlert(db, runId, recipient.label, channel.type, '(missing)', 'failed', null, `field '${channel.field}' is empty for this row`)
            );
            continue;
          }

          const recipientKey = job.guardrails ? row[job.guardrails.identityField] : null;
          const skipReason = recipientKey != null ? checkGuardrail(db, job, recipientKey, channel.type, startedAt) : null;
          if (skipReason) {
            alerts.push(recordAlert(db, runId, recipient.label, channel.type, String(to), 'skipped', null, null, skipReason));
            continue;
          }

          try {
            const result = await sender.send({ channel: channel.type, to: String(to), template: channel.template, vars: row });
            alerts.push(recordAlert(db, runId, recipient.label, channel.type, String(to), result.ok ? 'sent' : 'failed', result.id, null));
            if (result.ok && recipientKey != null) {
              repository.recordSend(db, job.id, String(recipientKey), channel.type, Date.now());
            }
          } catch (err) {
            alerts.push(recordAlert(db, runId, recipient.label, channel.type, String(to), 'failed', null, err.message));
          }
        }
      }
    }

    repository.finishRun(db, runId, {
      status: 'completed',
      matchedCount: matchedRows.length,
      finishedAt: Date.now(),
    });
    repository.setLastRunStartedAt(db, job.id, startedAt);

    return { run_id: runId, status: 'completed', matched_count: matchedRows.length, alerts };
  } catch (err) {
    repository.finishRun(db, runId, {
      status: 'failed',
      matchedCount: null,
      error: err.message,
      finishedAt: Date.now(),
    });
    repository.setLastRunStartedAt(db, job.id, startedAt);
    return { run_id: runId, status: 'failed', error: err.message, alerts };
  }
}

function recordAlert(db, runId, label, channel, recipient, status, outboxId, error, skipReason) {
  repository.addAlert(db, { jobRunId: runId, recipientLabel: label, channel, recipient, status, outboxId, error, skipReason });
  return { recipient_label: label, channel, recipient, status, error, skip_reason: skipReason ?? null };
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// checkGuardrail(...) -> 'suppressed'|'cooldown'|'nudge_cap'|null. Only ever
// called when job.guardrails is set — a Job with no guardrails always sends,
// exactly like before this feature existed (db/migrations/0013's whole point:
// zero regression for guardrail-less Jobs).
function checkGuardrail(db, job, recipientKey, channel, now) {
  const state = repository.getRecipientState(db, job.id, String(recipientKey), channel);
  if (!state) return null;
  if (state.suppressedReason) return 'suppressed';
  const { cooldownDays, maxNudges } = job.guardrails;
  if (cooldownDays != null && state.lastNotifiedAt != null && now - state.lastNotifiedAt < cooldownDays * MS_PER_DAY) {
    return 'cooldown';
  }
  if (maxNudges != null && state.nudgeCount >= maxNudges) return 'nudge_cap';
  return null;
}

module.exports = { runJob, checkGuardrail };
