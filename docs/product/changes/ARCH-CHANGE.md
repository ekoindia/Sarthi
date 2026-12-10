# ARCH-CHANGE — Context-grounded planning: freshness, cited rationale, completeness gate

**Owner:** Architecture · **Status:** Draft, for review before build
**Date:** 2026-08-01
**Implements:** [`docs/product/changes/DESIGN-CHANGE.md`](DESIGN-CHANGE.md) (approved spec) + `prototype/redesign.html` (visual ref).
**Defers to:** [`docs/specs/agent-planning-spec.md`](../../specs/agent-planning-spec.md) (behavior contract),
[`docs/architecture/agent-engine-architecture.md`](../../architecture/agent-engine-architecture.md) (engine internals),
[`docs/architecture/data-model.md`](../../architecture/data-model.md) / `db/migrations/` (schema),
[`docs/specs/api-contract.md`](../../specs/api-contract.md) (wire).

**Scope note.** This is the integration architecture for three changes to the **already-built**
planning engine and review UI. It names what to **reuse / modify / add**, the integration points,
data flow, and failure behavior. It does **not** design DB schema or API signatures in detail —
those are deferred to the data-model/migration and api-contract stages and only *referenced* here.

---

## 0. Stance in one paragraph

All three features are one story — *"is this plan built on good, current, complete context?"* — so
they plug into **one existing seam**: the deterministic harness in `apps/server/src/agent/` that
assembles a read-only bundle, runs a **code-side gate before any model call**, invokes the reasoning
layer, and writes a versioned `AgentPlan`+`Nudge`. We add **one new context tier** to that bundle, a
**scheduled job** that keeps it current, and **one new gate branch** that refuses to plan on a
half-empty profile. The model still only ever writes prose over harness-computed facts; nothing here
lets it fabricate. On the web side, everything lands inside the shipped three-panel inbox / Apple-calm
token system — new display primitives, no new layout paradigm, no new colour ramp (DESIGN-CHANGE §3–§4).

The connective tissue is the **existing dirty-queue** (`AgentEngine.markDirty`/`drain`): the refresh
job (F1) marks goals dirty → the engine re-plans them → grounded rationale (F2) and the completeness
gate (F3) run inside that same re-plan. Build order is F1 → F3 → F2, because F2's evidence chips read
the snapshot F1 produces and the gate F3 guards.

---

## 1. Component diagram

```mermaid
flowchart TB
    subgraph S2["In-process scheduler (system-arch S2 — NEW wiring)"]
        CRJ["ContextRefreshJob<br/>(cadence from app_setting)"]
    end
    subgraph SVC["Server — apps/server/src/agent (existing harness)"]
        SNAP["contextSnapshot.js NEW<br/>rollup: performance / achievements / awards"]
        ENG["engine.js MOD<br/>markDirty · drain · dailySweep"]
        PLAN["planner.js MOD<br/>assemble bundle + T4 context tier"]
        GATE["domain/gate.js MOD<br/>+ completeness branch (Ring A)"]
        COMP["domain/completeness.js NEW<br/>required fields + threshold"]
        REAS["reasoning/localComposer + providers/prompt MOD<br/>emit evidence citations"]
        VAL["reasoning/validator.js MOD<br/>optional citation check"]
    end
    subgraph DATA["SQLite (additive migration 0009 — deferred detail)"]
        SNAPT[("me_context_snapshot<br/>+ context_refresh_run")]
        PLANT[("agent_plan / nudge<br/>+ grounded_in · is_generic_fallback")]
    end
    subgraph WEB["apps/web/src/features (existing screens)"]
        SET["settings ▸ ContextRefreshCard NEW"]
        PLANS["plans ▸ RationaleCard/NudgeBlock/PlanCard/PlanDetail MOD<br/>+ EvidenceChip/FreshnessBadge/GateBanner/GenericBanner NEW"]
        ENT["entities ▸ ME table+drawer MOD<br/>+ CompletenessMeter/FreshnessBadge"]
        DASH["dashboard ▸ 2 KpiTiles + Blocked/Generic slices MOD"]
    end

    CRJ -->|"re-pull latest"| SNAP
    SNAP --> SNAPT
    SNAP -->|"mark ME's goals dirty"| ENG
    ENG --> PLAN
    PLAN -->|"reads snapshot (T4)"| SNAPT
    PLAN --> GATE --> COMP
    PLAN --> REAS --> VAL
    PLAN --> PLANT
    SET -->|"cadence / run-now / history"| CRJ
    PLANT --> PLANS
    SNAPT --> ENT & DASH
    PLANT --> DASH
```

---

## 2. The shared new concept: the ME **context snapshot**

DESIGN-CHANGE §1.4 records the real gap: *performance / achievement / award context is not a
first-class profile field today* — it lives in `progress_event` rows and per-goal `goal` rollups.
All three features need one **materialized, timestamped, per-ME context snapshot** to read from:

- **What it holds (illustrative, product owns the exact set):** latest performance trend (e.g. MoM
  earnings/GTV movement rolled across the ME's active goals), recent achievements, awards/recognitions,
  `tier`, `tenure_start`→tenure, `geo_state`/`geo_city`, channel opt-ins — the signals the planner
  cites and the completeness gate checks.
- **Provenance:** re-derived from data **the app already owns** — `progress_event` (the achievement
  ledger) and the `goal` denormalized rollups (`progress_value`/`pace_status`, maintained every cycle
  by `progress.js`). Where a `progress_event.source = 'system_feed'` integration exists, that feed is
  the upstream for awards/performance the app doesn't compute itself — **that external integration is a
  named seam, deferred** (resolves DESIGN-CHANGE §9 open question by scoping F1's source to in-app data
  + one pull seam, not an unbounded new integration).
- **Storage (additive, deferred to migration 0009):** a `me_context_snapshot` row per ME carrying the
  rolled-up fields + `context_refreshed_at` + a completeness summary, plus a `context_refresh_run`
  table for job history. No existing table is altered; a fresh checkout with an empty snapshot table
  behaves exactly as today (freshness "—", completeness derived on read).

This snapshot is the single source the freshness badge, the evidence chips, the completeness meter, and
the dashboard KPIs all read — "one truth, surfaced where the operator can act" (DESIGN-CHANGE §6.3).

---

## 3. Feature 1 — Scheduled Context Refresh Job

**Goal:** a recurring job re-pulls each ME's latest performance/achievement/award data into the
snapshot so plans build on current context, not stale onboarding data.

**Reuse**
- `AgentEngine.markDirty` / `drain` (`engine.js`) — after refreshing an ME, mark its active goals dirty
  so the engine re-plans them on fresh context via the existing debounced dirty-queue. No new re-plan
  path.
- Settings capability stack — `appSettingsStore.js` + `settings/controller.js` + `settings/http.js`
  hold the LLM-provider selection today; the refresh **cadence/time-of-day** are the same kind of
  non-secret config and reuse the same `app_setting` table and controller pattern.
- `dailySweep` cadence precedent — the engine already models a daily, `asOf`-driven sweep; F1 is a
  sibling scheduled job on the same clock.

**Modify**
- `engine.js` — add a `refreshContext(asOf, { businessId? })` method that iterates active MEs, calls the
  snapshot builder, records a run row, and marks affected goals dirty. Thin orchestration, mirrors
  `dailySweep`.
- `agent/config.js` — cadence defaults + the snapshot source config (all optional, safe defaults, read
  through this one module per the config capability).
- `ports/dataStore.js` + `ports/sqliteDataStore.js` — additive read/write accessors for the snapshot
  and run-history tables (interface additions only; existing methods untouched).
- Server wiring (`apps/server/src/index.js` / app assembly) — start a **minimal in-process scheduler** (the
  S2 "Job Runner" named in system-architecture §2, §5 — *specified but not yet wired*). It ticks on an
  interval, reads cadence from settings, and fires `refreshContext`. Reuse `AGENT_*`-style env only for
  a dev override; the operator-facing control is Settings.

**Add**
- `domain/contextSnapshot.js` — pure builder: `(ME, its goals, progress events) → snapshot`. Reads the
  same `progress_event`/`goal` state `progress.js` already derives from, so it never disagrees with the
  plan's own numbers.
- `agent/contextRefreshJob.js` (or `apps/server/src/scheduler/`) — the recurring job: enumerate MEs
  per-business, refresh, tally `refreshed / unchanged / failed`, persist a `context_refresh_run`.
- Settings API surface for cadence, last/next run, run history, and **Run now** (out-of-band trigger).

**Integration points**
- **Config in:** Settings `ContextRefreshCard` → `app_setting` (`context_refresh.cadence`,
  `.time_of_day`, `.day_of_week`).
- **Trigger out:** scheduler tick or "Run now" → `engine.refreshContext` → `markDirty` → next `drain`
  re-plans, so freshened context flows into new grounded plans automatically.
- **Read surfaces:** snapshot `context_refreshed_at` → `ContextFreshnessBadge` on Plans/Entities and the
  Dashboard "Context freshness" KPI.

**Data flow**
`scheduler tick → for each active ME → contextSnapshot.build() → upsert me_context_snapshot +
context_refreshed_at → markDirty(ME's goals) → context_refresh_run row (counts) → engine.drain re-plans
dirty goals`.

**Failure / edge**
- **Per-ME isolation:** one ME's refresh failing (e.g. a source read error) tallies as `failed` and
  does **not** abort the run; the snapshot keeps its last-known values and its badge shows **stale**,
  never a blank that masquerades as fresh.
- **Idempotent & debounced:** re-running produces the same snapshot; ten dirty goals for one ME still
  collapse to the engine's existing one-marker-per-goal debounce.
- **Overlap guard:** a tick that fires while a run is in progress is a no-op (single-writer SQLite;
  the "Run now" button disables while running, per DESIGN-CHANGE §6.1).
- **Empty/first-run:** no run yet → Settings shows "No refresh has run yet"; badges render "—".
- **Cadence Off:** scheduler skips; manual "Run now" still works.
- **UI states** reuse `FailLoudBanner` (error+retry) and skeleton rows (DESIGN-CHANGE §6.1, §7).

---

## 4. Feature 2 — Context-Grounded Plan Generation with Rationale

**Goal:** the plan cites which context pieces (performance trend, tier, awards, location, tenure …)
drove each nudge, surfaced in the UI so operators see it is individualised, not templated.

**Reuse**
- The **forced `emit_plan` structured-output contract** (`reasoning/providers/prompt.js`) and the
  three-ring guardrail model — citations ride *inside* the existing schema, additively.
- `localComposer.js`'s `buildRationale`/`buildConsidered` already assemble rationale from the fact
  block; F2 extends them to also emit **structured evidence**, so the deterministic (offline) path is
  grounded by construction and the LLM providers get the same optional fields.
- The UI `RationaleCard` (DESIGN-CHANGE §1.3) already renders a `plan.rationale` string and is designed
  to fall back to plain body when no citations exist — the backward-safe seam is already there.

**Modify**
- `planner.js` — assemble a **T4 `context` tier** into the bundle from the snapshot (§2), alongside the
  existing T1 facts / T2 policy / T3 history. Persist the returned citations as additive plan/nudge
  metadata.
- `reasoning/localComposer.js` — emit `rationale.grounded_in: EvidenceChip[]` (glyph · label · delta ·
  source) and, per nudge, a `cited_signal` naming the one signal that drove its "Why". Each chip is
  built from a real snapshot/`progress_event` field — no chip without a backing fact.
- `reasoning/providers/prompt.js` — add a `<context>` block to `userMessage` and **additive optional**
  `grounded_in` (on rationale) + `cited_signal` (on nudge) to `EMIT_PLAN_TOOL`; extend `toolInputToDraft`
  to carry them. Existing required fields unchanged, so all three real providers keep working.
- `reasoning/validator.js` — an **optional, additive** citation-consistency check (Ring C): a cited
  signal must exist in the bundle's context tier. This is advisory — it does **not** replace or weaken
  the existing hard factuality rule that every `why` number traces to `<facts>`.
- Web: `RationaleCard.tsx` (leading "Grounded in" chip row + freshness badge in meta), `NudgeBlock.tsx`
  ("Why" carries one `EvidenceChip`), `PlanCard.tsx` ("grounded (n)" micro-tag), `types.ts`/`formatters.ts`,
  `plans.css`.

**Add**
- Web `EvidenceChip`, `ContextFreshnessBadge` (DESIGN-CHANGE §5) — pure token-driven display.
- Additive persistence for citations (migration 0009): a `grounded_in` JSON column on `agent_plan` and a
  `cited_signal` on `nudge` (or a lightweight `plan_evidence` side table) — **schema deferred**.

**Integration points**
- **In:** snapshot (§2) → planner T4 context tier → composer/model.
- **Out:** `emit_plan.grounded_in` + `nudge.cited_signal` → persisted → plans API → `RationaleCard` /
  `NudgeBlock` chips. The evidence trace lets an operator go nudge → chip → (optionally) the backing
  `progress_event`.

**Data flow**
`snapshot → bundle.context (T4) → composer/model emits grounded_in + per-nudge cited_signal →
Ring C citation check (advisory) → persist on plan/nudge → GET plans → EvidenceChips render`.

**Failure / edge**
- **Backward-safe:** a plan with no citations renders exactly as today (RationaleCard plain body); old
  persisted plans have no `grounded_in` and are unaffected.
- **No false evidence:** a **generic-fallback** plan (F3) carries **no** evidence chips — its rationale
  is explicitly segment-level, never dressed as individualised (DESIGN-CHANGE §6.2 case 3).
- **Export stays presentation-free:** citations are a review-UI/audit artifact and are **not** added to
  the `daily-plan.v1` `.md` (planning-spec §5.3; agent-engine-architecture §10) — the exporter is
  untouched.
- **Advisory validator failure** logs/flags but never hard-fails a plan on its own (avoids a new
  false-negative that blocks otherwise-valid plans).

---

## 5. Feature 3 — Context Completeness Gate

**Goal:** before generating a plan, check minimum required context fields are populated; if missing,
flag it and either **block** or fall back to a **clearly-labelled generic plan** (per-business policy).

**Reuse**
- The **existing park/proceed gate** (`domain/gate.js`) — DESIGN-CHANGE §1.4 is explicit: this adds
  **one new pre-model branch** to that same first-true-wins gate, not a parallel system. Runs in Ring A,
  **before any model call**, so a blocked plan costs zero tokens.
- The existing `failed`-plan machinery (`persistWithheld` in `planner.js`) — a **blocked** plan is a
  `failed` plan with a new reason, reusing the "needs a data fix / operator attention" treatment the UI
  already gives `failed` (DESIGN-CHANGE §6.2: blocked maps to the failed ramp).
- The status-token grammar — no new colour: blocked→`failed` ramp, generic→`running` ramp
  (DESIGN-CHANGE §2, §4).

**Modify**
- `domain/gate.js` — insert the completeness branch. **Placement:** immediately after rule 1 (goal
  active) and before the achieved/fatigue/contact walls, because "do we have enough context to
  individualise at all" is logically upstream of "should we nudge this cycle." Two outcomes by policy:
  - **block** → `decision: 'fail'`, `withheldReason: 'context_incomplete'` (no model call, no nudge).
  - **generic** → `decision: 'proceed'` but with a `genericFallback: true` flag threaded to the composer.
- `planner.js` — read the completeness result from the snapshot/gate; on **generic**, compose from
  **segment/tier-level defaults** and set `is_generic_fallback = true` on the plan (status stays
  `running`), with a rationale framed as segment-level and **no evidence chips**. On **block**, persist
  the `failed`+`context_incomplete` plan.
- `agent/config.js` — the **required-field set** and **pass threshold** (business-configurable;
  illustrative default in DESIGN-CHANGE §6.3), and the per-business **block-vs-generic policy** default.
- Web: `PlanDetail.tsx` (three cases: grounded / blocked→`ContextGateBanner` replaces body /
  generic→`GenericPlanBanner` pinned), `PlanCard.tsx` (blocked strip reusing `.eko-withheld--fail`;
  "Generic" pill), dashboard `KpiRow`/`PlanStatusTotalsStrip` (two KPI tiles + Blocked/Generic slices),
  entities ME table+drawer (Context meter + missing-field list), `types.ts`.

**Add**
- `domain/completeness.js` — pure check: `(snapshot, requiredSet, threshold) → { complete, missing[],
  score, total }`. One function, unit-testable, reused by the gate, the entities meter, and the dashboard
  count so all three agree.
- Web `ContextCompletenessMeter`, `ContextGateBanner`, `GenericPlanBanner` (DESIGN-CHANGE §5).
- Additive: reason value `context_incomplete` + a `is_generic_fallback` flag (migration 0009). Because a
  blocked plan writes **no** nudge, the fixed `nudge.withheld_reason` CHECK is not hit at runtime; the
  plan-level reason rides the same `rationale`-derived path the store uses today
  (`sqliteDataStore.deriveWithheldReason`) until the enum is formally extended — **schema deferred**.

**Integration points**
- **In:** snapshot completeness summary (§2) → `completeness.js` → gate branch.
- **Out (block):** `failed`+`context_incomplete` plan → Plans `ContextGateBanner` ("Fix in Entities →"
  deep link) + Dashboard "Blocked on incomplete context" tile → Entities meter where the operator fixes
  the fields → next re-plan clears it.
- **Out (generic):** `running`+`is_generic_fallback` plan → `GenericPlanBanner` + "Generic" pill.

**Data flow**
`snapshot → completeness.check → gate: block ⇒ persistWithheld(failed, context_incomplete) |
generic ⇒ proceed(genericFallback) ⇒ segment-default composition ⇒ plan(is_generic_fallback) |
complete ⇒ normal grounded path (F2)`.

**Failure / edge**
- **Completeness ≠ freshness.** A *stale but complete* profile still generates a normal grounded plan
  (stale = gold badge, not blocked); only *missing required fields* gate. Stated explicitly so a refresh
  lag never silently blocks planning.
- **Self-clearing:** fixing the fields in Entities (or the next successful refresh) marks the goal dirty
  → re-plan flips blocked→grounded with no manual un-block.
- **Honest generic:** the generic plan is always labelled, banner non-dismissible, and carries no false
  citations (DESIGN-CHANGE §6.2, §7).
- **Threshold change** re-evaluates on the next cycle (no retro-rewrite of history; versions supersede as
  usual, planning-spec §2.4).
- **No double-counting:** the same `completeness.js` result backs the gate, the entities meter, and the
  dashboard "Blocked" count — one number everywhere.

---

## 6. Touched existing files / modules

| Area | File | Change |
|---|---|---|
| **Server / engine** | `apps/server/src/agent/engine.js` | **MOD** — `refreshContext()`; mark dirty post-refresh |
| | `apps/server/src/agent/planner.js` | **MOD** — T4 context tier; generic-fallback + block paths; persist citations/flag |
| | `apps/server/src/agent/domain/gate.js` | **MOD** — one new completeness branch (Ring A) |
| | `apps/server/src/agent/domain/completeness.js` | **ADD** — required-field check |
| | `apps/server/src/agent/domain/contextSnapshot.js` | **ADD** — snapshot rollup builder |
| | `apps/server/src/agent/contextRefreshJob.js` (+ minimal scheduler) | **ADD** — recurring job (S2) |
| | `apps/server/src/agent/reasoning/localComposer.js` | **MOD** — emit evidence + generic composition |
| | `apps/server/src/agent/reasoning/providers/prompt.js` | **MOD** — `<context>` block; additive `emit_plan` fields |
| | `apps/server/src/agent/reasoning/validator.js` | **MOD** — advisory citation check |
| | `apps/server/src/agent/config.js` | **MOD** — cadence, required-field set, threshold, policy defaults |
| | `apps/server/src/agent/ports/{dataStore,sqliteDataStore}.js` | **MOD** — snapshot / run-history / citation accessors |
| | `apps/server/src/agent/router.js` | **MOD** — context-refresh run-now / status routes |
| | `apps/server/src/index.js` (app wiring) | **MOD** — start in-process scheduler |
| **Server / settings** | `apps/server/src/settings/{appSettingsStore,controller,http}.js` | **MOD** — cadence keys + refresh-card API (reuse pattern) |
| **DB** | `db/migrations/0009_context_refresh.sql` | **ADD** — snapshot, run-history, additive plan columns/flag (**detail deferred**) |
| **Web / tokens** | `apps/web/src/styles/tokens.css` | **MOD** — semantic aliases + primitives (DESIGN-CHANGE §4) |
| **Web / plans** | `RationaleCard, NudgeBlock, PlanCard, PlanDetail`, `types.ts`, `formatters.ts`, `plans.css` | **MOD** — evidence/freshness/gate/generic |
| | `EvidenceChip, ContextFreshnessBadge, ContextGateBanner, GenericPlanBanner` | **ADD** |
| **Web / entities** | `microEntrepreneurs` table + drawer, `types.ts` | **MOD** — Context + Freshness columns/section |
| | `ContextCompletenessMeter` | **ADD** |
| **Web / dashboard** | `KpiRow`/`KpiTile`, `PlansPanel`/`PlanStatusTotalsStrip` | **MOD** — 2 tiles + Blocked/Generic slices |
| **Web / settings** | `settings/components` + api/hooks | **MOD/ADD** — `ContextRefreshCard` |

---

## 7. Backward-compatibility notes

- **Additive-only schema.** No existing table/column/enum is edited; migration 0009 adds tables and
  nullable columns. An install with an empty snapshot table and no `grounded_in`/flag behaves exactly as
  today — freshness "—", no chips, no gate blocks. (Follows the numbered-migration capability: new file,
  never edit a shipped one.)
- **Status enum unchanged.** "Blocked" reuses `failed`; "generic" reuses `running` + a flag — the
  `agent_plan.status` and `nudge.channel/withheld_reason` CHECK constraints are untouched at runtime, so
  the existing wire contract and `apps/web/src/features/plans/types.ts` extend with **optional** fields only.
- **`emit_plan` contract preserved.** New citation fields are optional; all three reasoning providers
  (offline/Anthropic/OpenRouter/Claude CLI) and the Ring C validator keep working unchanged. The hard
  factuality/tone rules and the ≤2-turn repair loop are unmodified.
- **Export untouched.** `daily-plan.v1` and the exporter (`agent/export/*`) get no new fields; the `.md`
  stays presentation-free.
- **Planning determinism preserved.** Gate-in-code, first-true-wins ordering, dirty-queue debounce, and
  versioned-supersede semantics are all reused, not replaced. Same bundle → same gate outcome.
- **Config through one module.** Cadence/thresholds read via `agent/config.js`; operator-facing cadence
  via the `app_setting` table — no scattered `process.env`, no secrets added.

---

## 8. Non-goals (explicit)

- **No DB schema or API signatures in detail** — referenced and deferred to the data-model/migration and
  api-contract stages.
- **No external integration build** — the `system_feed` upstream for awards/performance the app doesn't
  compute itself is a named seam, not built here.
- **No new reasoning provider, model tier, or prompt-caching change** — F2 rides the existing providers.
- **No change to the factuality guardrail, consent/fatigue/quiet-hours walls, or the export pipeline.**
- **No new colour ramp or layout paradigm** — new meanings alias existing status ramps (DESIGN-CHANGE §4).
- **Which fields are "required" and the pass threshold, and block-vs-generic default** — product/domain
  decisions; architecture provides the check, the gate branch, and both labelled outcomes.
- **No delivery-outcome feedback loop** — out of scope (inherits planning-spec open questions).
- **No fix to the `plans.css` `--brand`/`--ink` alias drift** — noted, separate cleanup.

---

## 9. Deferred to later stages

| Concern | Owner stage |
|---|---|
| `me_context_snapshot`, `context_refresh_run`, `agent_plan.grounded_in`, `nudge.cited_signal`, `is_generic_fallback`, `context_incomplete` reason | data-model.md + `db/migrations/0009_*` |
| Refresh run-now / status / history + cadence endpoints; plans grounded-fields wire shape | api-contract.md |
| Required-field set, threshold, block-vs-generic per-business policy values | product/config |
| `system_feed` upstream adapter for externally-sourced awards/performance | later integration |
| E2E specs (Playwright) — cadence set, run-now, blocked-plan gate, generic-fallback label, evidence chips visible | e2e capability |

---

## STATUS

- **Proven:** Read the approved spec (`docs/product/changes/DESIGN-CHANGE.md`) and the current implementation it targets
  — `agent/engine.js`, `planner.js`, `domain/gate.js`, `domain/progress.js`, `domain/escalation.js`,
  `reasoning/localComposer.js`, `reasoning/providers/prompt.js`, `agent/config.js`,
  `ports/sqliteDataStore.js` (confirmed `agent_plan.withheld_reason` is *derived from rationale text*,
  not a stored column — the store's documented schema-gap workaround), `db/migrations/0002_entities_goals.sql`,
  `db/migrations/0005_app_settings.sql`, and the `docs/specs/agent-planning-spec.md` / `agent-engine-architecture.md`
  / `system-architecture.md` (§5 triggering, §7 read-models, S2 scheduler) behavior/engine contracts,
  plus the `apps/web/src/features/plans` component/`types.ts` inventory. Authored `docs/product/changes/ARCH-CHANGE.md`
  covering all three features with reuse/modify/add, integration points, data flow, failure/edge, a
  component diagram, a touched-files table, backward-compat, and non-goals — every integration point maps
  to a seam that exists in the code (dirty-queue, Ring A gate, `emit_plan` contract, settings/`app_setting`,
  numbered migrations).
- **Unproven:** Design only — no code, migration, scheduler, or job was written or run; no plan was
  generated against a snapshot; nothing was tested. The in-process S2 scheduler is *specified* in
  system-architecture but **not currently wired** in `index.js` — F1 introduces that wiring, which is a
  new runtime surface not yet exercised. Model IDs and the reasoning path are inherited from existing docs,
  not re-verified here.
- **Open questions:** (1) The required-context field set, pass threshold, and the per-business
  block-vs-generic default (product owns — DESIGN-CHANGE §9). (2) Exact snapshot contents and whether
  awards/performance need the `system_feed` upstream or are fully derivable from `progress_event`.
  (3) Whether citations (`grounded_in`) persist as JSON columns or a `plan_evidence` side table (data-model
  stage). (4) Refresh cadence granularity (per-platform vs. per-business) and default time-of-day.
</content>
</invoke>
