# Test report — no-horizontal-overflow regression guard

Scope tested: the fix in `apps/web/src/app/app-shell.css` (commit `82f8dd2`) and the e2e
regression guard `tests/e2e/no-horizontal-overflow.spec.ts` (commit `bbead20`), against
the requirement:

> Every page on the app the right hand side is always outside the window and needs
> scrolling. No business logic needs to be corrected, however, every page this issue
> exists. [screenshot: `docs/product/attachments/req_ms7hh0iz-0.png`]

This run is **unit/integration only** (Node's built-in `node:test`, no browser). The app
is not served in this worktree, so no browser/e2e tests were executed here. The e2e spec
already exists in-tree from the prior track and was read/type-checked but **not run** —
it runs post-merge against the fully assembled app, per instructions.

## Why source-level checks, not rendered-layout checks

The bug is a CSS box-model issue: `.app-main` combines a grid-track-computed width with
horizontal padding, and without a global `box-sizing: border-box` reset the browser adds
padding on top of the track width under the content-box default, making the shell render
wider than the viewport. Confirming that live requires an actual browser layout engine
computing `scrollWidth`/`clientWidth` — jsdom does not implement CSS layout, so a
jsdom/RTL test cannot observe this the way `tests/e2e/no-horizontal-overflow.spec.ts`
does. New tests instead pin the specific CSS invariants and wiring the fix depends on, so
a future edit that silently drops the reset (or scopes the CSS import out of some route)
fails fast in a unit run rather than only surfacing in a full e2e pass later.

## Numbered acceptance criteria & verdicts

Criteria derived from the requirement/bug report and the fix's own stated cause (no
separate `docs/acceptance-criteria.md` exists for this track):

1. **A global box-model reset (`box-sizing: border-box`) applies to every element, not
   just `.app-main`.** **PASS.** New test `AC1` in
   `tests/unit/app-shell-overflow.test.js` asserts the `*, *::before, *::after { ... }`
   rule in `app-shell.css` sets `box-sizing: border-box`. Verified this test actually
   detects the regression: temporarily replaced `app-shell.css` with its pre-fix content
   (`git show 82f8dd2^:apps/web/src/app/app-shell.css`) — `AC1` failed; restored the fix — it
   passes again (confirmed via `git diff --stat` showing no residual changes).

2. **`html`/`body` carry no stray margin and clip any residual overflow-x** (the
   backstop the e2e spec's overflow check relies on — it measures
   `document.documentElement.scrollWidth`, and the fix's own comment notes `body` has no
   scroll of its own precisely because of this rule). **PASS.** New test `AC2` asserts
   `html, body { margin: 0; ...; overflow-x: hidden; }`. Also confirmed to fail against
   the pre-fix CSS and pass with the fix restored, via the same revert/restore check as
   above.

3. **`.app-main` (the element named in the bug report) still carries its horizontal
   padding — the fix must rely on the border-box reset, not on deleting padding.**
   **PASS.** New test `AC3` asserts `.app-main` still has a `padding:` declaration and
   does not locally override back to `box-sizing: content-box`. (This invariant was
   already true before the fix too — the bug was the missing global reset, not the
   presence of padding — so this test passed both before and after the revert check; it
   guards against a *different* future regression, not the one just fixed.)

4. **The fix is loaded unconditionally on every route**, since the bug report showed
   clipping across the dashboard, plans list, and plan detail screens alike, and
   `AppShell.tsx` is the single component every authenticated route mounts through.
   **PASS.** New test `AC4` asserts `AppShell.tsx` contains a static top-level
   `import './app-shell.css';` (not inside a conditional/dynamic import that could skip
   it for some session state or route). Confirmed by direct inspection of
   `apps/web/src/app/AppShell.tsx:20`.

5. **On every top-level route, and specifically the plan detail screen from the
   screenshot, the page fits the viewport with no horizontal scrolling, and the "Nudge
   the Agent" button/status labels/due-date text are not clipped past the right edge.**
   **Not verified in this run — by design.** This is a rendered-layout assertion that
   requires a real browser; jsdom cannot compute it. It is covered by
   `tests/e2e/no-horizontal-overflow.spec.ts` (written in the prior track, present
   in-tree, type-checked clean here via `tsc --noEmit` against the spec file — see
   Commands run below). That spec was **not executed** in this worktree per instructions;
   its author's commit message reports having manually verified it against the pre-fix
   CSS (4/4 failures) and post-fix CSS (4/4 passes) before this Tester pass began. It
   will run again post-merge against the assembled app.

## What was added

- `tests/unit/app-shell-overflow.test.js` — 4 new `node:test` cases (AC1–AC4 above),
  reusing the root project's existing plain-Node test convention (see
  `apps/server/src/settings/__tests__/secrets.test.js`) rather than introducing a new
  jsdom/vitest harness, since this fix is CSS-only and needs no component rendering.

Nothing in `apps/web/src/app/app-shell.css`, `AppShell.tsx`, or
`tests/e2e/no-horizontal-overflow.spec.ts` needed to change — all criteria testable at
the unit level passed on first run against the existing fix.

## Commands run

```
node --test tests/unit/app-shell-overflow.test.js   # 4 tests, all pass
npm test                                             # 651 tests (root suite), all pass, unmodified
npx tsc --noEmit -p web                              # no errors touching the new e2e spec
npx tsc --noEmit tests/e2e/no-horizontal-overflow.spec.ts (isolated, react-jsx/bundler flags)  # 0 errors
```

Regression-detection check (not left in the tree — done via a temp copy + restore, `git
diff --stat apps/web/src/app/app-shell.css` confirmed clean afterward):
```
cp apps/web/src/app/app-shell.css /tmp/current-app-shell.css
git show 82f8dd2^:apps/web/src/app/app-shell.css > apps/web/src/app/app-shell.css   # pre-fix content
node --test tests/unit/app-shell-overflow.test.js                        # AC1, AC2 FAIL; AC3, AC4 still PASS (expected)
cp /tmp/current-app-shell.css apps/web/src/app/app-shell.css                  # restored
```

## Not in scope / not run here

- `tests/e2e/no-horizontal-overflow.spec.ts` — read and type-checked, not executed; this
  worktree does not serve the app. Runs post-merge against the assembled app.
- No other CSS files were audited for the same width+padding pattern (e.g.
  `apps/web/src/app/login.css`, `apps/web/src/features/plans/plans.css`) — the reported bug and the
  fix are scoped to the app shell (`.app-shell`/`.app-main`), which wraps every
  authenticated route, and the global `box-sizing: border-box` reset in `app-shell.css`
  applies repo-wide (it targets `*`), so per-feature CSS is already covered by the same
  reset without needing its own test.

## STATUS

**Proven:** AC1–AC4 (CSS invariants + unconditional wiring) pass, and were confirmed to
actually detect the pre-fix regression by reverting and restoring `app-shell.css`. The
full pre-existing 651-test root suite still passes, unaffected. The e2e spec file parses
and type-checks cleanly.

**Unproven:** AC5 (the rendered, real-browser no-horizontal-scroll behavior on every
route and the plan-detail button clipping) — not executed in this run; relies on the
existing `tests/e2e/no-horizontal-overflow.spec.ts` running post-merge.

**Open questions:** none blocking. If a future page adds an element that opts itself
back into `box-sizing: content-box` locally (overriding the global reset), AC3-style
guards would need to be added for that specific selector — none currently do so, per a
repo-wide grep for `content-box`.
