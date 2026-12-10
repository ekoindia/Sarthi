# DATA-MODEL-CHANGE — Context refresh, plan rationale, completeness gate

**Owner:** Data/Migration Architecture · **Status:** Draft, for review before build
**Date:** 2026-08-01
**Implements:** [`docs/product/changes/ARCH-CHANGE.md`](ARCH-CHANGE.md) §9 deferred items, for
[`docs/product/changes/DESIGN-CHANGE.md`](DESIGN-CHANGE.md) (approved spec).
**Extends:** [`docs/architecture/data-model.md`](../../architecture/data-model.md) (logical model), `db/migrations/0002_entities_goals.sql`
(physical schema this change adds onto).

**Revision 2** — Development review of Revision 1 found `context_refresh_run`
had no `scope` column and no `micro_entrepreneur_id` column, only a nullable `business_id`,
so a single-ME "Run now" and a full business-wide refresh persisted an identical row — but
[`docs/product/changes/API-CONTRACT-CHANGE.md`](API-CONTRACT-CHANGE.md) §2.2/§2.3 requires every persisted
run object (`POST /agent/context-refresh` response, `GET /settings/context-refresh`'s
`last_run`/`recent_runs`) to carry `scope: 'platform'|'business'|'micro_entrepreneur'` plus
`micro_entrepreneur_id`. §2 below adds both columns plus the `agent_feedback`-style CHECK
that ties them to `business_id` (precedent: `db/migrations/0002_entities_goals.sql:269-295`),
so the wire shape is fully derivable from storage. Blocks
[`docs/product/changes/JOB-PIPELINE-CHANGE.md`](JOB-PIPELINE-CHANGE.md) T6/T7.

**Revision 3** (this version) — Development review of Revision 2 found §4's illustrative
completeness default (`tier`, `geo_state`, `tenure_start`, `preferred_channel`,
`contactable_channel`, `performance_trend_label`, `latest_achievement_summary`, `awards`)
used a vocabulary that didn't match the `RequiredContextField` enum already committed in
[`docs/product/changes/API-CONTRACT-CHANGE.md`](API-CONTRACT-CHANGE.md) §1.3 and reused verbatim by
[`docs/product/changes/JOB-PIPELINE-CHANGE.md`](JOB-PIPELINE-CHANGE.md) §3.2 (`contactable_channel`,
`location`, `tier`, `tenure_start`, `current_progress_reading`, `prior_progress_reading`,
`achievement_state`, `channel_preference_or_quiet_hours`) — e.g. API-CONTRACT splits
performance into current/prior progress readings and has no `awards` key, while this doc
kept a single `performance_trend_label` plus a separate `awards` field. Since
`domain/completeness.js`'s `missing[]` output is stored **verbatim** in
`me_context_snapshot.context_completeness_missing` and echoed as-is on the wire
(API-CONTRACT §1.4/§4.3: "clients never compute it themselves; every surface only echoes
the same server-derived object"), the literal key strings this table stores must *be* the
enum values, not a paraphrase of them. §1 and §4 below replace the ad-hoc performance
columns with `current_progress_reading`/`prior_progress_reading` columns that map 1:1 onto
the enum, and §4 adds an explicit storage→enum mapping table so no further reconciliation
is needed at build time.

**Scope note.** Same three features as ARCH-CHANGE, schema only: (1) a refreshed
performance/achievement/award context snapshot on the ME profile + freshness/status, (2)
per-nudge/per-plan rationale citations, (3) completeness tracking for the dashboard gate.
One new migration file, additive only, no existing table restructured.

---

## 0. Design stance

Three additive changes, reusing existing tables wherever the shape already fits:

1. **New table** `me_context_snapshot` (1:1 with `micro_entrepreneur`) — the refreshed
   context + freshness/status/source. New, because this data does not exist as a
   first-class row anywhere today (ARCH-CHANGE §2: it's currently an ad-hoc rollup of
   `progress_event`/`goal`, not stored).
2. **New table** `context_refresh_run` — job history (one row per scheduler tick / "Run
   now"), business-scoped, append-only.
3. **Additive columns on `agent_plan`** (`grounded_in`, `is_generic_fallback`) and on
   `nudge` (`cited_signal`) — rationale already lives on these two rows; citations are
   *metadata about that existing rationale*, not a new concept, so they ride as columns
   rather than a new join table. A side table was considered (ARCH-CHANGE §9 open
   question) and rejected: citations have a fixed small cardinality per plan/nudge, are
   always read together with the row they annotate, and never queried independently —
   a JSON column avoids a join on every plan read for no benefit.
4. **New enum value** on `agent_plan` (`status='failed'` already exists; add
   `withheld_reason='context_incomplete'` to the *derivable* reason vocabulary, not a
   new column — see §3.2) and **no change** to `nudge.withheld_reason`'s CHECK, because
   a blocked plan is blocked before any nudge is written (ARCH-CHANGE §5: gate runs
   pre-model, so `context_incomplete` never applies to a `nudge` row).

Everything below is one migration file: **`db/migrations/0009_context_refresh.sql`**.

---

## 1. `me_context_snapshot` — refreshed performance/achievement/award context

One row per `micro_entrepreneur`, upserted by each refresh. 1:1, not a history table —
history lives in `context_refresh_run` (§2). Rationale for 1:1 over "append a row per
refresh": the planner and UI only ever need the *latest* snapshot; a full history of
every daily refresh has no reader in this change and would be unbounded growth for no
consumer (mirrors why `goal.progress_value` is a maintained rollup, not an event log —
data-model.md §2.2).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `micro_entrepreneur_id` | `TEXT` | NOT NULL | — | **PK**, `REFERENCES micro_entrepreneur(id)` |
| `business_id` | `TEXT` | NOT NULL | — | `REFERENCES business(id)` — denormalized for scoped queries, matches every other table's tenancy pattern |
| `current_progress_reading` | `INTEGER` | NULL | — | latest reading for the tracked metric, minor-unit-safe integer (matches `goal.progress_value` convention — no floats). Populated by the refresh job from the ME's active-goal `progress_event`/`goal.progress_value` rollup. **Satisfies `RequiredContextField.current_progress_reading`** (API-CONTRACT §1.3, hard-required) when non-NULL; also backs the `pace_vs_target`/`performance_trend` `EvidenceSignal`s (API-CONTRACT §1.2) |
| `current_progress_reading_metric` | `TEXT` | NULL | — | which `Metric` enum value the reading is for (a ME with several goals may have several metrics; this names the one used) |
| `current_progress_reading_at` | `TEXT` | NULL | — | `YYYY-MM-DD`, `occurred_on` of the `progress_event` the reading is drawn from |
| `prior_progress_reading` | `INTEGER` | NULL | — | the previous cycle's reading for the same metric, used to compute a trend delta. NULL = no prior cycle yet (new ME, or first refresh) — **this is the field `RequiredContextField.prior_progress_reading` is missing until a second reading exists** (API-CONTRACT §1.3, not hard-required) |
| `prior_progress_reading_at` | `TEXT` | NULL | — | `YYYY-MM-DD` of the prior reading |
| `performance_trend_label` | `TEXT` | NULL | — | e.g. `improving` / `flat` / `declining`; derived at refresh time from `current_progress_reading` vs `prior_progress_reading` movement, not free text. **Presentation-only** — no `RequiredContextField` entry maps to this column; it backs the `performance_trend` `EvidenceSignal`'s `label`/`delta` (API-CONTRACT §1.2) and the Entities trend column, nothing gates on it directly |
| `latest_achievement_summary` | `TEXT` | NULL | — | short human string, e.g. "3 AePS cash-outs, 11 Aug" — derived from the most recent `progress_event`, not independently authored. Presentation-only, like `performance_trend_label` above — completeness gates on `awards` (below), not on this string being present |
| `latest_achievement_at` | `TEXT` | NULL | — | `YYYY-MM-DD`, `occurred_on` of the `progress_event` the summary is drawn from |
| `awards` | `TEXT` | NULL | — | JSON array, e.g. `[{"label":"Gold-tier award","awarded_on":"2026-06-01","source":"system_feed"}]`. **Two distinct populated states, not one:** `NULL` = achievement/award state not yet determined by any refresh (missing); `'[]'` = refreshed and explicitly zero awards/achievements found. **Satisfies `RequiredContextField.achievement_state`** (API-CONTRACT §1.3 — "incl. explicit 'none yet'") when non-NULL, i.e. `'[]'` counts as present. The refresh job (JOB-PIPELINE-CHANGE) must write `'[]'`, never leave the column NULL, once it has actually checked for awards — see §4. JSON not normalized: small, always read as a unit for the evidence chip row, never filtered/joined on (contrast with `me_tag`, which *is* filtered — data-model.md §1.2) |
| `context_completeness_score` | `INTEGER` | NOT NULL | `0` | numerator — how many required fields (config-defined, `agent/config.js`) are currently populated |
| `context_completeness_total` | `INTEGER` | NOT NULL | `0` | denominator — size of the required-field set at last evaluation; stored (not recomputed from live config on every read) so a completeness meter reflects what the *plan* was actually gated against, even if the required set changes later (ARCH-CHANGE §5 "no retro-rewrite of history") |
| `context_completeness_missing` | `TEXT` | NULL | — | JSON array of missing required field keys, using the `RequiredContextField` enum verbatim (API-CONTRACT-CHANGE §1.3 — see §4.1/§4.2 below), e.g. `["prior_progress_reading","achievement_state"]` — drives the Entities meter's expand list and the `ContextGateBanner` (DESIGN-CHANGE §5) without recomputing |
| `context_refreshed_at` | `INTEGER` | NULL | — | epoch ms; NULL = never refreshed (fresh install / new ME) — badge renders "—" per ARCH-CHANGE §3 empty/first-run |
| `context_refresh_status` | `TEXT` | NOT NULL | `'never_run'` | `CHECK IN ('never_run','ok','partial','failed')` — `partial`/`failed` keep the *previous* field values (ARCH-CHANGE §3 "keeps its last-known values … never a blank that masquerades as fresh") |
| `context_refresh_source` | `TEXT` | NOT NULL | `'in_app'` | `CHECK IN ('in_app','system_feed')` — which upstream the last successful refresh used (ARCH-CHANGE §2: `system_feed` is a named seam, not built here, but the column exists so a future adapter has somewhere to record itself without another migration) |
| `context_refresh_error` | `TEXT` | NULL | — | last error detail when `context_refresh_status IN ('partial','failed')`; NULL otherwise |
| `created_at` | `INTEGER` | NOT NULL | — | epoch ms, row-creation (first refresh attempt for this ME) |
| `updated_at` | `INTEGER` | NOT NULL | — | epoch ms, bumped on every upsert |

**Indexes**

```sql
CREATE INDEX ix_me_context_snapshot_business_refreshed
  ON me_context_snapshot (business_id, context_refreshed_at);
CREATE INDEX ix_me_context_snapshot_business_completeness
  ON me_context_snapshot (business_id, context_completeness_score, context_completeness_total);
```

The first supports the Dashboard "Context freshness" KPI (% refreshed within cadence) and
the Entities Freshness column; the second supports the "Blocked on incomplete context" KPI
and Entities Context column — both are `business_id`-scoped aggregate queries, matching the
existing `ix_goal_business_status`-style composite-index convention (0002 §12).

**Why not columns directly on `micro_entrepreneur`:** `micro_entrepreneur` is the
bulk-imported, business-authored profile (data-model.md §4.2 row contract); this data is
platform-derived and refreshed on a job cadence, not partner-authored. Keeping it in a
separate 1:1 table means a bulk re-upload of `micro_entrepreneurs.csv` can never
accidentally clobber refreshed context (and vice versa) — same separation-of-authorship
reasoning `goal.progress_value` vs `progress_event` already uses (data-model.md §2.2), and
it keeps `micro_entrepreneur`'s existing `SELECT *` callers (sqliteDataStore.js:95)
untouched: no new NULL-able columns land in a row shape every existing reader already
assumes it fully understands.

---

## 2. `context_refresh_run` — job/run history

Append-only, one row per scheduler tick, business-scoped refresh, or single-ME "Run now"
(ARCH-CHANGE §3, Settings §6.1 run history rows). Carries **`scope`** so the three trigger
shapes API-CONTRACT-CHANGE §2.2 accepts (`platform` / `business` / `micro_entrepreneur`)
persist as three distinguishable row shapes, not one ambiguous `business_id`-only row.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `TEXT` | NOT NULL | — | **PK** |
| `scope` | `TEXT` | NOT NULL | — | `CHECK IN ('platform','business','micro_entrepreneur')` — mirrors `agent_feedback.scope` (0002 §8) |
| `business_id` | `TEXT` | NULL | — | `REFERENCES business(id)`; NULL only when `scope='platform'` (mirrors `daily_plan_export.business_id` nullable pattern, data-model.md §1.10); NOT NULL for `business`/`micro_entrepreneur` scope, enforced by the table CHECK below, not just app code |
| `micro_entrepreneur_id` | `TEXT` | NULL | — | `REFERENCES micro_entrepreneur(id)`; NOT NULL iff `scope='micro_entrepreneur'`, enforced by the same CHECK — this is the field API-CONTRACT §2.2's request/response round-trips for a single-ME "Run now" and was previously undroppable from storage |
| `trigger` | `TEXT` | NOT NULL | — | `CHECK IN ('scheduled','manual')` |
| `started_at` | `INTEGER` | NOT NULL | — | epoch ms |
| `finished_at` | `INTEGER` | NULL | — | epoch ms; NULL while running (drives the "Run now" disabled-while-running state, ARCH-CHANGE §3 overlap guard); serialized to wire `completed_at` (API-CONTRACT §2.2/§2.3) by the settings/agent controller, same epoch-ms→ISO8601 mapping every other timestamp column already gets — no schema change needed for that rename |
| `status` | `TEXT` | NOT NULL | `'running'` | `CHECK IN ('running','succeeded','partial','failed')` |
| `refreshed_count` | `INTEGER` | NOT NULL | `0` | tally |
| `unchanged_count` | `INTEGER` | NOT NULL | `0` | tally |
| `failed_count` | `INTEGER` | NOT NULL | `0` | tally |
| `failed_me_ids` | `TEXT` | NULL | — | JSON array of ME ids that failed this run — backs Settings' "failed row links to the partners it couldn't refresh" (DESIGN-CHANGE §6.1); serialized to wire `failed_micro_entrepreneur_ids` (API-CONTRACT §2.2/§2.3), same controller-level rename as `finished_at` above |
| `triggered_by` | `TEXT` | NULL | — | operator/admin user id when `trigger='manual'`; NULL for `scheduled` |
| `created_at` | `INTEGER` | NOT NULL | — | epoch ms |

**Table-level CHECK** (mirrors `agent_feedback`'s scope↔FK constraint exactly, 0002 §8):

```sql
CHECK (
  (scope = 'platform' AND business_id IS NULL AND micro_entrepreneur_id IS NULL) OR
  (scope = 'business' AND business_id IS NOT NULL AND micro_entrepreneur_id IS NULL) OR
  (scope = 'micro_entrepreneur' AND business_id IS NOT NULL AND micro_entrepreneur_id IS NOT NULL)
)
```

This is what makes the wire shape derivable from storage: `scope='micro_entrepreneur'`
always carries the one ME it ran for, `scope='business'` always carries the business and
never an ME, `scope='platform'` carries neither — no app-code inference needed to tell a
single-ME "Run now" apart from a business-wide refresh when reading the row back.

**Indexes**

```sql
CREATE INDEX ix_context_refresh_run_scope_business_started
  ON context_refresh_run (scope, business_id, started_at DESC);
```

Replaces the single `(business_id, started_at DESC)` index from Revision 1 — `scope` leads
because both real read paths filter on it first: `GET /settings/context-refresh`'s
`last_run`/`recent_runs` (API-CONTRACT §2.3, "platform-wide shape, no Business scoping")
filters `scope='platform'`, and the overlap guard (`getActiveContextRefreshRun(scope)`,
JOB-PIPELINE-CHANGE) checks for an in-flight run *of a given scope* before checking
`business_id`. `(business_id, started_at DESC)` alone could not answer "is there an active
platform-wide run" without a full scan, since those rows all share `business_id IS NULL`
and would need `scope` to be found efficiently in the first place.

No index on `micro_entrepreneur_id` alone: no read path lists a single ME's refresh
history independently of its business — the Entities drawer reads freshness from
`me_context_snapshot.context_refreshed_at`/`context_refresh_status` (§1), not by querying
`context_refresh_run` per ME.

**No FK from `me_context_snapshot` to `context_refresh_run`.** A single run touches many
MEs and `me_context_snapshot` is a 1:1 current-state table, not a log — linking them would
force `me_context_snapshot` to carry a `last_run_id` that changes on every refresh for no
reader (nothing joins "this ME's current snapshot" back to "the run that produced it"; the
run's own tally + `failed_me_ids` is sufficient for the Settings history view).

---

## 3. Plan rationale — citations on `agent_plan` and `nudge`

### 3.1 `agent_plan` — additive columns

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `grounded_in` | `TEXT` | NULL | — | JSON array of evidence chips, e.g. `[{"glyph":"📈","label":"Sales trend +12% MoM","source_field":"current_progress_reading"}]`. `source_field` names an `me_context_snapshot`/`micro_entrepreneur` column (§1), distinct from the `RequiredContextField` enum keys used in `context_completeness_missing` (§4) — a citation points at *where the number came from*, completeness points at *which required field it satisfies*; `current_progress_reading` happens to be spelled the same in both because that column and that field are the same concept, but e.g. a `location` citation's `source_field` would be `geo_state` or `geo_city`, not `location`. NULL/`[]` on old rows and on any plan the composer didn't ground (ARCH-CHANGE §4 backward-safe: `RationaleCard` already falls back to plain body) |
| `is_generic_fallback` | `INTEGER` | NOT NULL | `0` | `CHECK IN (0,1)` — `1` when the completeness gate routed to a generic, segment-level plan (ARCH-CHANGE §5). Default `0` means every existing row is correctly "not generic" with no backfill needed |

`grounded_in` is intentionally **not** normalized into a side table (ARCH-CHANGE §9 open
question, resolved here): a plan has at most a handful of chips, they're always rendered
together as one "Grounded in" row (DESIGN-CHANGE §6.2), and nothing filters/sorts plans by
*which* signal was cited — the access pattern is "read the whole array with the plan,"
which is exactly what a JSON column optimizes for. `agent_plan` already stores `rationale`
as unstructured `TEXT`; `grounded_in` is the structured sibling of that same field.

### 3.2 `nudge` — additive column

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `cited_signal` | `TEXT` | NULL | — | JSON object, one evidence chip: `{"glyph":"🏆","label":"Gold-tier award","source_field":"awards"}`. NULL when the nudge's `why` isn't grounded in a snapshot signal (including every pre-existing row) |

`nudge` already has `why_progress_event_id` (0002 §7) linking a nudge's reasoning to a
specific achievement row. `cited_signal` is the analogous pointer into the *context*
signal space (performance trend / tier / awards / location / tenure) rather than a single
`progress_event`; the two are complementary, not overlapping — a nudge can cite a
`progress_event` fact and a context-tier signal at once, which is exactly the "individual
+ current" story ARCH-CHANGE §0 describes.

### 3.3 `context_incomplete` — reason, not a new column

The completeness gate's **block** outcome writes a `failed` plan the same way every other
gate rejection does today: no `agent_plan.withheld_reason` column exists — it's derived at
read time from the `rationale` text via `deriveWithheldReason()` (`sqliteDataStore.js`
`WITHHELD_REASON_RE`, matching a `(reason_token)` pattern in the rationale string). This
change adds **one token** to that existing regex vocabulary:

```js
// sqliteDataStore.js — WITHHELD_REASON_TOKENS, additive
const WITHHELD_REASON_TOKENS = [
  'fatigue_cap', 'no_consent', 'quiet_hours', 'goal_already_achieved',
  'operator_suppressed', 'missing_contact', 'provider_not_configured',
  'reasoning_unavailable',
  'context_incomplete',   // NEW — planner writes "(context_incomplete)" into rationale
];
```

No schema change for this — it's a code-only addition to an existing derivation function,
called out here because it's part of the same "how does 'blocked' get represented"
question the other two changes answer with real columns. Kept **out** of
`CANONICAL_WITHHELD_REASONS` / `nudge.withheld_reason`'s CHECK, matching how
`provider_not_configured`/`reasoning_unavailable` are already handled: it's a *plan-level*
block, no `nudge` row is ever written for it, so the `nudge.withheld_reason` enum (a
per-nudge concept) is correctly never asked to widen.

---

## 4. Completeness tracking — reuses `me_context_snapshot`, no new table

Feature 3 (the gate) reads `context_completeness_score` / `_total` / `_missing` from
`me_context_snapshot` (§1) — the same row Feature 1's refresh job writes. No separate
"completeness" table: the ARCH-CHANGE §5 `domain/completeness.js` function's output *is*
those three columns, computed once per refresh (or once per re-plan if the required-field
set changed) and persisted so the gate, the Entities meter, and the Dashboard KPI all read
the identical stored number (ARCH-CHANGE §5 "no double-counting: one number everywhere" —
enforced here by having exactly one place it's written).

**Required-field set is config, not schema**, owned by `agent/config.js`
(business-configurable, per ARCH-CHANGE §5 / JOB-PIPELINE-CHANGE §3.2) — this schema
supports any subset of `micro_entrepreneur` + `me_context_snapshot` fields being named
without a further migration, since `context_completeness_missing` stores field **keys** as
strings, not FKs. The exact pass threshold remains a product decision (ARCH-CHANGE §5
non-goal). But the **key vocabulary itself is not free text** — it is the
`RequiredContextField` enum already committed in API-CONTRACT-CHANGE §1.3 and reused
verbatim by JOB-PIPELINE-CHANGE §3.2, because `completeness.check()`'s `missing[]` output
is stored **verbatim** in `context_completeness_missing` and echoed as-is on the wire
(API-CONTRACT §1.4: "clients never compute it themselves"). §4.1 reproduces that enum
so this document doesn't drift from it, and §4.2 gives the storage→enum mapping —
i.e. for each key, exactly which column(s) `completeness.check()` reads and what "present"
means for that column.

### 4.1 `RequiredContextField` enum (reproduced verbatim from API-CONTRACT-CHANGE §1.3 /
JOB-PIPELINE-CHANGE §3.2 — not redefined here, only cited)

| Field key | Hard-required |
|---|---|
| `contactable_channel` | **yes** |
| `location` | no |
| `tier` | no |
| `tenure_start` | no |
| `current_progress_reading` | **yes** |
| `prior_progress_reading` | no |
| `achievement_state` | no |
| `channel_preference_or_quiet_hours` | no |

Illustrative default threshold: 6 of 8, with the two hard-required fields always required
regardless of count (API-CONTRACT §1.3, JOB-PIPELINE-CHANGE §3.2). `context_completeness_missing`
JSON arrays use exactly these eight strings, e.g. `["prior_progress_reading","achievement_state"]`
— never `performance_trend_label`, `awards`, or any other storage-column name.

### 4.2 Storage → enum mapping

`domain/completeness.js`'s `check(snapshot, me, requiredSet, threshold)` (JOB-PIPELINE-CHANGE
§3.1) reads only `me_context_snapshot` (`snapshot`, §1) and `micro_entrepreneur` (`me`,
already-shipped table) — no other table. This is where each enum key resolves to a column:

| `RequiredContextField` key | Reads | "Present" when |
|---|---|---|
| `contactable_channel` | `micro_entrepreneur.phone_e164`+`sms_opt_in`/`whatsapp_opt_in`/`call_opt_in`, `micro_entrepreneur.email`+`email_opt_in` | at least one contact value is non-NULL **and** its matching opt-in flag is `1` |
| `location` | `micro_entrepreneur.geo_state`, `micro_entrepreneur.geo_city` | either is non-NULL |
| `tier` | `micro_entrepreneur.tier` | non-NULL |
| `tenure_start` | `micro_entrepreneur.tenure_start` | non-NULL |
| `current_progress_reading` | `me_context_snapshot.current_progress_reading` (§1) | non-NULL |
| `prior_progress_reading` | `me_context_snapshot.prior_progress_reading` (§1) | non-NULL |
| `achievement_state` | `me_context_snapshot.awards` (§1) | non-NULL (`'[]'` counts as present — "explicit none yet") |
| `channel_preference_or_quiet_hours` | `micro_entrepreneur.preferred_channel`, `micro_entrepreneur.quiet_hours` | either is non-NULL |

Six of the eight keys resolve to `micro_entrepreneur` columns that already exist and ship
today (`db/migrations/0002_entities_goals.sql`) — no migration needed for those. Only the two
progress-reading keys and the achievement-state key need new `me_context_snapshot` storage,
and `achievement_state` reuses the `awards` column §1 already defines for the evidence-chip
UI rather than adding a dedicated column — one column, two jobs (evidence-chip content and
completeness signal), because both jobs need the identical NULL-vs-`[]` distinction.

---

## 5. Forward migration — `db/migrations/0009_context_refresh.sql` (outline)

```sql
-- 0009_context_refresh.sql — refreshed ME context snapshot, refresh-run history, and
-- plan/nudge rationale-citation columns for context-grounded planning.
-- Additive only: no existing table is altered in place except two ALTER TABLE ADD COLUMN
-- statements (SQLite supports nullable/defaulted ADD COLUMN without a table rebuild).
-- Source of truth: docs/product/changes/DATA-MODEL-CHANGE.md.

CREATE TABLE me_context_snapshot (
  micro_entrepreneur_id           TEXT PRIMARY KEY REFERENCES micro_entrepreneur(id),
  business_id                     TEXT NOT NULL REFERENCES business(id),
  current_progress_reading        INTEGER,
  current_progress_reading_metric TEXT,
  current_progress_reading_at     TEXT,
  prior_progress_reading          INTEGER,
  prior_progress_reading_at       TEXT,
  performance_trend_label         TEXT,
  latest_achievement_summary      TEXT,
  latest_achievement_at           TEXT,
  awards                          TEXT,
  context_completeness_score    INTEGER NOT NULL DEFAULT 0,
  context_completeness_total    INTEGER NOT NULL DEFAULT 0,
  context_completeness_missing  TEXT,
  context_refreshed_at          INTEGER,
  context_refresh_status        TEXT NOT NULL DEFAULT 'never_run'
                                   CHECK (context_refresh_status IN ('never_run','ok','partial','failed')),
  context_refresh_source        TEXT NOT NULL DEFAULT 'in_app'
                                   CHECK (context_refresh_source IN ('in_app','system_feed')),
  context_refresh_error         TEXT,
  created_at                    INTEGER NOT NULL,
  updated_at                    INTEGER NOT NULL
);

CREATE INDEX ix_me_context_snapshot_business_refreshed
  ON me_context_snapshot (business_id, context_refreshed_at);
CREATE INDEX ix_me_context_snapshot_business_completeness
  ON me_context_snapshot (business_id, context_completeness_score, context_completeness_total);

CREATE TABLE context_refresh_run (
  id                     TEXT PRIMARY KEY,
  scope                  TEXT NOT NULL CHECK (scope IN ('platform','business','micro_entrepreneur')),
  business_id            TEXT REFERENCES business(id),
  micro_entrepreneur_id  TEXT REFERENCES micro_entrepreneur(id),
  trigger                TEXT NOT NULL CHECK (trigger IN ('scheduled','manual')),
  started_at             INTEGER NOT NULL,
  finished_at            INTEGER,
  status                 TEXT NOT NULL DEFAULT 'running'
                            CHECK (status IN ('running','succeeded','partial','failed')),
  refreshed_count        INTEGER NOT NULL DEFAULT 0,
  unchanged_count        INTEGER NOT NULL DEFAULT 0,
  failed_count           INTEGER NOT NULL DEFAULT 0,
  failed_me_ids          TEXT,
  triggered_by           TEXT,
  created_at             INTEGER NOT NULL,
  CHECK (
    (scope = 'platform' AND business_id IS NULL AND micro_entrepreneur_id IS NULL) OR
    (scope = 'business' AND business_id IS NOT NULL AND micro_entrepreneur_id IS NULL) OR
    (scope = 'micro_entrepreneur' AND business_id IS NOT NULL AND micro_entrepreneur_id IS NOT NULL)
  )
);

CREATE INDEX ix_context_refresh_run_scope_business_started
  ON context_refresh_run (scope, business_id, started_at DESC);

ALTER TABLE agent_plan ADD COLUMN grounded_in TEXT;
ALTER TABLE agent_plan ADD COLUMN is_generic_fallback INTEGER NOT NULL DEFAULT 0
  CHECK (is_generic_fallback IN (0,1));

ALTER TABLE nudge ADD COLUMN cited_signal TEXT;

-- Backfill: none required (see docs/product/changes/DATA-MODEL-CHANGE.md §6) — new tables start empty,
-- new columns default NULL/0, which is exactly "no snapshot yet / not grounded / not
-- generic" for every pre-existing row.
```

**Numbering note:** `0009` follows the existing sequence (`0001`…`0008`); confirm no other
in-flight branch has also claimed `0009` before merging (per the numbered-migration
capability's "never edit a shipped file" rule — a collision means renumbering the newer
one, not editing the older).

---

## 6. Rollback outline

```sql
-- 0009_context_refresh_rollback.sql (manual/ops use — this app's migration runner is
-- forward-only per existing convention; 0001-0008 have no paired rollback files either).

DROP INDEX IF EXISTS ix_context_refresh_run_scope_business_started;
DROP TABLE IF EXISTS context_refresh_run;

DROP INDEX IF EXISTS ix_me_context_snapshot_business_completeness;
DROP INDEX IF EXISTS ix_me_context_snapshot_business_refreshed;
DROP TABLE IF EXISTS me_context_snapshot;

-- SQLite cannot DROP COLUMN with a CHECK constraint attached in older SQLite versions;
-- if the running SQLite supports DROP COLUMN (3.35+), the three ALTERs below suffice.
-- Otherwise fall back to the rebuild pattern 0007 already uses (create *_new, copy the
-- columns you keep, drop, rename) for agent_plan and nudge specifically.
ALTER TABLE nudge DROP COLUMN cited_signal;
ALTER TABLE agent_plan DROP COLUMN is_generic_fallback;
ALTER TABLE agent_plan DROP COLUMN grounded_in;
```

Rollback is safe at any time before or after backfill because nothing downstream is
required to exist — the engine/planner treat a missing snapshot or NULL citation columns
as "not yet refreshed / not grounded," which is also their pre-migration behavior
(ARCH-CHANGE §7 backward-compat: "an install with an empty snapshot table … behaves
exactly as today"). Rolling back after the app has been running with this schema for a
while **does** lose accumulated snapshot/run-history data and any persisted citations —
call this out to whoever runs the rollback; it is a data-loss operation, not merely a
schema reversal.

---

## 7. Backfill

**None required for existing rows to remain correct.** Specifically:

- `me_context_snapshot`: no row exists for any pre-existing ME until the first refresh run
  processes it. Readers must treat "no row" identically to "never refreshed" (`—` badge,
  `context_completeness_score/total = 0/0`). This is a **required reader contract**, not a
  migration step — call out to the F1/F3 implementers: `LEFT JOIN` or a missing-row
  fallback, not an inner join that would silently exclude un-refreshed MEs from Entities/
  Dashboard listings.
- `agent_plan.grounded_in` / `is_generic_fallback`, `nudge.cited_signal`: defaults (`NULL`
  / `0` / `NULL`) are the exactly-correct historical values — every plan generated before
  this ships was, definitionally, not grounded-with-citations and not a labelled generic
  fallback. No UPDATE statement needed.
- **Optional, not required:** a first-run pass that immediately schedules a
  `context_refresh_run` for every active ME right after migration, so the completeness
  meter and freshness badges populate on day one instead of showing "—" until the first
  scheduled cadence tick. This is an *operational* step (ARCH-CHANGE's `contextRefreshJob`
  "Run now" path, run manually once post-deploy), not a data migration — no SQL required,
  and out of scope for this document.
- **Job-pipeline contract, not a migration step:** the refresh job (JOB-PIPELINE-CHANGE)
  must write `awards='[]'` (not leave it `NULL`) once it has actually checked for
  awards/achievements for a given ME, even when it finds none — `NULL` and `'[]'` are the
  two distinct states §1/§4.2 depend on to tell "not yet checked" (missing, counts against
  `achievement_state`) apart from "checked, found none" (present). A refresh implementation
  that only ever writes `awards` when there's something to write would silently make
  `achievement_state` permanently missing for every ME with zero awards — flagging this to
  the F1 job implementer since it's a behavioral contract this schema depends on, not
  something a CHECK constraint can enforce.

---

## 8. Impact on existing queries

- **`SELECT * FROM micro_entrepreneur …`** (`sqliteDataStore.js:95` and every other
  `micro_entrepreneur` reader) — **unaffected**. No column added to that table; context
  lives in the new sibling table and callers that want it must explicitly join/query
  `me_context_snapshot`.
- **`SELECT * FROM agent_plan …` / `SELECT * FROM nudge …`** (plan/nudge reads throughout
  `sqliteDataStore.js`) — **unaffected in shape**, since `SELECT *` picks up the new
  columns automatically as extra keys on the returned row; existing code that
  destructures named fields (not `*`) simply ignores the new columns until updated to
  read them. No query needs to change for old behavior to keep working — this is the
  "additive column, nullable/defaulted" guarantee.
- **`attachDerived()` / `deriveWithheldReason()`** (§3.3) — the regex gains one
  alternative; every previously-matched token still matches identically, so `parked`/
  `failed` plans with pre-existing reasons derive the same value as before.
- **Dashboard/Entities aggregate queries** (new, not existing) — the two new indexes
  (§1, §2) are sized for the KPI/meter queries F1/F3 introduce; no existing index is
  dropped or altered, so no existing query plan changes.
- **`POST /agent/context-refresh` response / `GET /settings/context-refresh` `last_run`/
  `recent_runs`** (API-CONTRACT-CHANGE §2.2/§2.3, new endpoints, not existing queries) —
  now directly answerable from stored columns: `scope` and `micro_entrepreneur_id` (§2)
  round-trip as-is, `finished_at`→`completed_at` and `failed_me_ids`→
  `failed_micro_entrepreneur_ids` are the controller's existing epoch-ms/JSON-array→wire
  mapping (same pattern as `context_refreshed_at`'s epoch-ms→ISO8601 conversion), not a new
  kind of translation. Before this revision, a single-ME "Run now" and a business-wide
  refresh were indistinguishable in storage — this was the gap Development flagged.
- **`ux_agent_plan_current_per_goal`, `ix_agent_plan_business_status_current`, etc.**
  (0002 §12) — untouched; the new `agent_plan` columns aren't part of any existing index
  and don't need to be (nothing filters plans by `is_generic_fallback` in a hot path this
  change introduces — the Dashboard's "Generic" slice is a small-cardinality count over an
  already business+status-scoped set, per `PlanStatusTotalsStrip`'s existing aggregation
  pattern).
- **Bulk-upload row contracts** (data-model.md §4) — untouched. `micro_entrepreneurs.csv`
  still maps 1:1 to `micro_entrepreneur` columns only; none of the new context fields are
  bulk-importable (they're job-refreshed, per §1's "why not columns directly on
  `micro_entrepreneur`" reasoning), so the importer needs no schema-awareness change.
- **`daily-plan.v1` `.md` export** — untouched (ARCH-CHANGE §4 "export stays
  presentation-free"); `DailyPlanExport`/exporter code never reads the new columns.

---

## 9. Traceability to ARCH-CHANGE

| ARCH-CHANGE deferred item (§9) | Resolved here |
|---|---|
| `me_context_snapshot` | §1 |
| `context_refresh_run` | §2 |
| `context_refresh_run.scope` / `.micro_entrepreneur_id` (API-CONTRACT §2.2/§2.3 run-object shape) | §2 — added in Revision 2 per Development review |
| `agent_plan.grounded_in` | §3.1 |
| `nudge.cited_signal` | §3.2 |
| `is_generic_fallback` | §3.1 |
| `context_incomplete` reason | §3.3 (code-only, no column) |
| Required-field set / threshold (still product-owned) | §4 — schema supports any config, doesn't fix the set |
| `RequiredContextField` vocabulary alignment with API-CONTRACT §1.3 / JOB-PIPELINE §3.2 | §4.1/§4.2 — added in Revision 3 per Development review |

---

## STATUS

- **Proven:** Read `docs/product/changes/ARCH-CHANGE.md` in full, `docs/product/changes/DESIGN-CHANGE.md` §1.4–§6 (the
  specific completeness/evidence/freshness UI this schema must back), `docs/architecture/data-model.md`
  (logical model + conventions), and the physical schema in `db/migrations/0001_init.sql`,
  `0002_entities_goals.sql`, `0005_app_settings.sql`, `0007_user_roles_status.sql` (for the
  SQLite rebuild-vs-ALTER convention), plus `apps/server/src/agent/ports/sqliteDataStore.js`
  (confirmed `agent_plan.withheld_reason` is derived from `rationale` text via
  `deriveWithheldReason()`/`WITHHELD_REASON_RE`, not a stored column — the exact mechanism
  §3.3 extends) and `apps/server/src/agent/domain/gate.js` (confirmed the first-true-wins
  decision/reason shape a `context_incomplete` branch would emit). Authored
  `docs/product/changes/DATA-MODEL-CHANGE.md` defining one additive migration (`0009_context_refresh.sql`):
  two new tables, two new `agent_plan` columns, one new `nudge` column, with types,
  nullability, defaults, indexes, forward + rollback SQL outlines, backfill notes, and
  impact on existing queries.
  **Revision 2:** re-read `docs/product/changes/API-CONTRACT-CHANGE.md` §2.2 (`POST /agent/context-refresh`
  request/response shape, `scope`/`micro_entrepreneur_id`/`failed_micro_entrepreneur_ids`
  fields) and §2.3 (`GET /settings/context-refresh` `last_run`/`recent_runs` shape), and
  `docs/product/changes/JOB-PIPELINE-CHANGE.md` (`getActiveContextRefreshRun(scope)` overlap guard, T6/T7),
  confirmed `agent_feedback`'s existing `scope` + nullable-FK + table-CHECK pattern
  (`db/migrations/0002_entities_goals.sql:269–295`) as the precedent to reuse rather than
  invent a new shape, and added `scope`/`micro_entrepreneur_id` columns plus a mirrored
  CHECK constraint to `context_refresh_run` (§2), updating its index and the forward/
  rollback SQL outlines (§5/§6) and the impact-on-existing-queries note (§8) accordingly.
  **Revision 3:** re-read `docs/product/changes/API-CONTRACT-CHANGE.md` §1.2 (`EvidenceSignal` enum, its
  "Derived from"/"Counts toward completeness" columns) and §1.3 (`RequiredContextField`
  enum, hard-required flags, `ContextCompleteness` object) and
  `docs/product/changes/JOB-PIPELINE-CHANGE.md` §3.1–§3.2 (`completeness.check(snapshot, me, requiredSet,
  threshold)` reads only `me_context_snapshot` + `micro_entrepreneur`, no other table) and
  confirmed the existing `micro_entrepreneur` columns (`phone_e164`/`email`+opt-in flags,
  `geo_state`/`geo_city`, `tier`, `tenure_start`, `preferred_channel`/`quiet_hours`,
  `db/migrations/0002_entities_goals.sql:52-77`) against the six non-progress-reading enum
  keys. Replaced §1's `performance_trend_pct`/`performance_trend_metric` columns with
  `current_progress_reading`/`current_progress_reading_metric`/`current_progress_reading_at`
  and `prior_progress_reading`/`prior_progress_reading_at` (matching the enum's split of
  performance into current/prior readings), kept `performance_trend_label` as a
  presentation-only derived column with no enum key of its own, defined `awards`'
  NULL-vs-`'[]'` distinction as the storage for `achievement_state` ("incl. explicit 'none
  yet'"), added §4.1 (the enum reproduced verbatim) and §4.2 (the storage→enum mapping
  table Development asked for), and updated the forward migration SQL (§5), the
  `context_completeness_missing`/`grounded_in` example values (§1, §3.1), the backfill
  section (§7 — added the `awards='[]'` job-pipeline contract note), and the traceability
  table (§9) accordingly.
- **Unproven:** No migration file was created or run against a real database; no query was
  executed or EXPLAIN QUERY PLAN'd; index choices are reasoned from the existing
  `ix_goal_business_status`-style convention and DESIGN-CHANGE's stated read patterns, not
  measured. The 6-of-8 pass threshold and the two hard-required flags are cited from
  API-CONTRACT §1.3/JOB-PIPELINE §3.2, not independently re-derived — this document treats
  them as already-agreed-elsewhere and only adds the storage mapping. The `contactable_channel`
  "present" rule in §4.2 (any one of phone/email non-NULL **and** its opt-in flag `=1`) is
  this document's own inference from `micro_entrepreneur`'s existing opt-in columns, not
  confirmed against `domain/completeness.js`'s actual (not-yet-written) implementation —
  flagging it as the one mapping row most likely to need a one-line tweak once that function
  is coded, though it would not require a migration either way since it reads existing
  columns.
- **Open questions:** (1) Exact pass threshold and whether it's ever business-configurable
  vs. platform-fixed (product-owned, ARCH-CHANGE §5 non-goal — this doc leaves it fully
  config-driven so the answer needs no further migration). (2) Whether
  `me_context_snapshot.awards`/`performance_trend_*` will eventually need the `system_feed`
  upstream adapter (ARCH-CHANGE §2 named seam, deferred); if so,
  `context_refresh_source='system_feed'` is already a valid value with nothing further to
  add here. (3) Whether a first-run backfill "Run now" pass (§7) is triggered automatically
  post-deploy or left to an operator — an operational/rollout decision, not a schema one.
  (4) Whether `GET /settings/context-refresh`'s `recent_runs` is meant to show
  `scope='platform'` runs only, or all scopes — the new `(scope, business_id, started_at
  DESC)` index (§2) serves either query equally well, so this is a controller-level filter
  decision, not a schema one. (5) Whether `contactable_channel`'s exact opt-in logic (§4.2)
  should also require `micro_entrepreneur.status='active'`, or treat any opted-in channel as
  contactable regardless of ME status — an implementation detail for whoever writes
  `domain/completeness.js`, not a schema question, since either reading is answerable from
  the same existing columns.
