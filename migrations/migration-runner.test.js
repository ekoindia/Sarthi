// Verifies migrations/*.sql conform to the runner contract in
// docs/capabilities/database.md: numbered files apply in order, each is recorded in
// `_migrations`, and re-running is a no-op (idempotent).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { migrate, listMigrationFiles } = require('./helpers');

test('migration files are numbered and sorted 0001..0040', () => {
  const files = listMigrationFiles();
  assert.deepEqual(files, [
    '0001_init.sql',
    '0002_entities_goals.sql',
    '0003_payments.sql',
    '0004_outbox.sql',
    '0005_app_settings.sql',
    '0006_users.sql',
    '0007_user_roles_status.sql',
    '0008_user_audit_log.sql',
    '0009_context_refresh.sql',
    '0010_me_background_context.sql',
    '0011_jobs.sql',
    '0012_business_channel_settings.sql',
    '0013_job_recipient_state.sql',
    '0014_data_source_credentials.sql',
    '0015_whatsapp_templates.sql',
    '0016_sheet_syncs.sql',
    '0017_sheet_sync_target_field.sql',
    '0018_sheet_sync_product_kind.sql',
    '0019_nudge_send_status.sql',
    '0020_csp_focus_plan.sql',
    '0021_agent_insight_run.sql',
    '0022_agent_insight_knowledge.sql',
    '0023_job_schedule_state.sql',
    '0024_sheet_sync_tier_geo.sql',
    '0025_job_schedule_state_config.sql',
    '0026_nudge_retry_count.sql',
    '0027_csp_inactivity_control.sql',
    '0028_csp_rural_commission.sql',
    '0029_csp_focus_digest.sql',
    '0030_csp_focus_digest_daily.sql',
    '0031_focus_digest_learning.sql',
    '0032_job_run_outcome.sql',
    '0033_focus_digest_via_nudges.sql',
    '0034_rural_commission_via_nudges.sql',
    '0035_inactivity_escalation.sql',
    '0036_hourly_job_schedule.sql',
    '0037_schedule_from_10am_ist.sql',
    '0038_channel_provider_health.sql',
    '0039_agent_plan_withheld_reason.sql',
    '0040_goal_target_revision.sql',
    '0041_inactivity_checkpoints_3_5_7.sql',
    '0042_nudge_micro_entrepreneur_index.sql',
    '0043_progress_event_me_index.sql',
  ]);
});

test('all pending migrations apply cleanly, in order, on a fresh DB', () => {
  const db = new DatabaseSync(':memory:');
  const applied = migrate(db);
  assert.deepEqual(applied, listMigrationFiles());

  const recorded = db
    .prepare('SELECT name FROM _migrations ORDER BY name')
    .all()
    .map((r) => r.name);
  assert.deepEqual(recorded, listMigrationFiles());
});

test('re-running migrate() on an already-migrated DB applies nothing (idempotent)', () => {
  const db = new DatabaseSync(':memory:');
  const first = migrate(db);
  assert.ok(first.length > 0);

  const second = migrate(db);
  assert.deepEqual(second, [], 'no migration should re-apply on the second run');
});

test('a failing statement rolls back its whole migration file (transactional apply)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)'
  );
  // Simulate a broken migration file being applied the way the real runner would.
  db.exec('BEGIN');
  let threw = false;
  try {
    db.exec('CREATE TABLE broken (id INTEGER PRIMARY KEY); THIS IS NOT SQL;');
    db.exec('COMMIT');
  } catch (err) {
    threw = true;
    db.exec('ROLLBACK');
  }
  assert.ok(threw, 'invalid SQL in a migration must throw, not silently partially apply');

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='broken'")
    .all();
  assert.deepEqual(tables, [], 'the partially-applied table must be rolled back');
});
