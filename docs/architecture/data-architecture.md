# Data Architecture — Goal-Based Agent Builder Platform

**Owner:** Data Architecture, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Relationship to other docs:** [`docs/architecture/data-model.md`](data-model.md) is the *logical*
domain model (entities, enums, bulk-upload row contracts, the daily `.md` schema) and is
the source of truth for names, cardinalities, and business rules. This document is the
*physical* companion: how that logical model is realized as tables, columns, keys,
indexes, staging/import machinery, and tenant isolation on a concrete engine. Where the
two could drift, `docs/architecture/data-model.md` wins on semantics; this document wins on storage
shape. [`docs/specs/functional-spec.md`](../specs/functional-spec.md) and
[`docs/specs/agent-planning-spec.md`](../specs/agent-planning-spec.md) define the behavior that reads
and writes what's specified here.

**Scope note:** Data only — no API, screen, or endpoint design. SQL shown is
**illustrative DDL** to communicate column shape and constraints; it is not a migration
file. Per this app's database capability pack
([`docs/architecture/capabilities/database.md`](capabilities/database.md)), all real
`CREATE TABLE`/`ALTER TABLE`/`CREATE INDEX` statements must live in numbered files under
`db/migrations/`, applied by the startup runner — an implementer turns the shapes below into
`db/migrations/000N_*.sql`, never pastes this document's SQL directly into application code.

---

## 0. Physical conventions

These translate `docs/architecture/data-model.md` §0's logical types into concrete columns. They apply
to every table below unless a table overrides one explicitly.

| Logical type | Physical column | Rule |
|---|---|---|
| `UUID` (id, FK) | `TEXT` | App-generated `randomUUID()` (v4), never DB-generated. Chosen over an integer surrogate so bulk-upload/import code can pre-assign an id before insert and so ids never leak business volume (row-count inference) across a multi-tenant table. |
| `String` / `Text` | `TEXT` | SQLite has one text storage class; length limits (e.g. "≤2,000 chars") are enforced with a `CHECK (length(col) <= N)` constraint, not a column-width type. |
| `Bool` | `INTEGER` | `0`/`1`, `CHECK (col IN (0,1))`. |
| `Date` (calendar day) | `TEXT` | ISO-8601 `YYYY-MM-DD`, `CHECK` on format via `strftime('%Y-%m-%d', col) = col`. Chosen over an epoch-day integer for direct human readability in ad hoc queries and because month-boundary arithmetic is done in application code against the Business's IANA timezone anyway (SQLite has no timezone-aware date type). |
| `Timestamp` (instant) | `INTEGER` | Unix epoch **milliseconds**, UTC — matches the pattern already established by the migration runner's own `_migrations.applied_at` column (`docs/architecture/capabilities/database.md`). Never `TEXT` — avoids format drift and sorts/compares natively. |
| `Decimal` (money or measured quantity) | `INTEGER` | **Fixed-point, not float.** Stored as the value × `10^scale` where `scale` is a per-row/per-unit constant (§0.1). This is the same "never a float" discipline the payments capability pack (`docs/architecture/capabilities/payments.md`) mandates for money, generalized here to every measurable Goal/ProgressEvent value, because a Goal's `unit` can be currency, a count, or a percent, and all three must be exact under summation. |
| `Enum(...)` | `TEXT` + `CHECK (col IN (...))` | SQLite has no native enum. The allowed literal set is copied verbatim from `docs/architecture/data-model.md` §3 into the `CHECK`. Business-configurable picklists (e.g. `tier`, `category`, custom `metric` labels) are **not** hardcoded in a `CHECK` — see §0.2. |
| `JSON` | `TEXT` | Stored as serialized JSON (`quiet_hours`, `send_window`, `channel_breakdown`, `filter_date_range`). Never queried by shredding JSON in SQL for hot paths — anything that needs to be filtered/sorted (tags, dates) gets its own normalized column/table instead (§4). |
| `[]String` / `[]UUID` | normalized join table | A list that must be **filterable** (tags, `nudge_ids`, `applied_in_plan_ids`) is a separate table with one row per element, not a JSON array column — JSON arrays can't be indexed. See `me_tags`, `agent_feedback_applied_plans`, `daily_plan_export_nudges` below. |

### 0.1 Fixed-point scale by unit

| `Unit` (data-model §3.8) | `scale` | Example |
|---|---|---|
| `inr` | 2 | ₹50,000.00 → `5000000` |
| `percent` | 2 | 96.40% → `9640` |
| `count` | 0 | 3 documents → `3` |
| `boolean` | 0 | `0` / `1` |
| `days` | 0 | `4` |

`scale` is not stored per row — it is derived from the row's `unit` column by the
application's shared value-formatting module (one place, per this app's config-module
discipline of not scattering a concept across the codebase). This keeps every
`_value`/`target_value`/`baseline_value` column a plain `INTEGER` while remaining exact
for the unit it represents.

### 0.2 Business-configurable picklists

Fields the functional spec marks "business-configured" (`category`, `tier`,
free-text-flavored `metric` labels, `geo_state` région lists) are **not** platform-fixed
enums. They are validated against a small lookup table instead of a `CHECK`, so adding a
new tier/category for one Business never requires a migration:

```sql
CREATE TABLE business_picklist_value (
  id           TEXT PRIMARY KEY,
  business_id  TEXT NOT NULL REFERENCES business(id),
  picklist_key TEXT NOT NULL CHECK (picklist_key IN ('tier','category','metric_label','geo_state')),
  value        TEXT NOT NULL,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  UNIQUE (business_id, picklist_key, value)
);
```

Application-layer validation (not a DB `CHECK`, since the allowed set is per-Business and
data-dependent) confirms a submitted `tier`/`category`/`geo_state` value exists and is
active for that `business_id` before insert/update.

### 0.3 Universal columns

Every table below carries these in addition to its listed attributes (omitted from each
table for brevity, exactly as `docs/architecture/data-model.md` §0 does for its audit fields):

```sql
created_at  INTEGER NOT NULL,   -- epoch ms
created_by  TEXT NOT NULL,      -- platform user id (or 'system'/'import:<batch_id>')
updated_at  INTEGER NOT NULL,
updated_by  TEXT NOT NULL,
deleted_at  INTEGER             -- NULL = live; soft-delete, see §4.3
```

`business_id TEXT NOT NULL REFERENCES business(id)` is present on every table below
`business` — see §6.

---

## 1. Entity physical schemas

For each entity: purpose (one line — see `docs/architecture/data-model.md` §1 for full rationale),
attributes with physical type, keys, and cardinality. Enum `CHECK` value lists are
elided with `…` where they duplicate `docs/architecture/data-model.md` §3 verbatim — copy that list
into the migration when implementing.

### 1.1 `business` — the tenant boundary

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `external_ref` | TEXT | **UNIQUE** | idempotency key for bulk upsert (§4) |
| `name` | TEXT | | |
| `status` | TEXT | `CHECK IN ('active','suspended','archived')` | |
| `default_currency` | TEXT | | ISO-4217, default `'INR'` |
| `default_timezone` | TEXT | | IANA tz string; drives Monthly Goal period boundaries |
| `default_locale` | TEXT | | |
| `contact_email` | TEXT | nullable | |
| `notes` | TEXT | nullable | |
| `nudge_frequency_cap` | INTEGER | nullable | per-partner cap, rolling 7 days (functional-spec §1.3); NULL = platform default |
| `default_channels_allowed` | TEXT | | JSON array, e.g. `["sms","whatsapp","email"]` — small, fixed-size, never filtered on independently, so JSON is acceptable here (contrast with `me_tags`, §0) |

Cardinality: root. No FK. `deleted_at` is unused for `business` — deactivation is
`status = 'archived'`, never a delete (functional-spec §1.5); `deleted_at` stays reserved
for consistency with §0.3 but is always `NULL`.

### 1.2 `micro_entrepreneur`

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `external_ref` | TEXT | **UNIQUE (business_id, external_ref)** | |
| `full_name` | TEXT | | |
| `phone_e164` | TEXT | nullable | |
| `email` | TEXT | nullable | |
| `whatsapp_opt_in` / `sms_opt_in` / `email_opt_in` / `call_opt_in` | INTEGER | each `CHECK IN (0,1)` | |
| `preferred_channel` | TEXT | nullable, `CHECK IN ('sms','whatsapp','email','call')` | |
| `preferred_language` | TEXT | nullable | |
| `status` | TEXT | `CHECK IN ('active','inactive','suspended')` | |
| `tenure_start` | TEXT (Date) | nullable | |
| `geo_state` / `geo_city` | TEXT | nullable | validated against `business_picklist_value` if the Business enforces an enum list |
| `tier` | TEXT | nullable | ditto |
| `quiet_hours` | TEXT (JSON) | nullable | `{start, end, tz}` |

Cardinality: `business (1) → micro_entrepreneur (N)`.

**Tags — normalized, not JSON** (needed for dashboard segmentation filters, §5):

```sql
CREATE TABLE me_tag (
  micro_entrepreneur_id TEXT NOT NULL REFERENCES micro_entrepreneur(id),
  business_id           TEXT NOT NULL REFERENCES business(id),   -- denormalized for index §5
  tag                   TEXT NOT NULL,
  PRIMARY KEY (micro_entrepreneur_id, tag)
);
```

### 1.3 `product_activity`

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `external_ref` | TEXT | **UNIQUE (business_id, external_ref)** | |
| `name` | TEXT | | |
| `kind` | TEXT | `CHECK IN ('product','activity')` | discriminator — sales vs. non-sales; **immutable after create** (enforced in the update trigger/service, not by SQL, since SQLite has no column-level immutability primitive) |
| `default_metric` | TEXT | `CHECK IN ('txn_value','txn_count','earnings','balance_amount','doc_submitted','training_completed','custom')` | |
| `default_unit` | TEXT | `CHECK IN ('inr','count','percent','boolean','days')` | |
| `description` | TEXT | nullable | |
| `is_active` | INTEGER | `CHECK IN (0,1)` | inactive ⇒ not selectable for new Goals (enforced at Goal-insert time, not by a DB constraint, since it's cross-table) |

Cardinality: `business (1) → product_activity (N)`. This single table intentionally
covers **both** sales Products and non-sales Activities (e.g. "AePS Cash-out" and "KYC
Document Submission" are both rows here, distinguished only by `kind`) — no separate
`activity` table, because a Goal's foreign key, its rollup logic, and its dashboard
segmentation are identical regardless of `kind`; only the default metric/unit differ.

### 1.4 `goal` — Monthly vs. One-time, physically

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `external_ref` | TEXT | **UNIQUE (business_id, external_ref)** | |
| `micro_entrepreneur_id` | TEXT | FK → `micro_entrepreneur.id` | |
| `product_activity_id` | TEXT | FK → `product_activity.id` | |
| `title` | TEXT | | |
| `goal_type` | TEXT | `CHECK IN ('monthly_recurring','one_time')` | **the recurrence discriminator** |
| `metric` | TEXT | `CHECK IN (…)` or a `business_picklist_value` ref when `metric = 'custom'` | |
| `target_value` | INTEGER | | fixed-point, see §0.1 |
| `unit` | TEXT | `CHECK IN (…)` | |
| `baseline_value` | INTEGER | nullable | fixed-point |
| `baseline_as_of` | TEXT (Date) | nullable | |
| `direction` | TEXT | `CHECK IN ('increase','decrease','maintain')` | |
| `period` | TEXT | nullable, `CHECK IN ('daily','weekly','monthly','quarterly','one_time')` | populated only if `goal_type='monthly_recurring'` |
| `period_anchor_day` | INTEGER | nullable, `CHECK (period_anchor_day BETWEEN 1 AND 28)` | |
| `recurs_until` | TEXT (Date) | nullable | |
| `due_date` | TEXT (Date) | nullable | populated only if `goal_type='one_time'` |
| `starts_on` | TEXT (Date) | | |
| `status` | TEXT | `CHECK IN ('draft','active','achieved','missed','paused','cancelled')` | |
| `priority` | TEXT | nullable, `CHECK IN ('low','normal','high','urgent')` | |
| **Denormalized rollup (see §1.4.1)** | | | |
| `current_period_start` / `current_period_end` | TEXT (Date) | nullable | |
| `progress_value` | INTEGER | | fixed-point; denormalized, see §1.4.1 |
| `progress_pct` | INTEGER | | fixed-point, scale 2 |
| `pace_status` | TEXT | `CHECK IN ('on_track','at_risk','achieved','missed')` | |
| `progress_updated_at` | INTEGER (Timestamp) | | when the rollup below last ran for this Goal |

**Cross-field integrity** (enforced as a `CHECK` where SQLite's expression `CHECK`
supports it, and in the service-layer validator otherwise, matching functional-spec §4.5
cross-field rules):

```sql
CHECK (
  (goal_type = 'monthly_recurring' AND period IS NOT NULL AND due_date IS NULL)
  OR
  (goal_type = 'one_time' AND due_date IS NOT NULL AND period IS NULL)
)
```

**Duplicate-active-goal guard** (functional-spec §4.5, AC4 — one active Goal per
ME × Product/Activity × metric):

```sql
CREATE UNIQUE INDEX ux_goal_active_triple
  ON goal (micro_entrepreneur_id, product_activity_id, metric)
  WHERE status = 'active' AND deleted_at IS NULL;
```

(a **partial unique index** — SQLite supports this since 3.8 — is the physical
enforcement of AC4 without needing an application-level lock.)

#### 1.4.1 Why progress is stored, not computed live

`docs/architecture/data-model.md` §2.2 defines `progress_value`/`progress_pct`/`pace_status` as
*derived*. Physically, this platform **denormalizes them onto `goal`**, recomputed
transactionally every time a `progress_event` row is written (§1.5) and once more at
each Monthly period rollover, rather than aggregating `progress_event` on every read.
Rationale:

- The segmented dashboard (functional-spec §7) filters/sorts on `pace_status` and
  `goal_type` across potentially tens of thousands of Goals at once — that has to be a
  plain indexed column scan, not a live `SUM()`/`MAX()` over `progress_event` per Goal on
  every dashboard render.
- The rollup rule (data-model §2.2) is a small, deterministic, pure function of a
  bounded window (current period's events, or all events for a one-time Goal) — cheap to
  recompute once per write, expensive to recompute per read at dashboard scale.
- SQLite's single-writer model (§7) means the recompute-on-write transaction is already
  serialized with any concurrent write to the same Goal — there is no read-skew risk to
  trade away by denormalizing.

The write path is always: `INSERT/UPSERT progress_event` → recompute §2.2's rule inside
the **same transaction** → `UPDATE goal SET progress_value=…, progress_pct=…,
pace_status=…, progress_updated_at=…`. Nothing outside this transaction is allowed to
write those four `goal` columns directly (enforced by only exposing them through the
one rollup service function, not by SQL).

### 1.5 `progress_event` (Achievement)

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `external_ref` | TEXT | nullable, **UNIQUE (business_id, external_ref) WHERE external_ref IS NOT NULL** | |
| `goal_id` | TEXT | FK → `goal.id` | |
| `micro_entrepreneur_id` | TEXT | FK → `micro_entrepreneur.id` | denormalized for query/index (§5) |
| `occurred_on` | TEXT (Date) | | |
| `recorded_at` | INTEGER (Timestamp) | | |
| `value` | INTEGER | | fixed-point, unit per `goal.unit` |
| `value_kind` | TEXT | `CHECK IN ('delta','absolute')` | must match the Goal's established convention (validated in service layer, not SQL, since it's a cross-row rule) |
| `unit` | TEXT | `CHECK IN (…)` | |
| `period_key` | TEXT | | derived: `YYYY-MM` for Monthly, `'lifetime'` for One-time |
| `source` | TEXT | `CHECK IN ('manual','bulk_upload','system_feed')` | |
| `note` | TEXT | nullable | |
| `superseded_at` | INTEGER (Timestamp) | nullable | see §1.5.1 correction model |

**Natural upsert key** (functional-spec §5.4's dedupe rule — re-uploading the same
Goal + date overwrites, it does not duplicate or sum):

```sql
CREATE UNIQUE INDEX ux_progress_event_natural_key
  ON progress_event (goal_id, occurred_on)
  WHERE superseded_at IS NULL;
```

#### 1.5.1 Corrections are audited, never silent overwrites

A plain `UPDATE` on `progress_event.value` would satisfy the upsert behavior but destroy
the audit trail functional-spec §5.6 requires for Operator historical corrections. The
physical rule:

- **Normal path** (`Active`/`Paused` Goal, current or not-yet-closed period): re-uploading
  `(goal_id, occurred_on)` **updates the existing row in place** — this is what §5.4's
  natural-key upsert means in practice, and it is intentionally *not* audited beyond the
  standard `updated_at`/`updated_by` (§0.3), because this is the routine "corrected daily
  snapshot re-export" case, not an exceptional one.
- **Historical Correction path** (closed Monthly period or terminal One-time Goal,
  Operator-only, functional-spec §5.6): the existing row is **not** updated. Instead:
  1. the existing row gets `superseded_at = now()`,
  2. a new `progress_event` row is inserted with the corrected `value`, the same
     `occurred_on`/`period_key`, `source` unchanged, and a `note` prefixed
     `[correction:<operator_id>] <reason>`,
  3. a row is written to `progress_event_correction_log` (below) capturing the reason and
     old/new values — this is the audit surface functional-spec §5.6 calls "flagged
     distinctly in the audit trail."

```sql
CREATE TABLE progress_event_correction_log (
  id                    TEXT PRIMARY KEY,
  business_id           TEXT NOT NULL REFERENCES business(id),
  goal_id               TEXT NOT NULL REFERENCES goal(id),
  superseded_event_id   TEXT NOT NULL REFERENCES progress_event(id),
  new_event_id          TEXT NOT NULL REFERENCES progress_event(id),
  reason                TEXT NOT NULL,
  corrected_by          TEXT NOT NULL,
  corrected_at          INTEGER NOT NULL
);
```

The §1.4.1 rollup always reads `WHERE superseded_at IS NULL` — a correction on a closed
period does **not** retrigger agent planning (the Goal is closed), it only changes what
historical reporting reads, exactly as functional-spec §5.6 specifies.

### 1.6 `agent_plan`

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `goal_id` | TEXT | FK → `goal.id` | |
| `micro_entrepreneur_id` | TEXT | FK → `micro_entrepreneur.id` | denormalized |
| `version` | INTEGER | | |
| `status` | TEXT | `CHECK IN ('verified','running','parked','failed')` | maps to design-token colors, data-model §3.4 |
| `planned_for` | TEXT (Date) | | |
| `rationale` | TEXT | | |
| `recommended_channel` | TEXT | `CHECK IN ('sms','whatsapp','email','call')` | |
| `nudge_count_in_window` | INTEGER | | denormalized fatigue counter, recomputed each cycle |
| `is_new_since_review` | INTEGER | `CHECK IN (0,1)` | |
| `acknowledged_by` | TEXT | nullable | |
| `acknowledged_at` | INTEGER (Timestamp) | nullable | |
| `acknowledged_version` | INTEGER | nullable | which `version` was acknowledged — a later version bump un-acknowledges (functional-spec §6.6) |
| `superseded_by` | TEXT | nullable, FK → `agent_plan.id` | |
| `last_planned_at` | INTEGER (Timestamp) | | |

**Exactly one current version per Goal** (the "1 active" cardinality in data-model
§2.3):

```sql
CREATE UNIQUE INDEX ux_agent_plan_current_per_goal
  ON agent_plan (goal_id)
  WHERE superseded_by IS NULL;
```

Cardinality: `goal (1) → agent_plan (N)`, exactly one of which has `superseded_by IS
NULL` at any time (the current version); prior versions are retained, never deleted —
this **is** the version history, so `agent_plan` rows are never soft-deleted or purged.

### 1.7 `nudge` (the Communication / CTA entity)

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `agent_plan_id` | TEXT | FK → `agent_plan.id` | |
| `goal_id` | TEXT | FK → `goal.id` | denormalized for export grouping |
| `micro_entrepreneur_id` | TEXT | FK → `micro_entrepreneur.id` | denormalized |
| `channel` | TEXT | `CHECK IN ('sms','whatsapp','email','call')` | **how** |
| `what` | TEXT | | |
| `why` | TEXT | | must reference a specific `progress_event` — enforced by requiring the planner to populate `why_progress_event_id` (below), not by parsing the prose |
| `why_progress_event_id` | TEXT | FK → `progress_event.id`, nullable | traceability for agent-planning-spec §6 requirement 1; nullable only for Goals with zero prior events (first-ever nudge) |
| `cta` | TEXT | | |
| `cta_link` | TEXT | nullable | |
| `scheduled_for` | TEXT (Date) | | |
| `send_window` | TEXT (JSON) | nullable | `{earliest, latest, tz}` |
| `priority` | TEXT | `CHECK IN ('low','normal','high','urgent')` | |
| `language` | TEXT | | |
| `status` | TEXT | `CHECK IN ('planned','included_in_export','withheld')` | |
| `withheld_reason` | TEXT | nullable, `CHECK IN ('fatigue_cap','no_consent','quiet_hours','goal_already_achieved','operator_suppressed','missing_contact')` | |

Cardinality: `agent_plan (1) → nudge (0..N)`. `nudge` rows are never deleted (they are
the historical record a `daily_plan_export` references by id, §1.9) — a
re-plan supersedes the `agent_plan`, which naturally stops producing new `nudge` rows
under it, but old ones stay for audit.

### 1.8 `agent_feedback`

| Column | Type | Key | Notes |
|---|---|---|---|
| `id` | TEXT | PK | |
| `business_id` | TEXT | FK → `business.id` | |
| `scope` | TEXT | `CHECK IN ('plan','goal','micro_entrepreneur','segment','global')` | |
| `agent_plan_id` / `goal_id` / `micro_entrepreneur_id` | TEXT | nullable FKs | exactly one (or none, for `global`) set, matching `scope` — `CHECK` below |
| `segment_key` | TEXT | nullable | e.g. `tier=Gold` — a `business_picklist_value` reference, not a free join to `dashboard_segment` (a segment used to *scope feedback* is a simple attribute match, not the saved-dashboard-query object) |
| `instruction` | TEXT | | |
| `directive_type` | TEXT | `CHECK IN ('channel_restriction','suppress_contact','priority_change','tone','other')` | |
| `effective_from` | TEXT (Date) | | |
| `effective_until` | TEXT (Date) | nullable | |
| `status` | TEXT | `CHECK IN ('active','revoked','expired')` | flipped to `expired` by a daily housekeeping job comparing `effective_until` to today, not by a DB trigger (keeps timezone logic in one application-layer place) |

```sql
CHECK (
  (scope='plan' AND agent_plan_id IS NOT NULL) OR
  (scope='goal' AND goal_id IS NOT NULL) OR
  (scope='micro_entrepreneur' AND micro_entrepreneur_id IS NOT NULL) OR
  (scope='segment' AND segment_key IS NOT NULL) OR
  (scope='global')
)
```

**Applied-plan linkage** (`applied_in_plan_ids`, a `[]UUID` in the logical model) is a
join table, not a JSON column, because agent-planning-spec §3.3 requires querying "which
feedback shaped this plan version" from the plan side too:

```sql
CREATE TABLE agent_feedback_applied_plan (
  agent_feedback_id TEXT NOT NULL REFERENCES agent_feedback(id),
  agent_plan_id     TEXT NOT NULL REFERENCES agent_plan(id),
  applied_at        INTEGER NOT NULL,
  PRIMARY KEY (agent_feedback_id, agent_plan_id)
);
```

### 1.9 `dashboard_segment` and `daily_plan_export` (brief)

These two are lighter-weight physically — `dashboard_segment` is a saved filter, never a
data owner, and `daily_plan_export` is an append-only export log:

```sql
CREATE TABLE dashboard_segment (
  id                TEXT PRIMARY KEY,
  business_id       TEXT REFERENCES business(id),   -- NULL = platform-wide
  name              TEXT NOT NULL,
  owner_id          TEXT NOT NULL,
  visibility        TEXT NOT NULL CHECK (visibility IN ('private','business','platform')),
  filter_business_ids  TEXT,   -- JSON array — small, non-hot-path, not independently indexed
  filter_goal_types     TEXT,
  filter_channels       TEXT,
  filter_pace_status    TEXT,
  filter_plan_status    TEXT,
  filter_tags           TEXT,
  filter_date_range     TEXT,
  sort                  TEXT
);

CREATE TABLE daily_plan_export (
  id               TEXT PRIMARY KEY,
  business_id      TEXT REFERENCES business(id),   -- NULL = combined all-business export
  plan_date        TEXT NOT NULL,                  -- Date
  generated_at     INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('draft','finalized','handed_off')),
  nudge_count      INTEGER NOT NULL,
  channel_breakdown TEXT NOT NULL,                 -- JSON {sms,whatsapp,email,call}
  md_document      TEXT NOT NULL,
  md_schema_version TEXT NOT NULL,
  checksum         TEXT NOT NULL
);

CREATE TABLE daily_plan_export_nudge (        -- the []UUID nudge_ids, normalized
  daily_plan_export_id TEXT NOT NULL REFERENCES daily_plan_export(id),
  nudge_id             TEXT NOT NULL REFERENCES nudge(id),
  PRIMARY KEY (daily_plan_export_id, nudge_id)
);
```

`daily_plan_export` rows are never updated or deleted — a re-trigger (functional-spec
§8.1) inserts a **new** row; the export history is the append log itself, with no
separate "history" table needed.

---

## 2. Mermaid ERD (physical)

```mermaid
erDiagram
    BUSINESS ||--o{ MICRO_ENTREPRENEUR : "1 business -> N partners"
    BUSINESS ||--o{ PRODUCT_ACTIVITY : "1 business -> N products/activities"
    BUSINESS ||--o{ GOAL : "1 business -> N goals"
    MICRO_ENTREPRENEUR ||--o{ ME_TAG : "1 -> N tags"
    MICRO_ENTREPRENEUR ||--o{ GOAL : "1 partner -> N goals"
    PRODUCT_ACTIVITY   ||--o{ GOAL : "1 product/activity -> N goals"
    GOAL ||--o{ PROGRESS_EVENT : "1 goal -> N progress events"
    PROGRESS_EVENT ||--o{ PROGRESS_EVENT_CORRECTION_LOG : "1 event -> 0..N corrections"
    GOAL ||--o{ AGENT_PLAN : "1 goal -> N versions (1 current)"
    AGENT_PLAN ||--o{ NUDGE : "1 plan -> 0..N nudges"
    NUDGE }o--|| PROGRESS_EVENT : "why cites"
    AGENT_PLAN ||--o{ AGENT_FEEDBACK : "0..N feedback (scope=plan)"
    GOAL ||--o{ AGENT_FEEDBACK : "0..N feedback (scope=goal)"
    MICRO_ENTREPRENEUR ||--o{ AGENT_FEEDBACK : "0..N feedback (scope=me)"
    AGENT_FEEDBACK ||--o{ AGENT_FEEDBACK_APPLIED_PLAN : "1 -> N plans it shaped"
    DAILY_PLAN_EXPORT ||--o{ DAILY_PLAN_EXPORT_NUDGE : "1 export -> N included nudges"
    NUDGE ||--o{ DAILY_PLAN_EXPORT_NUDGE : "1 nudge -> 0..1 export inclusion"
    BUSINESS ||--o{ IMPORT_BATCH : "1 business -> N upload batches"
    IMPORT_BATCH ||--o{ IMPORT_BATCH_ROW : "1 batch -> N rows"

    BUSINESS {
        text id PK
        text external_ref UK
        text status
    }
    MICRO_ENTREPRENEUR {
        text id PK
        text business_id FK
        text external_ref UK
        text status
    }
    PRODUCT_ACTIVITY {
        text id PK
        text business_id FK
        text external_ref UK
        text kind
    }
    GOAL {
        text id PK
        text business_id FK
        text external_ref UK
        text micro_entrepreneur_id FK
        text product_activity_id FK
        text goal_type
        integer target_value
        text pace_status
    }
    PROGRESS_EVENT {
        text id PK
        text business_id FK
        text goal_id FK
        text occurred_on
        integer value
        text superseded_at
    }
    AGENT_PLAN {
        text id PK
        text business_id FK
        text goal_id FK
        integer version
        text status
        text superseded_by FK
    }
    NUDGE {
        text id PK
        text business_id FK
        text agent_plan_id FK
        text why_progress_event_id FK
        text channel
        text status
    }
    AGENT_FEEDBACK {
        text id PK
        text business_id FK
        text scope
        text directive_type
        text status
    }
    IMPORT_BATCH {
        text id PK
        text business_id FK
        text entity_type
        text status
    }
    IMPORT_BATCH_ROW {
        text id PK
        text import_batch_id FK
        integer row_number
        text row_status
        text target_entity_id
    }
```

---

## 3. Cardinality summary (physical FKs)

| Parent | Child | FK column | Cardinality |
|---|---|---|---|
| `business` | `micro_entrepreneur` | `micro_entrepreneur.business_id` | 1→N |
| `business` | `product_activity` | `product_activity.business_id` | 1→N |
| `business` | `goal` | `goal.business_id` | 1→N |
| `micro_entrepreneur` | `me_tag` | `me_tag.micro_entrepreneur_id` | 1→N |
| `micro_entrepreneur` | `goal` | `goal.micro_entrepreneur_id` | 1→N |
| `product_activity` | `goal` | `goal.product_activity_id` | 1→N |
| `goal` | `progress_event` | `progress_event.goal_id` | 1→N |
| `progress_event` | `progress_event_correction_log` | `.superseded_event_id`/`.new_event_id` | 1→0..N |
| `goal` | `agent_plan` | `agent_plan.goal_id` | 1→N (exactly 1 with `superseded_by IS NULL`) |
| `agent_plan` | `nudge` | `nudge.agent_plan_id` | 1→N (0..N per day) |
| `progress_event` | `nudge` | `nudge.why_progress_event_id` | 1→0..N (a "why" may cite one event; one event may be cited by several nudges over time) |
| `agent_plan`/`goal`/`micro_entrepreneur` | `agent_feedback` | scope-dependent FK | 1→N |
| `agent_feedback` | `agent_plan` (via join) | `agent_feedback_applied_plan` | N↔N |
| `daily_plan_export` | `nudge` (via join) | `daily_plan_export_nudge` | N↔N (by inclusion) |
| `business` | `import_batch` | `import_batch.business_id` | 1→N |
| `import_batch` | `import_batch_row` | `import_batch_row.import_batch_id` | 1→N |

---

## 4. Bulk upload and manual edit converge on one table per entity

The functional spec (§1–§5) treats bulk upload and manual CRUD as two entry points to
the *same* record set with identical validation. Physically this is enforced by routing
**both** paths through one upsert service function per entity — `upsertBusiness()`,
`upsertMicroEntrepreneur()`, `upsertProductActivity()`, `upsertGoal()`,
`upsertProgressEvent()` — that is the *only* code allowed to write the canonical tables
in §1. A manual-edit form submission and a bulk-upload row both become exactly one call
to that function; neither path has its own write logic to drift out of sync.

### 4.1 Staging: `import_batch` / `import_batch_row`

Bulk upload never writes directly into `micro_entrepreneur`/`goal`/etc. It lands in a
generic staging pair first, shared across all five importable entity types (rather than
five bespoke staging tables), so the review/validation UX (functional-spec §1.4's
"pre-commit summary, per-row diff, partial commit") is implemented once:

```sql
CREATE TABLE import_batch (
  id            TEXT PRIMARY KEY,
  business_id   TEXT NOT NULL REFERENCES business(id),
  entity_type   TEXT NOT NULL CHECK (entity_type IN
                   ('business','micro_entrepreneur','product_activity','goal','progress_event')),
  file_name     TEXT NOT NULL,
  uploaded_by   TEXT NOT NULL,
  uploaded_at   INTEGER NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('validating','ready_to_commit','committing','committed','committed_partial')),
  total_rows    INTEGER NOT NULL,
  valid_rows    INTEGER,
  failed_rows   INTEGER,
  committed_at  INTEGER
);

CREATE TABLE import_batch_row (
  id                TEXT PRIMARY KEY,
  import_batch_id   TEXT NOT NULL REFERENCES import_batch(id),
  row_number        INTEGER NOT NULL,
  raw_row           TEXT NOT NULL,     -- JSON: the CSV row verbatim, for re-download/debug
  row_status        TEXT NOT NULL CHECK (row_status IN ('pending','valid','invalid','committed')),
  error_reason      TEXT,              -- populated when row_status='invalid'
  diff_preview      TEXT,              -- JSON: {field: {old, new}} for update rows, pre-commit
  target_external_ref TEXT NOT NULL,   -- the upsert key this row resolves to
  target_entity_id  TEXT,              -- populated once committed, FK to the canonical row
  UNIQUE (import_batch_id, row_number)
);
```

Flow: parse file → one `import_batch` row + N `import_batch_row` rows, each validated
and given `row_status`/`error_reason`/`diff_preview` **before** any canonical table is
touched (this *is* the "review step" functional-spec §1.4 requires) → on confirm,
iterate rows with `row_status='valid'`, calling the same `upsertX()` function manual
edit uses, each in **its own transaction** (row-level atomicity — one row's failure
mid-commit never rolls back a sibling row, satisfying functional-spec CC2's "no bulk
upload ever partially commits a *row*" while still allowing the *batch* to be partially
committed across rows) → `import_batch_row.target_entity_id` and `row_status='committed'`
are stamped as each succeeds → `import_batch.status` becomes `committed` (all rows) or
`committed_partial` (some rows failed and were skipped, matching functional-spec §4's
per-row failure surfacing).

Manual edits never create an `import_batch` row at all — they call `upsertX()` directly
with a single implicit "row." This is why one upsert function per entity, not one per
entry-point, is the design invariant that keeps the two paths from diverging.

### 4.2 Idempotency

Every importable entity's canonical table carries `UNIQUE (business_id, external_ref)`
(§1). `upsertX()` always does:

```sql
SELECT id FROM <table> WHERE business_id = ? AND external_ref = ? AND deleted_at IS NULL;
-- found  -> UPDATE the changed columns (full-replace semantics on set-valued fields,
--           per functional-spec's "no merge" rule for multi-selects)
-- not found -> INSERT with a new id
```

This single `SELECT`-then-branch, wrapped in one transaction per row, is the entirety of
the idempotency mechanism — re-submitting the same file (or the same manual form after a
timeout/retry) is always safe because `external_ref` is the stable identity, never the
platform `id`. `progress_event`'s natural key is `(goal_id, occurred_on)` instead of
`external_ref` (§1.5) — same mechanism, different key, because Achievements are
naturally addressed by "which goal, which day," not a business-supplied code.

The **"blank on update = unchanged" / `__CLEAR__` = clear** rule (functional-spec §2.4)
is implemented inside `upsertX()`, not in SQL: a column present in the row with an empty
string is skipped in the `UPDATE`'s column list; a column with the literal token
`__CLEAR__` is set to `NULL` explicitly.

### 4.3 Soft delete

`business`, `micro_entrepreneur`, `product_activity`, and `goal` — every entity the PRD
notes can have downstream dependents (§4) — carry `deleted_at` (§0.3). "Delete" in the UI
and in bulk upload is always `UPDATE … SET deleted_at = now(), status = <inactive-like
value>`; no `DELETE FROM` statement is ever issued against these four tables outside a
GDPR/data-retention procedure explicitly out of scope here. Every `SELECT` against these
tables in application code filters `WHERE deleted_at IS NULL` by default (and every
partial unique index in §1 that must ignore soft-deleted rows says so explicitly, e.g.
`ux_goal_active_triple`).

`progress_event`, `agent_plan`, `nudge`, and `daily_plan_export` are treated as
**append-only ledgers** instead — they are never soft-deleted; their "history" mechanism
is versioning (`agent_plan.superseded_by`) or superseding (`progress_event.superseded_at`,
§1.5.1), which is a stronger guarantee for an audit-sensitive nudge-planning system than
generic soft-delete would be.

---

## 5. Indexing strategy for dashboard segmentation

The segmented dashboard (functional-spec §7) filters/sorts on **Business, Goal type,
Channel, Plan status, Achievement/pace status**, and **time**, in composable
combinations, across every Business a Platform Operator can see. Every index below is
designed to serve a segmentation query without a full scan, and every one leads with
`business_id` so a Business Admin's session-scoped query (which always filters
`business_id = :own`) hits the same index a cross-Business Operator query does.

```sql
-- Goal list/segment views: by business + lifecycle + type + pace
CREATE INDEX ix_goal_business_status        ON goal (business_id, status);
CREATE INDEX ix_goal_business_type_pace     ON goal (business_id, goal_type, pace_status);
CREATE INDEX ix_goal_me                     ON goal (micro_entrepreneur_id);

-- Plan review queue + dashboard "plans pending acknowledgment" (functional-spec §7.1)
CREATE INDEX ix_agent_plan_business_status_current
  ON agent_plan (business_id, status)
  WHERE superseded_by IS NULL;                 -- partial index: only current versions
CREATE INDEX ix_agent_plan_ack_pending
  ON agent_plan (business_id, planned_for)
  WHERE superseded_by IS NULL AND acknowledged_at IS NULL;

-- Nudge/channel-mix segmentation + Call-specific flagging (PRD §11)
CREATE INDEX ix_nudge_business_channel_scheduled
  ON nudge (business_id, channel, scheduled_for);
CREATE INDEX ix_nudge_business_status_scheduled
  ON nudge (business_id, status, scheduled_for);
CREATE INDEX ix_nudge_plan                  ON nudge (agent_plan_id);

-- Achievement trend views (functional-spec §7.1 "trend, not just snapshot")
CREATE INDEX ix_progress_event_goal_occurred    ON progress_event (goal_id, occurred_on);
CREATE INDEX ix_progress_event_business_occurred ON progress_event (business_id, occurred_on)
  WHERE superseded_at IS NULL;

-- Tag/tier/segment slicing (functional-spec §7.2 secondary segment dimensions)
CREATE INDEX ix_me_tag_business_tag         ON me_tag (business_id, tag);
CREATE INDEX ix_me_business_status_tier     ON micro_entrepreneur (business_id, status, tier);

-- Feedback/steering-effect trace (agent-planning-spec §3.3)
CREATE INDEX ix_agent_feedback_business_status ON agent_feedback (business_id, status);

-- Export reliability + history (functional-spec §7.1 daily export status widget)
CREATE INDEX ix_daily_plan_export_business_date ON daily_plan_export (business_id, plan_date);

-- Import review UX (functional-spec §1.4 pre-commit summary)
CREATE INDEX ix_import_batch_row_batch_status ON import_batch_row (import_batch_id, row_status);
```

Design notes:
- **Composite, `business_id`-leading indexes**, not one single-column index per filter
  facet — a segmentation query is almost always "this Business (or these Businesses) AND
  this status AND this type," and SQLite (like most B-tree engines) uses a composite
  index best when the query's equality predicates match its leading columns.
- **Partial indexes** (`WHERE superseded_by IS NULL`, `WHERE superseded_at IS NULL`) keep
  the "current state" indexes small — the dashboard almost never needs to scan superseded
  plan versions or corrected-away Achievement values, so those rows shouldn't bloat the
  hot index.
- **Time columns trail, not lead,** in the composite indexes above (e.g.
  `(business_id, channel, scheduled_for)` not the reverse) because every segmentation
  query names a Business (or an explicit Operator "all Businesses" which is a UNION over
  per-Business plans, not a scan) before it names a date range — this matches the actual
  access pattern (functional-spec §7.4's drill-down flow) rather than assuming time-range
  queries dominate.
- **No index is silently relied on for cross-Business Operator views**: an
  Operator "all Businesses" dashboard query still benefits from the same indexes because
  it's implemented as either a `business_id IN (…)` predicate (still hits the leading
  column) or an explicit per-Business fan-out, never an unscoped table scan.

---

## 6. Multi-tenant isolation

`business` is the tenant boundary (data-model §0, PRD §3). Physical enforcement, given
the chosen engine (§7) has no native row-level-security primitive:

1. **Schema-level:** every table below `business` carries a `NOT NULL business_id`
   foreign key (§0.3) — there is no importable/queryable entity in this schema that
   lacks a tenancy column, so "which Business does this row belong to" is never
   ambiguous or requires a join to determine (even denormalized FKs like
   `nudge.micro_entrepreneur_id`'s owning Business are also directly present as
   `nudge.business_id`, not inferred transitively).
2. **Query-level (the actual isolation mechanism, since SQLite has no RLS):** all reads
   and writes go through a single data-access layer whose every function signature
   requires a `businessId` (or, for the Platform Operator's explicit cross-Business
   views, `businessIds: string[]`) parameter — there is no "raw query" escape hatch
   exposed to feature code. This mirrors the config-module and single-migration-runner
   discipline already established for this app: one seam, not scattered inline SQL, is
   what makes an isolation bug reviewable (a missing `business_id` filter shows up as a
   missing required parameter, not a silent `WHERE` clause omission on ad hoc line 400 of
   a route handler).
3. **A Business Admin session is pinned to exactly one `business_id`** at auth time
   (functional-spec §9); the data-access layer for admin-scoped routes never accepts a
   caller-supplied `business_id` that differs from the session's — the value is read
   from the session, not from request input, closing the "an Admin edits the URL/payload
   to reference another Business's `external_ref`" attack functional-spec §2.5 AC1
   calls out.
4. **Cross-tenant reference integrity:** a Goal's `micro_entrepreneur_id` and
   `product_activity_id` must resolve to rows sharing the Goal's own `business_id`
   (data-model §1.2's constraint). This is **not** expressible as a plain SQL `FOREIGN
   KEY` (SQLite FKs can't cross-check a second column pair), so it is a service-layer
   check inside `upsertGoal()` — `SELECT business_id FROM micro_entrepreneur WHERE id=?`
   and `... FROM product_activity WHERE id=?` must both equal the Goal's `business_id`
   before the write proceeds, rejecting the row otherwise (functional-spec §4.5's
   "row is rejected if `me_code`/`product_code` do not resolve to the same Business").
5. **No cross-Business identity resolution** is modeled (PRD §11.2 Q3 remains open) — a
   real person appearing as a `micro_entrepreneur` under two Businesses is, physically,
   two unrelated rows with no linkage; this is a deliberate scope limit, not an oversight.

If a future requirement demands **database-enforced** (not just query-layer) tenant
isolation — e.g. a compliance mandate that a bug in application code structurally cannot
leak one Business's data to another — that is the primary reason to migrate to Postgres
and adopt row-level security policies keyed on `business_id` (§7); it is not achievable
on the current engine without an application-layer gate.

---

## 7. Database engine recommendation

**Recommendation: SQLite (via `better-sqlite3`) for the current build, with a schema
written portably enough to migrate to PostgreSQL when any of the triggers in §7.3 fire.**

### 7.1 Why SQLite now

This is not a green-field choice — it is what this app's database capability pack
(`docs/architecture/capabilities/database.md`) already mandates (numbered migrations, a
`better-sqlite3` file DB, applied by an in-process runner on boot). Given that
constraint, the schema in §1 is designed to be a *good* fit for it, not merely to
tolerate it:

- **Zero operational surface for a first-phase, few-Business pilot** (PRD's own framing
  — Eko businesses onboard one at a time, §8.2 "time from a new business's first bulk
  upload to its first live agent plan"). No connection pool, no separate DB server
  process, no network hop between the app and its data.
- **WAL mode** (already set by the capability pack's `getDb()`) gives concurrent
  *readers* (dashboard queries) alongside a single *writer* (bulk upload commits, agent
  planning cycles, nudge recording) without blocking — adequate for the write volumes
  this platform actually has: daily planning cycles and periodic bulk uploads, not a
  high-frequency OLTP workload.
- **`PRAGMA foreign_keys = ON`** (also already set) gives real referential integrity for
  every FK in §1 without needing an ORM to fake it.
- The fixed-point/`CHECK`-constraint/partial-index conventions in §0–§5 are chosen
  specifically because they work identically on SQLite today *and* translate almost
  mechanically to Postgres later (standard `CHECK`, standard partial `WHERE` index
  syntax, no SQLite-only extension function relied upon) — this is what "implementation-
  agnostic schema, SQLite-shaped for now" means in practice.

### 7.2 What SQLite does not give this platform (accepted trade-offs)

- **No native row-level security** — tenant isolation is a query-layer discipline, not a
  database guarantee (§6, point 2). Accepted for now because the data-access-layer seam
  is a single reviewable choke point at this app's current size.
- **Single-writer serialization** — a large bulk upload (thousands of rows) and a
  concurrent agent planning cycle both wanting to write will serialize, not parallelize.
  Mitigated by the row-level-transaction import design (§4.1) keeping each write short,
  and acceptable because neither workload is latency-sensitive to a human (a bulk upload
  finishing in a few extra seconds, or a planning cycle a few seconds later, is invisible
  against a daily cadence).
- **No native `ENUM`/`ARRAY`/`JSONB` types** — handled with `CHECK` constraints and
  normalized join tables (§0, §4) rather than leaning on engine features that don't
  exist here.

### 7.3 When to move to PostgreSQL

Treat any one of the following as the trigger to migrate, not a reason to delay building
now:

1. **Multiple Eko businesses bulk-uploading concurrently at meaningful volume** (tens of
   thousands of rows each, overlapping in time) start to visibly serialize against each
   other or against same-day agent planning cycles.
2. **A compliance/security requirement for database-enforced tenant isolation** (§6) —
   Postgres row-level security policies keyed on `business_id` turn the isolation
   guarantee from "every query remembers to filter" into "the database refuses to return
   another tenant's row even if a query forgets."
3. **The dashboard's read patterns outgrow ad hoc indexed queries** — Postgres materialized
   views (refreshed on the same rollup cadence as §1.4.1) or a read-replica for
   analytics become worth the operational cost once Business count and history depth
   grow substantially.
4. **Horizontal scale-out of the app server itself** — SQLite is a single-file, single-
   host database; if the app needs more than one application-server process/instance
   writing concurrently, Postgres (or another client-server engine) is required, not
   optional.

Because §0–§6 avoid SQLite-only features beyond what's noted in §7.2, the migration
itself is expected to be a schema-translation exercise (SQLite `TEXT`/`INTEGER`
fixed-point columns → Postgres `numeric`/native `timestamptz`, `CHECK`-constrained enums
→ Postgres native `ENUM` types if desired, partial indexes carry over almost verbatim)
rather than a redesign — this is the payoff of having chosen portable constructs now.

---

## 8. Traceability

| Requirement (this task) | Where satisfied |
|---|---|
| Entity hierarchy: Business → ME, Product/Activity, Goal, Achievement, plus Agent/Plan/Nudge/Communication-CTA | §1.1–1.9 |
| Purpose, typed attributes, PK/FK, cardinality, ERD per entity | §1 tables + §2 mermaid + §3 |
| Monthly vs. One-time goals, measurable target+unit+window | §1.4, §1.4's cross-field `CHECK`, §1.4.1 |
| Achievements as time-stamped progress records rolling up to Goals | §1.5, §1.4.1, §1.5.1 |
| Products/Activities: sales and non-sales | §1.3 (`kind` discriminator) |
| Bulk-upload & manual-edit → same tables (staging, idempotency, soft-delete) | §4 |
| Indexing strategy for dashboard segmentation | §5 |
| Multi-tenant isolation | §6 |
| DB engine recommendation with rationale (implementation-agnostic modeling) | §7 |

---

**STATUS**
- **Proven:** Read `docs/architecture/data-model.md`, `docs/product/prd.md`, `docs/specs/functional-spec.md` (both
  pages), `docs/specs/agent-planning-spec.md`, `docs/architecture/capabilities/database.md`, and
  `docs/architecture/capabilities/config.md` in full before writing, plus confirmed the actual state
  of `db/migrations/*.sql` (only a placeholder `0001_init.sql` exists — no real schema to
  reconcile against) and `docs/specs/upstream/product-spec.md` (unrelated AePS-strategy
  artifact, not used). Authored `docs/architecture/data-architecture.md` as the physical-schema
  companion to the existing logical `docs/architecture/data-model.md`, covering every element the
  task asked for: per-entity purpose/typed-attributes/keys/cardinality tables and a
  Mermaid ERD (§1–§3); explicit physical treatment of Monthly-recurring vs. One-time
  Goals including the denormalized-rollup design decision and its rationale (§1.4,
  §1.4.1); Achievements as an append/upsert ledger with an audited correction path
  (§1.5, §1.5.1); Products/Activities covering both sales and non-sales via one
  discriminated table (§1.3); the bulk-upload/manual-edit convergence design — a shared
  `import_batch`/`import_batch_row` staging pair, one upsert function per entity,
  `external_ref`/natural-key idempotency, and a soft-delete-vs.-append-only-ledger split
  (§4); a dashboard-segmentation indexing strategy with concrete composite/partial
  index DDL (§5); a multi-tenant isolation model appropriate to an engine without native
  row-level security (§6); and a database engine recommendation (SQLite now, Postgres as
  the scale-out path) reconciled explicitly against this app's existing database
  capability pack rather than contradicting it (§7). No API, endpoint, or screen was
  designed anywhere in this document, per the task's data-only scope.
- **Unproven:** This is a design document only — no migration file was created or run,
  no table was actually instantiated, and no query against the illustrative DDL above
  was executed or benchmarked. The Mermaid diagram was hand-checked for syntax, not
  rendered. Index effectiveness (§5) and the SQLite-vs-Postgres trade-off (§7) are
  reasoned from the requirements documents' stated access patterns, not measured against
  real data volumes, since none exist yet.
- **Open questions:** Carries forward the same open items `docs/architecture/data-model.md` and
  `docs/product/prd.md` §11.2 already flag where they bear on physical design specifically —
  whether Achievement ingestion will include a `system_feed` source in practice (affects
  whether `progress_event` write volume ever approaches a regime where SQLite's
  single-writer model becomes the binding constraint, §7.3 item 1); whether any
  Business will require DB-enforced tenant isolation as a hard compliance requirement
  (§6, §7.3 item 2) rather than the query-layer discipline specified here; and the exact
  per-Business vs. platform-wide `nudge_frequency_cap` default (PRD §11.2 Q5), which
  this document stores as a nullable per-Business override (§1.1) but does not resolve
  the platform default's numeric value.
