# Serve & Integration — wire the built `apps/web/` app as the server's root UI

**Owner:** Architecture (integration) · **Date:** 2026-07-27 · **Baseline:** HEAD `9bd3fe8`
**Reconciles:** [`docs/architecture/frontend-composition.md`](frontend-composition.md) (the compose stage) ·
[`docs/product/backend-prune-plan.md`](../product/backend-prune-plan.md) (the prune stage) ·
[`docs/architecture/current-state-map.md`](current-state-map.md) §2 (serving ground truth).

**This stage owns the final wiring:** take the Vite bundle the compose stage emits, land it
where the server already looks, replace the `apps/server/src/public/` placeholder, run the build
before the server serves it, and define the end-to-end **Done** gate. It changes **no feature
code and no server request-handling logic** — only the static-asset source, a build script, and
one port value.

---

## 0. The whole picture in one paragraph

The compose stage (frontend-composition §3, task **T4**) configures Vite with
`root: apps/web/`, `base: '/'`, `outDir: '../src/server/public'`, `emptyOutDir: true`. The server's
`serveStatic` (app.js:61–80) already serves `PUBLIC_DIR = apps/server/src/public/`, maps `/` →
`index.html`, and SPA-falls-back every unknown path to `index.html`. So `vite build` **emits
directly into the directory the server already serves**, `emptyOutDir` **deletes the
hand-written placeholder** in the same step, and the hashed `/assets/*.js|css` URLs Vite writes
into `index.html` resolve straight through `serveStatic` — **with zero change to server code.**
The only glue this stage adds is: (1) a build script so the bundle exists before the server
serves it, (2) git/`.gitignore` handling for the generated output, (3) aligning the listen port
to **3000** (the app binds 3001 today), and (4) the Done gate. The subscription engine is not on
this path and stays exactly as-is.

---

## 1. Serving & config design

### 1.1 How the build is produced and where it lands

- **Producer:** `vite build`, run from `apps/web/` (Vite `root` = `apps/web/`), config per
  frontend-composition §3.
- **Output dir:** `apps/web/vite.config.ts` sets `outDir: '../src/server/public'` (resolved =
  repo `apps/server/src/public/`) and `emptyOutDir: true`.
- **What lands there:** `index.html` (module-script entry referencing hashed assets) +
  `assets/index-<hash>.js` + `assets/index-<hash>.css` (+ any feature-imported static assets
  Vite fingerprints). `base: '/'` makes every emitted URL absolute from origin root
  (`/assets/...`), which is what `serveStatic` resolves.
- **Old placeholder assets:** the three hand-written files
  (`apps/server/src/public/{index.html,app.js,styles.css}`, current-state-map §2.1) are **removed by
  `emptyOutDir: true`** on the first build — that deletion **is** the "replace the placeholder"
  outcome. They are also `git rm`'d from tracking in this stage (see §1.4) so the placeholder
  cannot resurface.

### 1.2 How the server serves that as the root UI (no code change)

`serveStatic` already does everything needed — confirmed against app.js:61–80 and
current-state-map §2.2:

| Need | Already handled by `serveStatic` | Result for the Vite build |
|---|---|---|
| Serve UI at `/` | `pathname === '/'` → `/index.html` | Vite `index.html` renders at `/`. |
| Serve hashed assets | maps any non-`/api/` path into `PUBLIC_DIR` | `/assets/index-<hash>.js\|css` resolve directly. |
| Deep-link / client routes | **SPA fallback**: unknown path → `PUBLIC_DIR/index.html` (200) | `/dashboard`, `/plans/:id` reload → shell boots → client router resolves. Matches the compose stage's `BrowserRouter` choice (frontend-composition §1.1). |
| Path-traversal safety | `path.normalize` + `startsWith(PUBLIC_DIR)` guard | unchanged. |
| API precedence | `/api/*` handled before static | unchanged — all feature API calls (`/api/v1/*`) still route first. |

**MIME coverage — the one thing to verify, not assume.** `CONTENT_TYPES` (app.js:31–37) maps
`.html/.js/.css/.json/.svg`; anything else falls to `application/octet-stream`. Vite's entry +
JS + CSS are covered. **If** the composed build fingerprints a font/image (`.woff2`, `.png`,
`.ico`, …), add that extension to `CONTENT_TYPES` — a browser will reject a stylesheet-referenced
`.woff2` served as `octet-stream`. This is a *conditional* one-line server edit, gated on what
the build actually emits (checked in task **S3**). It is the **only** circumstance under which
this stage touches server code.

### 1.3 Port: reconcile 3001 → **3000** (required for Done)

The Done criterion is stated against **`localhost:3000`**, but the app binds **3001** today:
`config.js:33` defaults `PORT` to `3001`, `.env`/`.env.example` set `PORT=3001`, and
`playwright.config.ts` points at `:3001`. To make "dashboard renders at localhost:3000"
literally true and reproducible, align the port to **3000** in all four places (task **S4**):

- `apps/server/src/config.js` — default `optional('PORT', '3000')`.
- `.env.example` and `.env` — `PORT=3000` (the working-tree `.env` is git-ignored and already
  exists, so setup won't rewrite it; it must be edited by hand for this checkout).
- `playwright.config.ts` — `baseURL` and `webServer.url` → `http://localhost:3000`.

Config is still read only through the `config` module (config.md pack rule) — no new
`process.env` reads. No secrets change.

### 1.4 Git handling of the generated output — **gitignore + build-on-start**

The build output is a **generated artifact**, so it is git-ignored, not committed:

- Add to `.gitignore`:
  ```
  # Built web UI (emitted by `vite build` into the server's static dir)
  apps/server/src/public/
  ```
- `git rm --cached -r apps/server/src/public/` to stop tracking the placeholder trio (they stay on
  disk until the first `emptyOutDir` build overwrites them).

Rationale: hashed filenames change every build, so committing them churns git for no benefit; a
fresh checkout reproduces the UI from source via the build step (§2). Trade-off: the server has
no UI to serve until the build has run once — which is exactly why the build is wired into the
start path (§2). `serveStatic` already degrades safely to `404 "Not found"` if `index.html` is
absent, so a not-yet-built checkout fails loud rather than serving a stale placeholder.

> This resolves current-state-map open-question #1 (overwrite `public/` vs. repoint) and
> frontend-composition open-question #2 (track vs. gitignore): **overwrite in place, gitignore,
> build on start.** No `PUBLIC_DIR` repoint is needed.

---

## 2. Build ordering — simple & reproducible

**Rule:** the web bundle must exist in `apps/server/src/public/` **before** the server serves a
request. Wire it into the existing npm lifecycle so it is automatic and idempotent — no separate
manual step, no new tool.

Add to the **root** `package.json` (task **S1**):

```jsonc
"scripts": {
  "build:web": "npm --prefix web install && npm --prefix web run build",
  "prestart": "npm run setup && npm run build:web",   // was: "npm run setup"
  "build":    "npm run setup && npm run build:web && node tools/build-check.js"
}
```

**Ordering that results (each arrow = "must finish before"):**

```
npm start
  └─ prestart:  setup (db migrate + seed)  →  build:web (npm install → vite build → emits apps/server/src/public/)
  └─ start:     node apps/server/src/index.js   →  serveStatic reads the freshly-built apps/server/src/public/
```

- **`npm start`** (the canonical run command, also what `playwright.config.ts` boots) now always
  produces a fresh UI before listening. First run installs `apps/web/` deps (slower once);
  subsequent runs are fast because `npm install` and Vite are incremental.
- **`npm run dev`** stays server-only (Node, no rebuild) for API work. For live UI work, run the
  Vite dev server separately — `npm --prefix web run dev` (HMR on :5173, proxies `/api` →
  :3000 per frontend-composition §3). Two-process dev; single-process (`npm start`) for the
  integrated/e2e run.
- **`npm run build`** (the CI/build gate) now builds the web app **and** runs the server-graph
  orphan check, so a broken web build or a server orphan both fail the gate.

Reproducibility: from a clean checkout, `npm install && npm start` migrates the db, installs +
builds the web app into `apps/server/src/public/`, and serves the real dashboard at `:3000` — no
manual steps.

---

## 3. Subscription engine — confirmed unchanged throughout

This stage touches **static serving, one port value, and build scripts only**. It does not import,
edit, or re-route anything under `apps/server/src/agent/**` or `agent/reasoning/providers/**`. Per
current-state-map §2.3 and backend-prune §4, the invariant holds **by construction**:

- Reasoning still resolves the **operator-selected** provider from persisted settings, fail-loud
  when unconfigured (never a silent downgrade to `localComposer`, which is reachable only under
  explicit `offline`).
- The **subscription engine** — provider id `claude_cli`, label **"Claude Subscription"**
  (`agent/reasoning/providers/claudeCli.js`) — remains selectable in Settings and drives the
  host Claude CLI.
- The prune stage deletes nothing (all named modules are still imported → KEEP), so the agent
  spine that Done depends on is intact.

**Verified by:** `node tools/build-check.js` exiting 0 (server graph composes unchanged) plus
the Settings feature rendering "Claude Subscription" as a selectable provider in the served UI.

---

## 4. Done — end-to-end acceptance checklist

Run from a clean tree: `npm install && npm start`, then verify each row. Each criterion has an
exact command/observation; "Done" = **all** pass.

| # | Acceptance criterion | How it is verified (exact) |
|---|---|---|
| **D1** | **The designed dashboard renders at `localhost:3000`.** | `npm start`; GET `http://localhost:3000/` → 200 HTML whose body is the **Vite** `index.html` (references `/assets/index-<hash>.js`, **not** the placeholder `/app.js`). Browser at `/` redirects to `/dashboard` and `DashboardApp` paints (KPI tiles / goals table visible). Automated: a Playwright spec asserts the dashboard root `data-testid` is visible at `baseURL` `:3000`. |
| **D2** | **All four features reachable through the shell/router.** | In the served app, the nav shows **Dashboard / Entities / Plans / Settings**; visiting `/dashboard`, `/entities`, `/plans`, `/plans/:id`, `/settings` each mounts its feature (frontend-composition §1.3). Deep-link reload of any of these returns the app (SPA fallback), not 404. Automated: one Playwright spec per feature clicks its nav link (and hits one deep link) and asserts that feature's root `data-testid`. Settings link is present because the shell's default session is `operator`. |
| **D3** | **Reachability check reports zero orphans.** | `node tools/build-check.js` → exit **0**, prints `build-check: ok — … every src/ module is reachable from the entry`, orphan list **empty**. This is the **server** graph (`src/` only; `apps/web/` and `apps/server/src/public/` are excluded by design — backend-prune §5, current-state-map §5). Serving the build under `public/` creates **no** new server orphan. |
| **D4** | **The web build actually produced a real entry** (closes the `apps/web/`-not-covered gap in D3). | `npm run build:web` exits 0 **and** `apps/server/src/public/index.html` exists and contains a `<script type="module" src="/assets/…">` (i.e. the bundle, not the placeholder). Implemented as a tiny assertion — extend `tools/build-check.js` with a check that `apps/server/src/public/index.html` is present and references `/assets/`, run as part of `npm run build`. (Answers current-state-map open-question #3.) |
| **D5** | **Subscription engine intact** (regression guard). | `node tools/build-check.js` green (server graph unchanged, §3) **and** the served `/settings` route lists **"Claude Subscription"** as a selectable provider. |
| **D6** | **No existing feature regressed.** | `npm test` (server + migration unit tests) no worse than the pre-change baseline; `npm run test:e2e` (Playwright, boots `npm start` on `:3000`) green including the new D1/D2 specs. |

**Headline Done (requirement's own words):** *"the designed dashboard renders at localhost:3000
and the reachability check reports zero orphans"* = **D1 ∧ D3**, with D2/D4/D5/D6 as the
supporting proofs that make D1/D3 real and non-regressive.

---

## 5. Small sequenced tasks (one subscription session each)

All serve-stage tasks depend on the **compose stage T4** (Vite config emitting to
`../src/server/public`). The prune stage is independent and already-green; it is referenced only
so the Done gate (D3/D5) runs against the intended server graph.

| # | Task | dependsOn | Done-when |
|---|---|---|---|
| **S1** | **Build wiring.** Add `build:web` to root `package.json`; make `prestart` run `setup` then `build:web`; fold `build:web` into the `build` gate (§2). | compose **T4** | `npm start` builds `apps/web/` into `apps/server/src/public/` before listening; `npm run build` runs web build + orphan check. |
| **S2** | **Git handling.** Add `apps/server/src/public/` to `.gitignore`; `git rm --cached` the placeholder trio (§1.4). | S1 | placeholder no longer tracked; generated output ignored; working tree still runs. |
| **S3** | **Serve verification + conditional MIME.** `npm start`, load `http://localhost:3000/`, confirm the Vite bundle serves and the dashboard paints; inspect emitted asset extensions and, **only if** the build ships a font/image type absent from `CONTENT_TYPES`, add that one extension (§1.2). | S1 | dashboard renders from the build; every emitted asset serves with a correct `Content-Type`. |
| **S4** | **Port → 3000.** Align `config.js` default, `.env`/`.env.example`, and `playwright.config.ts` to 3000 (§1.3). | — (parallel to S1–S3) | app listens on `:3000`; Playwright boots against `:3000`. |
| **S5** | **Done gate — web-entry assertion + e2e.** Extend `tools/build-check.js` for D4 (assert `public/index.html` references `/assets/`); add Playwright specs for D1 (dashboard renders) and D2 (each feature reachable + one deep link), with `data-testid`s per the e2e pack. | S1, S3, S4, compose **T3** | D1–D6 all pass on a clean `npm install && npm start`. |

**Sequencing rationale:** S1 makes the build exist before serve; S2 stops the placeholder from
shadowing it; S3 proves the bundle serves and patches MIME only if the real output demands it;
S4 (port) is independent and can land any time; S5 is last because it asserts the finished,
routed, correctly-ported app end-to-end.

---

## STATUS

- **Proven (verified with tools this session, HEAD `9bd3fe8`):** Read `app.js` `serveStatic`
  (confirmed `PUBLIC_DIR = apps/server/src/public`, `/`→`index.html`, traversal guard, SPA fallback,
  `CONTENT_TYPES` = html/js/css/json/svg), `index.js`, `config.js` (`PORT` defaults **3001**),
  `.env`/`.env.example` (`PORT=3001`), `playwright.config.ts` (`:3001`), root `package.json`
  scripts, `tools/build-check.js` (reachability excludes `public/`), `.gitignore`, and the
  placeholder `apps/server/src/public/{index.html,app.js}`. Confirmed frontend-composition §3 emits to
  `../src/server/public` with `emptyOutDir`/`base:'/'`. Confirmed via backend-prune + current-state-map
  that the server graph is 0 orphans and the subscription engine (`claude_cli` = "Claude
  Subscription") is untouched by this stage.
- **Unproven (design, not executed this stage):** No code/scripts changed and nothing run this
  session — no `vite build` executed, no bundle emitted, the dashboard has **not** been rendered
  at `localhost:3000`, `npm test`/`npm run test:e2e` not run, the conditional MIME need (S3) not
  yet observed against a real build. All are covered by tasks S1–S5 and the Done gate.
- **Open questions:** (1) Exact asset extensions the composed build emits — resolved empirically
  in S3 (drives the conditional `CONTENT_TYPES` edit). (2) Whether the working-tree `.env` should
  be hand-edited to `PORT=3000` now or left to a fresh `setup` from the updated `.env.example`
  (S4 does both to be safe). (3) None blocking — compose T4 and prune are the only upstream
  dependencies, and prune is already green.
