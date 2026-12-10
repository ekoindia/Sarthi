# Functional Specification — Goal-Based Agent Builder Platform

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Derived from:** `docs/product/prd.md` (PRD v1, same date)
**Scope note:** This document specifies features, flows, forms, bulk-upload contracts,
and acceptance criteria at the product/behavior level. It is intentionally independent
of `docs/architecture/data-model.md` — no physical schema, table, column type, or storage decision is
defined here. Field lists below are *functional* field definitions (what the user
enters/sees and how it's validated), not a database schema. Screen-level visual design
follows the design tokens noted in §0 but this document does not lay out screens pixel
by pixel.

---

## 0. Conventions used in this document

- **Field tables** — every manual form and every bulk-upload template is specified as a
  table of fields/columns with: name, type, required?, validation rule, notes.
- **IDs** — every object has a business-facing human-readable code (e.g. Micro-entrepreneur
  code, Product code) in addition to any internal identifier, because bulk-upload files
  and CSV re-uploads need a stable, human-typeable key to upsert against. Exact ID format
  is a design/build decision; this spec only requires that one exists and is unique
  within its scope.
- **Upsert key** — for every bulk-upload template, the column(s) marked **(upsert key)**
  are what the platform uses to decide "update existing record" vs. "create new record."
- **Status semantics** — "Active/Inactive" (or equivalent) is used instead of hard delete
  wherever an object may have downstream dependents (per PRD §4), so history and
  in-flight agent plans are never silently orphaned.
- **Roles referenced** — `Platform Operator` and `Business Admin`, as defined in PRD §2.
  A full permissions matrix is in §9.
- **Design language** — screens implementing this spec use the Eko Factory Design
  Language tokens (brand `#e5670f`, neutrals, semantic status colors for
  verified/running/parked/failed, IBM Plex Sans/Mono, 8px spacing scale) supplied
  alongside this spec. Status-colored chips (verified/running/parked/failed — §7, §8)
  must use the semantic tokens, not ad hoc colors.

---

## 1. Businesses Management

### 1.1 Feature list
- Create, view, edit, deactivate a Business (no hard delete — see 1.5).
- Bulk upload of Businesses (create + update).
- Business detail view: profile fields, counts of owned Micro-entrepreneurs/Products/
  Goals, activation status, audit trail (who created/edited/deactivated, when).
- Business list view: searchable/filterable (by status, by name), sortable.
- Restriction: only Platform Operator can create, edit core identity fields, or
  deactivate a Business. Business Admins can view/edit only their own business's
  non-identity profile fields (see field table below for which fields are Operator-only).

### 1.2 Primary user flow — manual create (Platform Operator)
1. Operator navigates to Businesses → "New Business."
2. Operator fills the manual create form (§1.3).
3. On submit, platform validates fields client-side (required, format) and
   server-side (uniqueness of Business Code).
4. On success: Business is created in `Active` status; Operator is redirected to the
   Business detail page; an audit entry is recorded (`created_by`, `created_at`).
5. On validation failure: form re-renders with field-level error messages; no partial
   record is created.
6. Operator assigns at least one Business Admin (by email/user lookup) before or
   immediately after creation — a Business with zero admins is allowed to exist
   (e.g. mid-onboarding) but is flagged in the Businesses list as "No admin assigned."

### 1.3 Manual edit form — field detail

| Field | Type | Required | Editable by | Validation | Notes |
|---|---|---|---|---|---|
| Business Code | short text | Yes | Operator only, immutable after create | Unique platform-wide; alphanumeric + hyphen/underscore; 3–32 chars | Used as the upsert key for bulk upload and as the scoping key referenced by all downstream objects |
| Business Name | text | Yes | Operator only | 2–120 chars | Display name shown across dashboard/plans |
| Business Type / Vertical | enum (e.g. AePS, DMT, Trading, Lending, Other) | Yes | Operator only | Must be one of platform-configured vertical values | Used for dashboard segmentation and for reporting on cross-business KPI comparability |
| Status | enum: Active / Inactive | Yes | Operator only | — | Inactive businesses are excluded from new plan generation but retain historical data |
| Default Channels Allowed | multi-select: SMS, WhatsApp, Email, Call | Yes | Operator only | At least one channel selected | Sets the ceiling of channels agents may choose from for this business's partners; a business can disable Call platform-wide even if a partner would otherwise be eligible |
| Nudge Frequency Cap | integer (nudges per partner per rolling 7 days) | No (falls back to platform default) | Operator only | 1–20 if set | Enforces PRD §5.2 fatigue control at the business level |
| Business Admin(s) | list of user references | No at create, recommended before go-live | Operator (add/remove); Admin (self-view only) | Each must be a valid platform user | A Business can have multiple admins |
| Timezone | enum (IANA tz) | Yes | Operator only | Valid IANA tz string | Used to define "month" boundaries for Monthly goals (§4) and daily plan cutoff (§8) |
| Notes / Description | long text | No | Operator or own Business Admin | ≤2,000 chars | Internal only, never shown to partners |

### 1.4 Bulk upload — CSV column definitions

Template: `businesses_upload.csv`

| Column | Required | Type | Validation | Upsert behavior |
|---|---|---|---|---|
| `business_code` **(upsert key)** | Yes | string | Matches format rule in §1.3 | Existing code → update matched fields; new code → create |
| `business_name` | Yes | string | 2–120 chars | Overwrites on update |
| `business_type` | Yes | enum | Must match configured vertical list | Overwrites on update |
| `status` | No (defaults `active` on create) | enum: `active`/`inactive` | — | Overwrites on update; deactivating via bulk upload is allowed but flagged for confirmation (see 1.5) |
| `default_channels_allowed` | Yes | pipe-delimited enum list, e.g. `sms\|whatsapp\|email` | Each value in {sms, whatsapp, email, call}; at least one | Full replace of the set on update, not merge |
| `nudge_frequency_cap` | No | integer | 1–20 or blank | Blank on update = leave unchanged (does not clear an existing value — use explicit `0`-is-invalid; must send platform default value to reset) |
| `timezone` | Yes | IANA tz string | Must be valid tz | Overwrites on update |
| `business_admin_emails` | No | pipe-delimited email list | Each a valid email, and (warning, not blocking) ideally an existing platform user | Full replace of admin list on update |
| `notes` | No | string | ≤2,000 chars | Overwrites on update |

**Validation & error handling (applies to all bulk uploads in this document unless noted):**
- File is parsed and validated row-by-row **before** any row is committed ("review step"
  per PRD §4).
- Operator/Admin sees a pre-commit summary: total rows, rows passing validation, rows
  failing validation, and — for rows matching an existing upsert key — a diff preview of
  fields that will change.
- Only rows that pass validation are offered for commit; failing rows are listed with a
  per-row, per-field error reason (e.g. "row 14: `timezone` invalid value `IST`, expected
  IANA identifier like `Asia/Kolkata`").
- Committing is **partial by default**: valid rows commit even if other rows in the same
  file fail (per-record failure surfacing, not all-or-nothing, per PRD §4). The uploader
  may optionally re-download a "failed rows only" CSV, fix, and re-upload.
- Duplicate `business_code` values within the same file are rejected as a file-level
  error before row processing begins (ambiguous upsert target).
- File-level rejection cases (whole file, no rows processed): wrong file type/encoding,
  missing required column headers, empty file.

### 1.5 Deactivation / no hard delete
- Businesses are never hard-deleted through the UI or bulk upload — only deactivated
  (soft-delete via `status = inactive`).
- Deactivating a Business with active Micro-entrepreneurs/Goals requires an explicit
  confirmation step showing the count of dependents that will stop being planned for
  (e.g. "This will stop nudge planning for 4,213 active goals across 1,180 partners.").
- Reactivation is permitted and does not require re-creating downstream data.

### 1.6 Acceptance criteria
- AC1: A Platform Operator can create a Business with all required fields and it appears
  in the Businesses list within the same session, status `Active`.
- AC2: A Business Admin cannot create, edit identity fields of, or deactivate any
  Business, including their own — attempting to do so via UI or API returns a
  permission error and is logged.
- AC3: Uploading a CSV with 100 rows where 5 rows have invalid `timezone` values commits
  the 95 valid rows and returns a per-row error list for the 5 invalid ones; no row is
  silently dropped without an explanation.
- AC4: Re-uploading a CSV containing a `business_code` that already exists updates only
  the columns present/changed and does not create a duplicate Business.
- AC5: Setting `default_channels_allowed` to exclude `call` prevents any agent plan for
  that business's partners from selecting Call as a channel, regardless of partner-level
  preference (validated against §5 agent behavior).
- AC6: Deactivating a Business surfaces the dependent-count confirmation and, once
  confirmed, excludes that business from next-cycle plan generation while preserving its
  historical dashboard data.

---

## 2. Micro-entrepreneurs Management (scoped to a Business)

### 2.1 Feature list
- Create, view, edit, deactivate a Micro-entrepreneur, always scoped to exactly one
  Business (PRD §3).
- Bulk upload scoped to a single Business per file (a business admin uploads only their
  own partners; the Business is implicit from the admin's session, not a free-text
  column, to prevent cross-business mis-scoping).
- Micro-entrepreneur detail view: profile, contact channels + consent, active goals
  summary, achievement history, nudge history (read-only rollup from agent plans/exports).
- List view: searchable/filterable by status, tier/segment attributes, goal status.

### 2.2 Primary user flow — manual create (Business Admin)
1. Business Admin (already scoped to their own Business by login) navigates to
   Micro-entrepreneurs → "New Micro-entrepreneur."
2. Admin fills the form (§2.3). Business is pre-filled/locked to the admin's own
   Business and not editable.
3. On submit: platform validates required fields, contact format, and consent flags.
4. On success: record created `Active`; audit entry recorded; admin may immediately
   proceed to add Goals for this partner (contextual next-step link).
5. On validation failure: field-level errors shown inline; no partial record created.

### 2.3 Manual edit form — field detail

| Field | Type | Required | Validation | Notes |
|---|---|---|---|---|
| Micro-entrepreneur Code | short text | Yes | Unique within Business; immutable after create | Upsert key for bulk upload (scoped to Business) |
| Business | reference | Yes (system-set) | Must equal the acting admin's Business (Operator can override when creating on behalf of a business) | Not user-editable after create |
| Full Name | text | Yes | 2–120 chars | |
| Phone Number | phone | Yes | E.164-normalizable; must be a plausible mobile number for SMS/WhatsApp/Call channels | Primary contact channel |
| Email | email | No (required if `email_consent = true`) | Valid email format | |
| Preferred Language | enum | No (defaults to Business default) | Must be a platform-supported language | Informational for downstream Communication Platform message localization |
| SMS Consent | boolean | Yes | — | Defaults `false` if omitted; agent must not select SMS if `false` |
| WhatsApp Consent | boolean | Yes | — | Same pattern as SMS |
| Email Consent | boolean | Yes | — | Same pattern |
| Call Consent | boolean | Yes | — | Same pattern; combined with Business `default_channels_allowed` and any stricter Call guardrail |
| Tenure (months) | integer | No | ≥0 | Segmentation attribute |
| Geography / Region | text or enum (business-configured) | No | Must match business's configured region list if enum | Segmentation attribute |
| Tier / Segment | enum (business-configured, e.g. Bronze/Silver/Gold) | No | Must match configured tier list | Segmentation attribute; also usable in dashboard filters |
| Status | enum: Active / Inactive | Yes | — | Inactive partners are excluded from new plan generation |
| Notes | long text | No | ≤2,000 chars | Internal only |

### 2.4 Bulk upload — CSV column definitions

Template: `micro_entrepreneurs_upload.csv` (uploaded within a single Business context —
Business is selected once for the whole file via the upload UI, not per-row)

| Column | Required | Type | Validation | Upsert behavior |
|---|---|---|---|---|
| `me_code` **(upsert key, scoped to selected Business)** | Yes | string | Unique within the selected Business | Existing → update; new → create |
| `full_name` | Yes | string | 2–120 chars | Overwrites |
| `phone` | Yes | string | E.164-normalizable | Overwrites |
| `email` | No | string | Valid email format if present | Overwrites; clearing requires an explicit empty value flag (see general rule below) |
| `preferred_language` | No | enum | Must match supported list | Overwrites; blank = leave unchanged on update |
| `sms_consent` / `whatsapp_consent` / `email_consent` / `call_consent` | Yes each | boolean (`true`/`false`) | Must be literal `true`/`false` | Overwrites (full replace, not merge) |
| `tenure_months` | No | integer | ≥0 | Overwrites; blank = leave unchanged |
| `region` | No | string/enum | Must match business's configured list if enforced | Overwrites; blank = leave unchanged |
| `tier` | No | enum | Must match configured tier list | Overwrites; blank = leave unchanged |
| `status` | No (default `active`) | enum: `active`/`inactive` | — | Overwrites |
| `notes` | No | string | ≤2,000 chars | Overwrites |

**General "blank on update" rule (applies to all bulk-upload templates in this
document):** a blank cell for an optional field on an *update* row means "leave existing
value unchanged," not "clear it." To explicitly clear an optional value, the uploader
must use the literal token `__CLEAR__` in that cell. This avoids the common bulk-upload
failure mode where a partially filled re-export accidentally wipes data.

**Error handling specifics for this template:**
- Row-level errors follow the general pattern in §1.4.
- Additional cross-field rule: if `sms_consent=true` but `phone` fails E.164
  normalization, the row fails validation (cannot honor a channel consent without a
  usable contact point for that channel) — same rule applies for `email_consent=true`
  with invalid/missing `email`.
- Deactivating (`status=inactive`) a Micro-entrepreneur via bulk upload who has active
  Goals is allowed but each such row is flagged in the pre-commit summary (not blocked)
  so the admin sees the impact before confirming.

### 2.5 Acceptance criteria
- AC1: A Business Admin can only create/view/edit Micro-entrepreneurs within their own
  Business; attempting to reference another Business's `me_code` returns "not found," not
  a permission-revealing error.
- AC2: Creating a Micro-entrepreneur with `sms_consent=true` and no valid phone number is
  rejected with a clear validation error, both in manual form and bulk upload.
- AC3: Bulk-uploading an update row with a blank `tier` cell does not clear a
  previously-set tier value; uploading `__CLEAR__` does.
- AC4: Deactivating a Micro-entrepreneur does not delete their historical Achievement or
  plan history; it stops future plan generation for them (validated against §5).
- AC5: Two different Businesses can each have a Micro-entrepreneur with the same
  `me_code` value without collision (uniqueness is Business-scoped, not global).

---

## 3. Products / Activities Management

### 3.1 Feature list
- Create, view, edit, deactivate a Product/Activity, scoped to one Business.
- Distinguish `type = Product` (sales-oriented, e.g. a financial product sold) vs.
  `type = Activity` (non-sales, e.g. document submission, balance top-up, training).
- Bulk upload scoped to a single Business.
- List/detail views showing which Goals currently reference each Product/Activity
  (to warn before deactivation).

### 3.2 Primary user flow — manual create (Business Admin)
1. Business Admin navigates to Products/Activities → "New."
2. Admin selects `type` (Product or Activity) — this determines which optional fields
   are shown (e.g. `unit_of_sale` only for Products).
3. Admin fills remaining fields (§3.3) and submits.
4. Platform validates required fields and code uniqueness within the Business.
5. On success, the Product/Activity is `Active` and immediately selectable when creating
   a Goal (§4).

### 3.3 Manual edit form — field detail

| Field | Type | Required | Validation | Notes |
|---|---|---|---|---|
| Product/Activity Code | short text | Yes | Unique within Business; immutable after create | Upsert key |
| Business | reference | Yes (system-set) | Locked to acting admin's Business | |
| Name | text | Yes | 2–120 chars | |
| Type | enum: Product / Activity | Yes | Immutable after create (changing type would invalidate goal semantics that reference it) | Determines which Goal metric templates (§4) are applicable |
| Description | long text | No | ≤2,000 chars | Shown to operators/admins reviewing plans for context; not sent to partners directly |
| Unit of Sale (Products only) | text (e.g. "₹", "policy", "unit") | Required if `type=Product` | — | Used to render Goal targets/units meaningfully (see §4) |
| Category | enum (business-configured) | No | Must match configured category list | Segmentation attribute for dashboard |
| Status | enum: Active / Inactive | Yes | — | Inactive Products/Activities cannot be attached to new Goals; existing Goals referencing them continue but are flagged |

### 3.4 Bulk upload — CSV column definitions

Template: `products_activities_upload.csv` (single Business context)

| Column | Required | Type | Validation | Upsert behavior |
|---|---|---|---|---|
| `product_code` **(upsert key, scoped to Business)** | Yes | string | Unique within Business | Existing → update; new → create |
| `name` | Yes | string | 2–120 chars | Overwrites |
| `type` | Yes | enum: `product`/`activity` | Immutable on update — a row attempting to change `type` for an existing code is rejected as a row-level error | On create sets type; on update must match existing |
| `description` | No | string | ≤2,000 chars | Overwrites; blank = unchanged |
| `unit_of_sale` | Required if `type=product` | string | — | Overwrites; blank = unchanged |
| `category` | No | enum | Must match configured list if enforced | Overwrites; blank = unchanged |
| `status` | No (default `active`) | enum | — | Overwrites |

### 3.5 Acceptance criteria
- AC1: Creating a Product without `unit_of_sale` is rejected; creating an Activity
  without it succeeds.
- AC2: A bulk-upload row that attempts to change an existing Product/Activity's `type`
  from `product` to `activity` (or vice versa) fails validation with an explicit error,
  and does not modify the record.
- AC3: Deactivating a Product/Activity that has ≥1 active Goal referencing it shows a
  confirmation listing the affected Goal count before proceeding.
- AC4: Deactivated Products/Activities do not appear in the "select Product/Activity"
  picker when creating a new Goal.

---

## 4. Measurable Goals per Micro-entrepreneur

This is the platform's core measurability contract (PRD §3, §10). A Goal always: (a)
belongs to exactly one Micro-entrepreneur, (b) references exactly one Product/Activity
in the same Business, (c) is one of two lifecycle types, and (d) is expressed in
measurable terms — metric, target, unit, period, and (optionally) baseline — so an agent
and a human reviewer can both answer "how far along is this, really?" without
interpretation.

### 4.1 Feature list
- Create, view, edit, deactivate/close a Goal for a specific Micro-entrepreneur.
- Two Goal types with materially different lifecycle behavior:
  - **Monthly (recurring)** — target and progress reset each calendar month (per the
    owning Business's timezone, §1.3); the Goal itself persists across months as a
    standing objective, with a new progress cycle starting on the 1st of each month.
  - **One-time** — a single target with no recurrence; the Goal closes (status
    `Achieved` or `Expired`) once the target is met or its deadline passes, and does not
    reset.
- Bulk upload of Goals, scoped to a single Business, referencing existing
  Micro-entrepreneur and Product/Activity codes.
- Goal detail view: current period's progress (Monthly) or overall progress (One-time),
  pace-vs-target indicator (on-track/at-risk/achieved/missed, per PRD §6), linked
  Achievement history, and the agent's current plan for this Goal (link into §5/§7).

### 4.2 Expressing "measurable" — the five dimensions
Every Goal is defined by five dimensions, regardless of type:

| Dimension | Definition | Example (Monthly) | Example (One-time) |
|---|---|---|---|
| **Metric** | What is being counted/measured | "Sales value," "Number of transactions," "Trading balance," "Documents submitted" | "PAN + address proof submitted," "Trading balance added" |
| **Target** | The numeric threshold that counts as success | ₹50,000 | 2 documents / ₹10,000 |
| **Unit** | The unit the target and progress are expressed in (inherits sensible default from the Product/Activity's `unit_of_sale` for Products, or a business-configured unit list for Activities) | ₹ (currency) | count (documents), ₹ (balance) |
| **Period** | The window the target applies to | Calendar month, recurring | No period — a deadline instead (see below) |
| **Baseline** | The starting point progress is measured against — either `0` or a prior-period actual (e.g. "last month's ₹42,000" for a month-on-month growth goal) | Baseline = last month's achieved value, for growth-framed goals | Baseline = `0` (nothing submitted/added yet) |

Additionally:
- **Deadline** (One-time only) — a specific date by which the target must be met; absent
  for Monthly goals (their "deadline" is implicitly the end of the current period).
- **Growth framing (Monthly only, optional)** — a Monthly goal may be expressed either as
  an absolute target ("₹50,000 this month") or a relative one ("+10% over last month's
  baseline"); if relative, the platform computes the effective numeric target for the
  current period from the baseline at period roll-over.

### 4.3 Primary user flow — manual create (Business Admin)
1. Admin opens a Micro-entrepreneur's detail page → "New Goal."
2. Admin selects the Product/Activity (must belong to the same Business; list is
   filtered to Active Products/Activities).
3. Admin selects Goal Type: Monthly or One-time. Form fields conditionally change:
   - Monthly → shows Period (locked to "calendar month, recurring"), Baseline mode
     (Absolute target vs. Growth-%-over-baseline).
   - One-time → shows Deadline date field, hides Period/growth-framing fields.
4. Admin enters Metric (free text or business-configured metric list), Target, Unit
   (auto-suggested from the Product/Activity's `unit_of_sale`, editable), and Baseline
   (if applicable).
5. On submit: platform validates (target > 0, deadline in the future for One-time,
   Micro-entrepreneur and Product/Activity are both Active and same-Business).
6. On success: Goal is created `Active`; for Monthly goals the first period starts
   immediately (or at next month-start, per a "start now vs. start next period" toggle);
   Goal becomes visible to the agent for planning at the next planning cycle (§5).

### 4.4 Manual edit form — field detail

| Field | Type | Required | Validation | Notes |
|---|---|---|---|---|
| Goal Code | short text | Yes (system-generated default, editable) | Unique within Business | Upsert key for bulk upload |
| Micro-entrepreneur | reference | Yes | Must exist, Active, same Business | |
| Product/Activity | reference | Yes | Must exist, Active, same Business | |
| Goal Type | enum: Monthly / One-time | Yes | Immutable after create | Changing type mid-life is not supported — close and recreate instead, to avoid ambiguous progress history |
| Metric | text or business-configured enum | Yes | Non-empty; ≤120 chars | e.g. "Sales value," "Documents submitted" |
| Target | decimal | Yes | > 0 | |
| Unit | text or enum | Yes | Must be a recognized unit (currency code, "count", or business-configured unit) | |
| Baseline Mode (Monthly only) | enum: Absolute / Growth-% | Yes if Monthly | — | Growth-% requires a resolvable prior-period actual; falls back to Absolute with a warning if no prior period exists (e.g. brand-new partner) |
| Baseline Value | decimal | Required if Baseline Mode = Growth-% or if manually overriding | ≥0 | |
| Growth % (if Growth mode) | decimal | Required if Baseline Mode = Growth-% | > 0, ≤ business-configured max (sanity cap) | Effective target recomputed each period as `baseline × (1 + %)` |
| Deadline (One-time only) | date | Required if One-time | Must be a future date at creation | |
| Start Date | date | Yes (defaults to today) | Not before today for new goals | |
| Status | enum: Active / Paused / Achieved / Expired / Cancelled | Yes | State transitions constrained (see §4.6) | `Achieved`/`Expired` are terminal for One-time; Monthly goals cycle `Active`↔ new period, never auto-terminal except via explicit Cancel |
| Priority (optional) | enum: Low/Normal/High | No, defaults Normal | — | Signal to the agent for relative emphasis when a partner has multiple goals (PRD §5.2) |
| Notes | long text | No | ≤2,000 chars | |

### 4.5 Bulk upload — CSV column definitions

Template: `goals_upload.csv` (single Business context)

| Column | Required | Type | Validation | Upsert behavior |
|---|---|---|---|---|
| `goal_code` **(upsert key, scoped to Business)** | Yes | string | Unique within Business | Existing → update (limited fields, see below); new → create |
| `me_code` | Yes | string | Must reference an existing, Active Micro-entrepreneur in this Business | Immutable on update |
| `product_code` | Yes | string | Must reference an existing, Active Product/Activity in this Business | Immutable on update |
| `goal_type` | Yes | enum: `monthly`/`one_time` | Immutable on update — changing rejected as row-level error | |
| `metric` | Yes | string | ≤120 chars | Overwrites |
| `target` | Yes | decimal | >0 | Overwrites (for Monthly, changes the target from the next period onward, not retroactively) |
| `unit` | Yes | string | Recognized unit | Overwrites |
| `baseline_mode` | Required if `goal_type=monthly` | enum: `absolute`/`growth_pct` | — | Overwrites |
| `baseline_value` | Conditional (see §4.4) | decimal | ≥0 | Overwrites |
| `growth_pct` | Required if `baseline_mode=growth_pct` | decimal | >0 and ≤ configured cap | Overwrites |
| `deadline` | Required if `goal_type=one_time` | date (ISO `YYYY-MM-DD`) | Must be a future date on create; may be extended (later date) on update but not moved earlier past today | Overwrites |
| `start_date` | No (defaults to upload date) | date | Not before today on create | Immutable on update |
| `status` | No (default `active` on create) | enum | See §4.6 for allowed transitions; invalid transitions rejected as row-level error | Overwrites, subject to transition rules |
| `priority` | No (default `normal`) | enum | — | Overwrites |
| `notes` | No | string | ≤2,000 chars | Overwrites; blank = unchanged |

**Additional validation rules specific to Goals bulk upload:**
- A row is rejected if `me_code` and `product_code` do not resolve to the *same*
  Business as the upload context (cross-business references are impossible by
  construction since both must belong to the uploading admin's Business, but this is
  still explicitly checked and errored, not assumed).
- A row is rejected if it would create a second **Active** Goal with an identical
  (`me_code`, `product_code`, `metric`) triple — duplicate-goal guard; the uploader must
  either update the existing `goal_code` or explicitly close the prior one first.
- Retroactive target changes are disallowed for Monthly goals to preserve integrity of
  past-period Achievement comparisons — a `target` change on an existing Monthly goal
  takes effect starting the next period, not the current one; this is stated back to the
  uploader in the pre-commit diff preview ("target change applies from 2026-08-01").

### 4.6 Status / lifecycle rules

| Type | Allowed statuses | Transition rules |
|---|---|---|
| Monthly | Active, Paused, Cancelled | Active ↔ Paused any time (Paused = agent stops planning nudges but historical data retained); Cancelled is terminal; there is no `Achieved`/`Expired` for Monthly since it recurs — instead each *period* resolves internally as met/not-met and feeds Achievement-rate metrics (§7) without closing the Goal itself |
| One-time | Active, Paused, Achieved, Expired, Cancelled | Active ↔ Paused; Active → Achieved (system-set when Achievement data confirms target met, or manually confirmed by admin); Active → Expired (system-set when Deadline passes without target met); Achieved/Expired/Cancelled are terminal — no further edits except Notes |

### 4.7 Acceptance criteria
- AC1: Creating a Monthly goal with `baseline_mode=growth_pct` for a Micro-entrepreneur
  with no prior-period Achievement data is rejected (or falls back to Absolute mode with
  an explicit warning, per business configuration) rather than silently computing a
  target off a null baseline.
- AC2: A One-time goal automatically transitions to `Expired` the day after its deadline
  passes if the target has not been met, without requiring manual admin action, and
  becomes read-only (Notes excepted).
- AC3: Uploading a `target` change for an existing Active Monthly goal does not alter the
  current period's already-computed progress-vs-target; it is visibly scheduled to take
  effect at next period start.
- AC4: Attempting to create a second Active Goal for the same Micro-entrepreneur +
  Product/Activity + Metric combination is rejected, in both manual UI and bulk upload.
- AC5: Pausing a Goal immediately removes it from the agent's active planning set (no
  further nudges are planned for it) but its Achievement history remains visible.
- AC6: The Goal detail view always displays all five measurable dimensions (Metric,
  Target, Unit, Period/Deadline, Baseline) together, never target alone — this is a
  reviewability requirement tied to PRD §5.3 trust.

---

## 5. Achievements Ingestion

Achievements are the progress signal that keeps agents informed (PRD §3, §10). This
section defines how progress data enters the platform and how it updates Goal progress,
via manual entry and bulk upload (system/API-fed ingestion is flagged as a future
integration path per PRD §9/§11 and is out of scope for field-level spec here beyond the
note in §5.5).

### 5.1 Feature list
- Record a single Achievement (progress observation) against a specific Goal, manually.
- Bulk upload of Achievements, scoped to a single Business.
- Achievement history view per Goal: chronological list of progress observations,
  cumulative-vs-target chart data (feeds dashboard trend views, §7).
- Automatic recomputation of a Goal's current progress-vs-target and on-track/at-risk/
  achieved/missed status whenever a new Achievement is recorded.
- Automatic Monthly-period rollover: at period boundary, current period's final
  Achievement value is archived as that period's outcome and a fresh progress counter
  starts (baseline carries forward per §4.2 if Growth mode).

### 5.2 Primary user flow — manual entry (Business Admin)
1. Admin opens a Goal's detail page → "Record Achievement."
2. Admin enters the observed value as of a specific date/time (§5.3).
3. On submit: platform validates the value against the Goal's Unit/Metric, computes new
   cumulative progress, and updates the Goal's status indicator (on-track / at-risk /
   achieved / missed) immediately.
4. If the new value meets or exceeds the Goal's target: for One-time goals, the Goal is
   offered for transition to `Achieved` (auto or admin-confirmed, per business
   configuration, §4.6); for Monthly goals, the current period is marked "target met"
   internally but the Goal itself stays Active into the next period.
5. The updated Achievement immediately becomes visible input for the next agent planning
   cycle (§6) — there is no separate "publish" step for Achievements.

### 5.3 Manual edit form — field detail

| Field | Type | Required | Validation | Notes |
|---|---|---|---|---|
| Goal | reference | Yes | Must be an existing, Active or Paused Goal | Achievements cannot be added to Achieved/Expired/Cancelled goals except by an Operator correcting historical data (see 5.6) |
| Observed Value | decimal | Yes | ≥0; unit inferred from the Goal | The value is the **absolute observed measure** as of the `As-of Date`, not a delta — e.g. "₹32,000 sold so far this month," not "+₹5,000 today" (this removes ambiguity about double-counting; see also 5.4 dedupe rule) |
| As-of Date/Time | datetime | Yes | Cannot be in the future; cannot pre-date the Goal's Start Date (or current period start, for Monthly) | Defines chronological ordering for progress trend |
| Source | enum: Manual / Bulk Upload / (future: System-fed) | Yes (system-set) | — | Recorded automatically based on entry path, for audit/trust purposes |
| Note | text | No | ≤500 chars | e.g. "corrected after distributor reconciliation" |

### 5.4 Bulk upload — CSV column definitions

Template: `achievements_upload.csv` (single Business context)

| Column | Required | Type | Validation | Upsert / dedupe behavior |
|---|---|---|---|---|
| `goal_code` | Yes | string | Must reference an existing Goal in this Business, status Active or Paused | Row is rejected (not skipped silently) if Goal is Achieved/Expired/Cancelled |
| `observed_value` | Yes | decimal | ≥0 | See dedupe rule below |
| `as_of_date` | Yes | date or datetime (ISO 8601) | Not in the future; not before Goal/period start | **(upsert key, together with `goal_code`)** |
| `note` | No | string | ≤500 chars | Overwrites if same (`goal_code`, `as_of_date`) pair re-uploaded |

**Dedupe / upsert behavior (Achievements-specific, important):**
- The natural key for an Achievement row is (`goal_code`, `as_of_date`) at day
  granularity by default (configurable to finer granularity per Business if a business
  reports multiple observations per day). Re-uploading a row with the same key
  **overwrites** the previously recorded `observed_value` for that date rather than
  creating a duplicate data point — this supports the common pattern of a business
  re-exporting a corrected daily snapshot.
- Because `observed_value` is an **absolute cumulative value**, not a delta, the platform
  does not sum same-day duplicate uploads; it replaces. This is called out explicitly in
  the upload UI's help text and in the pre-commit diff preview ("this will change
  2026-07-20's recorded value from ₹28,000 to ₹31,000").
- A row whose `observed_value` is **lower** than a previously recorded value for a later
  `as_of_date` on the same Goal (i.e., progress appears to have gone backward) is flagged
  as a **warning**, not a hard error, and requires explicit confirmation in the
  pre-commit step — this can be legitimate (e.g. a reversed transaction, a corrected
  over-report) but is unusual enough to warrant a human look before committing.
- Achievements for Monthly goals are always interpreted as belonging to the calendar
  month containing `as_of_date` (per the Business's timezone); an upload row dated in a
  month for which the Goal's period has already closed and archived (§5.1) is rejected
  with an error directing the uploader to use a correction flow (5.6) rather than
  silently reopening a closed period.

### 5.5 How Achievement data updates Goal progress (behavior spec)
- On every new/updated Achievement (manual or bulk), the platform recomputes, for the
  affected Goal and current period:
  - **Progress %** = `observed_value` vs. effective `target` (accounting for Growth-mode
    recomputation at period start, §4.2).
  - **Pace status**: `on-track` / `at-risk` / `achieved` / `missed`, derived from progress
    % and time remaining in the period/until deadline (exact thresholds are a
    business-configurable parameter, not hardcoded — e.g. "at-risk if <70% of
    time-adjusted pace with <5 days left").
  - **Trend delta**: change vs. the immediately prior Achievement record, surfaced to the
    agent as "movement since last check" per PRD §5.1's "why."
- This recomputation is synchronous with the Achievement being recorded (no batch delay)
  so that an Admin correcting a value sees the Goal's status update immediately, and so
  the next agent planning cycle (daily minimum, §6) always reads current data.
- System-fed ingestion (a future upstream integration, PRD §11 open question) would enter
  through the same Achievement recording behavior and the same recomputation logic —
  this spec defines that contract but does not design the integration itself.

### 5.6 Correction of historical / closed-period Achievements
- Operators (not Business Admins) may correct an Achievement value for a closed Monthly
  period or a terminal (Achieved/Expired) One-time Goal, via a distinct "Historical
  Correction" action — separate from normal entry — that requires a reason note and is
  flagged distinctly in the audit trail, since it can retroactively change historical
  achievement-rate metrics (PRD §8.1).
- Historical corrections never trigger new agent nudge planning (the period/Goal is
  closed); they only affect historical reporting accuracy.

### 5.7 Acceptance criteria
- AC1: Recording an Achievement for an Active Monthly Goal immediately updates that
  Goal's visible progress % and pace status without requiring a page refresh delay
  beyond normal request latency.
- AC2: Uploading a CSV that re-states the same (`goal_code`, `as_of_date`) with a
  different value overwrites the prior value and shows the before/after diff in the
  pre-commit preview; it does not create two Achievement records for that date.
- AC3: A CSV row with `observed_value` lower than an existing later-dated record for the
  same Goal is not silently committed — it requires explicit confirmation in the
  pre-commit step and is visibly distinguished from ordinary rows (e.g. a warning badge).
- AC4: Attempting to bulk-upload an Achievement for a Goal in `Achieved`, `Expired`, or
  `Cancelled` status is rejected with a clear error, not silently ignored.
- AC5: A Business Admin cannot invoke the Historical Correction path; only a Platform
  Operator can, and every use is separately audit-logged with a mandatory reason.
- AC6: The Goal's "why" context available to the agent (§6) always reflects the most
  recently recorded Achievement, including corrections.

---

## 6. Operator's Agent-Plan Review & Nudge-Adjustment Workflow

This operationalizes PRD §5.3 (plan review/acknowledgment) and §5.4 (operator-to-agent
feedback). It is the platform's primary trust mechanism for an otherwise autonomous
system.

### 6.1 Feature list
- Per-Micro-entrepreneur, per-Goal **plan card**: shows the agent's current nudge
  decision (What / How / Why / CTA) for that Goal, generated at the latest planning
  cycle.
- **New/changed since last review** indicator at the plan level, so a returning
  reviewer sees deltas, not the full backlog every time.
- **Acknowledge** action — a lightweight, non-blocking "I've seen and I'm OK with this"
  signal, distinct from approval-gating (per PRD §10 assumption; see open question on
  mandatory approval for high-risk channels, §11 of PRD, carried into §6.6 below).
- **Nudge-the-agent** action — structured feedback attached to a specific
  plan/partner/Goal context, which is applied to subsequent planning cycles.
- **Feedback effect visibility** — a record showing whether/how a given feedback item
  changed a later plan, so operators trust the loop is closed (PRD §5.4).
- Filters/sort for the reviewer's queue: unacknowledged only, by Business, by channel
  (Call flagged prominently, per PRD §11 risk), by pace status, by "changed since last
  view."

### 6.2 Primary user flow — reviewing and acknowledging a plan
1. Operator (or Business Admin, scoped to their Business) opens the "Plans to Review"
   queue, default-filtered to unacknowledged plans, newest/most-changed first.
2. Each queue row is a plan card summarizing: partner name/code, Business, Goal
   (metric/target/progress), proposed nudge (What/How/Why/CTA), channel, and a
   "new" or "changed since [last ack timestamp]" badge.
3. Reviewer expands a card to see full reasoning (the Achievement data the "Why" is
   based on, and — if this is a re-plan — what changed from the prior version and why).
4. Reviewer clicks **Acknowledge** → plan is marked reviewed (acknowledger, timestamp
   recorded); it drops out of the default "unacknowledged" filter but remains visible in
   history.
5. Alternatively, reviewer clicks **Nudge the Agent** on a specific card → opens the
   feedback flow (§6.3) instead of, or in addition to, acknowledging.
6. Acknowledgment (or lack of it) does **not** block the plan from being included in the
   day's `.md` export (§8) — per PRD §10, this is a detection/trust mechanism, not a
   hard gate, unless the Business has opted into a stricter gate for a specific channel
   (§6.6).

### 6.3 Primary user flow — nudging the agent (feedback)
1. From a specific plan card, reviewer clicks **Nudge the Agent**.
2. Reviewer selects a feedback type (structured, not free-text-only, so it's
   machine-actionable):
   - Channel restriction (e.g. "don't use Call for this partner/segment")
   - Timing restriction (e.g. "don't contact this partner this week")
   - Priority adjustment (e.g. "prioritize this Goal type more/less aggressively")
   - Tone/content correction (e.g. "wrong tone for this partner tier")
   - Other (free text, always available as an escape hatch)
3. Reviewer sets the feedback's **scope**: this partner only / this partner+Goal only /
   this segment (e.g. all partners of this tier in this Business) / this Business
   platform-wide (scope options available depend on reviewer's role — a Business Admin
   cannot set Business-wide-across-businesses scope).
4. Reviewer sets **duration** (this cycle only / until changed / specific end date), if
   applicable to the feedback type.
5. On submit: feedback is recorded, timestamped, attributed, and linked to the
   originating plan/partner/Goal context. Confirmation shown: "This will apply starting
   next planning cycle."
6. At the next planning cycle, the agent's plan generation must take this feedback into
   account; the resulting new/changed plan for the affected partner(s) is tagged in the
   UI with a visible link back to the feedback that influenced it ("Reflects your
   2026-07-24 feedback: no Call this week").
7. If a feedback item did **not** produce a visible change (e.g. it didn't apply because
   conditions no longer match), the platform still surfaces that explicitly ("No
   applicable plans this cycle" / "Feedback expired without effect") rather than leaving
   the reviewer to wonder if it was dropped.

### 6.4 Field detail — Nudge-the-Agent feedback form

| Field | Type | Required | Validation | Notes |
|---|---|---|---|---|
| Originating context | reference (plan/partner/Goal) | Yes (system-set from the card clicked) | — | Always tied to a specific context, per PRD §5.4 requirement |
| Feedback Type | enum (Channel restriction / Timing restriction / Priority adjustment / Tone-content correction / Other) | Yes | — | |
| Scope | enum: This partner+Goal / This partner (all goals) / Segment (business-configured attribute + value) / Business-wide | Yes | Business Admin cannot select cross-business scope; Operator can | |
| Details | structured sub-fields per type (e.g. Channel restriction → which channel(s) to exclude; Timing restriction → date range; Priority adjustment → direction + magnitude) or free text for "Other" | Yes | Type-dependent | |
| Duration | enum: This cycle only / Until changed / Until date | Yes | "Until date" requires a future date | |
| Reason (optional but recommended) | text | No | ≤500 chars | Improves auditability of why the agent's behavior was steered |

### 6.5 Field detail — Acknowledgment record (read-only, system-generated)

| Field | Description |
|---|---|
| Acknowledged by | User who acknowledged |
| Acknowledged at | Timestamp |
| Plan version acknowledged | Which version of the plan (to detect if the plan changed *after* acknowledgment, which re-flags it as needing re-review) |

### 6.6 Behavior notes / guardrails
- A plan that changes **after** being acknowledged is automatically un-acknowledged and
  re-flagged (the acknowledgment was for a specific version, not a standing approval).
- Call-channel plans are visually distinguished (per Design tokens' semantic colors are
  for status, not channel — Call gets its own distinct badge/icon) in every queue view,
  reflecting PRD §11's flagged risk, even though (per current PRD assumption) Call does
  not require a hard approval gate by default. If a Business opts into "Call requires
  approval before export" (a per-Business configurable guardrail, addressing PRD §11 open
  question 1), unapproved Call plans are excluded from that day's `.md` export (§8) until
  approved, and this is visibly different from ordinary acknowledgment.

### 6.7 Acceptance criteria
- AC1: A plan that has never been viewed appears in the default queue view; once
  acknowledged it disappears from the default (unacknowledged) filter but remains
  retrievable in a "reviewed" history view.
- AC2: If a plan is regenerated with different content after acknowledgment, it
  reappears in the unacknowledged queue, clearly marked "changed since your review."
- AC3: Submitting a "no Call this week" feedback scoped to a specific partner results, at
  the next planning cycle, in that partner having no Call-channel plan for the specified
  window; the resulting plan (or lack of a Call plan) is visibly linked to the feedback
  that caused it.
- AC4: A Business Admin cannot submit feedback scoped beyond their own Business; the
  scope selector does not even present cross-business options to that role.
- AC5: For a Business with the "Call requires approval" guardrail enabled, an
  un-approved Call-channel plan does not appear in that day's `.md` export (§8); once
  approved, it is included in the next export cycle.
- AC6: Every feedback item, whether or not it changed a subsequent plan, is traceable to
  an explicit outcome record (either "reflected in plan X" or "no applicable effect this
  cycle") — no feedback item is left in an ambiguous/unexplained state.

---

## 7. Segmented Platform Dashboard

Operationalizes PRD §6. The dashboard is the home for both aggregate KPIs and the
plan-review surface (§6), viewed either platform-wide (Operator) or scoped to one
Business (Business Admin, or an Operator pivoting in).

### 7.1 Top-level (platform-wide) view — metrics
- Partners nudged today / this week / this month (count, and % of active partners with
  ≥1 active Goal — the "coverage" metric from PRD §8.2).
- Goals in progress vs. achieved (split by Monthly vs. One-time, since dynamics differ
  per PRD §8.1).
- Plans generated today (count) and **plans pending acknowledgment** (count + %) — this
  is the operational surface for §6, always visible, not buried.
- Channel mix (share of today's plans by SMS / WhatsApp / Email / Call), with Call share
  highlighted given its flagged risk (PRD §11).
- Month-on-month earnings movement trend (line/trend view, not a single number — PRD §6
  "trend, not just snapshot"), for nudged partners, with a baseline/non-nudged cohort
  comparison where available (PRD §8.1).
- Goal achievement rate trend, Monthly and One-time tracked as separate series.
- Non-sales (Activity) goal completion rate.
- Nudge-fatigue guardrail indicator: % of partners exceeding the frequency cap in the
  current rolling window (should trend to ~0; a non-zero value is a platform-health
  alert, not just a metric).
- Daily export reliability: has today's `.md` export completed successfully and on time
  (status indicator, linking to §8).
- Operator trust signal: rate of "nudge the agent" feedback submissions per 1,000 plans
  generated, trended over time.

### 7.2 Segmentation — required filter dimensions
Every metric above must be filterable/sliceable by, at minimum:

| Segment dimension | Values | Notes |
|---|---|---|
| **By Business** | List of Active Businesses (Operator can multi-select or view all; Business Admin locked to own Business) | Primary tenancy cut |
| **By Goal type** | Monthly / One-time | Because achievement dynamics and review cadence differ (PRD §8.1) |
| **By Channel** | SMS / WhatsApp / Email / Call | Surfaces channel mix and Call-specific risk |
| **By Plan status** | Verified (acknowledged) / Running (active, awaiting next cycle) / Parked (paused, e.g. by a "don't contact this week" feedback or a Paused Goal) / Failed (plan generation failed or export exclusion, e.g. an un-approved Call plan under the guardrail in §6.6) | Maps to the design system's semantic status colors (verified=green, running=blue, parked=amber, failed=red) supplied with this spec |
| Additional (secondary, business-configurable) | Achievement status (on-track/at-risk/achieved/missed), Tier/Segment, Region | Available where the underlying object (Goal, Micro-entrepreneur) carries the attribute |

Segments compose (e.g. "Business=Trading, Channel=Call, Plan status=Parked") — the
dashboard is a single filterable view, not four separate screens.

### 7.3 Plan-status segment definitions (precise, since these drive both dashboard and queue behavior in §6)

| Status | Definition |
|---|---|
| **Verified** | Plan has been acknowledged by an operator/admin at its current version (§6.5), or (if the Business requires it) explicitly approved under a channel guardrail (§6.6). |
| **Running** | Plan is active and current (part of the live planning cycle) but not yet acknowledged — the normal, expected state for a freshly generated plan before review. |
| **Parked** | Plan generation deliberately produced "no nudge this cycle" for an active Goal — e.g. due to frequency-cap suppression, an operator "don't contact this week" feedback, or the Goal/partner being Paused. Parked is a *state*, not an error; it should be distinguishable at a glance from Failed. |
| **Failed** | Plan generation could not produce a valid plan this cycle (e.g. missing required data, an unresolvable channel per consent+business-allowed-channel conflict, or export exclusion under a guardrail) — this requires operator attention and should never silently roll into the export. |

### 7.4 Primary user flow — Operator drilling from platform-wide to segment
1. Operator lands on platform-wide dashboard (all Businesses, all segments).
2. Operator applies filter: Business = "Trading," Plan status = "Failed."
3. Dashboard updates all visible metrics and the plan list to that slice; URL/state is
   shareable/bookmarkable (so an Operator can hand a teammate a link to "today's Trading
   failures").
4. Operator clicks into an individual Failed plan → lands on that plan's detail (same
   card structure as §6.2), sees the failure reason (e.g. "no consented channel
   available"), and can act (e.g. escalate to Business Admin to fix contact data, per
   §2).
5. Operator clears the filter to return to the platform-wide view; filter state does not
   persist as a hidden default for other users.

### 7.5 Acceptance criteria
- AC1: A Business Admin's dashboard is pre-scoped to their Business and cannot be
  changed to view another Business's data.
- AC2: Filtering by Plan status = "Parked" never shows a plan that actually failed to
  generate, and vice versa — the two states are mutually exclusive and both are always
  populated from the same underlying plan-generation run (no plan is left unclassified).
- AC3: The month-on-month earnings trend and goal-achievement-rate metrics render as a
  time series (minimum: last 6 months or since Business onboarding, whichever is
  shorter), not a single point-in-time number.
- AC4: The "plans pending acknowledgment" count on the dashboard always matches the
  count in the §6 review queue for the same filter scope (no drift between summary and
  detail).
- AC5: The nudge-fatigue guardrail indicator reflects the Business-level or
  platform-default frequency cap (§1.3) currently in effect, and updates if that cap
  changes.
- AC6: Segments compose correctly — applying Business + Channel + Plan-status filters
  together returns the intersection, not a union, of matching plans.

---

## 8. Daily `.md` Plan Export

Operationalizes PRD §7 — the platform's sole hand-off artifact to the downstream
Communication Platform.

### 8.1 Feature list
- Scheduled daily generation of one `.md` file representing that day's finalized nudge
  plan, run after the operator review window cutoff (cutoff time is a per-Business or
  platform-default configurable, consistent with each Business's timezone, §1.3).
- Export excludes: plans for Inactive Businesses/Partners/Goals, Parked plans (by
  definition — a Parked plan has no nudge to hand off), Failed plans, and any plan
  currently excluded by a channel-approval guardrail (§6.6) that hasn't been approved.
- Export includes: every Verified or Running plan (i.e., acknowledgment is **not**
  required for inclusion, per PRD §10 — only successful generation and passing any
  Business-specific hard guardrail).
- Manual re-trigger capability for a Platform Operator (e.g. to regenerate after a
  late-breaking correction before the Communication Platform consumes the file), with
  the regenerated file superseding the prior one and both retained in export history for
  audit.
- Export history/log view: past exports, generation timestamp, row counts, any
  generation warnings, pass/fail status — this is what feeds the "daily export
  reliability" metric (§7.1, PRD §8.2).

### 8.2 File naming & delivery
- File name pattern: `plan_{business_code}_{YYYY-MM-DD}.md` when exported per-Business,
  or `plan_all_{YYYY-MM-DD}.md` for a platform-wide combined export, per platform
  configuration (a Business may be set up to require its own isolated file if its
  Communication Platform integration expects that).
- Delivery mechanism (push to the Communication Platform vs. pull from a shared
  location) is an integration/design-time decision outside this spec's scope; this
  section only defines the artifact's content and structure.

### 8.3 File structure (exact sections)

```markdown
# Nudge Plan — {Business Name or "All Businesses"} — {YYYY-MM-DD}

## Summary
- Total nudges scheduled: {count}
- Channel breakdown: SMS {n}, WhatsApp {n}, Email {n}, Call {n}
- Businesses included: {list, if platform-wide export}
- Generated at: {timestamp, timezone}
- Plan version / review cutoff applied: {cutoff timestamp}

## Nudges

### {Micro-entrepreneur Name} ({me_code}) — {Business Name}
- **Goal:** {Goal metric} — target {target} {unit}, progress {observed_value} {unit}
  ({progress_%}), status: {on-track/at-risk/achieved/missed}
- **Channel:** {SMS/WhatsApp/Email/Call}
- **Contact:** {phone or email, as applicable to channel — the specific value needed
  to execute, not a reference back to this platform}
- **What:** {the nudge substance, e.g. "You're ₹2,000 short of this month's target with
  4 days left."}
- **Why:** {reasoning tied to Achievement data, e.g. "Sales pace dropped 15% vs. prior
  week; ₹2,000 gap to target with 4 days remaining in the period."}
- **CTA:** {specific requested action, e.g. "Complete 1 more DMT transaction of ₹2,000+
  today."}
- **Plan status:** {Verified/Running — Parked/Failed plans never appear here by
  definition}
- **Acknowledged by:** {operator/admin name and timestamp, or "Not yet acknowledged —
  included per non-blocking review policy"}

(one such entry per scheduled partner-goal nudge that day; entries grouped by Business
when this is a platform-wide export, sub-headed per Business)

## Excluded / Not Nudged Today (for Communication Platform awareness, optional per
Business configuration)
- {count} Parked (e.g. frequency-cap suppression, operator hold, paused goal)
- {count} Failed (requires Operator attention — see dashboard)

## Footer
- This file is machine-generated. Do not edit manually — corrections must be made in the
  Goal-Based Agent Builder Platform and will be reflected in the next export cycle.
```

- Each `## {Micro-entrepreneur}` entry is self-sufficient: the Communication Platform
  must be able to execute the send/call from the information in that entry alone,
  without querying this platform back for reasoning or contact details (per PRD §7
  requirement).
- If a single partner has multiple active Goals nudged the same day, the platform
  requirement (PRD §5.2) that reasoning be per-Goal even if delivery is consolidated is
  expressed by listing multiple `**Goal:**`/`**What:**`/`**Why:**` blocks under one
  `### {Micro-entrepreneur}` heading with a single consolidated `**Channel:**` and
  `**CTA:**` when the agent has chosen to merge delivery, or as fully separate entries
  when not merged — both forms are valid; which one appears is an agent-planning
  decision, not a UI toggle.

### 8.4 Primary flow — daily export lifecycle
1. Planning cycle runs (at minimum daily, ahead of cutoff, per PRD §5.2) and produces/
   updates plans, each landing in Verified/Running/Parked/Failed status (§7.3).
2. Operator review window is open up to the configured cutoff time; operators/admins
   acknowledge and/or submit nudge-the-agent feedback (§6) during this window.
3. At cutoff, export generation runs automatically: it snapshots the current state of
   all Verified/Running plans (reflecting any acknowledgment/adjustment made before
   cutoff, per PRD §7), excludes Parked/Failed/unapproved-guardrail plans, and writes the
   `.md` file(s).
4. Export completion (success/failure) is logged and surfaced on the dashboard (§7.1)
   immediately; a failure triggers an operator-visible alert (exact alerting channel —
   email/Slack/dashboard-only — is a design/build decision, not specified here).
5. If a late correction is needed after cutoff but before the Communication Platform has
   consumed the file, a Platform Operator may manually re-trigger generation (§8.1); the
   new file supersedes the old one and both are retained in history.

### 8.5 Acceptance criteria
- AC1: The generated `.md` file for a given day contains exactly the set of plans that
  were Verified or Running (not Parked, not Failed, not guardrail-blocked) as of the
  cutoff timestamp for that Business.
- AC2: Every nudge entry in the file contains What, Why, CTA, Channel, and a contact
  value sufficient to execute — an entry missing any of these is a generation failure
  for that row, not a silently incomplete entry (the row is excluded and logged as a
  Failed plan, not exported half-filled).
- AC3: Re-triggering generation after an operator correction produces a new file that
  reflects the correction, and the prior file remains retrievable in export history
  (never overwritten/deleted).
- AC4: A day with zero eligible plans still produces a valid `.md` file with a Summary
  section showing zero counts, rather than no file at all — so the Communication
  Platform (and the dashboard's export-reliability metric) can distinguish "nothing to
  send today" from "export failed."
- AC5: Acknowledgment status is never a precondition for inclusion (only guardrail-gated
  channels are), consistent with PRD §10's non-blocking review model — a Running,
  unacknowledged plan still appears in the export.
- AC6: The file is valid, human-readable Markdown parseable by a standard Markdown
  parser (heading structure intact, no malformed lists) for every generated export.

---

## 9. Permissions / Roles Matrix

Roles: **Platform Operator** (cross-business), **Business Admin** (single Business,
their own), and the non-logging-in **Micro-entrepreneur** recipient (included only for
completeness — has no platform actions).

| Capability / Action | Platform Operator | Business Admin (own Business) | Business Admin (other Business) |
|---|---|---|---|
| Create / edit identity fields / deactivate a Business | ✅ | ❌ | ❌ |
| Edit own Business's non-identity profile fields (notes, admin list additions) | ✅ | ✅ (own only) | ❌ |
| View any Business's profile | ✅ | ✅ (own only) | ❌ (not visible) |
| Create/edit/deactivate Micro-entrepreneurs | ✅ (any Business, e.g. for support) | ✅ (own Business only) | ❌ |
| Bulk upload Micro-entrepreneurs | ✅ (any Business) | ✅ (own Business only) | ❌ |
| Create/edit/deactivate Products/Activities | ✅ (any) | ✅ (own only) | ❌ |
| Create/edit/deactivate Goals | ✅ (any) | ✅ (own only) | ❌ |
| Record Achievements (manual/bulk) | ✅ (any) | ✅ (own only) | ❌ |
| Historical Achievement correction (closed period/terminal Goal) | ✅ | ❌ | ❌ |
| View agent plans / review queue | ✅ (all Businesses, filterable) | ✅ (own Business only) | ❌ |
| Acknowledge a plan | ✅ (any Business) | ✅ (own Business only) | ❌ |
| Submit "nudge the agent" feedback, scope = this partner/Goal | ✅ | ✅ (own Business only) | ❌ |
| Submit feedback, scope = Business-wide (their own) | ✅ | ✅ (own Business only) | ❌ |
| Submit feedback, scope = platform-wide / cross-Business segment | ✅ | ❌ | ❌ |
| Configure channel-approval guardrails (e.g. "Call requires approval") | ✅ (any Business, in consultation with that Business) | ❌ (view-only) | ❌ |
| Approve a guardrail-held plan (e.g. Call approval) | ✅ | ✅, only if the guardrail is explicitly delegated to Business Admins for their own Business (configurable) | ❌ |
| View platform-wide dashboard (all Businesses) | ✅ | ❌ | ❌ |
| View own Business's dashboard segment | ✅ | ✅ | ❌ |
| Trigger / re-trigger daily `.md` export | ✅ | ❌ (view export status for own Business only) | ❌ |
| View export history/content | ✅ (all) | ✅ (own Business's entries only, if per-Business export separation is configured) | ❌ |
| Assign/remove Business Admin users for a Business | ✅ | ❌ (can view own Business's admin list) | ❌ |

Notes:
- "Own Business only" is enforced as row-level scoping, not just UI hiding — the
  permissions above apply at the API/action level (PRD §4's "Business Admin only ever
  sees/edits their own business's records").
- The Micro-entrepreneur has **no row** in this matrix beyond being a data subject — no
  login, no action rights, consistent with PRD §2.3.
- Exact authentication/SSO model is an open question per PRD §11.2 item 7 and is not
  resolved by this matrix — this matrix defines authorization (what a logged-in role can
  do), not authentication.

---

## 10. Cross-cutting acceptance criteria (spanning multiple capabilities)

- CC1: Every create/edit/deactivate action across Businesses, Micro-entrepreneurs,
  Products/Activities, Goals, and Achievements records who performed it and when, visible
  in that object's detail view (PRD §4 attributability requirement).
- CC2: No bulk upload across any of the five capabilities ever partially commits a row —
  each row either fully commits (all its fields) or is fully rejected and reported; there
  is no partially-applied row state.
- CC3: Deactivating any object with downstream dependents (Business → partners; Product
  → Goals; Micro-entrepreneur → Goals; Goal → in-flight agent plan) always surfaces a
  dependent-count confirmation before the action completes, and never silently orphans an
  in-flight agent plan (PRD §4).
- CC4: A Business Admin's session-scoped Business context is enforced identically across
  manual UI actions, bulk uploads, dashboard views, and the plan review queue — there is
  no capability where Business scoping is UI-only and bypassable via a different entry
  point.
- CC5: Every object that feeds the daily `.md` export (Business, Micro-entrepreneur,
  Product/Activity, Goal, Achievement) being Inactive/Paused/terminal at export time
  results in that object's associated plans being excluded from the export, consistently
  with how it's reflected on the dashboard (§7) and the review queue (§6) at the same
  point in time — the three surfaces (dashboard, queue, export) never disagree about a
  plan's status for the same moment.

---

**STATUS**

- **Proven:** Read `docs/product/prd.md` in full before drafting (only doc in `docs/` describing
  this platform; the six `docs/architecture/capabilities/*.md` files and `docs/specs/upstream/product-spec.md`
  are unrelated technical/legacy artifacts, confirmed via directory listing, and were not
  used as input). Confirmed `docs/architecture/data-model.md` does not exist in this repository, so
  "stay independent of it" is satisfied by construction — this document defines no
  physical schema, table, or storage type anywhere. Wrote `docs/specs/functional-spec.md`
  covering all eight requested capabilities (Businesses; Micro-entrepreneurs;
  Products/Activities; Measurable Goals with explicit Monthly-vs-One-time and the
  five-dimension "measurable" model; Achievements ingestion and progress recomputation;
  operator plan-review/nudge-adjustment workflow; segmented dashboard with the four
  named segment axes and metric definitions; and the daily `.md` export's exact section
  structure), each with feature list, primary flow, manual-form field tables,
  bulk-upload CSV column/validation/dedupe specs, and acceptance criteria, plus a
  permissions/roles matrix and cross-cutting acceptance criteria.
- **Unproven:** This is a specification only — no UI, API, or database exists yet, so
  none of the flows, forms, or acceptance criteria have been executed or tested against
  a running system. Specific numeric thresholds left as business-configurable
  (frequency caps, at-risk/on-track pace thresholds, growth-% sanity caps, export cutoff
  times) are placeholders for business/design-time decisions, not asserted defaults.
  Several details (e.g. whether guardrail-approval delegation to Business Admins is
  enabled, exact alerting channel for export failures, per-Business vs. combined export
  file default) are specified as configurable rather than fixed, consistent with the
  PRD leaving them as open/business-decided.
- **Open questions:** Inherited unresolved from PRD §11.2 and still unresolved here —
  mandatory approval gating for Call/compliance-deadline nudges (addressed here only as
  an optional configurable guardrail, §6.6/§8.1, not a mandatory default); delivery-
  outcome feedback loop into Achievements (explicitly out of scope, §5.5 notes the
  ingestion contract would be reused but the integration itself is not designed);
  cross-business partner identity/coordination (not modeled — Micro-entrepreneur remains
  single-Business scoped throughout this spec); Business-creation authorization is
  resolved here as Platform-Operator-only per PRD §4, treated as settled unless the
  business overrides it; platform-wide vs. per-Business frequency-control default
  (specified as configurable at both levels, §1.3, ownership split not otherwise
  resolved); Achievement data-source model (this spec fully specifies manual and bulk
  paths; system-integration path is explicitly flagged as future, §5.5); and
  authentication/SSO model (out of scope for this document per PRD §11.2 item 7 — §9's
  matrix defines authorization only, not authentication).
