// Maps DB-level constraints in 0002_entities_goals.sql to the numbered acceptance
// criteria in docs/specs/functional-spec.md that the migration's own comments claim to
// enforce. Only checks what the schema itself can enforce (CHECK/UNIQUE/FK/NOT NULL);
// rules explicitly documented in docs/architecture/data-architecture.md as "enforced at the
// application layer, not by SQL" (e.g. product_activity.kind immutability, cross-table
// is_active checks) are out of scope for this schema-only track.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  freshDb,
  tableColumns,
  insertBusiness,
  insertMe,
  insertProduct,
  baseGoalRow,
  insertGoal,
  id,
} = require('./helpers');

function expectSqliteError(fn, pattern) {
  assert.throws(fn, (err) => {
    assert.match(err.message, pattern);
    return true;
  });
}

// ---------------------------------------------------------------------------
// functional-spec §2.5 AC5 — "Two different Businesses can each have a
// Micro-entrepreneur with the same me_code value without collision (uniqueness is
// Business-scoped, not global)."
// ---------------------------------------------------------------------------
test('AC §2.5-AC5: micro_entrepreneur.external_ref uniqueness is business-scoped, not global', () => {
  const db = freshDb();
  const bizA = insertBusiness(db);
  const bizB = insertBusiness(db);

  insertMe(db, bizA, { external_ref: 'ME-001' });
  // Same external_ref in a different Business must succeed.
  assert.doesNotThrow(() => insertMe(db, bizB, { external_ref: 'ME-001' }));

  // Same external_ref again within the SAME Business must be rejected.
  expectSqliteError(
    () => insertMe(db, bizA, { external_ref: 'ME-001' }),
    /UNIQUE constraint failed/
  );
});

// ---------------------------------------------------------------------------
// functional-spec §4.7 AC4 — "Attempting to create a second Active Goal for the same
// Micro-entrepreneur + Product/Activity + Metric combination is rejected."
// Enforced by ux_goal_active_triple (db/migrations/0002_entities_goals.sql).
// ---------------------------------------------------------------------------
test('AC §4.7-AC4: duplicate-active-goal guard on (me, product/activity, metric)', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const product = insertProduct(db, biz);

  insertGoal(db, baseGoalRow(biz, me, product, { metric: 'txn_value', status: 'active' }));

  // A second ACTIVE goal for the identical (me, product, metric) triple is rejected.
  expectSqliteError(
    () =>
      insertGoal(
        db,
        baseGoalRow(biz, me, product, { metric: 'txn_value', status: 'active' })
      ),
    /UNIQUE constraint failed/
  );

  // A different metric for the same (me, product) is fine (not a collision).
  assert.doesNotThrow(() =>
    insertGoal(db, baseGoalRow(biz, me, product, { metric: 'txn_count', status: 'active' }))
  );

  // A non-active status (e.g. cancelled) for the identical triple is allowed to coexist —
  // the guard is scoped to `status = 'active'` only.
  assert.doesNotThrow(() =>
    insertGoal(
      db,
      baseGoalRow(biz, me, product, { metric: 'txn_value', status: 'cancelled' })
    )
  );
});

// ---------------------------------------------------------------------------
// functional-spec §4.1 / §4.4 — Monthly goals carry a Period and no Deadline;
// One-time goals carry a Deadline and no Period ("changing type mid-life is not
// supported"; period/due_date are how the two lifecycle types are physically
// distinguished). data-architecture.md §1.4 documents this as a cross-field CHECK.
// ---------------------------------------------------------------------------
test('goal CHECK: monthly_recurring requires period set and due_date NULL', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const product = insertProduct(db, biz);

  assert.doesNotThrow(() =>
    insertGoal(
      db,
      baseGoalRow(biz, me, product, {
        goal_type: 'monthly_recurring',
        period: 'monthly',
        due_date: null,
      })
    )
  );

  expectSqliteError(
    () =>
      insertGoal(
        db,
        baseGoalRow(biz, me, product, {
          goal_type: 'monthly_recurring',
          period: 'monthly',
          due_date: '2026-12-31', // invalid: monthly goals must not carry a due_date
        })
      ),
    /CHECK constraint failed/
  );

  expectSqliteError(
    () =>
      insertGoal(
        db,
        baseGoalRow(biz, me, product, {
          goal_type: 'monthly_recurring',
          period: null, // invalid: monthly goals must carry a period
          due_date: null,
        })
      ),
    /CHECK constraint failed/
  );
});

test('goal CHECK: one_time requires due_date set and period NULL', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const product = insertProduct(db, biz);

  assert.doesNotThrow(() =>
    insertGoal(
      db,
      baseGoalRow(biz, me, product, {
        goal_type: 'one_time',
        period: null,
        due_date: '2026-12-31',
      })
    )
  );

  expectSqliteError(
    () =>
      insertGoal(
        db,
        baseGoalRow(biz, me, product, {
          goal_type: 'one_time',
          period: null,
          due_date: null, // invalid: one_time goals must carry a due_date
        })
      ),
    /CHECK constraint failed/
  );

  expectSqliteError(
    () =>
      insertGoal(
        db,
        baseGoalRow(biz, me, product, {
          goal_type: 'one_time',
          period: 'monthly', // invalid: one_time goals must not carry a period
          due_date: '2026-12-31',
        })
      ),
    /CHECK constraint failed/
  );
});

// ---------------------------------------------------------------------------
// functional-spec §4.7 AC6 — "The Goal detail view always displays all five
// measurable dimensions (Metric, Target, Unit, Period/Deadline, Baseline) together" —
// the schema backs this by making metric/target_value/unit NOT NULL so a Goal can
// never be persisted missing one of its core measurable dimensions.
// ---------------------------------------------------------------------------
test('AC §4.7-AC6: metric, target_value and unit are mandatory on every goal row', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const product = insertProduct(db, biz);

  for (const missing of ['metric', 'target_value', 'unit']) {
    const row = baseGoalRow(biz, me, product, { id: id('goal_missing') });
    row[missing] = null;
    expectSqliteError(() => insertGoal(db, row), /NOT NULL constraint failed|CHECK constraint failed/);
  }
});

// ---------------------------------------------------------------------------
// functional-spec §5.7 AC2 — re-uploading the same (goal_code, as_of_date) overwrites
// the prior value rather than creating a second Achievement record for that date.
// Enforced by ux_progress_event_natural_key: only one *live* (non-superseded) row per
// (goal_id, occurred_on) can exist; a correction must supersede the old row first.
// ---------------------------------------------------------------------------
test('AC §5.7-AC2: only one live progress_event per (goal, occurred_on) — no silent duplicates', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const me = insertMe(db, biz);
  const product = insertProduct(db, biz);
  const goalId = insertGoal(db, baseGoalRow(biz, me, product));

  const insertEvent = (overrides = {}) =>
    db
      .prepare(
        `INSERT INTO progress_event
           (id, business_id, goal_id, micro_entrepreneur_id, occurred_on, recorded_at,
            value, value_kind, unit, period_key, source, superseded_at,
            created_at, created_by, updated_at, updated_by)
         VALUES (@id, @business_id, @goal_id, @micro_entrepreneur_id, @occurred_on,
            @recorded_at, @value, @value_kind, @unit, @period_key, @source, @superseded_at,
            1, 'test', 1, 'test')`
      )
      .run(
        Object.assign(
          {
            id: id('evt'),
            business_id: biz,
            goal_id: goalId,
            micro_entrepreneur_id: me,
            occurred_on: '2026-07-20',
            recorded_at: 1,
            value: 28000,
            value_kind: 'absolute',
            unit: 'inr',
            period_key: '2026-07',
            source: 'bulk_upload',
            superseded_at: null,
          },
          overrides
        )
      );

  assert.doesNotThrow(() => insertEvent());

  // A second LIVE row for the identical (goal, date) is a natural-key collision —
  // the app must supersede the first before recording a correction, not insert a dup.
  expectSqliteError(() => insertEvent(), /UNIQUE constraint failed/);

  // Once the first row is marked superseded, a fresh live row for that date is fine
  // (this is what a real "overwrite" upload would do).
  db.prepare('UPDATE progress_event SET superseded_at = 2 WHERE goal_id = ? AND occurred_on = ?').run(
    goalId,
    '2026-07-20'
  );
  assert.doesNotThrow(() => insertEvent({ value: 31000 }));
});

// ---------------------------------------------------------------------------
// Multi-tenant isolation (data-architecture.md §6, underlying functional-spec §2.5
// AC1's "not found, not a permission-revealing error" behavior) — a Goal cannot
// reference a Micro-entrepreneur that doesn't exist at all, via the FK.
// ---------------------------------------------------------------------------
test('foreign keys are enforced: goal cannot reference a non-existent micro_entrepreneur', () => {
  const db = freshDb();
  const biz = insertBusiness(db);
  const product = insertProduct(db, biz);

  expectSqliteError(
    () => insertGoal(db, baseGoalRow(biz, 'does-not-exist', product)),
    /FOREIGN KEY constraint failed/
  );
});

// ---------------------------------------------------------------------------
// Sanity: expected columns exist per docs/architecture/data-architecture.md §1.2–§1.4 (guards
// against silent column drops/renames in a future migration edit, which the capability
// pack forbids for already-shipped files anyway).
// ---------------------------------------------------------------------------
test('core entity/goal tables carry the columns the functional spec depends on', () => {
  const db = freshDb();
  assert.deepEqual(
    ['sms_opt_in', 'whatsapp_opt_in', 'email_opt_in', 'call_opt_in', 'phone_e164'].every((c) =>
      tableColumns(db, 'micro_entrepreneur').includes(c)
    ),
    true
  );
  assert.deepEqual(
    ['kind', 'default_metric', 'default_unit', 'is_active'].every((c) =>
      tableColumns(db, 'product_activity').includes(c)
    ),
    true
  );
  assert.deepEqual(
    ['goal_type', 'metric', 'target_value', 'unit', 'baseline_value', 'period', 'due_date', 'status'].every(
      (c) => tableColumns(db, 'goal').includes(c)
    ),
    true
  );
});
