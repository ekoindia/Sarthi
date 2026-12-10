# Test report — Team screen search + role filter

Scope tested: `apps/web/src/features/settings/components/TeamPage.tsx` (+ `Toolbar`/`ToolbarSelect`)
against the requirement:

> On the Team screen, add a search box (matches user name/email) and a role filter
> (Operator / Admin / Standard) that narrow the displayed user list live as you type or
> change the filter.

This run is **unit/integration only** (React Testing Library + Vitest, jsdom). The app is
not served in this worktree, so no browser/e2e tests were executed here. An e2e spec for
this feature (`tests/e2e/team-filters.spec.ts`) already exists in-tree from a prior track
and was left untouched, not run — it will run against the assembled app post-merge.

## Numbered acceptance criteria & verdicts

1. **Search box narrows the list live, matching by email, as the admin types.** **PASS.**
   Covered by the pre-existing `TeamPage — search + role filter` suite
   (`apps/web/src/features/settings/__tests__/TeamPage.test.tsx`, re-run in this pass) and by
   new test `AC1` in `tests/unit/team-filters.test.tsx`, which additionally proves the
   match is case-insensitive (typing `"JANE"` matches `Jane.Doe@acme.test`).

2. **Search box matches by user *name*.** **FAIL (data-model gap, not a frontend defect).**
   `TeamUser` (`apps/web/src/features/settings/types.ts`) has no `name` field, and the `user`
   table (`db/migrations/0006_users.sql`, `db/migrations/0007_user_roles_status.sql`) has no
   name column anywhere in the schema — users are identified purely by email. The
   frontend correctly matches everything it has (email); it cannot match on a field the
   API never returns. New test `AC4` in `tests/unit/team-filters.test.tsx` asserts this
   directly (`'name' in makeUser()` is `false`) so the gap is pinned to a concrete,
   reproducible check rather than left as a prose note. Fixing this is a schema/product
   decision (add a name column + threading it through the create/list API) outside a
   Tester's scope — flagging it here for the requirement owner.

3. **Role filter offers Operator / Admin / Standard and narrows the list live on
   change.** **PASS.** New test `AC2` asserts the `<select aria-label="Role">` renders
   exactly `All roles / Operator / Admin / Standard` — no more, no fewer roles, and no
   stray `operator` option leaking into the create-user flow (already covered
   separately by the existing J1 create-flow test). The existing
   `TeamPage — search + role filter` suite exercises live narrowing per role.

4. **Search and role filter combine (intersect) live, not last-writer-wins.** **PASS.**
   Covered by the existing suite's second/third tests and by new test `AC3`, which goes
   one step further: narrows by role, narrows again by search, then *widens* the role
   filter back to "all" while the search term is still active and confirms the result
   stays scoped to the search term alone — proving the two predicates are independent
   and re-evaluated together on every keystroke/selection, not cached from whichever
   control fired last.

## What was added vs. what already existed

- `apps/web/src/features/settings/__tests__/TeamPage.test.tsx` already had a
  `TeamPage — search + role filter` describe block (9 tests total in the file) — this
  predates this pass and was re-run, unmodified, to confirm it still passes (it does).
- New: `tests/unit/team-filters.test.tsx` — 4 additional tests targeting the specific
  gaps above (option-list exhaustiveness, case-insensitivity, filter independence, and
  the name/email data-model check) that weren't asserted by name anywhere else.
- New: `tests/unit/vitest.config.mjs` — a standalone Vitest config so tests placed under
  the Tester's `tests/` write scope can run with `apps/web/`'s installed toolchain (jsdom,
  `@testing-library/react`, `@vitejs/plugin-react`) without touching
  `apps/web/vite.config.ts`'s `include` glob, which only discovers `apps/web/src/**/__tests__/**`
  and is out of this Tester's write scope.

## Commands run

```
cd web && npx vitest run                                    # 15 files, 79 tests, all pass
cd web && npx vitest run -c ../tests/unit/vitest.config.mjs  # 1 file, 4 tests, all pass
```

Both runs are clean; no flaky retries were needed.

## Not in scope / not run here

- `tests/e2e/team-filters.spec.ts` (pre-existing) and `playwright.config.ts` were read
  but not executed — this worktree does not serve the app, and per instructions e2e runs
  happen post-merge against the assembled app.
- Server-side query-param filtering was checked and confirmed **not to exist**:
  `useTeamUsers` calls `listUsers()` with no arguments and `/api/v1/users` always returns
  the full business roster (see `apps/web/src/features/settings/hooks/useTeamUsers.ts`); all
  filtering here is client-side over that full list. No new server test was written for
  this, since there is no server-side filtering behavior to test.
