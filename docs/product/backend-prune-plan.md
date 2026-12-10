# Backend Prune Plan — the "delete the dead backend" sub-task

**Owner:** Architecture · **Date:** 2026-07-27 · **Baseline:** HEAD `657fca7` (branches from `42a3ec8`)
**Cites as ground truth:** [`docs/architecture/current-state-map.md`](../architecture/current-state-map.md) §3, §5 · [`docs/architecture/module-wiring.md`](../architecture/module-wiring.md) §2, §3
**Scope:** the two module sets named by the requirement — `apps/server/src/agent/domain/*` and `apps/server/src/adapters.js`. Backend only. **No frontend concerns are touched here** (compose/serve apps/web/ are separate sub-tasks).

---

## 0. Headline: the safe-to-delete set is **empty** — and that is the correct, proven outcome

The requirement's premise ("delete the `agent/domain/*` modules and `adapters.js` that the reasoning/providers subsystem superseded") is **stale against the current repo.** Every named file is still `require()`d by live, entry-reachable code today. The modules that the reasoning/providers subsystem *actually* superseded — `agent/reasoning/reasoningClient.js` and `agent/reasoning/anthropicComposer.js` — were **already deleted** in commit `1d63481`, and `adapters.js` was **already resolved as KEEP** in `3787fa5`.

**Therefore this plan deletes nothing.** Deleting any named candidate today would break a live feature and would immediately be caught by the reachability check as… the opposite of an orphan (it would turn a *reached* file's importer into a broken require). The safe, correct action for the "prune dead backend" sub-task is: **confirm the graph is already clean (0 orphans), prove each named file is load-bearing, and record why no deletion is warranted.**

This was independently re-verified with tools this session (grep of every `require()` edge + `node tools/build-check.js`) — see [§6](#6-verification--how-this-plan-was-proven).

---

## 1. Delete / Keep table (the two named sets)

**Verdict rule** (from `module-wiring.md` §3): a file is *dead* only if it is (a) unreachable from `apps/server/src/index.js` **and** (b) code, not a declaration/asset. Every candidate below fails (a) — all are reachable — so all are **KEEP**.

| # | File | Verdict | Live importer that forces KEEP (non-test, entry-reachable) |
|---|------|---------|-------------------------------------------------------------|
| 1 | `apps/server/src/adapters.js` | **KEEP** | `payments.js:8` (`{ paymentProvider }`) and `messaging.js:8` (`{ messageSender }`); both `require`d by `app.js` (payments/messaging seams) |
| 2 | `apps/server/src/agent/domain/progress.js` | **KEEP** | `agent/index.js:19` (`computeGoalProgress`), `agent/planner.js:11` |
| 3 | `apps/server/src/agent/domain/enums.js` | **KEEP** | `agent/index.js:21`, `agent/export/assembleDailyPlan.js:12` (`CHANNEL_CONTACT_FIELD`) |
| 4 | `apps/server/src/agent/domain/dates.js` | **KEEP** | `agent/planner.js:10`, `agent/engine.js:13` |
| 5 | `apps/server/src/agent/domain/channels.js` | **KEEP** | `agent/planner.js:12` |
| 6 | `apps/server/src/agent/domain/guardrails.js` | **KEEP** | `agent/planner.js:13` |
| 7 | `apps/server/src/agent/domain/feedback.js` | **KEEP** | `agent/planner.js:14`, `agent/engine.js:12` |
| 8 | `apps/server/src/agent/domain/gate.js` | **KEEP** | `agent/planner.js:15` (`evaluateGate`) |
| 9 | `apps/server/src/agent/domain/escalation.js` | **KEEP** | `agent/planner.js:16` (`computeEscalation`) |

**Delete set: ∅ (none).** All 9 named files are KEEP.

> Naming caveat that would otherwise mislead a grep: `entities/microEntrepreneurs/index.js:16`, `bulk/index.js:12`, and `entities/products/index.js:10` also `require('./domain/enums')`, but those are each a **different** `enums.js` local to that track — **not** `agent/domain/enums.js`. Do not treat those hits as importers of the agent module.

### Already-deleted (the files the requirement was really about)

| Former module | Status | Evidence |
|---|---|---|
| `agent/reasoning/reasoningClient.js` | **DELETED** | commit `1d63481` "prune reasoning modules superseded by providers subsystem"; confirmed absent this session |
| `agent/reasoning/anthropicComposer.js` | **DELETED** | same commit; confirmed absent this session |

These were the genuine "superseded by reasoning/providers" set. The pruning the requirement asks for is, in substance, **already complete.**

---

## 2. Per-file justification + reverse-dependency proof

For each named file: who imports it, and confirmation those importers are **live and migrated to (or unrelated to) the reasoning/providers subsystem** — i.e. removal is *not* safe, because a live path depends on it.

### 2.1 `apps/server/src/adapters.js` — KEEP

- **Reverse deps:** `payments.js:8`, `messaging.js:8` (live) + `__tests__/adapters.test.js` (test).
- **Are the importers dead / migrated away?** No. `payments.js` and `messaging.js` are mounted by `app.js` and serve `/api/checkout`, `/api/refund`, `/api/orders`, `/api/messages`, `/api/outbox` (`module-wiring.md` §2.2). They are on the reachable spine.
- **Is this the LLM seam the reasoning/providers subsystem replaced?** **No — different concern.** `adapters.js` is the **payments + messaging provider factory** (mock charge / DB outbox). The reasoning/providers subsystem (`agent/reasoning/providers/*`) replaced the *LLM* composer seam only. `adapters.js`'s own header (lines 10–15) states "NOT superseded / do NOT delete." Deleting it breaks payments and messaging, not reasoning.
- **Verdict:** **KEEP.** Removal is unsafe.

### 2.2 `agent/domain/*` (8 modules) — KEEP

- **Reverse deps:** the reachable spine `app.js → agent/router.js → agent/index.js → {planner.js, engine.js, export/assembleDailyPlan.js}` (`module-wiring.md` §2.1). Exact edges are tabulated in §1 above.
- **Are the importers dead / migrated away?** No. `planner.js`, `engine.js`, `index.js`, and `export/assembleDailyPlan.js` are all live and reachable, and they drive `POST /api/v1/agent/plan`, `POST /api/v1/agent/sweep`, `GET /api/v1/agent/daily-export`.
- **Did reasoning/providers subsume these?** **No.** The providers subsystem owns *provider selection and the LLM call* (fail-loud when unconfigured, retry/backoff, Settings→composer map). `agent/domain/*` are **decision-procedure internals** the planner/engine still call directly (progress math, date windows, channel eligibility, guardrails, feedback, gate, escalation). They are orthogonal to the composer swap and were never candidates the providers work replaced.
- **Verdict:** **KEEP (all 8).** Removal breaks the agent planning engine — the very subscription-engine path Done requires.

---

## 3. Deletion order (leaf-first) — **N/A this branch: nothing to delete**

There is **no deletion to sequence**, because the delete set is empty (§1). The leaf-first, one-session-per-group task list below is therefore **conditional** — it is the recipe to apply *only if* a future change (or a reviewer's re-grep) ever produces a genuine orphan in these sets. It is written so intermediate states stay runnable.

**Sequencing rule (leaf-first):** delete a module only after its last importer is gone; walk the require-graph from leaves inward so `build-check.js` stays green after every single task. Never delete a facade (`agent/index.js`, `adapters.js`) before its leaves — the facade is what keeps leaves reachable, so it is the *last* thing to go, not the first.

| Task | Precondition (`dependsOn`) | Action | Runnable-after check |
|------|----------------------------|--------|----------------------|
| *(none required today)* | — | No file in the named set is an orphan; do nothing. | `node tools/build-check.js` → 0 orphans (already true). |
| **[conditional] T-a** | a named leaf becomes provably unimported by any live path | Delete that single leaf + its `__tests__`; leave facades intact. | `build-check.js` green; `npm test` green. |
| **[conditional] T-b** | T-a done for *all* leaves under a facade, and the facade itself is now unimported | Delete the facade last. | `build-check.js` green. |

Each conditional task is intentionally tiny (one leaf or one facade) so it fits one subscription session and its `dependsOn` makes the leaf-first order explicit.

---

## 4. The invariant this branch must preserve

> **INVARIANT.** After this sub-task, the app must still **run on the subscription engine** (`claude_cli` provider = "Claude Subscription"), and every existing non-dead feature must keep working. Concretely, all of these must remain true after any change made under this plan:
>
> 1. `node tools/build-check.js` exits 0 with **0 orphans** (server graph intact).
> 2. `apps/server/src/index.js → app.js` still composes; all entity, agent, payments, messaging, and settings routers still mount.
> 3. Reasoning still routes through the **operator-selected provider** with the **fail-loud** contract (no silent downgrade to `localComposer`); `claude_cli` remains selectable as "Claude Subscription".
> 4. `npm test` (server + existing web unit tests) is no worse than the pre-change baseline.
>
> Because this plan deletes nothing, all four hold **by construction** — the branch's job is to *prove* they hold, not to change code. Any future deletion (§3 conditional) is valid only if all four still pass afterward.

---

## 5. Post-prune verification — re-running the reachability check & what "zero orphans" means

**The check (corrected location):** the reachability scan lives **inside `tools/build-check.js`** as `reachabilityOrphans()` (lines 17–67) — **not** the `scripts/reachability-check.js` that `module-wiring.md` §4/§5 proposed (that file does not exist; `build-check.js` folds the scan in). It walks static `require('<string>')` edges from `apps/server/src/index.js`, enumerates every non-test `.js` under `src/` (excluding `__tests__/`, `*.test.js`, and `apps/server/src/public/`), and non-zero-exits listing any file not in the reached set.

**How to re-run after any prune (or to confirm no-op):**

```bash
node tools/build-check.js          # standalone — the orphan gate
npm run build                        # runs setup + build-check as the build gate
node tools/__tests__/build-check.test.js  # regression test for the check itself
npm test                             # full suite — proves no live feature regressed
```

**What "zero orphans" must look like when the branch is done:**

```
build-check: ok — all server modules load, the app composes, and every src/ module is reachable from the entry
```

exit code `0`; **107 non-test `.js` modules under `src/`, all reachable** from `apps/server/src/index.js`; the printed orphan list is **empty**. If any prune ever leaves a file unreferenced, the check flips to `FAIL` with one line per orphan naming the exact file — that file must then either be wired or deleted before the branch merges.

**Scope caveat (matters, state it):** the scan covers **`src/` only**. The `apps/web/` frontend lives at repo root, outside the graph, so it is neither counted nor validated here — "zero orphans" is a statement about the **server module graph**, which is already green. The frontend compose/serve sub-tasks are gated by their own build, not by this check.

---

## 6. Verification — how this plan was proven

- **Proven (ran/verified with tools this session, HEAD `657fca7`):**
  - Grepped every `require()` edge into the named set. Confirmed: `adapters.js` ← `payments.js:8`, `messaging.js:8`; the 8 `agent/domain/*` ← `agent/index.js`, `planner.js`, `engine.js`, `export/assembleDailyPlan.js` at the exact lines tabled in §1. Confirmed the `microEntrepreneurs`/`bulk`/`products` `enums` hits are distinct local modules, not the agent one.
  - Confirmed `agent/reasoning/reasoningClient.js` and `anthropicComposer.js` are **absent**; `agent/reasoning/` now holds `localComposer.js`, `validator.js`, `providers/`.
  - **Ran `node tools/build-check.js` → "ok … every src/ module is reachable", exit 0, 0 orphans.**
- **Unproven (not exercised this session):** did not run `npm test` or the web unit tests; did not boot the server and load `localhost:3000`. Neither is required to establish the delete set — the orphan gate and grep are the operative proofs — but the full suite is listed in §5 as the pre-merge gate.
- **Open questions:** none blocking this sub-task. The remaining assembly work (frontend compose, serve) is out of scope here and tracked by the current-state map §6.

---

## STATUS

- **Proven:** All 9 named candidates (`adapters.js` + 8 `agent/domain/*`) are live, entry-reachable, and load-bearing (grep evidence, §1/§6). The actually-superseded reasoning modules are already deleted. `node tools/build-check.js` passes with **0 orphans, exit 0**. Delete set is empty and that is correct.
- **Unproven:** `npm test` and web unit tests not run this session; server not booted. (Not required to fix the delete set; listed as the pre-merge invariant gate.)
- **Open questions:** none for the prune sub-task; frontend compose/serve remain separate and out of scope.
