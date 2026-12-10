# Test report — Settings UI + secure LLM key storage (Task a)

Scope tested: `apps/server/src/settings/**` and `apps/web/src/features/settings/**`, per
`docs/architecture/llm-provider-architecture.md` §9 Task (a). This task deliberately does **not**
touch the reasoning engine — that is Task (b)/(c). The app is not served in this
worktree, so no server was started and no browser/e2e test was run here.

## How it was run

- Backend: `node --test "apps/server/src/settings/**/*.test.js"` (Node's built-in test
  runner, no install needed — matches the repo's zero-dep `npm test` pattern).
- Frontend: `cd apps/web/src/features/settings && npm install && npx vitest run`
  (self-contained vitest harness, per this feature's own `package.json` —
  no app-shell `package.json` exists yet, same pattern as
  `apps/web/src/features/entities`).

## Result summary

| Suite | Files | Tests | Pass | Fail |
|---|---|---|---|---|
| Backend (`node --test`) | 6 | 32 | 32 | 0 |
| Frontend (`vitest`) | 1 | 7 | 7 | 0 |
| **Total** | **7** | **39** | **39** | **0** |

31 of the 32 backend tests and all 7 frontend tests were already written by the
implementer alongside the feature; they are real (no mocking of the module under
test — `http.test.js` boots a real `node:http` server and drives it with `fetch()`,
`secrets.test.js` reads the raw at-rest file). I added one backend test
(`http.test.js`: "unsupported methods ... rejected with 405") to close a gap — every
other HTTP-status branch (200/401/403/404/422) was already covered but 405 was not.
No test was weakened, skipped, or deleted.

## Acceptance criteria → evidence (Task a, §9)

1. **Operator can select a provider and save/clear keys.**
   PASS — `http.test.js` "GET starts unconfigured, PUT key + selection makes it
   configured..."; `controller.test.js` "putSelection: 200 persists the choice",
   "deleteKey: removes a saved key"; `SettingsApp.test.tsx` "selecting a provider and
   saving calls saveLlmSelection...".

2. **Keys are AES-256-GCM encrypted at rest and never returned to the client.**
   PASS — `secrets.test.js` "plaintext key material never appears in the at-rest
   file" (asserts the raw JSON on disk has no plaintext and has `iv`/`tag`/`ct`
   fields) and "a different master secret cannot decrypt an existing record" (auth
   tag verification actually rejects tampering/wrong key, not just a happy path).
   `http.test.js` and `controller.test.js` assert `JSON.stringify(responseBody)`
   never contains the plaintext key at any API boundary. `SettingsApp.test.tsx`
   "saving an API key sends it write-only and never renders it back" covers the UI
   side (`type="password"` input, value never echoed into the DOM).

3. **Provider selection persists in `app_setting`.**
   PASS — `appSettingsStore.test.js` (round-trip + upsert-not-duplicate + null
   clears); `repository.test.js` "saveSelection persists the active provider...".
   Confirmed `db/migrations/0005_app_settings.sql` matches the schema the store reads
   (`key`/`value`/`updated_at`/`updated_by`), and DDL lives only in the migration
   file (no ad-hoc `CREATE TABLE` elsewhere in `apps/server/src/settings/**`).

4. **Non-operator gets 403 on every settings route; no auth gets 401.**
   PASS — `http.test.js` "401 with no auth, 403 for a business_admin on every
   route" drives all four endpoints; `controller.test.js` covers the same at the
   controller layer. `SettingsApp.test.tsx` "hides the LLM provider card for a
   business_admin viewer" covers the client-side gate.

5. **Fail-loud: banner/inactive state when the selected provider isn't configured;
   never a silent default.** PASS (UI-level) — `SettingsApp.test.tsx` shows the
   banner with no selection and hides it once `activeConfigured` is true; the string
   shown ("Connect an LLM provider in Settings") matches the spec in
   §6.2/§7 exactly. Note: this task does not wire the *engine's* fail-loud behavior
   (that's Task c) — here "fail loud" means the Settings screen honestly reports
   `configured: false` rather than defaulting a provider to `configured: true`, which
   is what's tested.

6. **Does not touch the reasoning engine.**
   PASS — confirmed via `git show --stat` on the feature commit and by grep: no
   changes under `apps/server/src/agent/**`; `reasoningClient.js` / `engine.js` /
   `planner.js` untouched. The module is self-contained and not yet mounted into
   `apps/server/src/app.js` or `apps/server/src/public/app.js` (expected — that wiring is
   explicitly Task (c), not this task's deliverable).

## Additional checks performed (not separate numbered criteria, but load-bearing)

- `data/secrets.enc` is in `.gitignore`; `APP_SECRET` is documented (blank) in
  `.env.example`; no key ever appears in a committed file. Confirmed by reading
  both files directly.
- `secrets.js` uses only `node:crypto` (scrypt + AES-256-GCM), no new dependency.
- `apps/web/src/features/settings/node_modules` is not tracked by git (`git ls-files`
  returned 0 entries there) despite `npm install` populating it locally.
- Validation rejects `claude_cli`/`offline` from ever holding a key
  (`controller.test.js` "putKey: 422 when ... provider cannot hold a key").

## Gaps / out of scope for this task

- No end-to-end browser test was run — the Settings tab is not yet mounted into the
  app shell (Task b/c), and per instructions this worktree does not serve the app.
  A Playwright spec was written (not run) at
  `apps/web/src/features/settings/e2e/settings.spec.ts`, covering: select-provider +
  save-key + banner-clears, key-never-redisplayed, explicit-offline-selection, and
  business_admin-cannot-see-tab. It should be moved to `tests/e2e/` and run once the
  tab is wired in.
- Requirement items #1 (cross-tenant isolation), #2 (wiring/reachability), #3
  Tasks (b)/(c) (provider adapters + engine wiring), and #4 (coverage) are explicitly
  out of scope for this track (Task a only) and are not evaluated here.

## STATUS

**Proven:** 39/39 unit + integration tests pass (32 backend via `node --test`, 7
frontend via `vitest run`), covering Task (a)'s full acceptance list — provider
selection, key save/clear, AES-GCM encryption at rest, key never returned to the
client, non-operator 403, and no changes to the reasoning engine. Installed the
frontend test harness once (`npm install` in `apps/web/src/features/settings`) and ran it
clean; no flakiness observed across the run.

**Unproven:** No browser/e2e run (app not served in this worktree — spec written,
not executed). No verification that Task (a)'s module is actually reachable from a
running server, since it isn't wired yet by design (Task c). No test of behavior
under a real `APP_SECRET`/Factory vault value (tests always pass an explicit
`masterSecret`, which is the correct isolation choice for unit tests but doesn't
exercise the env-var fallback chain at runtime).

**Open questions:** None blocking Task (a) — see the architecture doc's own open
questions (§ "Open questions") for (b)/(c)-scoped items (per-business key scope,
OpenRouter tiering, Claude CLI model selection, `APP_SECRET` vault provisioning).
