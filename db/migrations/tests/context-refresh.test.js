// Maps DB-level constraints in 0009_context_refresh.sql to docs/product/changes/DATA-MODEL-CHANGE.md
// (§1 me_context_snapshot, §2 context_refresh_run, §3 agent_plan/nudge citation columns).
// Only checks what the schema itself can enforce (CHECK/FK/NOT NULL/PK/index); the
// refresh job, completeness function, and planner grounding are separate, out-of-scope
// build steps.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { freshDb, tableColumns, insertBusiness, insertMe, id } = require('./helpers');

function expectSqliteError(fn, pattern) {
  assert.throws(fn, (err) => {
    assert.match(err.message, pattern);
    return true;
  });
}

function insertSnapshot(db, meId, businessId, overrides = {}) {
  const row = Object.assign(
    {
      micro_entrepreneur_id: meId,
      business_id: businessId,
      created_at: 1,
      updated_at: 1,
    },
    overrides
  );
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO me_context_snapshot (${cols.join(', ')})
     VALUES (${cols.map((c) => '@' + c).join(', ')})`
  ).run(row);
  return row.micro_entrepreneur_id;
}

function insertRun(db, overrides = {}) {
  const row = Object.assign(
    {
      id: id('run'),
      scope: 'platform',
      business_id: null,
      micro_entrepreneur_id: null,
      trigger: 'scheduled',
      started_at: 1,
      created_at: 1,
    },
    overrides
  );
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO context_refresh_run (${cols.join(', ')})
     VALUES (${cols.map((c) => '@' + c).join(', ')})`
  ).run(row);
  return row.id;
}

// ---------------------------------------------------------------------------
// me_context_snapshot
// ---------------------------------------------------------------------------

test('me_context_snapshot has the columns docs/product/changes/DATA-MODEL-CHANGE.md §1 specifies', () => {
  const db = freshDb();
  assert.deepEqual(tableColumns(db, 'me_context_snapshot'), [
    'micro_entrepreneur_id',
    'business_id',
    'current_progress_reading',
    'current_progress_reading_metric',
    'current_progress_reading_at',
    'prior_progress_reading',
    'prior_progress_reading_at',
    'performance_trend_label',
    'latest_achievement_summary',
    'latest_achievement_at',
    'awards',
    'context_completeness_score',
    'context_completeness_total',
    'context_completeness_missing',
    'context_refreshed_at',
    'context_refresh_status',
    'context_refresh_source',
    'context_refresh_error',
    'created_at',
    'updated_at',
  ]);
});

test('a minimal never-refreshed row inserts cleanly with documented defaults', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  insertSnapshot(db, me, biz);
  const row = db
    .prepare('SELECT * FROM me_context_snapshot WHERE micro_entrepreneur_id = ?')
    .get(me);
  assert.equal(row.context_completeness_score, 0);
  assert.equal(row.context_completeness_total, 0);
  assert.equal(row.context_refreshed_at, null);
  assert.equal(row.context_refresh_status, 'never_run');
  assert.equal(row.context_refresh_source, 'in_app');
  assert.equal(row.awards, null);
});

test('micro_entrepreneur_id is the primary key — one snapshot row per ME', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  insertSnapshot(db, me, biz);
  expectSqliteError(
    () => insertSnapshot(db, me, biz),
    /UNIQUE constraint failed|PRIMARY KEY/
  );
});

test('micro_entrepreneur_id and business_id are FK-enforced', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  expectSqliteError(
    () => insertSnapshot(db, 'no-such-me', biz),
    /FOREIGN KEY constraint failed/
  );
  const me = insertMe(db, biz);
  expectSqliteError(
    () => insertSnapshot(db, me, 'no-such-biz'),
    /FOREIGN KEY constraint failed/
  );
});

test('me_context_snapshot carries the two documented composite indexes (§1)', () => {
  const db = freshDb();
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='me_context_snapshot'")
    .all()
    .map((r) => r.name);
  assert.ok(names.includes('ix_me_context_snapshot_business_refreshed'));
  assert.ok(names.includes('ix_me_context_snapshot_business_completeness'));
});

test('awards distinguishes NULL (not yet checked) from "[]" (checked, none found)', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const meA = insertMe(db, biz);
  const meB = insertMe(db, biz, { external_ref: 'me-b' });
  insertSnapshot(db, meA, biz, { awards: null });
  insertSnapshot(db, meB, biz, { awards: '[]' });
  const rows = db
    .prepare(
      'SELECT micro_entrepreneur_id, awards FROM me_context_snapshot ORDER BY micro_entrepreneur_id'
    )
    .all();
  assert.equal(rows.find((r) => r.micro_entrepreneur_id === meA).awards, null);
  assert.equal(rows.find((r) => r.micro_entrepreneur_id === meB).awards, '[]');
});

test('context_refresh_status is constrained to the documented 4 values', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  expectSqliteError(
    () => insertSnapshot(db, me, biz, { context_refresh_status: 'stale' }),
    /CHECK constraint failed/
  );
  for (const status of ['never_run', 'ok', 'partial', 'failed']) {
    const db2 = freshDb();
    const biz2 = insertBusiness(db2);
    const me2 = insertMe(db2, biz2);
    assert.doesNotThrow(() => insertSnapshot(db2, me2, biz2, { context_refresh_status: status }));
  }
});

test('context_refresh_source is constrained to in_app/system_feed', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  expectSqliteError(
    () => insertSnapshot(db, me, biz, { context_refresh_source: 'crm_sync' }),
    /CHECK constraint failed/
  );
});

test('performance_trend_label is constrained to improving/flat/declining or NULL', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  assert.doesNotThrow(() => insertSnapshot(db, me, biz, { performance_trend_label: null }));
  const me2 = insertMe(db, biz, { external_ref: 'me-2' });
  expectSqliteError(
    () => insertSnapshot(db, me2, biz, { performance_trend_label: 'skyrocketing' }),
    /CHECK constraint failed/
  );
});

test('date-shaped columns reject non-YYYY-MM-DD values', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  expectSqliteError(
    () => insertSnapshot(db, me, biz, { current_progress_reading_at: '08/01/2026' }),
    /CHECK constraint failed/
  );
});

// ---------------------------------------------------------------------------
// context_refresh_run
// ---------------------------------------------------------------------------

test('context_refresh_run has the columns docs/product/changes/DATA-MODEL-CHANGE.md §2 specifies', () => {
  const db = freshDb();
  assert.deepEqual(tableColumns(db, 'context_refresh_run'), [
    'id',
    'scope',
    'business_id',
    'micro_entrepreneur_id',
    'trigger',
    'started_at',
    'finished_at',
    'status',
    'refreshed_count',
    'unchanged_count',
    'failed_count',
    'failed_me_ids',
    'triggered_by',
    'created_at',
  ]);
});

test('scope=platform requires business_id and micro_entrepreneur_id both NULL', () => {
  const db = freshDb();
  assert.doesNotThrow(() => insertRun(db, { scope: 'platform' }));
  expectSqliteError(
    () => insertRun(db, { scope: 'platform', business_id: insertBusiness(db) }),
    /CHECK constraint failed/
  );
});

test('scope=business requires business_id set and micro_entrepreneur_id NULL', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  assert.doesNotThrow(() => insertRun(db, { scope: 'business', business_id: biz }));
  expectSqliteError(
    () => insertRun(db, { scope: 'business', business_id: null }),
    /CHECK constraint failed/
  );
  const me = insertMe(db, biz);
  expectSqliteError(
    () =>
      insertRun(db, {
        scope: 'business',
        business_id: biz,
        micro_entrepreneur_id: me,
      }),
    /CHECK constraint failed/
  );
});

test('scope=micro_entrepreneur requires both business_id and micro_entrepreneur_id set', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  assert.doesNotThrow(() =>
    insertRun(db, {
      scope: 'micro_entrepreneur',
      business_id: biz,
      micro_entrepreneur_id: me,
    })
  );
  expectSqliteError(
    () => insertRun(db, { scope: 'micro_entrepreneur', business_id: biz }),
    /CHECK constraint failed/
  );
  expectSqliteError(
    () =>
      insertRun(db, {
        scope: 'micro_entrepreneur',
        micro_entrepreneur_id: me,
      }),
    /CHECK constraint failed/
  );
});

test('trigger and status enums are constrained', () => {
  const db = freshDb();
  expectSqliteError(
    () => insertRun(db, { trigger: 'webhook' }),
    /CHECK constraint failed/
  );
  expectSqliteError(
    () => insertRun(db, { status: 'queued' }),
    /CHECK constraint failed/
  );
  assert.doesNotThrow(() => insertRun(db, { status: 'succeeded' }));
});

test('status defaults to running while finished_at is NULL', () => {
  const db = freshDb();
  const runId = insertRun(db);
  const row = db.prepare('SELECT status, finished_at FROM context_refresh_run WHERE id = ?').get(runId);
  assert.equal(row.status, 'running');
  assert.equal(row.finished_at, null);
});

test('context_refresh_run.business_id and .micro_entrepreneur_id are FK-enforced', () => {
  const db = freshDb();
  expectSqliteError(
    () => insertRun(db, { scope: 'business', business_id: 'no-such-biz' }),
    /FOREIGN KEY constraint failed/
  );
  const biz = insertBusiness(db);
  expectSqliteError(
    () =>
      insertRun(db, {
        scope: 'micro_entrepreneur',
        business_id: biz,
        micro_entrepreneur_id: 'no-such-me',
      }),
    /FOREIGN KEY constraint failed/
  );
});

test('context_refresh_run carries the documented (scope, business_id, started_at) index (§2)', () => {
  const db = freshDb();
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='context_refresh_run'")
    .all()
    .map((r) => r.name);
  assert.ok(names.includes('ix_context_refresh_run_scope_business_started'));
});

// ---------------------------------------------------------------------------
// agent_plan / nudge citation columns
// ---------------------------------------------------------------------------

test('agent_plan gains grounded_in and is_generic_fallback, defaulted for old rows', () => {
  const db = freshDb();
  assert.ok(tableColumns(db, 'agent_plan').includes('grounded_in'));
  assert.ok(tableColumns(db, 'agent_plan').includes('is_generic_fallback'));

  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const productId = id('prod');
  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 'Test Product', 'product', 'txn_value', 'inr', 1, 'test', 1, 'test')`
  ).run(productId, biz, productId);
  const goalId = id('goal');
  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, direction, period, starts_on, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'Test Goal', 'monthly_recurring', 'txn_value', 1000, 'inr', 'increase', 'monthly', '2026-07-01', 'active', 1, 'test', 1, 'test')`
  ).run(goalId, biz, goalId, me, productId);

  const planId = id('plan');
  db.prepare(
    `INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, last_planned_at, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 1, 'verified', '2026-08-01', 'test rationale', 'sms', 1, 1, 'test', 1, 'test')`
  ).run(planId, biz, goalId, me);

  const row = db.prepare('SELECT grounded_in, is_generic_fallback FROM agent_plan WHERE id = ?').get(planId);
  assert.equal(row.grounded_in, null);
  assert.equal(row.is_generic_fallback, 0);

  expectSqliteError(
    () => db.prepare('UPDATE agent_plan SET is_generic_fallback = 2 WHERE id = ?').run(planId),
    /CHECK constraint failed/
  );

  assert.doesNotThrow(() =>
    db
      .prepare(
        "UPDATE agent_plan SET grounded_in = ?, is_generic_fallback = 1 WHERE id = ?"
      )
      .run(JSON.stringify([{ glyph: '📈', label: 'Sales trend +12% MoM', source_field: 'current_progress_reading' }]), planId)
  );
});

test('nudge gains cited_signal, defaulted NULL for old rows', () => {
  const db = freshDb();
  assert.ok(tableColumns(db, 'nudge').includes('cited_signal'));

  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const productId = id('prod');
  db.prepare(
    `INSERT INTO product_activity (id, business_id, external_ref, name, kind, default_metric, default_unit, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, 'Test Product', 'product', 'txn_value', 'inr', 1, 'test', 1, 'test')`
  ).run(productId, biz, productId);
  const goalId = id('goal');
  db.prepare(
    `INSERT INTO goal (id, business_id, external_ref, micro_entrepreneur_id, product_activity_id, title, goal_type, metric, target_value, unit, direction, period, starts_on, status, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'Test Goal', 'monthly_recurring', 'txn_value', 1000, 'inr', 'increase', 'monthly', '2026-07-01', 'active', 1, 'test', 1, 'test')`
  ).run(goalId, biz, goalId, me, productId);
  const planId = id('plan');
  db.prepare(
    `INSERT INTO agent_plan (id, business_id, goal_id, micro_entrepreneur_id, version, status, planned_for, rationale, recommended_channel, last_planned_at, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, 1, 'verified', '2026-08-01', 'test rationale', 'sms', 1, 1, 'test', 1, 'test')`
  ).run(planId, biz, goalId, me);

  const nudgeId = id('nudge');
  db.prepare(
    `INSERT INTO nudge (id, business_id, agent_plan_id, goal_id, micro_entrepreneur_id, channel, what, why, cta, scheduled_for, language, created_at, created_by, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, 'sms', 'Do the thing', 'because', 'Go', '2026-08-02', 'en', 1, 'test', 1, 'test')`
  ).run(nudgeId, biz, planId, goalId, me);

  const row = db.prepare('SELECT cited_signal FROM nudge WHERE id = ?').get(nudgeId);
  assert.equal(row.cited_signal, null);

  assert.doesNotThrow(() =>
    db
      .prepare('UPDATE nudge SET cited_signal = ? WHERE id = ?')
      .run(JSON.stringify({ glyph: '🏆', label: 'Gold-tier award', source_field: 'awards' }), nudgeId)
  );
});
