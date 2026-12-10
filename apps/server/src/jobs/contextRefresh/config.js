'use strict';

// The ONE place this track (Scheduled Context Refresh Job) reads process.env — Factory
// config capability: no other file under apps/server/src/jobs/ touches process.env. Every var
// is optional with a safe default so the job is inert with zero setup (cadence defaults
// to "off" via the caller-supplied cadence config, §1.2 of docs/product/changes/JOB-PIPELINE-CHANGE.md).
//
// Operator-set cadence (`context_refresh.cadence`/`time_of_day`/`day_of_week`) lives in
// `app_setting` per docs/product/changes/JOB-PIPELINE-CHANGE.md §1.2 — that store is owned by the
// settings track, not this one. This module intentionally does NOT read it; the
// scheduler (./scheduler.js) instead takes an injected `getCadenceConfig()` so wiring
// that store in later never requires editing a file in this directory.
//
// Env vars this track reads (dev-override only, per docs/product/changes/JOB-PIPELINE-CHANGE.md §6):
//   AGENT_CONTEXT_REFRESH_ENABLED             kill-switch for the timer (default: true)
//   AGENT_CONTEXT_REFRESH_TICK_MS             scheduler poll interval (default: 60000)
//   AGENT_CONTEXT_REFRESH_BATCH_SIZE          MEs per snapshot batch (default: 200)
//   AGENT_CONTEXT_REFRESH_REPLAN_CONCURRENCY  parallel re-plans in drain (default: 1)
//   AGENT_CONTEXT_REFRESH_REPLAN_DELAY_MS     inter-goal spacing in drain (default: 0)
//   AGENT_CONTEXT_REFRESH_STALE_GRACE_FACTOR  cadence-window multiplier (default: 1.5)
//   AGENT_CONTEXT_REFRESH_SOURCE              in_app | system_feed (default: in_app)
//   AGENT_CONTEXT_REFRESH_COMPLETENESS_THRESHOLD  pass count out of 8 (default: 6)
//   AGENT_CONTEXT_REFRESH_INCOMPLETE_POLICY   block | generic (default: block)

function num(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v !== 'false' && v !== '0';
}

// docs/product/changes/API-CONTRACT-CHANGE.md §1.3 — the 8-field `RequiredContextField` enum, in its
// documented stable order (drives the `missing[]` ordering everywhere it's surfaced).
const DEFAULT_REQUIRED_FIELDS = [
  'contactable_channel',
  'location',
  'tier',
  'tenure_start',
  'current_progress_reading',
  'prior_progress_reading',
  'achievement_state',
  'channel_preference_or_quiet_hours',
];

// docs/product/changes/JOB-PIPELINE-CHANGE.md §3.2 — hard-required regardless of the score/threshold.
const DEFAULT_HARD_REQUIRED_FIELDS = ['contactable_channel', 'current_progress_reading'];

const config = {
  contextRefresh: {
    enabled: bool('AGENT_CONTEXT_REFRESH_ENABLED', true),
    tickMs: num('AGENT_CONTEXT_REFRESH_TICK_MS', 60_000),
    batchSize: num('AGENT_CONTEXT_REFRESH_BATCH_SIZE', 200),
    replanConcurrency: num('AGENT_CONTEXT_REFRESH_REPLAN_CONCURRENCY', 1),
    replanDelayMs: num('AGENT_CONTEXT_REFRESH_REPLAN_DELAY_MS', 0),
    staleGraceFactor: num('AGENT_CONTEXT_REFRESH_STALE_GRACE_FACTOR', 1.5),
    source: str('AGENT_CONTEXT_REFRESH_SOURCE', 'in_app'), // 'in_app' | 'system_feed'
    requiredFields: DEFAULT_REQUIRED_FIELDS,
    hardRequiredFields: DEFAULT_HARD_REQUIRED_FIELDS,
    completenessThreshold: num('AGENT_CONTEXT_REFRESH_COMPLETENESS_THRESHOLD', 6),
    incompletePolicy: str('AGENT_CONTEXT_REFRESH_INCOMPLETE_POLICY', 'block'), // 'block' | 'generic'
  },
};

module.exports = { config, DEFAULT_REQUIRED_FIELDS, DEFAULT_HARD_REQUIRED_FIELDS };
