# JOB-PIPELINE-CHANGE — Context Refresh job, grounded-plan pipeline, completeness gate

**Owner:** Jobs & Generation-Pipeline Architecture · **Status:** Draft, for review before build
**Date:** 2026-08-01
**Implements:** the runtime/orchestration detail of [`docs/product/changes/ARCH-CHANGE.md`](ARCH-CHANGE.md) (§3 F1,
§4 F2, §5 F3) on the schema of [`docs/product/changes/DATA-MODEL-CHANGE.md`](DATA-MODEL-CHANGE.md) over the wire of
[`docs/product/changes/API-CONTRACT-CHANGE.md`](API-CONTRACT-CHANGE.md), for [`docs/product/changes/DESIGN-CHANGE.md`](DESIGN-CHANGE.md)
(approved spec) + `prototype/redesign.html` (visual ref).
**Defers to:** [`docs/architecture/agent-engine-architecture.md`](../../architecture/agent-engine-architecture.md) (engine internals),
[`docs/specs/agent-planning-spec.md`](../../specs/agent-planning-spec.md) (behaviour contract),
[`docs/architecture/system-architecture.md`](../../architecture/system-architecture.md) §2/§5 (S2 "Job Runner" seam).

**Scope note.** This document is the *how it runs* layer: the scheduler tick, the refresh pipeline,
the changed generation pipeline, and the gate's placement in the plan loop — with sequence diagrams,
config knobs, observability, idempotency/retry semantics, and a small-PR task breakdown. It does **not**
redefine schema (owned by DATA-MODEL-CHANGE) or wire shape (owned by API-CONTRACT-CHANGE); it references
them. It **does** pin down runtime behaviour those docs deferred: cadence evaluation, batching/rate
limits, per-ME failure isolation, staleness computation, and the exact order the gate and rationale
steps execute inside `planGoal`.

---

## 0. The existing runtime, audited from the code (what we build on)

Before adding anything, the facts the design must respect — read from the current source, not assumed:

| Fact (verified in code) | Consequence for this change |
|---|---|
| **No scheduler is wired today.** `engine.dailySweep(asOf)` (`engine.js:144`) exists but is only ever called from `POST /agent/sweep` (`router.js:134`), `ensureSeedPlans.js:50`, and tests. `grep` for `setInterval`/`cron` in `src/server` finds none. | F1 introduces the **first** always-on in-process timer. It is a genuinely new runtime surface (ARCH-CHANGE §STATUS "Unproven"), so it must be small, guarded, and off-by-default. |
| **The engine + store are built per-request.** `router.js:133` does `new AgentEngine({ store, ...reasoningDeps })` inside the request handler; the store is hydrated from SQLite per call; `engine.dirty` is an in-process `Set` that lives only for that request (`engine.js:30`). | The scheduler cannot "mark dirty now, drain later" across ticks. Each tick **constructs its own engine+store**, refreshes, then drains **within the same tick** — mirroring exactly how `router.js` already does sweep. No shared long-lived engine is introduced. |
| **The dirty-queue drains in priority order.** `engine.drain(asOf)` sorts by `_planningRank` (priority · pace · due-date) and calls `planGoal` per goal (`engine.js:58–67`). | F1 reuses `markDirty`→`drain` verbatim; freshened MEs re-plan through the *same* ordered path, so no new re-plan code exists and priority semantics are preserved. |
| **`planGoal` is the single generation pipeline.** `planner.js:132` assembles the bundle → runs `evaluateGate` (Ring A, `gate.js`) → composes via the provider client → Ring B/C → `insertPlan`/`insertNudge`. `persistWithheld` writes park/fail plans with no nudge. | F2 (rationale) and F3 (gate) are **inserts into this one function**, not new pipelines. The gate branch lands in `gate.js`; the citation capture lands where the draft is turned into rows. |
| **Async broad-scope jobs use an in-process `jobs` Map.** `plansRouter.js:35` `const jobs = new Map()`; broad feedback re-plan returns `202` + a job record (`plansRouter.js:460–531`). | Platform-scope refresh (API-CONTRACT §2.2, `202`) reuses this exact ledger + `job.type:"context_refresh"`, not a new job system. |
| **Settings are `app_setting`-backed, operator-only, platform-wide.** `settings/controller.js` `requireOperator`, `settings/repository.js` reads/writes `app_setting`; accessor injected as `settingsAccessor = { get }` (`app.js:99`). | F1 cadence config reuses this stack (API-CONTRACT §2.3/§2.4). The scheduler reads cadence through the same `app_setting` keys — no new config store, no `process.env` scatter. |
| **Config is read through one module.** `agent/config.js` is the only `process.env` reader in the track. | Cadence defaults, required-field set, threshold, and rate-limit knobs all land in `config.js` (§6), never scattered. |

> **"Note the existing scheduler/queue mechanism" (task requirement), answered plainly:** there is a
> **dirty-queue** (`engine.dirty` Set + `drain`) and an **in-process async-job Map** (`plansRouter.jobs`),
> both in-process and both reused here. There is **no** cron/timer/OS-scheduler and **no** durable queue
> table in `db/migrations/`. F1 adds the timer (S2, previously specified-not-wired); it does **not** add a
> durable queue — SQLite is single-writer and the run history table (`context_refresh_run`) is the
> durable record of what the ephemeral timer did.

---

## 1. Piece 1 — the recurring Context Refresh Job (F1)

### 1.1 New/changed units

| Unit | Kind | Responsibility |
|---|---|---|
| `apps/server/src/agent/scheduler.js` | **ADD** | The in-process timer (S2). One `setInterval`; each tick reads cadence, decides due/not-due, calls `engine.refreshContext`. Started once from `index.js`. |
| `AgentEngine#refreshContext(asOf, { businessId?, meId?, trigger, triggeredBy })` | **ADD** (`engine.js`) | Orchestration: open a `context_refresh_run` row, enumerate MEs, build each snapshot, mark goals dirty, tally, close the run, `drain`. Sibling of `dailySweep`. |
| `domain/contextSnapshot.js` | **ADD** | Pure builder `(me, goals, progressEvents, requiredSet, asOf) → snapshotRow`. No I/O. Reuses `progress.js`'s derivations so numbers never disagree with the plan's. |
| `ports/{dataStore,sqliteDataStore}.js` | **MOD** | Additive accessors: `upsertMeContextSnapshot`, `getMeContextSnapshot`, `listActiveMeIds({businessId})`, `insertContextRefreshRun`, `updateContextRefreshRun`, `listContextRefreshRuns`, `getActiveContextRefreshRun`. |
| `agent/router.js` | **MOD** | `POST /agent/context-refresh` (API-CONTRACT §2.2). Thin wrapper over `refreshContext` — bounded scopes sync `200`, platform scope `202` via the `jobs` Map. |
| `settings/*` | **MOD** | `GET`/`PUT /settings/context-refresh` (§2.3/§2.4) over `app_setting` keys. |
| `agent/config.js` | **MOD** | Cadence defaults, batch size, per-tick concurrency, source flag (§6). |

### 1.2 Schedule / cadence — how a tick decides to run

Cadence is **operator config**, not env (env is dev-override only). Three `app_setting` keys (API-CONTRACT §2.3):
`context_refresh.cadence` (`off`|`daily`|`weekly`), `context_refresh.time_of_day` (`HH:MM`, business/platform-local),
`context_refresh.day_of_week` (only when weekly). **Default `off`** — a fresh install runs no timer work until an
operator opts in (matches DESIGN-CHANGE §6.1 empty state and the "off-by-default new runtime surface" stance in §0).

The timer is **coarse and idempotent**, not a precise cron. It ticks on a fixed interval
(`config.contextRefresh.tickMs`, default **60_000ms**) and on each tick asks one pure question — *is a run due
now and not already done for this window?*:

```
isDue(now, cadence, timeOfDay, dayOfWeek, lastRunStartedAt):
  if cadence == 'off'                         -> false
  scheduledToday = today's date @ timeOfDay (local)
  if cadence == 'weekly' and weekday(now) != dayOfWeek -> false
  if now < scheduledToday                     -> false          # not yet time today
  if lastRunStartedAt >= scheduledToday       -> false          # already ran this window
  return true
```

This makes the timer **crash-safe and restart-safe by construction**: due-ness is derived from persisted
`context_refresh_run.started_at`, not from an in-memory "next fire" counter. A process restart at 03:05 that
missed the 03:00 fire still runs (a *catch-up*, not a miss), because `lastRunStartedAt < scheduledToday` is still
true. A restart *after* the window ran is correctly a no-op. The 60s tick means at most ~60s of latency vs the
configured time — acceptable for a daily/weekly context refresh, and it keeps the timer cheap (one cheap SELECT of
the latest run per tick when idle).

**Config in / trigger out (unchanged from ARCH-CHANGE §3, made concrete):**
`Settings ContextRefreshCard → app_setting → scheduler.isDue() → engine.refreshContext(asOf,{trigger:'scheduled'})`.
`Run now` and `POST /agent/context-refresh` converge on the *same* `refreshContext` with `trigger:'manual'`
(API-CONTRACT §2.1 "exactly one refresh code path").

### 1.3 Enumeration — which MEs, in what order

`refreshContext` enumerates **active MEs** via a new `store.listActiveMeIds({ businessId })` (an ME with at least one
non-deleted, active goal — the same population `dailySweep` re-plans, so the two jobs never disagree about who is
"in play"). Scope narrows the set:

- `platform` → every active ME across every Business (async `202`).
- `business` → active MEs of one Business (sync `200`; bounded, mirrors `/agent/sweep`).
- `micro_entrepreneur` → exactly one ME (sync `200`).

Order within a run is **stable by `(business_id, me_id)`** so run logs and `failed_me_ids` are deterministic and a
partial-then-resumed run touches MEs in the same sequence. No priority ordering is needed here — the refresh does
equal work per ME; the *re-plan* that follows (via `drain`) is where `_planningRank` ordering matters, and that is
untouched.

### 1.4 Data sources re-pulled — and the deferred external seam

Per ARCH-CHANGE §2, F1's source is **in-app data the app already owns**, plus one named-but-unbuilt external seam:

| Snapshot field group | Source (this change) | Seam |
|---|---|---|
| `performance_trend_*` | `goal` rollups (`progress_value`/`progress_pct`/`pace_status`) + `progress_event` history, via `progress.js` derivations — current vs prior reading gives the MoM delta | in-app (`context_refresh_source='in_app'`) |
| `latest_achievement_*` | most recent `progress_event` for the ME's goals (the achievement ledger) | in-app |
| `awards` | `progress_event` rows tagged as awards / `achievement` records today; **externally-sourced awards** (recognitions the app does not compute) come from a `progress_event.source='system_feed'` upstream | **`system_feed` adapter deferred** — column `context_refresh_source='system_feed'` already exists (DATA-MODEL §1) so a future one-file adapter records itself with no new migration |
| `context_completeness_*` | computed by `domain/completeness.js` over the assembled snapshot + `micro_entrepreneur` fields (§3) | in-app |

The builder is a **pure function of already-persisted rows** — it performs **no network I/O in this change**. That
is what makes the whole job idempotent (§1.6) and lets it run entirely inside the single SQLite writer. When the
`system_feed` adapter lands later, it fetches *before* the builder runs and writes its rows as `progress_event`s;
the builder then rolls them up identically to in-app data, so F1's pipeline shape does not change.

### 1.5 Batching & rate-limiting

Two independent throttles, both config-knobbed (§6), because the refresh has two very different cost centres:

1. **Snapshot build (cheap, DB-only).** Processed in **batches** of `config.contextRefresh.batchSize` (default
   **200** MEs). Each batch is one logical unit: build all snapshots in the batch, then `upsert` them, then update
   the run's running tally. Batching bounds memory (we never hold every ME's events in memory at once on a
   platform run) and gives the run row incremental, observable progress. Because SQLite is single-writer, batches
   are sequential, not parallel — no lock contention is introduced.
2. **Re-plan drain (expensive, may call the LLM).** This is the real rate limit. After marking dirty, the drain
   calls `planGoal` per goal, and a *proceeding* plan calls the reasoning provider. To avoid a nightly refresh
   hammering the provider, the drain is paced by `config.contextRefresh.replanConcurrency` (default **1** —
   strictly sequential, matching today's `drain` for-loop) with an optional `config.contextRefresh.replanDelayMs`
   (default **0**) inter-goal spacing an operator can raise if the provider rate-limits. The existing provider
   client already does its own retry/backoff on `reasoning_unavailable` (`planner.js:84`), so per-call transient
   throttling is already handled below this seam; the knob here is coarse pacing, not a token-bucket.

> **Design choice — refresh and re-plan are decoupled in *observability*, coupled in *execution*.** The
> `context_refresh_run` tally counts **snapshot** outcomes (`refreshed`/`unchanged`/`failed`), not plan outcomes;
> plan outcomes remain visible through the existing plans/dashboard surfaces. This keeps the run history honest
> about what the *refresh* did and avoids double-counting a re-plan failure as a refresh failure.

### 1.6 Idempotency

- **Snapshot upsert is idempotent by construction.** The builder is a pure function of persisted rows; re-running
  with unchanged inputs produces byte-identical field values → the upsert is a no-op-in-effect and the ME tallies
  as `unchanged` (compared field-by-field against the existing snapshot before writing `updated_at`). Ten triggers
  in a row leave the same snapshot.
- **Dirty-queue debounce is inherited.** Marking one ME's ten goals dirty collapses per-goal in the `Set`
  (`engine.js:30`), and a goal already dirty this tick is not re-planned twice.
- **HTTP idempotency** rides the base contract's optional `Idempotency-Key` on the `POST` (API-CONTRACT §5).
- **A goal whose snapshot did not change need not re-plan.** Optimization (not required for correctness): the
  builder returns a `changed` flag; `refreshContext` only `markDirty`s goals of MEs whose snapshot actually
  changed, so an all-`unchanged` nightly run does zero LLM work. Falls back to "mark all active" if the required
  field-set version changed (a config change must force re-evaluation — ARCH-CHANGE §5 "threshold change
  re-evaluates on the next cycle").

### 1.7 Retry & failure handling

Three failure scopes, three behaviours — the governing rule is **per-ME isolation** (ARCH-CHANGE §3):

| Scope | Behaviour |
|---|---|
| **One ME's build throws** (bad row, e.g. mixed `value_kind` the way `planner.js:153` already guards) | Caught inside the per-ME loop. Tally `failed_count++`, append id to `failed_me_ids`, set that snapshot's `context_refresh_status='failed'` + `context_refresh_error` **while preserving its last-known field values** (DATA-MODEL §1: "never a blank that masquerades as fresh"). The run continues to the next ME. |
| **The whole run fails** (e.g. the DB is unavailable) | The `context_refresh_run` row is closed `status='failed'`; no snapshot is corrupted (nothing was written). Scheduler logs and waits for the next tick — **no in-tick retry loop** (a failed daily run is retried by tomorrow's tick; a failed manual run is retried by the operator clicking Run now). This avoids a tight retry storm against a down dependency. |
| **A downstream re-plan fails** (provider not configured / unavailable) | Already handled by `planGoal`: it writes a `failed` plan with `provider_not_configured`/`reasoning_unavailable` (`planner.js:305–340`). The **refresh** still counts that ME as `refreshed` (its snapshot is current); the plan failure surfaces on the plans screen, not the refresh run. |

Run-status rollup: `succeeded` (0 failed), `partial` (some failed, ≥1 ok), `failed` (run-level abort). Matches
API-CONTRACT §2.2 exactly.

**Overlap guard.** `refreshContext` refuses to start if `getActiveContextRefreshRun(scope)` returns an unfinished
row for an overlapping scope → `409 refresh_in_progress` (API-CONTRACT §2.2). The scheduler tick checks the same
before firing, so a long platform run spanning past the next tick is **not** double-started. `Run now` disables in
the UI while a run is active (DESIGN-CHANGE §6.1). Single-writer SQLite makes the check-then-insert of the run row
atomic enough for this in-process model.

### 1.8 How staleness is measured

Staleness is a **read-time derivation**, never a stored boolean — so it stays correct as the clock advances without
any writer touching every row at midnight:

```
freshnessOf(snapshot, cadence, now):
  if snapshot is missing OR context_refreshed_at is null -> "unknown"   # never refreshed / pre-rollout
  ageMs = now - context_refreshed_at
  window = cadenceWindowMs(cadence)          # daily -> 24h, weekly -> 7d, off -> Infinity
  return ageMs <= window * config.contextRefresh.staleGraceFactor ? "fresh" : "stale"
```

- `staleGraceFactor` (default **1.5**) tolerates the coarse 60s tick + a slightly-late run without flapping a plan
  to "stale" the instant the window closes. Config-knobbed (§6).
- `cadence == 'off'` → window `Infinity` → everything with a timestamp reads `fresh` (there is no cadence to be
  late against); only never-refreshed MEs read `unknown`. This matches API-CONTRACT §2.5's `"unknown"` state and
  DESIGN-CHANGE §7's "badge shows —".
- **One function, every surface.** `freshnessOf` backs the ME `context_freshness` field (API §2.5), the Dashboard
  `context_freshness_pct`/`context_stale_count` (API §2.6), and the plan/entities freshness badge — "one truth"
  (ARCH-CHANGE §2). It reads the same `context_refreshed_at` the job writes.
- **Freshness ≠ completeness.** A *stale but complete* profile still plans normally (stale = gold badge, not
  blocked); only *missing required fields* gate (§3, ARCH-CHANGE §5). Stated here so a refresh lag never silently
  blocks planning.

### 1.9 Sequence — a scheduled refresh tick

```mermaid
sequenceDiagram
    autonumber
    participant T as scheduler.js (setInterval)
    participant S as app_setting (cadence)
    participant E as AgentEngine#refreshContext
    participant R as context_refresh_run
    participant B as contextSnapshot.build (pure)
    participant D as SQLite (snapshot upsert)
    participant Q as engine.dirty → drain
    participant P as planGoal (F2/F3)

    T->>S: read cadence/time/day
    T->>R: getActiveContextRefreshRun(scope)
    alt not due OR run in progress
        T-->>T: no-op, wait next tick
    else due & free
        T->>E: refreshContext(asOf, {trigger:'scheduled'})
        E->>R: insert run (status='running')
        loop each batch of active MEs
            loop each ME in batch
                E->>B: build(me, goals, events, requiredSet)
                alt build ok
                    B-->>E: snapshot{ fields, completeness, changed }
                    E->>D: upsert snapshot (status='ok')
                    opt snapshot changed
                        E->>Q: markDirty(ME's active goals)
                    end
                    E->>R: refreshed++ / unchanged++
                else build throws
                    E->>D: set snapshot status='failed', keep last values
                    E->>R: failed++, append me_id
                end
            end
            E->>R: update running tally
        end
        E->>Q: drain(asOf)  %% priority-ordered re-plan
        loop each dirty goal (paced)
            Q->>P: planGoal → gate(F3) → compose+cite(F2) → persist
        end
        E->>R: close run (succeeded|partial|failed, finished_at)
    end
```

---

## 2. Piece 2 — the Context-Grounded Plan Generation pipeline (F2)

### 2.1 What changes in the pipeline, minimally

The generation pipeline is `planGoal` (`planner.js:132`). F2 adds a **context tier to the bundle** and a
**citation-capture step where the draft becomes rows** — nothing else in the 12-step flow moves. Concretely:

1. **Assemble T4 context (new bundle tier).** After the existing bundle is built (`planner.js:269`), read the ME's
   `me_context_snapshot` and attach a `bundle.context` tier alongside `facts`(T1)/`policy`(T2)/`history`(T3):
   performance trend, tier, awards, location, tenure, latest achievement — the citable signals
   (API-CONTRACT §1.2 `EvidenceSignal`). This is a **read** of the row F1 writes; if no snapshot exists the tier is
   empty and the plan is ungrounded exactly as today (backward-safe).
2. **Prompt/composer emits citations.** `reasoning/providers/prompt.js` gains a `<context>` block in the user
   message and **additive optional** `grounded_in` (on the plan rationale) + `cited_signal` (per nudge) on the
   `EMIT_PLAN_TOOL` schema; `toolInputToDraft` carries them through. `reasoning/localComposer.js`'s
   `buildRationale`/`buildConsidered` are extended to emit the same structured evidence deterministically, so the
   **offline path is grounded by construction** and the LLM providers get identical optional fields. Existing
   required fields are untouched → all three providers keep working (ARCH-CHANGE §4).
3. **Ring C advisory citation check.** `reasoning/validator.js` gains an **additive, advisory** check: every cited
   signal must exist in `bundle.context`. A miss **logs/flags**, it does **not** hard-fail the plan — this never
   weakens the existing non-negotiable factuality rule that every `why` number traces to `<facts>`
   (ARCH-CHANGE §4). No chip is emitted without a backing snapshot/`progress_event` field.

### 2.2 Where rationale is captured and persisted

Citations are **metadata about the existing `rationale`/`why` strings**, not a replacement (API-CONTRACT §3.3),
persisted on the rows that already carry those strings (DATA-MODEL §3):

- At the `insertPlan` call (`planner.js:405`), add `grounded_in: JSON.stringify(draft.grounded_in || [])` — the
  `EvidenceChip[]` the composer returned. `[]` for an ungrounded or generic-fallback plan (never fabricated).
- At the `insertNudge` call (`planner.js:423`), add `cited_signal: JSON.stringify(nudge.cited_signal || null)` —
  the one driving signal for that nudge, or `null`.
- These are **additive nullable columns** on `agent_plan`/`nudge` (DATA-MODEL §3.1/§3.2). No side table
  (resolved open question — small fixed cardinality, always read with the row).
- The store's `deriveWithheldReason` regex gains the `context_incomplete` token (DATA-MODEL §3.3) — code-only, used
  by F3's block path (§3), listed here because it lands in the same `sqliteDataStore` change.

**Generic-fallback carries no evidence.** A generic plan (F3) is composed from segment/tier defaults with
`grounded_in=[]` and every nudge `cited_signal=null` — its rationale is explicitly segment-level and is never
dressed as individualised (ARCH-CHANGE §4, API-CONTRACT §4.2 hard rule). The capture step simply receives empty
evidence on that path; no special-casing beyond the composer producing no chips.

### 2.3 How it flows to the plan UI (per the API contract)

`persist → GET → render`, all additive:

- The plan/nudge serializers (`plansRouter.js` `rowToSummary`/`rowToNudge`) parse the JSON columns into
  `grounded_in: EvidenceChip[]`, `grounded_count`, and `cited_signal` (API-CONTRACT §3.1/§3.2). A pre-rollout plan
  serializes `grounded_in:[]`, `grounded_count:0` → renders exactly as today.
- Web: `RationaleCard` leads with a "Grounded in" chip row + a `ContextFreshnessBadge` (reading the plan's ME
  freshness); `NudgeBlock`'s "Why" carries one `EvidenceChip`; `PlanCard` shows a "grounded (n)" micro-tag
  (DESIGN-CHANGE §6.2). All fall back to plain body when evidence is empty (backward-safe seam already in
  `RationaleCard`, DESIGN-CHANGE §1.3).
- **Export untouched.** `daily-plan.v1` `.md` gets no citation fields (ARCH-CHANGE §4, API-CONTRACT §3.3) — the
  exporter never reads the new columns.

### 2.4 Sequence — grounded generation inside `planGoal`

```mermaid
sequenceDiagram
    autonumber
    participant PG as planGoal
    participant SN as me_context_snapshot (read)
    participant GT as evaluateGate (Ring A, incl. F3)
    participant CO as reasoning (composer/provider)
    participant VA as validator (Ring C)
    participant DB as insertPlan / insertNudge

    PG->>SN: read snapshot → bundle.context (T4)
    PG->>GT: evaluateGate(ctx incl. completeness)
    alt gate: block (context_incomplete)
        GT-->>PG: decision=fail, reason=context_incomplete
        PG->>DB: persistWithheld(failed) — no nudge, grounded_in=[]
    else gate: generic fallback
        GT-->>PG: decision=proceed, genericFallback=true
        PG->>CO: compose from segment/tier defaults (no context tier)
        CO-->>PG: draft{ rationale, nudge, grounded_in:[] }
        PG->>DB: insertPlan(is_generic_fallback=1, grounded_in=[])
    else gate: proceed (complete)
        GT-->>PG: decision=proceed
        PG->>CO: compose over bundle incl. <context>
        CO-->>PG: draft{ rationale, grounded_in[], nudge.cited_signal }
        PG->>VA: advisory: each cited signal ∈ bundle.context?
        VA-->>PG: ok | flag (never hard-fail)
        PG->>DB: insertPlan(grounded_in), insertNudge(cited_signal)
    end
```

---

## 3. Piece 3 — the Completeness Gate (F3)

### 3.1 The check, and where it runs

`domain/completeness.js` (**ADD**) is a pure function:

```
check(snapshot, me, requiredSet, threshold) -> { complete, score, total, missing[] }
```

It counts how many of the `requiredSet` fields are populated across `me_context_snapshot` + `micro_entrepreneur`,
returns the `missing[]` keys in the enum's stable order (API-CONTRACT §1.3), and decides `complete` by the
threshold **with hard-required overrides**. It is called in **two** places, returning the identical object so every
surface agrees (ARCH-CHANGE §5 "one number everywhere"):

1. **At refresh time** (`contextSnapshot.build`, §1.4) — result persisted into
   `context_completeness_score/total/missing` on the snapshot, so the meter and dashboard read a stored number
   without recomputing (DATA-MODEL §1/§4).
2. **At gate time** (`gate.js`, Ring A, pre-model) — read from the snapshot the planner already loaded, so a
   **blocked plan costs zero tokens** (the gate runs before any model call — `gate.js` header).

### 3.2 Required-field set (config, not schema)

Owned by product; lives in `agent/config.js` (§6), so changing it needs no migration (DATA-MODEL §4). The
illustrative default is the 8-field set from PRD/API-CONTRACT §1.3, threshold **6 of 8**, with two **hard-required**
regardless of count:

| Field key | Hard-required |
|---|---|
| `contactable_channel` | **yes** |
| `current_progress_reading` | **yes** |
| `location`, `tier`, `tenure_start`, `prior_progress_reading`, `achievement_state`, `channel_preference_or_quiet_hours` | no |

`complete = (score ≥ threshold) AND (both hard-required present)`. The stored `total` is the required-set size *at
evaluation time*, so a later config change does not retro-rewrite what a past plan was gated against
(ARCH-CHANGE §5, DATA-MODEL §1).

### 3.3 Block vs. labelled-generic-fallback decision logic

The gate's completeness branch is inserted in `gate.js` **immediately after rule 1 (goal active) and before the
achieved/fatigue/contact walls** — "do we have enough context to individualise at all" is upstream of "should we
nudge this cycle" (ARCH-CHANGE §5). The two outcomes are chosen by **per-business policy**
(`config.contextRefresh.incompletePolicy`, default `block`; a Business may override to `generic`):

```
# new branch, after `goal.status !== 'active'`:
comp = completeness.check(snapshot, me, requiredSet, threshold)
if not comp.complete:
    if policy == 'block':
        return { decision: 'fail', withheldReason: 'context_incomplete', detail: comp.missing }
    else:  # policy == 'generic'
        return { decision: 'proceed', genericFallback: true, completeness: comp }
# else fall through to the existing achieved/fatigue/contact/quiet-hours walls unchanged
```

- **Block** → `planGoal` calls `persistWithheld(status='failed', withheldReason='context_incomplete')` — reusing
  the existing failed-plan machinery (`planner.js:476`), no nudge written, `context_incomplete` written into the
  rationale text so `deriveWithheldReason` surfaces it (DATA-MODEL §3.3). Maps to the `failed` UI ramp
  (DESIGN-CHANGE §2).
- **Generic** → `planGoal` proceeds but the composer is told `genericFallback:true`, composes from
  segment/tier-level defaults (no `<context>` tier), and the plan is written `is_generic_fallback=1`, `status`
  stays `running`, `grounded_in=[]` (§2.2). Maps to the `running` ramp + a "Generic" pill.
- `context_completeness_at_generation` is persisted as a fixed snapshot on the plan (API-CONTRACT §4.2) — a
  reviewer sees the gate's outcome as it was at generation, not a live re-check.

**Self-clearing.** Fixing the missing fields in Entities, or the next successful refresh, marks the goal dirty →
re-plan flips blocked→grounded with no manual un-block (ARCH-CHANGE §5). Because the same `completeness.check`
result backs the gate, the Entities meter, and the Dashboard "Blocked" count, they can never disagree.

### 3.4 Dashboard & entities flagging

- **Dashboard** (`GET /dashboard/summary`, API §4.4): `blocked_context_count` = active-goal MEs failing
  completeness — guaranteed equal to `GET /agent-plans?status=failed&withheld_reason=context_incomplete` for the
  same scope. `GET /dashboard/plans` totals gain informational `blocked ⊆ failed` and `generic ⊆ running` slices
  (API §4.5) — the original four-bucket sum is unchanged, so existing dashboard clients keep summing correctly.
- **Entities** (`GET /micro-entrepreneurs`, API §4.3): each ME carries `context_completeness` + the `context_complete`
  filter, so the same below-threshold set the dashboard counts is reachable at the row where an operator fixes it
  (DESIGN-CHANGE §6.3). The `ContextCompletenessMeter` renders the stored `score/total` + `missing[]`.
- Both are **read models over the snapshot** — no new writer, no double-counting.

### 3.5 Sequence — gate decision (block vs generic)

See the left/middle branches of the §2.4 diagram — the gate is the single fork point; block and generic are its two
incomplete-context outcomes, complete-context falls through to the existing walls untouched.

---

## 4. End-to-end: config change → nightly run → grounded/blocked plans on screen

```mermaid
sequenceDiagram
    autonumber
    actor Op as Operator
    participant SET as Settings (ContextRefreshCard)
    participant T as scheduler.js
    participant E as refreshContext
    participant P as planGoal (gate+cite)
    participant UI as Plans / Entities / Dashboard

    Op->>SET: PUT /settings/context-refresh {cadence:'daily', time:'03:00'}
    Note over T: 03:00 tick → isDue()=true
    T->>E: refreshContext(asOf,{trigger:'scheduled'})
    E->>E: build+upsert snapshots, completeness, markDirty
    E->>P: drain() re-plans dirty goals
    alt complete context
        P->>UI: plan running/verified + grounded_in chips + fresh badge
    else incomplete + policy=block
        P->>UI: plan failed(context_incomplete) → ContextGateBanner + Blocked KPI
    else incomplete + policy=generic
        P->>UI: plan running + is_generic_fallback → GenericPlanBanner + Generic slice
    end
    Op->>UI: Entities → fix missing fields → goal dirty → next drain flips blocked→grounded
```

---

## 5. Observability & logging

Reuses the existing `console`-based server logging (no logging framework is installed; the codebase logs via
`console.log`/`console.error`, e.g. `index.js:22`). Structured, greppable lines — no secrets, no PII beyond ids:

| Event | Line (illustrative) | Where |
|---|---|---|
| Tick decision | `context_refresh: tick due=false cadence=daily next=03:00` (debug-gated) | `scheduler.js` |
| Run start | `context_refresh: run <id> start scope=platform trigger=scheduled asOf=2026-08-14` | `refreshContext` |
| Batch progress | `context_refresh: run <id> batch 3/9 refreshed=421 unchanged=180 failed=2` | `refreshContext` |
| Per-ME failure | `context_refresh: run <id> ME me-44 build failed: mixed value_kind` | per-ME catch |
| Run close | `context_refresh: run <id> done status=partial refreshed=812 unchanged=40 failed=3 dur=131s` | `refreshContext` |
| Citation flag (advisory) | `grounded: plan <id> cited signal 'award' not in context tier — flagged, not failed` | `validator.js` |
| Gate block | `gate: goal <id> blocked context_incomplete missing=[prior_progress_reading,awards]` | `gate.js` |

**Durable observability is the `context_refresh_run` table**, not the log stream: `GET /settings/context-refresh`
surfaces the last 5 runs (tally, duration, `failed_me_ids`) to the operator (API-CONTRACT §2.3, DESIGN-CHANGE §6.1).
The log lines above are for the server operator; the run table is for the product operator — same facts, two
audiences. The two dashboard KPIs (`context_freshness_pct`, `blocked_context_count`) are the aggregate health view.

**Metrics worth watching (derivable from the run table, no new store):** stale-share trend (rising ⇒ cadence too
slow or runs failing), `failed_count` per run (rising ⇒ a data-quality or `system_feed` problem), run duration
(rising ⇒ batch/concurrency tuning needed), blocked-count trend (rising ⇒ onboarding data gaps upstream).

---

## 6. Config knobs (all in `agent/config.js`, safe defaults, `AGENT_*` env dev-override only)

| Knob | Default | Meaning |
|---|---|---|
| `contextRefresh.cadence` *(via `app_setting`)* | `off` | operator-set; env is dev-seed only |
| `contextRefresh.timeOfDay` *(via `app_setting`)* | `03:00` | local run time |
| `contextRefresh.dayOfWeek` *(via `app_setting`)* | `null` | weekly only |
| `contextRefresh.tickMs` | `60000` | scheduler poll interval |
| `contextRefresh.batchSize` | `200` | MEs per snapshot batch (memory bound) |
| `contextRefresh.replanConcurrency` | `1` | parallel re-plans in drain (LLM rate guard) |
| `contextRefresh.replanDelayMs` | `0` | inter-goal spacing in drain |
| `contextRefresh.staleGraceFactor` | `1.5` | cadence-window multiplier before "stale" |
| `contextRefresh.source` | `in_app` | `in_app` \| `system_feed` (seam; adapter deferred) |
| `contextRefresh.requiredFields` | 8-field set (§3.2) | completeness required set (product-owned) |
| `contextRefresh.completenessThreshold` | `6` | pass count (hard-required always enforced) |
| `contextRefresh.incompletePolicy` | `block` | `block` \| `generic` (per-business override) |
| `contextRefresh.enabled` *(env `AGENT_CONTEXT_REFRESH_ENABLED`)* | derived from cadence | kill-switch for the timer (ops safety) |

`.env.example` gains **names only** for the dev-override vars (`AGENT_CONTEXT_REFRESH_*`) — no values, no secrets
(config capability).

---

## 7. Reuse map — every piece rides existing infrastructure

| New behaviour | Existing infrastructure reused | Net-new |
|---|---|---|
| Recurring trigger | S2 seam (system-arch §2/§5, specified) + `dailySweep` cadence precedent | one `setInterval` in `scheduler.js` |
| Re-plan after refresh | `markDirty`/`drain`/`_planningRank` (`engine.js`) verbatim | nothing |
| Manual/platform trigger | `POST /agent/*` router pattern + `jobs` Map async convention (`plansRouter.js`) | one route |
| Cadence config | `app_setting` + `settings/{controller,http,repository}` operator-only stack | 2 routes, 3 keys |
| Snapshot rollup | `progress.js` derivations, `progress_event`/`goal` rows | pure builder `contextSnapshot.js` |
| Gate branch | first-true-wins `evaluateGate` (Ring A, pre-model) | one branch + `completeness.js` |
| Blocked plan | `persistWithheld` failed-plan machinery + `deriveWithheldReason` regex | one reason token |
| Citations | `emit_plan` structured-output contract, `localComposer`, `RationaleCard` fallback | optional schema fields |
| Freshness/completeness reads | dashboard/entities read-model pattern + new indexes (DATA-MODEL §1/§2) | derivation fns |
| Persistence | additive migration `0009` (DATA-MODEL) | 2 tables, 3 columns |

---

## 8. Task breakdown (small, reviewable PRs — build order F1 → F3 → F2, per ARCH-CHANGE §0)

| # | PR (one concern each) | Touches | Verifies |
|---|---|---|---|
| T1 | Migration `0009` (tables + columns) | `db/migrations/0009_context_refresh.sql` | runner applies clean; fresh checkout unchanged |
| T2 | Store accessors (snapshot, run, `listActiveMeIds`) | `ports/{dataStore,sqliteDataStore}.js` | unit: upsert idempotency, run open/close |
| T3 | `contextSnapshot.build` (pure) + `completeness.check` (pure) | `domain/contextSnapshot.js`, `domain/completeness.js`, config §3.2/§6 | unit: rollup values, `changed` flag, missing[] |
| T4 | `engine.refreshContext` + per-ME isolation + tally | `engine.js` | unit: one bad ME doesn't abort run; markDirty→drain |
| T5 | `scheduler.js` + `index.js` wiring + kill-switch | `scheduler.js`, `index.js`, config | unit: `isDue` table; restart catch-up; off=no-op |
| T6 | `POST /agent/context-refresh` (sync + `202` platform) + overlap `409` | `router.js` | route test: scopes, overlap guard |
| T7 | `GET`/`PUT /settings/context-refresh` | `settings/*` | route test: operator-only, cadence validation |
| T8 | Gate completeness branch + block/generic in `planGoal` | `gate.js`, `planner.js` | gate.test: placement, block vs generic |
| T9 | Freshness/completeness read models + dashboard/entities fields + filters | `plansRouter.js`, dashboard/entities serializers | contract test: KPI = filtered count |
| T10 | Citation emit: prompt + composer + `emit_plan` fields + advisory validator | `reasoning/*` | reasoning-contract test: optional fields, offline grounded |
| T11 | Persist + serialize `grounded_in`/`cited_signal`/`is_generic_fallback` | `planner.js`, `plansRouter.js` | round-trip test: JSON columns |
| T12 | Web display primitives (`EvidenceChip`, `FreshnessBadge`, `Meter`, banners) + card/detail wiring | `apps/web/src/features/{plans,entities,dashboard,settings}` | e2e (T13) |
| T13 | E2E specs | `tests/e2e/*.spec.ts` | cadence set, run-now, blocked gate, generic label, chips visible |

Each PR is independently reviewable and, except T12/T13, independently testable without the UI. T1–T4 land the job
plumbing before any UI; T8 is safe to ship dark (policy `block` off until config set); T10/T11 are backward-safe
(empty evidence = today's behaviour).

---

## 9. Non-goals / deferred (inherited)

- **No external integration built** — `system_feed` upstream is a named seam (§1.4); the column exists, the adapter
  does not.
- **No durable queue table** — the in-process dirty-queue + `context_refresh_run` history are sufficient for this
  single-writer app (§0); a durable queue is a later scaling concern.
- **No change to the factuality guardrail, consent/fatigue/quiet-hours walls, versioned-supersede, or the export
  pipeline** (ARCH-CHANGE §8).
- **Required-field set / threshold / block-vs-generic default values** — product-owned; this doc provides the
  mechanism and safe defaults (§3.2, §6).
- **Per-Business vs platform cadence granularity** — this doc assumes platform-wide (LLM-settings precedent,
  API-CONTRACT §2.3); reversing it moves the settings route under a Business scope, no pipeline change.
- **No new reasoning provider, model tier, or prompt-caching change** — F2 rides existing providers.

---

## STATUS

- **Proven:** Read the three upstream change docs in full (`ARCH-CHANGE.md`, `DATA-MODEL-CHANGE.md`,
  `API-CONTRACT-CHANGE.md`) and `DESIGN-CHANGE.md`, and verified this document against the **current
  implementation** it orchestrates — `agent/engine.js` (confirmed `markDirty`/`drain`/`_planningRank`/`dailySweep`
  and that the engine + in-memory store are constructed **per HTTP request** with an ephemeral in-process
  `dirty` Set), `agent/planner.js` (confirmed `planGoal`'s step order, `evaluateGate` call site, the
  `insertPlan`/`insertNudge` capture points, and `persistWithheld`'s failed-plan path), `agent/domain/gate.js`
  (confirmed the first-true-wins branch shape a completeness rule extends), `agent/config.js` (confirmed the
  single-`process.env` config module), `agent/router.js` (confirmed `dailySweep` is HTTP-triggered only — **no
  scheduler is wired**), `agent/plansRouter.js` (confirmed the in-process `jobs` Map async-`202` convention), and
  `settings/{controller,http}.js` + `app.js` (confirmed the operator-only `app_setting` settings stack and how the
  accessor is injected). Authored `docs/product/changes/JOB-PIPELINE-CHANGE.md` covering all three pieces with cadence/isolation/
  idempotency/retry/staleness detail, four mermaid sequence diagrams, config knobs, an observability plan, a
  reuse map, and a 13-PR small-task breakdown.
- **Unproven:** Design only — no scheduler, job, migration, gate branch, or citation code was written or run; no
  refresh executed and no plan generated against a snapshot. The `setInterval`-based S2 timer is a **new runtime
  surface not present in the codebase today** and has not been exercised. The `isDue`/`freshnessOf` pseudocode,
  batch/concurrency defaults, and `staleGraceFactor` are reasoned from the cadence model and existing conventions,
  not measured. Model IDs and the reasoning path are inherited from existing docs, not re-verified.
- **Open questions:** (1) Per-Business vs platform cadence granularity and default time-of-day (assumed
  platform-wide + 03:00). (2) Whether a post-deploy first-run refresh is auto-triggered or operator-run
  (DATA-MODEL §7 — operational). (3) `replanConcurrency`/`replanDelayMs` real values under production provider rate
  limits (needs load observation). (4) The product-owned required-field set, threshold, and per-business
  block-vs-generic default (ARCH-CHANGE §5 / DESIGN-CHANGE §9). (5) Whether the `changed`-flag re-plan skip (§1.6)
  is worth the added complexity vs. always re-planning active goals on a refresh.
```
