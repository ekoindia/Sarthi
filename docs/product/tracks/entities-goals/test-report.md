# Test Report — Goals (C2) CRUD Endpoints

**Track:** `track/it1_entities-goals`
**Scope tested:** `apps/server/src/entities/goals/**` (auth.js, controller.js, db.js,
enums.js, http.js, index.js, repository.js, server.js, validation.js).
**Test type:** Unit / integration only, against a real SQLite engine (Node's built-in
`node:sqlite`, in-memory or temp-file) and, for `http.test.js`, a real Node `http.Server`
driven with `fetch()`. **No app server was started in this worktree** — this isolated
worktree has no shared app bootstrap, and the task instructions explicitly call for
unit/integration only here (e2e is written but not run elsewhere; this track added no
e2e specs since none exist yet for Goals and none were requested). No browser/e2e tests
were run.

**Test files:**
- `controller.test.js`, `repository.test.js`, `validation.test.js`, `http.test.js`,
  `acceptance.test.js` — pre-existing, written by the implementer alongside the feature
  (commit `9a7d9ff`). Reviewed and re-run as part of this pass; unmodified. Note:
  `acceptance.test.js` was already written by the implementer in the same commit as the
  feature — it is **not** independent Tester verification, so it is treated here like the
  other implementer unit-test files, not as this role's own acceptance evidence.
- `tester-acceptance.test.js` — **new, written by the Tester role**, independent of the
  implementer's tests, adding coverage the implementer's own suite (including its
  `acceptance.test.js`) does not exercise — most importantly CC3.

## How the tests run

No `package.json`/npm project exists yet in this workspace (same situation as the
`db-schema`/`entities-businesses` tracks), so the suite uses Node 22's built-in
`node:sqlite` and `node:test` — zero install required:

```
node --test "apps/server/src/entities/goals/__tests__/*.test.js"
```

## Result summary

**46/46 tests pass** (40 pre-existing + 6 new).

```
1..46
# tests 46
# suites 0
# pass 46
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

No implementation code was changed to make tests pass — every criterion the module
claims to implement passed as committed.

## Acceptance criteria mapped and verified

Source: `docs/specs/functional-spec.md` §4.7 ("Measurable Goals per Micro-entrepreneur"
AC1–AC6) and §10 (cross-cutting CC1–CC5), cross-referenced against the wire contract in
`docs/specs/api-contract.md` §4. (No `docs/acceptance-criteria.md` file exists in this
repository — the functional spec is the numbered-AC source of truth, consistent with how
the `db-schema`, `agent-engine`, and `entities-businesses` tracks' test reports cite it.)

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC1 | Creating a Monthly goal with `baseline_mode=growth_pct` and no prior-period data is rejected or falls back to Absolute with a warning, rather than silently computing off a null baseline. | **N/A to this module (schema gap)** | `baseline_mode`/`growth_pct` are functional-spec UI/CSV concepts (§4.2/§4.4) with **no column** in the frozen `db/migrations/0002_entities_goals.sql` (only `baseline_value`/`baseline_as_of` exist) — this module cannot compute or reject a growth-% target because the concept isn't represented in the physical schema it was handed. `acceptance.test.js` "AC1" and this file both confirm the narrower, in-scope guarantee: a Goal with no baseline data persists `baseline_value: null` rather than fabricating a number. |
| AC2 | A One-time goal auto-transitions to `Expired`/`missed` the day after its deadline passes without manual action, and becomes read-only. | **FAIL — not implemented (no scheduler in this module)** | `acceptance.test.js` "AC2" confirms the creation-time guard (a past/today `due_date` is rejected, 422). `tester-acceptance.test.js` "AC2" independently confirms the missing half: a Goal whose `due_date` is moved into the past (simulating time passing) stays `status: active` — nothing in this CRUD module transitions it to `missed`. This is expected for a CRUD-only track (a scheduler/cron belongs elsewhere) but is a real, currently-unmet gap against the full AC2 text. |
| AC3 | Uploading a `target` change for an Active Monthly goal doesn't alter current-period progress; it's scheduled for next period. | **N/A to this module — no bulk-upload endpoint exists** | `http.js` has no `/goals/bulk-upload` route; `POST` with `bulk-upload` in the path segment is routed as an `{id}` path and returns `405` (same proof pattern as the Businesses track). `acceptance.test.js` "AC3" asserts this explicitly. As a side observation (not a separate AC): manual `PATCH target_value` on an Active Monthly goal never touches `progress_value`/`progress_pct` (not in `PATCHABLE_COLUMNS`), so it is at least non-retroactive by construction, though there is no "scheduled to take effect at next period" indicator surfaced anywhere — moot until bulk-upload exists. |
| AC4 | Creating a second Active Goal for the same ME + Product/Activity + Metric is rejected, both via manual UI and bulk upload. | **PASS (manual-create/patch half only — bulk half is N/A, see AC3)** | `acceptance.test.js` "AC4" — 409 on create-time collision and on a PATCH that would move a Goal's `metric` into collision with an already-active Goal. `tester-acceptance.test.js` adds the converse case: once the first Goal is `paused` (no longer active), a second create for the same triple **is** allowed — confirming the DB partial-unique-index (`ux_goal_active_triple`, `WHERE status='active'`) is scoped correctly, not overly broad. |
| AC5 | Pausing a Goal immediately removes it from the agent's active planning set; its Achievement history remains visible. | **PASS (persistence half); N/A (enforcement half)** | `acceptance.test.js` "AC5" — `PATCH { status: 'paused' }` persists and the Goal stays fully readable via `GET`. The *enforcement* half (agent excludes paused Goals from planning) belongs to the agent-engine track, not this module, and cannot be exercised here — consistent with how the Businesses track scoped its own AC5. |
| AC6 | The Goal detail view always shows all five measurable dimensions (Metric, Target, Unit, Period/Deadline, Baseline) together, never target alone. | **PASS** | `acceptance.test.js` "AC6" checks this on `create` for both Monthly and One-time goals. `tester-acceptance.test.js` "AC6" independently re-checks after a `PATCH` and after a `status: paused` transition (AC6 is a standing detail-view requirement, not just create-time) — all five fields remain present on every response shape. |

### Cross-cutting criteria (§10) applicable to this entity

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| CC1 | Every create/edit/deactivate records who performed it and when, visible on the object. | **PASS** | `acceptance.test.js` "CC1" — distinct actors for create/edit; `created_by` fixed, `updated_by`/`updated_at` change on each write. |
| CC2 | No bulk upload ever partially commits a row. | **N/A** | No bulk upload exists in this module (see AC3) — nothing to verify yet. |
| CC3 | Deactivating an object with dependents (here: Goal → in-flight agent plan) always surfaces a dependent-count confirmation before the action completes, and never silently orphans an in-flight agent plan. | **FAIL — not implemented** | `tester-acceptance.test.js` "CC3" — seeded a real `agent_plan` row (status `running`) referencing a Goal, then called `controller.remove()` with no `confirm` parameter. Unlike the Businesses module's `remove()` (which returns `{ confirmation_required: true, dependents }` on a first, unconfirmed call and only archives once `confirm=true` is passed), the Goals module's `remove()` takes no `confirm` parameter at all and unconditionally soft-deletes the Goal on the very first call. The dependent `agent_plan` row is left `status: 'running'`, referencing a now-cancelled Goal, with no flag, warning, or cascade recorded anywhere in this module. This is a genuine, verified gap against CC3 as written, not an assumption — see "Findings" below. |
| CC4 | Business-scoping is enforced identically everywhere, never UI-only/bypassable. | **PASS** | `acceptance.test.js` "CC4" — an admin cannot widen list scope via a `business_id` query override, and `PATCH`/`DELETE` on another Business's Goal are `404` (existence not confirmed out-of-tenant), matching `controller.test.js`'s and `http.test.js`'s independent checks. |
| CC5 | Dashboard/queue/export status consistency at export time. | **N/A** | No dashboard, queue, or export exists in this module. |

### Supporting wire-contract checks (`docs/specs/api-contract.md` §4, beyond the numbered ACs)

| Check | Verdict | Evidence |
|---|---|---|
| `422` if `goal_type=monthly_recurring` and `due_date` is set (cross-field rule, reverse direction) | **PASS** | New `tester-acceptance.test.js` check — the implementer's own suite only tested the "one_time missing due_date" direction, not this reverse direction. |
| `422` if `unit` is incompatible with `metric` | **PASS** | New `tester-acceptance.test.js` check using a metric/unit pair (`doc_submitted` + `inr`) not exercised by the implementer's `validation.test.js`. |
| `409` on duplicate `external_ref` within a Business | **PASS** | Pre-existing `controller.test.js`. |
| `id`-or-`ref` addressing for `micro_entrepreneur`/`product_activity`, both must resolve Active + same-Business | **PASS** | Pre-existing `validation.test.js`. |
| Unauthenticated request is `401`; out-of-tenant existence hidden as `404` | **PASS** | Pre-existing `http.test.js`/`controller.test.js`, reinforced by CC4 above. |
| Immutable-on-patch fields (`goal_type`, `micro_entrepreneur_id`, `product_activity_id`, `starts_on`) rejected as `422` | **PASS** | Pre-existing `controller.test.js`/`validation.test.js`. |
| Terminal-status Goal locks out further edits (`409`) | **PASS** | Pre-existing `controller.test.js`. |
| End-to-end request/response over real HTTP | **PASS** | Pre-existing `http.test.js`, boots a real `http.Server`, drives it with `fetch()`. |

## Findings

1. **CC3 gap (new, found by this pass):** `DELETE /goals/{id}` (`controller.remove`)
   unconditionally soft-deletes on the first call — there is no dependent-count preview
   step and no `confirm` parameter, unlike the sibling Businesses module. Since
   `agent_plan` rows can reference a Goal (`agent_plan.goal_id`, schema in
   `db/migrations/0002_entities_goals.sql`), cancelling a Goal with an in-flight plan leaves
   that plan `running` and unflagged — exactly the "silently orphans an in-flight agent
   plan" scenario CC3 is meant to prevent. **Not fixed** in this pass: per the Tester
   role's scope, this is implementation work belonging to the Goals CRUD module itself;
   flagging it here rather than silently patching around it or weakening a test to hide
   it. Recommend the Goals track add the same preview/`confirm=true` pattern the
   Businesses track already implements, checking for non-superseded `agent_plan` rows.
2. **AC2 gap (expected, confirmed not assumed):** no scheduler exists anywhere in this
   module (or apparently in this worktree) to transition overdue One-time Goals to
   `missed`. This is architecturally correct for a CRUD-only track, but is called out
   explicitly so it isn't silently assumed to exist by a later integration pass.

No implementation bugs were found that were fixable within this module's own logic —
both findings above are missing *behavior* (an unimplemented dependent-check / an
unimplemented scheduler), not incorrect behavior in code that exists.

## Out of scope for this track (by design, not a hidden gap)

Per the requirement that split this work into 5 parallel per-entity tracks, this track
owns **only** `apps/server/src/entities/goals/`. The following are consequently untestable
here and are the responsibility of other tracks/a later integration pass:

- **Bulk upload** (AC3, half of AC4) — no `POST /goals/bulk-upload` route exists.
- **Growth-% baseline computation** (AC1) — no schema support (`baseline_mode`/
  `growth_pct` columns don't exist in `db/migrations/0002_entities_goals.sql`).
- **Overdue-goal scheduler** (AC2) — no cron/background job exists in this worktree.
- **Agent-plan exclusion of paused Goals** (AC5's enforcement half) — belongs to the
  agent-engine track.
- **Shared app bootstrap / real session auth** — this module assumes `req.auth` is
  already resolved upstream; `server.js` is a standalone dev launcher.
- **e2e/browser tests** — no UI or assembled app exists in this worktree to drive; not
  written here per the task's explicit instruction to stay unit/integration-only.

---

**Proven:** `node --test` ran all 46 unit/integration tests (40 pre-existing + 6 written
independently in this pass) against real `node:sqlite` databases and a real
`http.Server`; all 46 pass. This confirms AC4 (manual half), AC5 (persistence half), AC6,
CC1, and CC4 for the Goals CRUD module as committed, plus several wire-contract details
(cross-field `goal_type`/`due_date`/`period` rules in both directions, metric/unit
compatibility, immutable-field lockout, terminal-status lockout, 401/404 discipline).

**Unproven / confirmed-not-implemented:**
- AC1 (growth_pct baseline rejection/fallback) — no schema support to exercise it
  against.
- AC2 (auto-transition to `missed`) — confirmed **not implemented**, not merely
  untested; a Goal with a past `due_date` silently stays `active` indefinitely.
- AC3 and the bulk-upload half of AC4 — confirmed **not implemented** (no route).
- AC5's enforcement half — cannot be exercised without the agent-planning module.
- **CC3 — confirmed not implemented** for this entity: deactivating a Goal never
  previews or confirms dependent in-flight agent plans, and can silently leave one
  orphaned/running against a cancelled Goal.
- CC2 and CC5 — not applicable until bulk-upload/dashboard-export modules exist.
- Everything that depends on a real authentication/session layer, a shared app
  bootstrap, or a UI — none of that exists in this isolated worktree; no e2e/browser
  tests were written or run per the task's instructions.

**Open questions:**
- Should the Goals track's `DELETE` implement the same preview/`confirm=true` pattern as
  Businesses (recommended), or is a different, lighter-weight dependent check acceptable
  for Goals given `agent_plan` is owned by a different track's table? Whoever picks up
  the CC3 fix should confirm the intended UX (single-step vs. confirm-required delete)
  before implementing.
- Same open question as the Businesses track: whoever implements Goals bulk-upload
  (functional-spec §4.5, api-contract §4's `POST /goals/bulk-upload`) should confirm
  whether `baseline_mode`/`growth_pct` need a schema migration first, since AC1 cannot be
  satisfied without one.
