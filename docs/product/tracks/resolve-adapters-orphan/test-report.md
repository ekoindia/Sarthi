# Test report — Delete-or-rewire `adapters.js` (resolve-adapters-orphan)

**Scope:** `apps/server/src/adapters.js`, `apps/server/src/adapters.d.ts`, `apps/server/src/app.js`.
**Requirement under test:** "(1) Resolve the orphaned files to zero... delete the
`agent/domain/*` and `adapters.js` modules the new reasoning/providers subsystem
superseded; wire in any that are genuinely still used. (2) Re-run the
requirements-coverage/reachability check... make it report zero orphans and produce a
real coverage number."
**Tests added:** `apps/server/src/__tests__/adapters.test.js` (10 cases),
`apps/server/src/__tests__/appAdaptersWiring.test.js` (8 cases) — 18 new tests, 0 pre-existing
tests for this module (none existed before this track).

---

## 1. What the prior commits in this worktree actually did

`git log` on this branch shows the delete-or-rewire decision was already made and
implemented before this testing pass:

- `6a184d6` replaced `tools/build-check.js`'s hand-curated module list with a **true
  `require()`-edge reachability scan** from `apps/server/src/index.js` over all of `src/`.
- `3787fa5` made `adapters.js`'s own reachability explicit: it clarified the module's
  header/`adapters.d.ts` as the **payments + messaging** provider seam (a decision:
  **REWIRE/RETAIN**, not delete) — distinct from the LLM `agent/reasoning/providers/*`
  seam that superseded the `agent/domain/*` orphans — and added a comment making the
  `app.js -> payments.js/messaging.js -> adapters.js` require edge explicit.

This report verifies that decision holds and is actually exercised, not just documented.

## 2. Criterion 1 — zero orphans, `adapters.js` reachable

| Check | Result |
|---|---|
| `node tools/build-check.js` | **PASS** — `build-check: ok — all server modules load, the app composes, and every src/ module is reachable from the entry`, exit 0 |
| Non-test `.js` modules under `src/` (excl. `__tests__/`, `public/`) | **109** |
| Orphans reported | **0** |
| `app.js` source requires `./payments` and `./messaging` (the edge into `adapters.js`) | **PASS** — `appAdaptersWiring.test.js`, test 1 |
| `adapters.js` actually present in `require.cache` after `createApp(db)` (not just a string match) | **PASS** — `appAdaptersWiring.test.js`, test 2 |

**Verdict: CRITERION 1 — PASS.** `adapters.js` is retained (not deleted) and is
require()-reachable from the real process entry through `app.js -> payments.js /
messaging.js -> adapters.js`. `tools/build-check.js`'s reachability scan — which
walks real `require()` edges rather than a hand-curated list — reports 0 orphans across
all 109 non-test server modules.

## 3. Criterion 2 — coverage check re-run, real number

The "requirements-coverage check" for the *reachability* half of this requirement is
`tools/build-check.js`'s graph scan (§2): it produces a real, non-hand-curated number
(109 modules scanned, 0 orphans) instead of the previously transient/skipped result.
That is the coverage figure this track owns and is asserted directly above.

Full acceptance-criteria (functional-spec) coverage across the whole app is tracked in
`docs/specs/coverage-completion-plan.md` and is out of this track's file scope (which is
limited to `adapters.js`/`adapters.d.ts`/`app.js`) — it depends on other workstreams
(SECURITY, entity-level criteria) this track does not touch. No new planning doc was
added here, per the requirement's explicit instruction.

## 4. Functional regression check — the seam still behaves correctly end-to-end

Beyond reachability, `appAdaptersWiring.test.js` drives the composed app
(`createApp(db)` + a real `http.Server` + real `fetch()`) through every route that
depends on `adapters.js`:

| Route | Scenario | Result |
|---|---|---|
| `POST /api/checkout` | normal amount → `paid`, `mock_`-prefixed `provider_ref` | PASS |
| `POST /api/checkout` | magic amount `42` → `declined`, HTTP 402 | PASS |
| `POST /api/refund` | refund a `paid` order → `refunded` | PASS |
| `GET /api/orders` | lists the order created via checkout | PASS |
| `POST /api/messages` | records a message via the real outbox sender, HTTP 201 | PASS |
| `GET /api/outbox` | lists the recorded message with the rendered template body | PASS |

`adapters.test.js` additionally unit-tests the seam's exports directly: `mockProvider`
charge/decline/refund, `paymentProvider()` default selection, `render()` template
substitution (including unresolved-placeholder and unknown-template fallback), and
`outboxSender`/`messageSender` DB inserts.

## 5. Full suite + reachability gate

- `node --test "apps/server/src/**/*.test.js" "db/migrations/**/*.test.js"` → **491/491 pass**
  (473 pre-existing + 18 new), 0 fail.
- `node tools/build-check.js` → pass, 0 orphans (§2).

No e2e/browser test was run in this worktree (per instructions — the app is not served
here, and `tests/e2e/` is exercised post-merge by Verify). No new e2e spec was needed:
this track's requirement is a wiring/reachability guarantee, not a new user-facing flow,
so unit + in-process HTTP integration tests are the correct and sufficient level.

---

## STATUS

**Proven:**
- `adapters.js` is reachable from `apps/server/src/index.js` via the real require graph
  (`node tools/build-check.js`, 0 orphans across 109 modules) — run in this session.
- `adapters.js`'s payments (`mockProvider`, `paymentProvider`) and messaging
  (`outboxSender`, `messageSender`, `render`, `TEMPLATES`) exports work correctly in
  isolation — 10 unit tests, run in this session, all pass.
- The seam is exercised end-to-end through the composed app's real HTTP routes
  (`/api/checkout`, `/api/refund`, `/api/orders`, `/api/messages`, `/api/outbox`) — 8
  integration tests, run in this session, all pass.
- The full existing test suite (473 tests) still passes with these 18 added — 491/491,
  run in this session — no regression introduced.

**Unproven:**
- Whole-app functional-spec acceptance-criteria coverage (the broader
  `docs/specs/coverage-completion-plan.md` number, ≥70%/34-40) is not re-derived here — it is
  out of this track's file scope and depends on other workstreams (SECURITY, per-entity
  criteria) not touched by the adapters.js delete-or-rewire decision.
- No live browser/e2e run was performed in this worktree (by design — the app is not
  served here); the existing `tests/e2e/*.spec.ts` suite was not re-run.
- Behavior of a real (non-mock) `PAYMENTS_PROVIDER`/`MESSAGES_PROVIDER` value was not
  tested — only the default branches exist in `adapters.js` today (`stripe`/`eko` cases
  are commented-out placeholders), so there is nothing live to exercise yet.

**Open questions:** None blocking. The delete-or-rewire decision (REWIRE/RETAIN
`adapters.js`) made in prior commits is confirmed correct and load-bearing by this
report's tests.
