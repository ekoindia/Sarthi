# Test report — Compose the frontend (track/it4_compose-frontend)

**Scope tested:** `apps/web/` — the single-entry app shell (`main.tsx` + `AppShell.tsx` +
`session.ts` + `useBusinessRefs.ts` + `vite.config.ts`) that composes the four designed
features (dashboard, entities, plans, settings) into one buildable Vite app, per
`docs/architecture/frontend-composition.md`.

**No numbered `docs/acceptance-criteria.md` exists in this repo.** The acceptance
criteria used below are the "Done-when" column of `docs/architecture/frontend-composition.md` §5
(tasks T1–T4), which is this track's authoritative spec, plus the composition
requirement's own "Done" line.

**Method:** unit/integration tests only (Vitest + Testing Library, jsdom), a full
`tsc --noEmit` typecheck, and one `vite build` run redirected to a scratch directory
(`--outDir`) so the real `apps/server/src/public/` placeholder — owned by the separate
"serve" track — was left untouched. **No dev/preview server was started** and **no
Playwright/e2e was run**, per instructions; this worktree cannot serve the app.

Install/build: `apps/web/node_modules` and the added devDependencies
(`vitest`, `@testing-library/*`, `jsdom`) were already present in the working tree
before this pass — no reinstall was performed. `npm test` (`vitest run`) was invoked
directly.

## Results summary

| # | Criterion (frontend-composition.md §5) | Verdict | Evidence |
|---|---|---|---|
| T1 | `apps/web/` installs; app has a working entry that boots a router-wrapped shell | **PASS** | `apps/web/src/main.tsx` renders `<AppShell/>` inside `<BrowserRouter>`; exercised indirectly by every `AppShell.test.tsx` case rendering successfully under `<MemoryRouter>`. Dev-server boot itself (`vite`/`localhost:3000`) was **not** run — out of scope in this worktree (no server). |
| T2 | Session adapters typecheck against each feature's prop types; `useBusinessRefs` maps `Business → BusinessRef` | **PASS** | `session.test.ts` (4 tests): `useShellSession` default, `toEntitiesSession`, `toSettingsViewer`, `toPlansViewer` shapes incl. `null → undefined`. `useBusinessRefs.test.tsx` (2 tests): maps `{id,external_ref,name}`, drops extra fields, returns `[]` while loading and on fetch rejection. `tsc --noEmit -p apps/web/tsconfig.json` exits 0. |
| T3 | `/dashboard`,`/entities`,`/plans`,`/plans/:id`,`/settings` all render; `/` redirects to `/dashboard`; unknown paths fall back to `/dashboard`; Settings link hidden for non-operator | **PASS** | `AppShell.test.tsx` (8 tests) covers every route + the operator-session nav. Added `AppShell.nonOperator.test.tsx` (new, 1 test) to close a gap: mocks `useShellSession` to a `business_admin` session and asserts `nav-settings` is absent while the other three nav links remain — this branch was previously untested because the real `useShellSession` is hard-coded to `operator`. |
| T4 | `vite build` emits a hashed bundle; dev proxies `/api` → `:3000` | **PASS (build)** | `npx vite build --outDir <scratch> --emptyOutDir` succeeded: 119 modules transformed, output = `index.html` (referencing absolute `/assets/*` paths) + one hashed JS bundle + one hashed CSS bundle — the shape `serveStatic`/SPA-fallback expects. Run against a scratch dir, **not** `apps/server/src/public/`, to avoid touching the separate serve track's placeholder. The dev proxy (`server.proxy['/api'] → http://localhost:3000`) is asserted by reading `apps/web/vite.config.ts`; it was **not** exercised live since that requires a running dev server + backend, out of scope here. |
| Overall | "Done = the designed dashboard renders at localhost:3000" | **UNPROVEN (not testable here)** | Requires serving the app; this worktree has no running server per task instructions. Covered indirectly by T1/T3 (the shell mounts `DashboardApp` at `/` via unit tests) and T4 (the build that would be served succeeds and has the right shape). |
| Overall | "...and the reachability check reports zero orphans" | **Out of scope for this track** | The reachability check (`tools/build-check.js`) walks `src/` (backend) only, not `apps/web/`; it belongs to the separate "prune the dead backend" track. `docs/architecture/current-state-map.md` already records it at 0 orphans independent of this change. |

## Fix made during testing

`apps/web/tsconfig.json`'s `include: ["src"]` unintentionally pulled in a pre-existing,
already-orphaned Playwright spec (`apps/web/src/features/settings/e2e/settings.spec.ts`,
committed before this track and not referenced by the root `playwright.config.ts`
`testDir: './tests/e2e'`). Its `@playwright/test` import isn't resolvable from
`apps/web/node_modules` (Playwright is a root-only devDependency), so a full-project
`tsc --noEmit` failed with import/implicit-`any` errors unrelated to the shell code.
Fixed by adding `"src/features/**/e2e/**"` to `tsconfig.json`'s `exclude`, mirroring
the existing `node_modules` exclude pattern — those specs aren't part of the Vite/tsc
app graph. After the fix, `tsc --noEmit` is clean (exit 0) and all `AppShell`/`session`/
`useBusinessRefs` types check.

## Test files (all under `apps/web/`, in scope)

- `apps/web/src/app/__tests__/AppShell.test.tsx` — pre-existing, verified passing (8 tests).
- `apps/web/src/app/__tests__/AppShell.nonOperator.test.tsx` — **new**, closes the
  non-operator nav-gating gap (1 test).
- `apps/web/src/app/__tests__/session.test.ts` — pre-existing, verified passing (4 tests).
- `apps/web/src/app/__tests__/useBusinessRefs.test.tsx` — pre-existing, verified passing (2 tests).
- `apps/web/vitest.config.ts`, `apps/web/test/setupTests.ts` — pre-existing harness, verified working (jsdom env, `fetch` stubbed so feature mounts don't leave real network calls in flight).

**Total: 15/15 tests passing** (`npx vitest run` from `apps/web/`).

## Notes / non-blocking observations

- `vite build` warns the JS chunk is ~712 kB (156 kB gzip) — no `manualChunks`/code-splitting
  configured. Not a correctness issue and not part of this track's acceptance criteria;
  flagging for awareness only, no fix applied.
- React act() warnings appear in `AppShell.test.tsx` output (async state updates in mounted
  features settling after assertions) — cosmetic test-console noise, not a failure; all
  assertions pass.

## STATUS

**Proven:** `apps/web/` typechecks cleanly (`tsc --noEmit`, 0 errors) and `vite build`
succeeds, emitting a correctly-shaped hashed bundle (verified against a scratch output
dir). All 15 unit/integration tests pass, covering: session adapter shapes (T2), the
`useBusinessRefs` fetch/map/error hook (T2), the full shell route table incl. redirect
and 404-fallback (T3), and — newly added — Settings-nav hiding for a non-operator
session (T3). One in-scope fix applied: excluded an orphaned, unrelated Playwright spec
from `apps/web/tsconfig.json` so the shell's own types are what `tsc` reports on.

**Unproven:** The literal top-level "dashboard renders at `localhost:3000`" condition —
no dev/preview server was started in this worktree (by design; this pass is unit/
integration only). The Vite dev `/api` proxy config was read, not exercised live.
`vite build`'s real target (`apps/server/src/public/`, replacing the placeholder) was not
run against — that's the separate "serve" track's job; running it here would have
deleted tracked placeholder files outside this track's scope.

**Open questions:** None blocking. The end-to-end "dashboard renders at localhost:3000
+ zero orphans" condition should be re-verified once the "serve" track wires
`vite build`'s real output into `apps/server/src/public/` and the app is actually served —
that's a Playwright/e2e concern for the post-merge Verify step, not this pass.
