# Test report — LLM provider abstraction + 3 real adapters (Task b)

**Scope tested:** `apps/server/src/agent/reasoning/providers/` — the `LlmProvider` interface, the
registry (`index.js`), and the four adapters (`anthropic.js`, `openrouter.js`,
`claudeCli.js`, `offline.js`), per `docs/architecture/llm-provider-architecture.md` §9 Task (b). No
`docs/acceptance-criteria.md` exists in this repo; criteria below are the numbered
acceptance items for Task (b) as specified in that architecture doc (§1, §2, §7, §9).

**What was NOT tested here (out of scope for this task):** Settings UI + secure key storage
(Task a — `apps/server/src/secrets.js`, `apps/server/src/settings.js` do not exist yet), and wiring
the engine/router to the registry with the fail-loud 409 (Task c —
`reasoningClient.js`/`engine.js`/`planner.js`/`router.js` are unchanged). This is expected:
the architecture doc states Task (b) is "pure library, not yet wired."

**Method:** read the architecture doc and every file under `providers/`, ran the existing
test suite as a baseline (24 tests, all passing, none modified/weakened), then added one new
file (`reasoningContract.test.js`, 8 tests) closing the gaps found (repair-turn propagation,
cross-provider shape parity, model-routing fallback, no-npm-dependency check). No adapter
source code required changes — all criteria pass as implemented. Server/browser were **not**
started; all tests are pure unit/integration tests using `fetch`/`child_process` mocks (no
real keys, no network, no live CLI).

## Commands run

```
node --test apps/server/src/agent/reasoning/providers/*.test.js   # 32/32 pass
npm test                                                      # 405/405 pass (full repo)
```

## Criteria and verdicts

| # | Criterion (architecture doc reference) | Verdict | Evidence |
|---|---|---|---|
| 1 | Every adapter (anthropic, openrouter, claude_cli, offline) exposes `{ id, label, configured(), compose() }` (§1) | **PASS** | `registry.test.js:8-17` (`getProvider` returns each adapter with a matching `.id`); `reasoningContract.test.js` "all four providers return the identical PlanDraft shape" exercises `configured()`+`compose()` on all four |
| 2 | `configured()` truth table matches spec per adapter — anthropic: key only; openrouter: key **and** model; claude_cli: version-probe, ENOENT→false; offline: always true (§2.1-§2.4) | **PASS** | `anthropic.test.js:19-31`, `openrouter.test.js:17-36`, `claudeCli.test.js:32-46`, `registry.test.js:19-26` |
| 3 | `compose()` maps a mocked API/CLI response into a valid `PlanDraft` (`proceed`, `rationale`, `nudge`, `meta.composer`, `meta.model`) for each real adapter (§2.1-§2.3) | **PASS** | `anthropic.test.js:38-65`, `openrouter.test.js:43-70`, `claudeCli.test.js:48-68` |
| 4 | Failure (non-2xx, no tool call, malformed/unparseable output, network error) **throws** a typed error — never returns a local/offline result in disguise (§1 rule 2, §7 rule 3) | **PASS** | `anthropic.test.js:67-100`, `openrouter.test.js:72-109`, `claudeCli.test.js:70-95`; new: `reasoningContract.test.js` "an unconfigured real provider throws and never silently returns an offline-style draft" asserts `ProviderNotConfiguredError` (not a draft) for all three real adapters when unconfigured |
| 5 | Adapters use only Node built-ins (`fetch`, `node:child_process`) — no new npm dependency; tests use mocks only, no real network/process | **PASS** | new: `reasoningContract.test.js` "provider modules import only relative files or node: built-ins" statically scans every `require()` in the 7 provider source files; confirmed via `git diff HEAD~1 -- package.json` showing no dependency change |
| 6 | Registry `getProvider(selection, deps)` maps a selection to the correct adapter; null/unknown selection returns `null` (fail-loud path) — never defaults to `offline` (§3, §7 rule 1) | **PASS** | `registry.test.js:8-17`; new: `reasoningContract.test.js` "registry: an unset/unknown selection never resolves to the offline provider implicitly" covers `undefined` and `''` in addition to `null`/`'bogus'` |
| 7 | API keys never leak: absent from thrown error `message`/`stack`, and `describeProviders()` returns booleans only, never key material (§4.2) | **PASS** | `anthropic.test.js:102-112`, `openrouter.test.js:111-121`, `registry.test.js:28-49` |
| 8 | Claude CLI adapter never runs the prompt through a shell — `spawn(cliPath, argsArray, { shell:false })`, prompt is one argv element, never string-interpolated (§2.3 Safety) | **PASS** | `claudeCli.test.js:97-113` |
| 9 | The single repair turn (`opts.repairViolation`, agent-engine §3) is threaded into the outgoing request/prompt, quoting the violation, for every real adapter (§2.1-§2.3) | **PASS** (gap closed) | new: `reasoningContract.test.js` — one test per real adapter (anthropic body message, openrouter messages array, claude CLI instructed prompt) asserts the violation text is present in what's sent |
| 10 | The `offline` adapter is a thin wrapper over the unchanged `localComposer`, is the only adapter that can produce a plan with no real model call, and stamps `meta.composer === 'offline'` (§2.4) | **PASS** | `registry.test.js:19-26`; `offline.js:21-26` delegates to `require('../localComposer')` unmodified |
| 11 | All four providers return the **identical** `PlanDraft` shape, including `meta.tier`/`meta.escalation_level` derived from the bundle, so the existing validator + one-repair-turn loop works unchanged for any provider (§1 design rule 3) | **PASS** (gap closed) | new: `reasoningContract.test.js` "all four providers return the identical PlanDraft shape" — composes all four against one bundle and asserts shape + `meta.tier`/`meta.escalation_level` parity |
| 12 | Anthropic model choice follows `bundle.escalation` routing, falling back to `config.models.default` when the bundle has no `escalation.model` (§2.1) | **PASS** (gap closed) | new: `reasoningContract.test.js` "anthropic: falls back to config.models.default..." |

## Test inventory

- `anthropic.test.js` — 6 tests (existing, unmodified logic; 1 test line added restoring a
  network-failure case already covered by the working tree before this pass)
- `openrouter.test.js` — 8 tests (existing + 2 already present in the working tree:
  network-failure retriable, key-never-leaks)
- `claudeCli.test.js` — 7 tests (existing + 1 already present in the working tree: no-shell
  argv check)
- `registry.test.js` — 3 tests (existing, unmodified)
- `reasoningContract.test.js` — **8 new tests** (added this pass, closing gaps 9/11/12 above
  plus the no-npm-dependency and unconfigured-never-produces-a-plan checks)

**Total: 32/32 passing** in `apps/server/src/agent/reasoning/providers/`. Full repo suite:
**405/405 passing** (`npm test`).

No test was weakened, skipped, or deleted to reach a pass. No adapter source file needed a
code change — every criterion above passed against the implementation as found; the new test
file only closes verification gaps, it does not indicate a defect.

---

**STATUS**

- **Proven:** All 12 numbered criteria for Task (b) (provider abstraction + 3 real adapters
  + offline) pass under unit/integration tests with mocked `fetch`/`spawn` — no real keys, no
  network, no live CLI. Full repo test suite (405 tests) passes with these changes in place.
- **Unproven:** Live calls to the real Anthropic/OpenRouter APIs or a real logged-in `claude`
  CLI were not exercised (would require real credentials/network, out of scope for unit
  tests). Task (a) — Settings UI + secure key storage — and Task (c) — wiring the engine's
  `reasoningClient` to this registry with the fail-loud 409 — are not implemented in this
  worktree, so end-to-end "Settings-selected provider drives real agent reasoning" is not
  yet testable; those are separate tracks per the architecture doc's task split. No
  browser/e2e test was written for this task since it has no UI surface (Task a owns the
  Settings screen where `data-testid` e2e hooks belong).
- **Open questions:** none affecting this task's scope; the architecture doc's own open
  questions (§ "Open questions" 1-4: per-business vs. platform-global provider config,
  OpenRouter tier routing, CLI `--model` selection, `APP_SECRET` vault source) belong to
  Tasks (a)/(c) and are unchanged by this test pass.
