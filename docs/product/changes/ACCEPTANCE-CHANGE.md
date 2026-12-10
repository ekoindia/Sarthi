# Acceptance Criteria & Rollout Plan — Context Freshness, Grounded Rationale & Completeness Gate

**Owner:** Product · **Status:** Draft, for review · **Date:** 2026-08-01
**Change spec:** [`docs/product/changes/PRD-CHANGE.md`](PRD-CHANGE.md) · **Design spec:** [`docs/product/changes/DESIGN-CHANGE.md`](DESIGN-CHANGE.md)
· **Visual reference:** [`prototype/redesign.html`](../../../prototype/redesign.html)

This document is the test/rollout companion to the PRD. It does not restate functional
requirements — every criterion below maps back to a PRD section/requirement ID so coverage is
traceable. It does not specify implementation, code, or architecture.

**Notation:** `PRD §x.y.z` = PRD-CHANGE.md section/requirement. `DESIGN §x` = DESIGN-CHANGE.md
section. GWT = Given/When/Then.

---

## 1. Acceptance criteria — Capability 1: Scheduled Context Refresh Job

### AC1.1 — Cadence is off by default (maps: PRD §2.5.1)
- **Given** a deployment where this change has just shipped and no operator has touched
  Settings,
- **When** an operator opens Settings → Context Refresh,
- **Then** cadence shows **Off** and no run has ever executed automatically.

### AC1.2 — Enabling a cadence schedules future runs (maps: PRD §2.5.1, §2.4)
- **Given** an operator sets cadence to Daily at 03:00,
- **When** the setting is saved,
- **Then** Settings shows "Next run: tomorrow 03:00" and the job executes automatically at
  that time without further action.

### AC1.3 — Successful run updates freshness for every active partner (maps: PRD §2.5.2, §2.5.3)
- **Given** a scheduled or manual run completes with no upstream errors,
- **When** the run finishes,
- **Then** every `active` `MicroEntrepreneur`'s `refreshed_at` is updated, their performance
  rollup and achievement/award state reflect the latest pull, and their freshness badge shows
  **fresh**.

### AC1.4 — Run history retains last 5 runs with counts (maps: PRD §2.5.4)
- **Given** more than 5 runs have occurred,
- **When** an operator opens Settings → Context Refresh → run history,
- **Then** exactly the 5 most recent runs are listed, each with start time, duration, and
  refreshed/unchanged/failed counts, and a run with failures links to the specific partners
  that failed.

### AC1.5 — "Run now" triggers an out-of-band run and is disabled mid-run (maps: PRD §2.5.5)
- **Given** no run is currently in progress,
- **When** an operator clicks "Run now,"
- **Then** a run starts immediately outside the schedule, and the "Run now" control becomes
  disabled until that run completes.

### AC1.6 — Overlapping triggers do not run concurrently (maps: PRD §2.5.5, §2.6 edge case)
- **Given** a scheduled run is in progress,
- **When** an operator clicks "Run now" (or the schedule fires again) for the same scope,
- **Then** the second request is queued or rejected with a clear status message, and at no
  point do two runs execute concurrently against the same partner set.

### AC1.7 — Per-partner "Refresh now" updates only that partner (maps: PRD §2.5.6)
- **Given** an operator is on a single partner's Entities row/drawer,
- **When** they click "Refresh now" for that partner,
- **Then** only that partner's context, `refreshed_at`, and freshness badge update; no other
  partner's data or the platform-wide run history is affected.

### AC1.8 — Failure job-wide is visible and non-destructive (maps: PRD §2.6 edge case "Upstream source unavailable")
- **Given** the upstream source is unavailable for an entire scheduled run,
- **When** the run fails,
- **Then** the run is recorded as **Failed** (not Partial), prior freshness data for every
  partner is preserved unchanged, a `FailLoudBanner` is shown in Settings, and every affected
  partner's badge shows **stale** — never a false "fresh" state.

### AC1.9 — Partial failure is distinguished from total failure (maps: PRD §2.6 edge case "Partial failure")
- **Given** a run where some partners refresh successfully and others error,
- **When** the run completes,
- **Then** the run is recorded as **Partial** (not Failed), the successful partners show
  **fresh**, and the failed partners individually show **stale** with a linkable reason — never
  silently marked as refreshed.

### AC1.10 — Unchanged data still advances "last checked" (maps: PRD §2.6 edge case "no changed data")
- **Given** a partner's upstream data has not changed since the last refresh,
- **When** their refresh completes successfully,
- **Then** the run's per-partner outcome is **unchanged** (not failed), `refreshed_at`
  advances, and the freshness badge shows **fresh**.

### AC1.11 — Never-run / disabled state renders as unknown, not false-fresh or false-stale (maps: PRD §2.6 edge case "Job never run")
- **Given** the refresh job has never run for a partner (pre-rollout or cadence still Off),
- **When** that partner's freshness badge is rendered anywhere (Plans, Entities, Dashboard),
- **Then** it shows an explicit unknown state ("—"), never "fresh" or "stale."

### AC1.12 — Deactivated partner excluded from run (maps: PRD §2.6 edge case "partner deactivated")
- **Given** a partner is deactivated before a scheduled run,
- **When** that run executes,
- **Then** the deactivated partner is excluded entirely — no refresh attempt, no change to
  their last-known freshness state.

### AC1.13 — A context refresh alone does not retroactively alter an already-generated plan (maps: PRD §2.5.7)
- **Given** a partner has an existing, already-generated `AgentPlan`,
- **When** a context refresh updates that partner's data,
- **Then** the existing plan's content is unchanged until the next planning cycle picks up the
  new context through the existing agent-loop trigger rules.

---

## 2. Acceptance criteria — Capability 2: Context-Grounded Plan Generation with Rationale

### AC2.1 — A grounded plan cites at least one real evidence field (maps: PRD §3.5.1, §3.5.2)
- **Given** at least one context field from §1.2's evidence list was available at generation
  time,
- **When** an `AgentPlan` is generated for that Goal,
- **Then** its rationale includes at least one typed `EvidenceChip` citation (e.g.
  "performance trend," "location," "tier," "award," "tenure") — not free text.

### AC2.2 — Evidence chips render correctly in the Plans reading pane and list (maps: PRD §3.2, DESIGN §6.2 case 1)
- **Given** a grounded plan with N distinct evidence citations,
- **When** an operator opens that plan in the reading pane,
- **Then** the `RationaleCard` leads with a "Grounded in" row showing each cited chip
  (glyph · label · delta where applicable), the plan list card shows a "grounded (N)" indicator
  matching that count, and each cited `NudgeBlock`'s "Why" row renders its single driving chip
  correctly aligned to that nudge's text.

### AC2.3 — "Grounded (n)" count reflects distinct plan-level citations only (maps: PRD §3.5.5)
- **Given** a plan whose rationale cites 3 distinct signals and whose individual nudges
  additionally cite 2 of those same 3 signals at the nudge level,
- **When** the plan list card renders its grounded indicator,
- **Then** it shows "grounded (3)" — nudge-level citations of already-counted signals do not
  inflate the count.

### AC2.4 — No fabricated citations (maps: PRD §3.5.4)
- **Given** a field was empty/unknown in the partner's profile at generation time,
- **When** that plan's rationale is generated,
- **Then** no evidence chip appears citing that field — the citation set is a strict subset of
  what was actually populated at generation time.

### AC2.5 — Trend citation without prior reading renders as point-in-time, not a fabricated delta (maps: PRD §3.6 edge case)
- **Given** a partner has exactly one `ProgressEvent` reading and no prior reading to diff
  against,
- **When** the plan cites that progress signal,
- **Then** the chip renders a point-in-time value (e.g. "48% of target") and does not display a
  movement delta (e.g. no fabricated "+12%").

### AC2.6 — Generic/fallback plans carry zero per-partner citations, even if fields are populated (maps: PRD §3.6 hard rule, §4.5.3)
- **Given** a plan was generated as a generic fallback (capability 3),
- **When** that plan is rendered anywhere (list card, reading pane),
- **Then** it shows the `GenericPlanBanner` and carries **no** `EvidenceChip` citations, even if
  the partner's profile happens to have some fields populated.

### AC2.7 — Pre-change plans render unchanged, with no retroactive citations (maps: PRD §3.5.6, DESIGN §7 backward-safe)
- **Given** an `AgentPlan` generated before this change shipped (no citation data exists for
  it),
- **When** an operator opens that plan today,
- **Then** `RationaleCard` and `NudgeBlock` render the original plain-prose rationale/why
  unchanged, with no fabricated evidence chips and no error state.

### AC2.8 — Existing rationale/why explainability requirements remain in force (maps: PRD §3.7, regression)
- **Given** any plan, grounded or not,
- **Then** `Nudge.why` still cites real `ProgressEvent` data per the existing non-negotiable
  rule (`docs/specs/agent-planning-spec.md` §4.4, §6.1) — citations are additive, never a substitute
  for a plan lacking a real rationale/why.

---

## 3. Acceptance criteria — Capability 3: Context Completeness Gate

### AC3.1 — Complete-context partner is unaffected (maps: PRD §4.5.1, §4.7 regression)
- **Given** a partner meets the 6-of-8 threshold with both hard-required fields (contactable
  channel, current-window progress event) present,
- **When** their Goal's planning cycle runs,
- **Then** the completeness check passes silently and the existing park/proceed gate (five
  rules, unchanged) governs the outcome exactly as it did before this change.

### AC3.2 — Below-threshold partner triggers Block policy correctly (maps: PRD §4.5.3 Block)
- **Given** a Business is configured with policy = Block, and a partner's Goal fails the
  completeness check,
- **When** the planning cycle runs for that Goal,
- **Then** no `Nudge` content is generated, the plan is marked **blocked**, and the reading
  pane shows only the `ContextGateBanner` (named missing fields, completeness meter, "Fix in
  Entities →" link) — no partial or fake plan body is rendered.

### AC3.3 — Below-threshold partner triggers Generic-fallback policy correctly (maps: PRD §4.5.3 Generic fallback)
- **Given** a Business is configured with policy = Generic fallback, and a partner's Goal
  fails the completeness check,
- **When** the planning cycle runs for that Goal,
- **Then** a segment-level plan is generated, marked **generic**, permanently labeled ("Generic
  plan — built without individualized context"), and carries no per-partner evidence citations
  (see AC2.6).

### AC3.4 — Hard-required fields block regardless of the 6/8 count (maps: PRD §4.6 edge case, §1.1)
- **Given** a partner has 7 of 8 fields populated but is missing a consented contactable
  channel (field 1) or has zero progress-window data (field 5),
- **When** the completeness check runs,
- **Then** the outcome is blocked/generic per policy, regardless of the otherwise-passing 6/8
  count.

### AC3.5 — Blocked and generic plans are visible and filterable everywhere existing statuses are (maps: PRD §4.5.4)
- **Given** at least one blocked and one generic plan exist,
- **When** an operator views the Plans list filter, the Plans list's status totals strip, or
  the Dashboard's plan-status totals,
- **Then** **Blocked** and **Generic** appear as distinct, filterable slices alongside
  verified/running/parked/failed — never hidden or folded into an existing state.

### AC3.6 — Entities completeness meter and freshness badge appear together (maps: PRD §4.5.5)
- **Given** any micro-entrepreneur row in Entities,
- **When** an operator views or expands that row,
- **Then** a completeness meter (`n/8`) is shown with missing required fields named on expand,
  alongside that partner's freshness badge (capability 1) in the same place.

### AC3.7 — Dashboard KPI tiles reflect and filter correctly (maps: PRD §4.5.6)
- **Given** the Dashboard is loaded,
- **Then** "Context freshness" shows the % of active partners refreshed within cadence, and
  "Blocked on incomplete context" shows the count below threshold; clicking the latter filters
  the Plans panel to exactly the blocked slice.

### AC3.8 — Fixed context re-plans normally without a manual unblock action (maps: PRD §4.5.7)
- **Given** a blocked plan's partner has their missing fields corrected (manually or via
  refresh) before the next planning cycle,
- **When** that next cycle runs,
- **Then** the plan is regenerated normally (grounded, per capability 2) with no separate
  manual "unblock" step required.

### AC3.9 — Operator override to generic is a one-time instance action (maps: PRD §4.5.8)
- **Given** a Business's default policy is Block and a specific plan is blocked,
- **When** an operator clicks "Generate a generic plan instead" on that plan,
- **Then** only that one plan is regenerated as generic; the Business's default Block policy
  is unchanged for all other blocked plans.

### AC3.10 — Per-Goal evaluation for multi-Goal partners (maps: PRD §4.6 edge case)
- **Given** a partner has two active Goals, one with sufficient context and one without,
- **When** both Goals' planning cycles run,
- **Then** the sufficient Goal proceeds normally (grounded plan) and the insufficient Goal is
  blocked/generic — independently, in the same cycle, with no cross-contamination.

### AC3.11 — Completeness is presence-based, independent of freshness (maps: PRD §4.6 edge case "complete but stale")
- **Given** a partner has all required fields populated but their last refresh is past cadence
  (stale),
- **When** their plan is generated,
- **Then** the completeness gate passes (fields are present) and the plan is grounded, while
  the freshness badge independently shows **stale** — the two signals are displayed separately,
  never conflated into one status.

### AC3.12 — "No awards yet" is distinguishable from "never checked" (maps: PRD §1.1 field 7, §4.6 edge case)
- **Given** a partner has an explicit "no awards on record" state set,
- **When** the completeness check evaluates field 7,
- **Then** that field counts as populated/satisfied — the partner is not blocked purely for
  lacking an award, distinct from a partner where the field was never evaluated at all.

### AC3.13 — Rollout day baseline is not read as a regression (maps: PRD §4.7 regression)
- **Given** this gate is evaluated for the first time for every partner on rollout day,
- **When** the Dashboard shows initial blocked/stale counts,
- **Then** those counts are documented and communicated as a first-run baseline, not compared
  against a prior (non-existent) gate state as a regression signal.

---

## 4. Regression checks — existing features must be unaffected

These are explicit non-negotiable checks, not new behavior. Each must pass with **zero
observable change** versus pre-change behavior, run against the same scenarios used before
this change shipped.

| # | Regression check | Maps to |
|---|---|---|
| R1 | Existing plan generation for a fully-complete-context partner produces the same `verified/running/parked/failed` outcome as before, governed by the same five park/proceed rules, with the completeness check passing invisibly ahead of it. | PRD §4.7, §4.3 |
| R2 | The daily `.md` export continues to run on its existing cadence for all partners, including stale-context ones — no partner is silently dropped from the export pipeline because of a refresh failure. | PRD §2.7 |
| R3 | A blocked plan produces no `Nudge` and appears in the export's `## Withheld`-equivalent reporting, matching how `parked`/`failed` plans are already excluded today. | PRD §4.7 |
| R4 | Entities CRUD and bulk upload continue to create/edit identity, consent, and contact fields exactly as before; the refresh job only updates performance/achievement/award data on top, never overwriting or bypassing a manual/bulk edit. | PRD §2.7 |
| R5 | Bulk upload and manual CRUD validation rules in Entities are unaffected by the new gate — a record can still be saved successfully in Entities even if it would fail the (separate, planning-time-only) completeness gate. | PRD §4.7 |
| R6 | Dashboard totals and existing KPIs (Goal/Nudge counts) do not shift or double-count purely because a refresh ran — refresh changes context/freshness data only. | PRD §2.7 |
| R7 | Existing partners with no refresh history render with the same Entities/Plans/Dashboard layout and no error state — freshness is additive, never a required field that breaks rendering. | PRD §2.7, DESIGN §7 |
| R8 | Existing `RationaleCard`/`NudgeBlock` rendering, the existing `rationale`/`why` explainability rule, and operator-feedback citation visibility (`AgentFeedback`) all continue to work exactly as before, unmerged with the new context-citation type. | PRD §3.7 |
| R9 | The daily `.md` export's `why` field content is unaffected by the introduction of UI-level evidence citations — citations are a review-UI concept only. | PRD §3.7 |
| R10 | Onboarding flows that create a new `MicroEntrepreneur` and its initial Goals are unaffected — the new gate/refresh/citation features do not alter onboarding forms, validation, or completion criteria. | PRD §2.7, §4.7 (general "must not break" principle) |
| R11 | Existing `PlanStatus` values (`verified`/`running`/`parked`/`failed`) and their meanings are unchanged for plans they already applied to before rollout — `blocked`/`generic` are additive states only. | PRD §4.7 |
| R12 | Login and Team/Settings screens outside the new `ContextRefreshCard` are visually and functionally unchanged. | DESIGN §6.5 |

---

## 5. Success metrics / KPIs

Tracked from rollout and reviewed at each phase gate (§6).

| Metric | Definition | Target / direction | Maps to |
|---|---|---|---|
| **Context freshness coverage** | % of active partners with a determinate freshness state (fresh/stale, not unknown) | 100% within one full cadence cycle of the job being enabled | PRD §6 |
| **Context freshness rate** | % of active partners refreshed within the configured cadence window at any given time (the Dashboard KPI value itself) | Business-set target; trend upward after enablement | PRD §6, DESIGN §6.4 |
| **Refresh job reliability** | % of scheduled/manual runs completing as Succeeded or Partial (not Failed) | No numeric target set here (business-set); flag if Failed rate is non-trivial over any 7-day window | PRD §2.8 (open question on proactive alerting) |
| **Grounded-plan integrity** | % of non-fallback ("grounded") plans shipped with ≥1 real evidence citation | 100% — zero grounded plans ship with zero citations | PRD §6 |
| **Fallback citation integrity** | % of generic-fallback plans carrying zero per-partner evidence citations | 100%, verified via audit query (not just UI spot-check) | PRD §6 |
| **Average grounding depth** | Mean/median "grounded (n)" count across non-fallback plans | Directional — track for trend, not a hard target; a declining trend signals a context-quality problem, not this feature's failure | PRD §3, informs operator trust |
| **Context completeness rate** | % of active partners at/above the 6-of-8 threshold (Dashboard "Blocked on incomplete context" KPI, inverted) | Business-set target; trend toward target as data-quality fixes land | PRD §4.5.6, §6 |
| **Block vs. generic-fallback mix** | Of partners failing the gate, % blocked vs. % generic (by Business policy) | Informational — validates the policy config is actually being exercised as intended per Business | PRD §4.8 |
| **Operator trust in individualization** (qualitative) | Operator survey/interview: "Can you tell this plan is genuinely individualized?" pre/post rollout; or proxy — reviewer time-to-acknowledge on grounded vs. generic/blocked plans | Directional improvement in stated trust and/or reduced review time on grounded plans | PRD §0, §3.1 (the stated problem this capability fixes) |
| **Gate false-positive rate** | % of blocked/generic plans where an operator immediately fixes context and the very next cycle passes cleanly (proxy for "gate was too strict/threshold miscalibrated") | Track and review at each phase gate; a high rate signals the 6-of-8 threshold or hard-required fields need revisiting | PRD §4.8 (threshold not yet validated with business) |

---

## 6. Rollout plan

### 6.1 Principles
- All three capabilities ship behind **feature flags**, defaulting **off** — consistent with
  PRD §2.5.1's "no silent behavior change" requirement, extended here to all three
  capabilities, not just the refresh job's cadence default.
- Capabilities can be flagged and staged **independently** — completeness-gate policy
  (Block/Generic) and refresh cadence are already required to be configurable per PRD §2.5.1
  and §4.5.3, so the flags reuse that same configurability rather than introducing a second
  toggle mechanism.
- Every phase gate below must pass its regression checks (§4) before proceeding.

### 6.2 Phase 0 — Internal dark launch (flags off, instrumentation only)
- Ship all three capabilities behind flags, fully off. Refresh job cadence defaults Off
  (already required, PRD §2.5.1); grounded-rationale citation logic and completeness-gate
  checks run in shadow/log-only mode where feasible, without altering visible `PlanStatus` or
  rationale content.
- **Exit criteria:** R1–R12 regression checks pass with flags off; no visible change to any
  existing screen versus pre-change baseline.

### 6.3 Phase 1 — Single pilot Business, flags on
- Enable all three flags for one volunteer/pilot Business only. Set completeness-gate policy
  explicitly (Block or Generic — an intentional choice, not the unresolved platform-wide
  default per PRD §4.8) for that Business.
- Enable refresh cadence (Daily or Weekly) for that Business's partners only.
- **Exit criteria:**
  - AC1.1–AC1.13, AC2.1–AC2.8, AC3.1–AC3.13 all pass for the pilot Business's data.
  - Context freshness coverage reaches 100% (determinate state) within one cadence cycle
    (§5).
  - Grounded-plan and fallback-citation integrity both at 100% (§5), verified by audit query.
  - No regression check (§4) fails for the pilot Business or for any other Business (flags
    must be scoped correctly — no cross-Business leakage).
  - Pilot operator feedback collected on trust/clarity of citations and gate banners
    (qualitative input into the "operator trust" KPI, §5).

### 6.4 Phase 2 — Expanded rollout (subset of Businesses)
- Enable for a broader subset (e.g. 25–50% of active Businesses), still per-Business
  configurable policy and cadence.
- **Exit criteria:**
  - All Phase 1 metrics hold at the larger scale; no metric regresses beyond agreed tolerance
    (e.g. refresh job Failed-run rate stays low, gate false-positive rate stays low per §5).
  - Dashboard/Entities/Plans render correctly across the mix of flagged-on and flagged-off
    Businesses simultaneously (proves the flags are additive and isolated, not a global
    schema change).
  - No support/escalation volume spike attributable to blocked plans or confusing banners.

### 6.5 Phase 3 — Full rollout
- Enable for all Businesses. Refresh cadence and completeness policy remain per-Business
  configurable (still defaulting Off/unset for any Business that hasn't explicitly opted in,
  per the same "no silent change" principle).
- **Exit criteria:** all success metrics (§5) trending toward target platform-wide; all
  regression checks (§4) continue to pass under full production load.

### 6.6 Rollback criteria (any phase)
Roll back (disable the relevant flag(s) for the affected scope) immediately if any of the
following occur:
- **Any regression check (§4) fails** for a Business or partner that did not have the new
  capabilities enabled — indicates flag isolation is broken (a "dark" capability leaking into
  live behavior).
- **A refresh run corrupts or wipes existing context/freshness data** rather than failing
  cleanly and preserving prior state (violates PRD §2.6's "prior freshness data is preserved"
  edge case) — roll back the refresh job flag, investigate before re-enabling.
- **Fallback-citation integrity drops below 100%** (a generic-fallback plan is found carrying
  a per-partner citation) — this is a hard rule (PRD §3.6); any occurrence is a rollback
  trigger for the grounded-rationale flag, not a tunable metric.
- **Existing `PlanStatus` values change meaning or existing plans are miscategorized** into
  `blocked`/`generic` incorrectly — roll back the completeness-gate flag for the affected
  scope.
- **Gate false-positive rate is materially high** (e.g. a large share of partners immediately
  and correctly-formatted plans get blocked/generic despite genuinely adequate context) —
  signals the 6-of-8 threshold or hard-required fields are miscalibrated; roll back to
  reassess the threshold (PRD §4.8 open question) rather than let operators lose trust in the
  gate.
- **Daily `.md` export breaks or double-counts/drops Nudges** for any partner, flagged or not
  — export correctness is a hard regression boundary (R2, R3, R9); roll back whichever
  capability's change touched export-adjacent logic until fixed.
- **Overlapping refresh runs execute concurrently against the same partner set** (violates PRD
  §2.6) — roll back "Run now" / scheduled-run availability for the affected scope until the
  concurrency guarantee is restored.

Rollback for any one capability does not require rolling back the other two — the flags are
independent per §6.1, so (for example) a refresh-job issue can be rolled back while grounded
rationale and the completeness gate remain live, provided their own regression checks still
pass independently.

---

## 7. Traceability summary

| PRD requirement | Acceptance criteria |
|---|---|
| §2.5.1 (cadence config, default Off) | AC1.1, AC1.2 |
| §2.5.2, §2.5.3 (run updates + freshness state) | AC1.3, AC1.11 |
| §2.5.4 (run history) | AC1.4 |
| §2.5.5 (Run now, no overlap) | AC1.5, AC1.6 |
| §2.5.6 (per-partner refresh) | AC1.7 |
| §2.5.7 (refresh doesn't retroactively alter plans) | AC1.13 |
| §2.6 (edge cases: failure, partial, unchanged, never-run, deactivated) | AC1.8, AC1.9, AC1.10, AC1.11, AC1.12 |
| §2.7 (impact on existing features) | R2, R4, R6, R7 |
| §3.5.1–.2 (citation minimum + typed chips) | AC2.1, AC2.2 |
| §3.5.5 (grounded-n count) | AC2.3 |
| §3.5.4 (no fabricated citations) | AC2.4 |
| §3.6 (edge cases: trend w/o prior, fallback zero-citation) | AC2.5, AC2.6 |
| §3.5.6 (backward-safe rendering) | AC2.7 |
| §3.7 (impact on existing features) | AC2.8, R8, R9 |
| §4.5.1–.2 (pre-model completeness check) | AC3.1 |
| §4.5.3 (block / generic outcomes) | AC3.2, AC3.3 |
| §1.1 hard-required fields | AC3.4 |
| §4.5.4 (visible/filterable new states) | AC3.5 |
| §4.5.5 (Entities meter + freshness) | AC3.6 |
| §4.5.6 (Dashboard KPIs) | AC3.7 |
| §4.5.7 (re-evaluation, no manual unblock) | AC3.8 |
| §4.5.8 (one-off generic override) | AC3.9 |
| §4.6 (edge cases: multi-goal, stale-vs-complete, no-awards-yet, rollout baseline) | AC3.10, AC3.11, AC3.12, AC3.13 |
| §4.7 (impact on existing features) | AC3.1, R1, R3, R5, R11 |
| §6 (product-level success criteria) | §5 metrics table (all rows) |

Open questions carried forward from the PRD (§2.8, §3.8, §4.8 — block-vs-generic default
policy, exportability of generic-fallback nudges, refresh-cadence scope, "no awards yet"
mechanism) are **not** resolved by this document; they remain product decisions to be made
before or during Phase 1 (§6.3), since the pilot Business needs an explicit policy choice to
begin.

---

**STATUS**
- **Proven:** Read `docs/product/changes/PRD-CHANGE.md`, `docs/product/changes/DESIGN-CHANGE.md`, `prototype/redesign.html`,
  and relevant sections of `docs/specs/agent-planning-spec.md` and `docs/architecture/data-model.md` (existing
  `PlanStatus`, park/proceed gate, and export/`Withheld` mechanics) to ground every acceptance
  criterion in an existing, real requirement or code concept. Wrote
  `docs/product/changes/ACCEPTANCE-CHANGE.md` with Given/When/Then acceptance criteria for all three
  capabilities (including refresh failure/retry, partial/missing context, block-vs-fallback,
  and rationale-citation rendering), an explicit regression-check table for existing plan
  generation/onboarding/dashboard/export/Entities behavior, a success-metrics/KPI table, a
  phased flag-based rollout plan with rollback criteria, and a full traceability table mapping
  every criterion back to a PRD requirement.
- **Unproven:** No code was written or executed; no test was run against a real system; the
  metrics targets marked "business-set" are not yet set by any Business; the three PRD open
  questions (§2.8/§3.8/§4.8) remain genuinely open and are called out at the point (Phase 1)
  where they block progress.
- **Open questions:** Same three carried from the PRD — block-vs-generic default policy,
  refresh-cadence scope (platform-wide vs. per-Business), and how "no awards yet" is set —
  plus whether generic-fallback nudges are exportable, all of which need a decision before
  Phase 1 pilot selection.
