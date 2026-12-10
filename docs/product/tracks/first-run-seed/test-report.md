# First-Run Seed — Test Report

**Scope tested:** `tools/lib/seedData.js`, `tools/setup.js`, `tools/seed.js`, and the
users repository/password helper it depends on, against the numbered acceptance criteria in
`docs/specs/goal-agents-acceptance-coverage.md` §3 (AC-C1..AC-C6). Tests only — no server was
started; all runs are unit/integration tests against `:memory:`/temp SQLite databases via
`apps/server/src/db.js#openDb`.

**Test files:**
- `tools/__tests__/seedData.test.js` — pre-existing, written by the seed implementation
  itself (idempotency, fresh-install detection, crash-recovery self-heal, non-trivial
  progress, operator scoping, business isolation). Left unmodified — it already passes and
  already covers AC-C4/AC-C5 and half of AC-C6.
- `tools/__tests__/seedAcceptance.test.js` — **new, added this run** — closes the
  remaining criteria: AC-C1 (login actually works against the seeded row), the
  operator-login half of AC-C6, AC-C2 (seeded data visible through the real scoped
  `list()` queries the UI screens use), and AC-C3 (both goal lifecycle types present).

Both files run with `node --test tools/__tests__/seedData.test.js
tools/__tests__/seedAcceptance.test.js` — **12/12 pass**.

## Results by criterion

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| AC-C1 | Fresh install → working `business_admin` login | **PASS** | `seedAcceptance.test.js` — seeds a fresh `:memory:` db, boots the real `entities/users` login handler, POSTs the documented credential (`admin@sample-business.example` / `ChangeMe!Sample2026`) and gets `200` + `Set-Cookie` + `actor` matching the seeded row, with no manual DB editing. |
| AC-C2 | Post-login screens show non-empty seeded data (≥3 ME, ≥2 products, ≥1 goal) | **PASS** | `seedAcceptance.test.js` — calls the real `entities/{microEntrepreneurs,products,goals}.repository.list(db, { businessIds: [bizId] })` (the same scoped query the list screens use) and asserts `totalCount` ≥3/≥2/≥1 respectively. Actual seeded counts are 4/3/4. |
| AC-C3 | Both goal lifecycle types seeded | **PASS** | `seedAcceptance.test.js` — asserts the Goals list contains both `monthly_recurring` and `one_time` `goal_type` values. |
| AC-C4 | Non-trivial achievement history (≥1 goal non-zero/non-default progress) | **PASS** | `seedData.test.js` (pre-existing) — `goal_rekha_aeps.progress_pct` is neither `0` nor `null`, and at least one seeded goal's `pace_status` is `at_risk`. |
| AC-C5 | Re-running the seed is idempotent | **PASS** | `seedData.test.js` (pre-existing) — calling `seedSampleData(db)` twice yields identical row counts for business/user/ME/product/goal/progress_event; second-call `counts` are all `0`. Also covered: fresh-install-detection (an unrelated pre-existing business is left untouched) and crash-recovery self-heal (partial seed completes correctly on the next call without duplicating). |
| AC-C6 | Seeded operator carries no implicit scope, credentials clearly labeled dev/demo, printed once | **PASS** | `seedData.test.js` — operator row has `business_id = NULL`. `seedAcceptance.test.js` — the seeded operator can actually log in (`200`, `role: operator`, `businessId: null`); `result.credentials` exactly matches the documented email/password pairs; `printCredentials` is `true` only on the fresh-install run and `false` on a subsequent top-up run (never re-announced). Source labeling ("dev/demo credential, not for production use") is present verbatim in `tools/setup.js` and `tools/seed.js`'s console output (read, not independently executable as an assertion). |

**All 6 numbered acceptance criteria for First-run seed data (AC-C1..AC-C6): PASS.**

## Findings outside this track's scope (reported, not fixed)

1. **`apps/server/src/app.js` does not mount `entities/users`** — `POST/GET /api/v1/{login,session,logout}`
   are unreachable through the assembled app (`apps/server/src/index.js` → `createApp(db)`); only
   the entity's own hand-rolled test server (as used by its own `loginRoute.test.js` and by
   this track's `seedAcceptance.test.js`) can reach it today. This is **not** a first-run-seed
   defect — the seed only guarantees a valid row exists in `user`; wiring the routes into the
   app is the app-bootstrap/auth track's job. It is also **already failing independently of
   this change**: `npm test`'s baseline (before any edit in this session) has 2 pre-existing
   failures from `apps/server/src/agent/__tests__/pruneOrphans.test.js`'s reachability guard
   (`tools/build-check.js` reports `entities/users/{controller,http,index,password,repository}.js`
   as unreachable). Confirmed via `git stash`-free baseline run — unchanged by this track's
   work. Flagging here because it means AC-C1 currently only holds when `entities/users` is
   exercised directly (as this report's tests do), not yet through the real running server —
   this is the concrete gap the requirement's "Close the coverage gaps" task should close.
2. **`package.json`'s `test` script glob (`"apps/server/src/**/*.test.js" "db/migrations/**/*.test.js"`)
   does not include `scripts/**/*.test.js`** — so neither the pre-existing
   `tools/__tests__/{build-check,coverage-check,seedData}.test.js` nor this run's new
   `seedAcceptance.test.js` execute under plain `npm test`; they must be run explicitly
   (`node --test tools/__tests__/*.test.js`), as this report did. This predates the
   first-run-seed track (the glob has never included `scripts/`) and touches shared
   `package.json` outside this track's write scope, so it was not changed here — flagging so
   it can be picked up by whichever task owns `package.json`/CI wiring.

## What was NOT tested (explicitly out of scope, per docs/runbooks/first-run-seed.md §8)

- No UI/browser exercise of the login screen or Dashboard/Entities/Plans pages — that is an
  e2e concern for the app once fully assembled (blocked today by finding #1 above); no
  Playwright spec was added for this track since first-run-seed adds no UI surface of its own.
- No test of `agent_plan`/`nudge`/`daily_plan_export` rows — the seed deliberately does not
  create these (they are platform-produced by the agent engine), per §8's non-goals.

## Status

- **Proven:** Ran `node --test tools/__tests__/seedData.test.js tools/__tests__/seedAcceptance.test.js`
  — 12/12 pass, covering AC-C1 through AC-C6 by number. Ran the full repo suite
  (`npm test`) before and after adding the new test file — 520/522 pass in both runs, with
  the same 2 pre-existing failures (finding #1 above), confirming this track introduced no
  regression.
- **Unproven:** End-to-end browser verification of the login screen and post-login
  Dashboard/Entities/Plans UI against the seeded data (blocked by finding #1, not by
  anything in this track); production-readiness of the fixed sample credentials (§3.2's
  documented recommendation to rotate/delete them before a shared deployment is not
  enforced by code, by design).
- **Open questions:** Whether/when `entities/users` gets wired into `app.js` (owned by a
  different task per the overall requirement's "Close the coverage gaps" item); whether the
  `scripts/**/*.test.js` npm-test glob gap (finding #2) is picked up by whoever owns
  `package.json`.
