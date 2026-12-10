# Implementation Roadmap — Verify-Gate Remediation

**Owner:** Delivery Architecture · **Date:** 2026-07-26
**Engine:** subscription (all tasks scoped to finish inside one short ~15-min session).
**Purpose:** sequence the four approved designs into one ordered, session-sized,
separately-committable task list — one concern per commit, real paths only.

**Source designs (authoritative — this doc references, does not restate them):**
- SECURITY → [`security-scope-isolation.md`](../architecture/security-scope-isolation.md)
- WIRING → [`module-wiring.md`](../architecture/module-wiring.md)
- LLM PROVIDER → [`llm-provider-architecture.md`](../architecture/llm-provider-architecture.md)
- COVERAGE → [`coverage-completion-plan.md`](../specs/coverage-completion-plan.md)

**Mandated priority order (non-negotiable):** ① SECURITY (isolated) → ② WIRING (one
integration task) → ③ LLM PROVIDER (three sub-tasks) → ④ COVERAGE (small per-criterion
tasks). Tasks are numbered in that order. Where a coverage task's only real blocker
(SECURITY or WIRING) has already landed, it *may* run in parallel with phase ③ — but the
canonical sequence below follows the mandated priority.

**Legend:** `dependsOn` = hard edges (must land first). "Fits ~15 min" = confirmed
single-session; anything larger is **SPLIT** into the sub-tasks shown, each its own commit.

---

## Phase ① — SECURITY (do first, in isolation)

### SEC-01 — Deny-by-default business scoping in the agent router
- **Concern:** close the cross-tenant read + platform-enumeration bug in `scopeBusinessId`.
- **Files:** `apps/server/src/agent/router.js` (modify), `apps/server/src/agent/__tests__/router.scope.test.js` (new).
- **dependsOn:** _none_ (deliberately self-contained; no migration, no session/auth change).
- **Acceptance:** `node --test apps/server/src/agent/__tests__/router.scope.test.js` passes,
  including T1 (operator cannot read another business — 403 `forbidden`), T2 (operator with
  no `businessId` gets 403 `business_scope_required`, never a platform load), T3/T4
  (business_admin positive + foreign-id denial), T5 (`resolveScopeBusinessId` unit table).
  Existing agent + entity suites stay green.
- **~15 min?** Yes. The router edit is a single function replacement + `hydrateStore`
  hardening + 3 call-site updates + catch-block update (design §4); the test file is the
  larger half but fully specified (design §5). Kept as **one atomic commit** on purpose —
  a security fix must land *with* its proving test. Do not split.

---

## Phase ② — WIRING / reachability (one integration task)

### WIRE-01 — Reachability guard against future orphans
- **Concern:** make "zero orphans, reachable from `apps/server/src/index.js`" a build-enforced
  invariant. Per `module-wiring.md` §0/§2/§3, the actual mounting (agent router, adapters
  seam, bulk track) and dead-launcher deletion were **already realized by commit `8f9ddc4`**;
  the residual single task is to replace the hand-curated `build-check.js` list with a real
  graph scan so a new orphan can never slip through.
- **Files:** `scripts/reachability-check.js` (new), `package.json` (add `reachability`
  script + chain into `build`), `tools/build-check.js` (comment only).
- **dependsOn:** _none_ (sequenced after SECURITY by priority, not by code dependency).
- **Acceptance:** `node scripts/reachability-check.js` → `0 orphans`, exit `0`, and
  `npm run build` runs it as the final gate and passes. `git diff` touches **only** the
  three files above — no change to `app.js`/`index.js`/`agent/router.js` (design §6).
- **~15 min?** Yes — one ~50-line script (body given verbatim in design §5) + two small
  config edits.
- **⚠ Verification note (reconcile before phase ④):** `module-wiring.md` asserts
  `adapters.js` and `apps/server/src/bulk/` are already reachable (via `payments.js`/`messaging.js`
  → `adapters.js`, and `products/service.js` → `../../bulk`). `coverage-completion-plan.md`
  C12/C14 (measured earlier) claims `app.js` never `require`s them. **WIRE-01's check is the
  tie-breaker:** its output is the ground truth for whether COV-10/COV-11's precondition
  holds. If the scan reports `adapters.js`/`bulk` as orphans, WIRE-01 must also mount them in
  `app.js` before it can pass — which keeps this as one integration task.

---

## Phase ③ — LLM PROVIDER (three sub-tasks, each SPLIT for session size)

Top-level split is fixed by the requirement: **(a)** Settings + storage, **(b)** provider
abstraction + adapters, **(c)** reasoning wiring. Each (a)/(b) is larger than one session,
so it is **SPLIT** further below; every sub-task is its own green commit.

### (a) Settings UI + secure key storage — SPLIT into LLM-A1 → LLM-A2 → LLM-A3

#### LLM-A1 — Secret store + settings persistence (backend, no HTTP)
- **Concern:** encrypted at-rest storage for user keys + a place to persist the provider selection.
- **Files:** `apps/server/src/secrets.js` (AES-256-GCM via `node:crypto`), `apps/server/src/settings.js`
  (`app_setting` read/write), `db/migrations/0005_app_settings.sql` (new numbered migration —
  **schema lives only here**, per DB capability pack), `.env.example` (`APP_SECRET=`),
  `.gitignore` (`data/secrets.enc`); unit test for `secrets.js`.
- **dependsOn:** _none_.
- **Acceptance:** unit test proves `set/get/has/delete` round-trip and that a stored
  plaintext key never appears in any serialized/returned value; migration applies cleanly on
  boot (`_migrations` records it); `data/secrets.enc` is gitignored (design §4/§5).
- **~15 min?** Yes.

#### LLM-A2 — Settings API routes (operator-guarded)
- **Concern:** expose selection + key management over HTTP, never leaking key material.
- **Files:** `apps/server/src/app.js` (add `GET/PUT/DELETE /api/v1/settings/llm`,
  `PUT .../llm/key`, `POST .../llm/test`, before the 404); API test.
- **dependsOn:** **LLM-A1**.
- **Acceptance:** `PUT .../llm/key` then `GET .../llm` returns `hasKey:true` and **no key
  material**; non-operator caller → 403; `claude_cli`/`offline` reject key writes (design §6.3).
- **~15 min?** Yes.

#### LLM-A3 — Settings tab UI
- **Concern:** operator screen to pick a provider and save/clear keys.
- **Files:** `apps/server/src/public/app.js` (`['settings','Settings']` tab + `renderSettings()`,
  `data-testid` hooks); component/e2e spec under `tests/e2e/` per e2e pack.
- **dependsOn:** **LLM-A2**.
- **Acceptance:** e2e spec drives the real UI: select provider, save key, see `key saved ✓`
  and the per-provider status chip; offline row is labelled "test only"; fail-loud banner
  renders when the active provider is unconfigured (design §6.2).
- **~15 min?** Yes.

### (b) Provider abstraction + adapters — SPLIT into LLM-B1 → LLM-B2/B3/B4

#### LLM-B1 — Interface, registry, typed errors, offline adapter
- **Concern:** the `LlmProvider` seam + factory + the only deterministic (offline) adapter.
- **Files:** `providers/types.d.ts`, `providers/index.js` (`getProvider`),
  `ProviderNotConfiguredError`/`ProviderCallError`, `providers/offline.js` (wraps existing
  `localComposer.js`); tests for registry + offline.
- **dependsOn:** _none_ (pure library).
- **Acceptance:** `getProvider('offline', deps).configured()===true` and `compose()`
  returns a valid `emit_plan`-shaped `PlanDraft` stamped `meta.composer='offline'`; unknown
  selection → `null` (design §1/§3/§2.4).
- **~15 min?** Yes.

#### LLM-B2 — Anthropic API adapter
- **Files:** `providers/anthropic.js` (refactor of `anthropicComposer.js`); adapter test.
- **dependsOn:** **LLM-B1**.
- **Acceptance:** `configured()` reflects `secrets.has('llm.anthropic.apiKey')`; a mocked
  `POST /v1/messages` forced-tool response maps to a valid `PlanDraft`; `!res.ok`/no tool_use
  **throws `ProviderCallError`** (never returns a local result); key never logged (design §2.1).
- **~15 min?** Yes.

#### LLM-B3 — OpenRouter adapter
- **Files:** `providers/openrouter.js`; adapter test.
- **dependsOn:** **LLM-B1**.
- **Acceptance:** `configured()` needs key **and** model; a mocked chat-completions
  tool-call maps to a `PlanDraft`; non-2xx/no tool_call/unparseable args **throw** (design §2.2).
- **~15 min?** Yes.

#### LLM-B4 — Claude Subscription (local CLI) adapter
- **Files:** `providers/claudeCli.js`; adapter test.
- **dependsOn:** **LLM-B1**.
- **Acceptance:** `configured()` resolves true only when the `claude` binary exists and
  reports logged-in (cached, no paid call); a mocked `spawn` JSON stdout parses to a
  `PlanDraft`; non-zero exit/timeout/unparseable **throws**; args passed as array, no shell
  (design §2.3).
- **~15 min?** Yes.

### (c) Wire reasoning to the selected provider — SPLIT into LLM-C1 → LLM-C2

#### LLM-C1 — Reasoning client resolution + fail-loud (delete silent fallback)
- **Concern:** the client resolves the Settings-selected provider and **fails loud**;
  the "fall through to local on any failure" path is deleted.
- **Files:** `apps/server/src/agent/reasoning/reasoningClient.js` (registry resolution + §7 rules;
  keep the validate/repair loop), `apps/server/src/agent/config.js` (drop selector role; add
  optional one-time migration seed; add `appSecret` read); unit tests.
- **dependsOn:** **LLM-B1**, **LLM-A1**.
- **Acceptance:** unit tests over injected `deps` prove: selection NULL →
  `provider_not_configured` (no deterministic prose); `offline` → deterministic plan;
  real-but-unconfigured → throws, **never** offline; configured-but-`compose`-throws →
  `reasoning_unavailable`, **never** offline (design §7).
- **~15 min?** Yes.

#### LLM-C2 — Thread selection through engine/planner/router + surface fail-loud (RE-VERIFY COMMIT)
- **Concern:** construct the client with `{settings,secrets,config}` and surface the
  not-configured state to the UI.
- **Files:** `apps/server/src/agent/engine.js`, `apps/server/src/agent/planner.js`,
  `apps/server/src/agent/router.js` (build `deps`, pass `reasoningClient`, emit 409
  `provider_not_configured`), `apps/server/src/public/app.js` ("Connect an LLM provider in
  Settings" banner); integration test.
- **dependsOn:** **LLM-C1**, **LLM-B2**, **LLM-B3**, **LLM-B4**, **LLM-A3**.
- **Acceptance:** integration test — with a Settings-selected stubbed real provider the plan
  is stamped with the model path; `offline` runs only when explicitly selected; unconfigured
  → 409 + banner, never a silent downgrade (design §9 task (c)).
- **~15 min?** Yes — small edits per file, but it is the coupling commit; keep it tight.

---

## Phase ④ — COVERAGE (small per-criterion / per-area tasks)

Closes the 14 partial criteria (26/40 → 40/40). IDs and paths per `coverage-completion-plan.md`
§2. COV-01…07 have no dependency; COV-08/09 need SECURITY; COV-10/11 need WIRING.

| ID | Concern (closes) | Files | dependsOn | Acceptance | ~15 min? |
|----|------------------|-------|-----------|------------|----------|
| **COV-01** | Audit-log Business permission denials (C1) | `apps/server/src/entities/businesses/auth.js`, new `__tests__/auditLog.test.js` | none | test asserts a `permission_denied` audit row exists after a denied write | Yes |
| **COV-02** | Goal growth-% baseline schema + validation (C2) | new migration in `db/migrations/`, `entities/goals/validation.js`, `entities/goals/__tests__/` | none | migration adds `baseline_mode`/`growth_pct`; test proves reject/fallback-with-warning when no prior period | Yes |
| **COV-03** | Goal auto-expire sweep (C3) | `entities/goals/` (new `expireOverdueGoals()`), `entities/goals/__tests__/` | none | unit test flips overdue one-time Goal → `expired`, blocks edits except Notes | Yes |
| **COV-04** | Goal delete requires `confirm` + dependent count (C4) | `entities/goals/controller.js`, `entities/goals/__tests__/` | none | first `remove()` without `confirm` returns dependent count, does **not** delete (seed a `running` `agent_plan`) | Yes |
| **COV-05** | Goal view surfaces all 5 dimensions (C5) | `apps/web/src/features/entities/goals/GoalsPage.tsx`, new `__tests__/` | none | component test asserts Metric/Target/Unit/Period-Deadline/Baseline shown together | Yes |
| **COV-06** | Fix review-queue default filter (C6) | `apps/web/src/features/plans/components/ReviewQueue.tsx`, new `__tests__/ReviewQueue.test.tsx` | none | default-mounted queue requests `acknowledged:false` (`unacknowledgedOnly:true`) | Yes |
| **COV-07** | Product/Activity deactivation confirmation (C7) | `apps/web/src/features/entities/productsActivities/` + its `__tests__/` | none | page test proves deactivation with ≥1 active Goal shows affected-count confirmation | Yes |
| **COV-08** | Agent/plan-review cross-tenant scoping tests (C8, C10, C11) | new `apps/server/src/agent/__tests__/scoping.test.js` | **SEC-01** | proves business_admin foreign-id denied and non-admin null never = "all", across plan/sweep/feedback/queue routes | Yes |
| **COV-09** | Dashboard scoping test client+server (C9) | `apps/web/src/features/dashboard/DashboardPage.tsx`, new `__tests__/DashboardPage.test.tsx` | **SEC-01** | server rejects forged `business_id`; client never sends unscoped filter for non-operator | Yes |
| **COV-10** | Agent enforcement vs real SQL data — Call-exclusion, paused-Goal (C12, C13) | new integration test in `apps/server/src/agent/__tests__/` | **WIRE-01** | against wired SQL-backed store: Business with `call` excluded → no Call plan; paused Goal → 0 plans | Yes |
| **COV-11** | Bulk-upload reachability + partial-commit end-to-end (C14) | new `apps/server/src/__tests__/bulkIntegration.test.js` (or `tests/e2e/bulk.spec.ts`) | **WIRE-01** | HTTP-level upload commits valid rows, fully rejects invalid, reports both — no partial row | Yes |

---

## Re-verify GATE

### GATE-01 — Final re-verify (all four acceptance conditions)
- **dependsOn:** SEC-01, WIRE-01, LLM-C2, COV-01…COV-11.
- **Closes only when ALL pass:**
  1. **Security test passes** — COV-08 (+ SEC-01's `router.scope.test.js`) proves an
     operator/business_admin cannot read another business and null never means "all".
  2. **Reachability reports no orphans** — `node scripts/reachability-check.js` → `0 orphans`,
     exit `0` (WIRE-01), incl. `adapters.js`, `agent/domain/*`, `bulk/*`.
  3. **Agent uses the Settings-selected real model path by default** — reasoning routes
     through the selected provider (Anthropic / OpenRouter / Claude Subscription); the
     deterministic composer runs **only** when `offline` is explicitly chosen; **missing
     config fails loudly** ("Connect an LLM provider in Settings"), never silently (LLM-C2).
  4. **Coverage ≥ 70% with 0 missing** — re-run the Verify coverage trace: ≥34/40 covered
     (this plan closes all 14 partials → 40/40), 0 missing; `npm test` green including every
     new COV-01…COV-11 file.

---

## Dependency summary

```
① SEC-01            (none)                      ── isolated, lands first
② WIRE-01           (none; after SEC by priority)
③ LLM-A1 (none) → LLM-A2 → LLM-A3
   LLM-B1 (none) → { LLM-B2, LLM-B3, LLM-B4 }        (B2–B4 parallel)
   LLM-C1 (LLM-B1, LLM-A1)
   LLM-C2 (LLM-C1, LLM-B2, LLM-B3, LLM-B4, LLM-A3)   ← re-verify commit for condition 3
④ COV-01…COV-07     (none)                       ── may start any time
   COV-08, COV-09   (SEC-01)
   COV-10, COV-11   (WIRE-01)
GATE-01             (SEC-01, WIRE-01, LLM-C2, COV-01…11)
```

- **Critical path:** LLM-A1 → LLM-A2 → LLM-A3 → LLM-C2 → GATE-01 (and separately
  LLM-B1 → LLM-B2/3/4 → LLM-C2). SEC-01 and WIRE-01 are short and gate their coverage
  followers (COV-08/09 and COV-10/11 respectively).
- **Parallelizable once upstream lands:** LLM-B2/B3/B4 concurrently; COV-01…07 anytime;
  COV-08/09 after SEC-01; COV-10/11 after WIRE-01. Independent of each other.
- **Sequencing rule:** phases run in the mandated priority order; within a phase, tasks
  with satisfied `dependsOn` may be committed in parallel.

---

## STATUS

- **Proven (this run):** Read all four approved designs in full
  (`security-scope-isolation.md`, `module-wiring.md`, `llm-provider-architecture.md`,
  `coverage-completion-plan.md`) plus the `docs/` inventory, and synthesized them into this
  ordered roadmap. Confirmed the mandated priority order and the required re-verify
  conditions are all represented, and flagged the adapters/bulk reachability discrepancy
  between `module-wiring.md` and `coverage-completion-plan.md`.
- **Unproven:** No code was written or run for any task; no test executed; no build,
  migration, or reachability scan run. Every "Acceptance" and "~15 min?" cell restates the
  source designs' intent — not an observed result. Session-size estimates are judgments, not
  measured timings.
- **Open questions:** (1) Does `adapters.js`/`bulk` reachability already hold at HEAD
  (`module-wiring.md`) or must WIRE-01 also mount them (`coverage-completion-plan.md`)? —
  WIRE-01's scan resolves this and is COV-10/11's true precondition. (2) LLM provider
  scope — platform-operator-global vs per-business (from `llm-provider-architecture.md` §10),
  which affects the Settings-tab visibility in LLM-A3. (3) Whether SEC-01's operator lockout
  needs a follow-up explicit membership mechanism before any legitimate platform sweep is
  re-enabled (out of scope here, per security design §2/§6).
```
