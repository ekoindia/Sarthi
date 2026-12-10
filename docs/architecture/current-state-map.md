# Current-State Map — the app as it is today

**Owner:** Architecture · **Date:** 2026-07-27
**Purpose:** A factual map of the running app **as it is today**, and the reachability
baseline every later Architecture stage cites. No proposals here — only what the code
currently contains, verified by direct read/grep/run against HEAD (`42a3ec8`) on
2026-07-27. Where an existing doc is now stale, this document states the correction and
its evidence; **this file is the ground truth other stages cite.**

> **Headline correction (read first).** The overall requirement names
> `apps/server/src/agent/domain/*` and `apps/server/src/adapters.js` as the "delete the dead
> backend" set that the reasoning/providers subsystem superseded. **That premise is
> stale.** Both are still imported by live, reachable code today (grep evidence in §3).
> The modules that were *actually* superseded — `agent/reasoning/reasoningClient.js` and
> `anthropicComposer.js` — were **already deleted** (commit `1d63481`), and `adapters.js`
> was **already resolved as keep** (commit `3787fa5`). The reachability check reports
> **0 orphans today.** So of the four assembly sub-tasks, "prune the dead backend" is
> effectively already done; the open work is the **frontend compose + serve**.

---

## 1. The `apps/web/` frontend — built, never served

Four feature "islands" live under `apps/web/src/features/`. Each was built and (partly)
unit-tested in isolation, but **nothing composes them into one app, and nothing serves
them.** There is **no single web entry, no shell/router, and no bundler/Vite config
anywhere in the repo.**

### 1.1 Feature-by-feature inventory

| Feature | Entry component (top-level) | Export style | Barrel `index.ts`? | Own `package.json` / `vitest`? | Notes |
|---|---|---|---|---|---|
| **dashboard** | `apps/web/src/features/dashboard/DashboardApp.tsx` → `DashboardApp()` | **named** (`export function`) | ❌ none | ❌ none | Renders `DashboardPage.tsx`; own `api/`, `components/`, `hooks/`, `types.ts`. |
| **entities** | `apps/web/src/features/entities/EntitiesApp.tsx` → `EntitiesApp({ initialTab })` | **named** | ❌ none | ✅ `package.json` + `vitest.config.ts` + local `node_modules/` | Tabbed shell over businesses / goals / achievements / microEntrepreneurs / productsActivities sub-pages. |
| **plans** | `apps/web/src/features/plans/PlansApp.tsx` → `PlansApp({ viewer, businesses, initialPlanId })` | **named** | ✅ `index.ts` | ❌ none | Agent-plan review queue; requires `viewer` + `businesses` props from a host. |
| **settings** | `apps/web/src/features/settings/SettingsApp.tsx` → `SettingsApp({ viewer })` | **named** | ✅ `index.ts` | ✅ `package.json` + `vitest.config.ts` | LLM-provider settings UI; requires `viewer` prop. |

### 1.2 Build / wiring status — the gaps that block "one buildable app"

- **No web entry point.** There is no `apps/web/src/main.tsx` / `index.tsx` / root render.
  Confirmed: a repo-wide search for `index.html` outside `prototype/` returns only
  `apps/server/src/public/index.html` (the server placeholder).
- **No shell / router.** Nothing mounts the four App components together. `EntitiesApp`
  has an internal tab switcher for its own sub-pages only; there is no top-level router
  across dashboard/entities/plans/settings.
- **No bundler config.** No `vite.config.*`, `webpack.*`, or `rollup.*` anywhere
  (excluding `node_modules/`; the only `rollup.js` hit is
  `entities/achievements/rollup.js`, unrelated backend code). The per-feature
  `vitest.config.ts` files (entities, settings) drive **unit tests only**, not a build.
- **Prop-shape mismatch across islands.** The four entries take *different* props —
  `DashboardApp()` (none), `EntitiesApp({initialTab})`, `PlansApp({viewer,businesses,…})`,
  `SettingsApp({viewer})`. A unifying shell must supply session (`viewer`) and any shared
  data (`businesses`) — they cannot simply be dropped side by side.
- **Two independent `SessionContext`s** exist (`entities/session/SessionContext.tsx`,
  `settings/session/SessionContext.tsx`) — duplicated, not shared.

**Net:** the designed frontend is **not buildable or servable as a unit today.** It needs
a single entry + shell/router + a Vite config to become one app. (That is the "compose
the frontend" sub-task — out of scope for this map.)

---

## 2. Server side — what runs, what's served

### 2.1 The placeholder that `apps/server/src/public/` serves today

`apps/server/src/public/` contains a **hand-written placeholder, not a build output**:

- `index.html` — a shell with `<div id="app" data-testid="app"><p class="loading">Loading…</p></div>` and a `<script src="/app.js">`.
- `styles.css`, `app.js` — static, authored by hand (not emitted by any bundler).

None of the `apps/web/` features are referenced by it. So the running app shows the
placeholder, **not** the designed dashboard.

### 2.2 How the server chooses / serves static assets

`apps/server/src/app.js` → `serveStatic(req, res)` (lines 61–80):

- `PUBLIC_DIR = path.join(__dirname, 'public')` — i.e. `apps/server/src/public/` (hard-coded).
- Any non-`/api/` request maps a URL path into `PUBLIC_DIR`; `/` → `/index.html`.
- Path traversal is stripped; served file must resolve inside `PUBLIC_DIR`.
- **SPA fallback:** unknown paths fall back to `PUBLIC_DIR/index.html` (never "Cannot GET /").
- `/api/*` is handled first by the entity/agent/settings routers, then app-level routes,
  else `404`.

To serve the unified frontend, its build output must land where `serveStatic` looks
(either `apps/server/src/public/` itself, or `PUBLIC_DIR` repointed) — that is the "serve the
unified frontend" sub-task, not done here.

### 2.3 Confirmed: the app runs on the subscription engine

Reasoning is routed through the **operator-selected LLM provider**, resolved from
persisted settings, with a **fail-loud** contract — it never silently downgrades to a
local/templated composer.

- `agent/planner.js` builds `createProviderReasoningClient()` →
  `getProvider(selection, deps)` from `agent/reasoning/providers` (planner.js:18–19,
  49–57). Unset/unconfigured → `ProviderNotConfiguredError` → plan written `failed`
  (`provider_not_configured`), surfaced in UI as "Connect an LLM provider in Settings".
- The **subscription engine** is the `claude_cli` provider,
  `agent/reasoning/providers/claudeCli.js` — id `claude_cli`, label **"Claude
  Subscription"** (claudeCli.js:29–30), driving the host's Claude CLI. Selecting it in
  Settings makes the app run reasoning on the Claude subscription. The deterministic
  `localComposer.js` is reached **only** when `offline` is explicitly selected (test-only).

---

## 3. Deletion-candidate set — module-by-module reachability (the crux)

Every candidate named by the requirement was grepped across the **whole repo** for
`require()` edges. **Verdict rule** (from `docs/architecture/module-wiring.md` §3): a file is dead only
if it is unreachable from `apps/server/src/index.js` *and* is code (not a declaration/asset).

### 3.1 `apps/server/src/adapters.js`

| File | Imported by (non-test, live) | Reachable from entry? | Verdict |
|---|---|---|---|
| `apps/server/src/adapters.js` | `payments.js:8` (`paymentProvider`), `messaging.js:8` (`messageSender`) — both `require`d by `app.js:16–17` | **YES** | **KEEP — still imported** |

`adapters.js` is the **payments + messaging provider seam** (mock charge / DB outbox),
a *different* concern from the LLM reasoning seam. Its own header (lines 10–15) states
"NOT superseded / do NOT delete." Also referenced by `__tests__/adapters.test.js` (test).
The requirement's "delete adapters.js" premise does not apply to the current repo.

### 3.2 `apps/server/src/agent/domain/*` (8 modules)

All eight are imported by live code on the reachable spine
`app.js → agent/router.js → agent/index.js / planner.js / engine.js / export/*`:

| Module | Imported by (non-test) | Reachable? | Verdict |
|---|---|---|---|
| `agent/domain/progress.js` | `agent/index.js:19`, `planner.js:11` | YES | **KEEP — still imported** |
| `agent/domain/enums.js` | `agent/index.js:21`, `export/assembleDailyPlan.js:12` | YES | **KEEP — still imported** |
| `agent/domain/dates.js` | `planner.js:10`, `engine.js:13` | YES | **KEEP — still imported** |
| `agent/domain/channels.js` | `planner.js:12` | YES | **KEEP — still imported** |
| `agent/domain/guardrails.js` | `planner.js:13` | YES | **KEEP — still imported** |
| `agent/domain/feedback.js` | `planner.js:14`, `engine.js:12` | YES | **KEEP — still imported** |
| `agent/domain/gate.js` | `planner.js:15` | YES | **KEEP — still imported** |
| `agent/domain/escalation.js` | `planner.js:16` | YES | **KEEP — still imported** |

*(All also have `__tests__` importers; those don't affect the verdict.)*

### 3.3 What was *actually* superseded — already deleted

The modules the reasoning/providers subsystem replaced are **already gone** (confirmed:
no files match `reasoningClient*` or `anthropicComposer*` under `apps/server/src/agent`):

| Former module | Status | Evidence |
|---|---|---|
| `agent/reasoning/reasoningClient.js` | **DELETED** | commit `1d63481` "prune reasoning modules superseded by providers subsystem" |
| `agent/reasoning/anthropicComposer.js` | **DELETED** | same commit |

**Bottom line for §3:** there is **no confirmed-dead file remaining** in the named
candidate set. Every named candidate is **KEEP — still imported.** `docs/architecture/module-wiring.md`
§2/§3 already reflected this ("REACHED"); the *stale* view is the requirement's premise
and the older `docs/specs/coverage-completion-plan.md` C12/C14 notes (written before commits
`3787fa5`/`1d63481`/`6a184d6` wired adapters, pruned reasoning, and mounted settings).

---

## 4. The reasoning/providers subsystem (what superseded the old composers)

`apps/server/src/agent/reasoning/providers/` is the LLM-provider seam that now **owns all
reasoning provider selection and calls**:

- `providers/index.js` — the **registry**: `getProvider(selection, deps)` maps a persisted
  provider id → a concrete `LlmProvider` (`{ id, label, configured(), compose() }`);
  `describeProviders()` powers the Settings status chips. Mirrors `adapters.js`'s factory
  shape but for LLMs. `PROVIDER_IDS = ['anthropic','openrouter','claude_cli','offline']`.
- Concrete providers: `anthropic.js`, `openrouter.js`, `claudeCli.js` ("Claude
  Subscription"), `offline.js` (test-only). Support: `errors.js`
  (`ProviderNotConfiguredError` / `ProviderCallError`), `prompt.js`, `types.d.ts`.
- Siblings retained under `reasoning/`: `localComposer.js` (deterministic composer, used
  only for the `offline` path) and `validator.js` (validates provider output against the
  plan contract).

**What it owns now:** provider selection, fail-loud-when-unconfigured behaviour, retry/
backoff on transient call errors, and the map from Settings selection → live composer —
the responsibilities that used to live in the deleted `reasoningClient.js`/
`anthropicComposer.js`. It is reached from the entry via `planner.js` (§2.3).

---

## 5. The reachability check — the "zero orphans" gate that Done depends on

**Where it lives (corrected):** the check is **inside `tools/build-check.js`** as the
function `reachabilityOrphans()` (lines 17–67). It is **not** the separate
`scripts/reachability-check.js` that `docs/architecture/module-wiring.md` §4/§5 proposed — **that file
does not exist.** (Doc is stale on this point; `build-check.js` folds the scan in.)

**What it does:**
- Walks `require('<string>')` edges starting at `apps/server/src/index.js`.
- Enumerates every non-test `.js` under **`src/`** — excluding `__tests__/`, `*.test.js`,
  and `apps/server/src/public/` (browser assets, loaded via `<script>` not `require`).
- Any enumerated file not in the reached set is an **orphan** → printed and **non-zero
  exit**. Static string-require scan only (no dynamic `require(var)` / `import()`); the
  codebase uses only static requires, so it is exact today.

**How it's invoked:**
- Directly: `node tools/build-check.js`.
- Via `npm run build` → `npm run setup && node tools/build-check.js`.
- Regression-tested by `tools/__tests__/build-check.test.js`.

**What it currently reports (ran it 2026-07-27):**

```
build-check: ok — all server modules load, the app composes, and every src/ module is reachable from the entry
```

→ **0 orphans.** 107 non-test `.js` modules under `src/`, all reachable from
`apps/server/src/index.js`. (Note: `docs/architecture/module-wiring.md` cites 91 — stale; the Settings
subsystem and `reasoning/providers/*` were added since.)

**Scope caveat that matters for the frontend work:** the scan covers **`src/` only**. The
`apps/web/` frontend lives at repo root (`apps/web/src/`), **outside `src/`**, so it is **not** part
of this graph. Serving the web build under `apps/server/src/public/` therefore creates **no new
server orphans**; but the check also does **not** verify the web app builds. "Done =
reachability check reports zero orphans" is a statement about the **server module graph**,
which is already green — the frontend compose/serve tasks are gated by their own build,
not by this check.

---

## 6. Assembly-task status against this baseline (facts, not a plan)

| Requirement sub-task | Current factual state |
|---|---|
| **Compose the frontend** (single entry + shell/router + Vite) | **NOT started.** 4 isolated feature islands; no entry, no shell/router, no bundler config (§1). |
| **Prune the dead backend** (`agent/domain/*`, `adapters.js`) | **Effectively already done.** Named candidates are all still-imported → KEEP; the actually-superseded reasoning modules were already deleted; reachability = 0 orphans (§3, §5). |
| **Serve the unified frontend as root UI** | **NOT started.** Server still serves the `apps/server/src/public/` placeholder (§2.1–2.2). |
| **Keep it on the subscription engine** | **Already true.** Reasoning routes through the operator-selected provider; `claude_cli` = "Claude Subscription"; fail-loud, no silent downgrade (§2.3). |

---

## STATUS

- **Proven (ran/verified with tools this session):** Read `apps/server/src/index.js`,
  `app.js`, `adapters.js`, `agent/index.js`, `agent/reasoning/providers/index.js`,
  `tools/build-check.js`, `apps/server/src/public/index.html`, `package.json`, and the full
  `apps/web/` tree. Grepped the whole repo for `require()` edges into `adapters.js` and
  `agent/domain/*` (evidence tabled in §3). **Ran `node tools/build-check.js` →
  "ok … every src/ module is reachable", 0 orphans.** Confirmed `reasoningClient.js` /
  `anthropicComposer.js` no longer exist; confirmed no Vite/bundler config and no web
  entry exist; confirmed `claude_cli` provider is labeled "Claude Subscription".
- **Unproven (not exercised this session):** Did not run `npm test` or the web unit
  tests; did not boot the server and load `localhost:3000` to visually confirm the
  placeholder renders (inferred from `serveStatic` + `public/index.html`). Did not build
  the `apps/web/` app (no build config exists to run).
- **Open questions:** (1) Where should the web build output land — overwrite
  `apps/server/src/public/` or repoint `PUBLIC_DIR`? (2) The unifying shell must supply
  `viewer`/`businesses` props and reconcile the two duplicated `SessionContext`s — which
  session source is canonical? (3) Should the reachability/build gate be extended to also
  assert the web build produced an entry, given it currently only covers `src/`?
