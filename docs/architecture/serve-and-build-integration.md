# Serve & Build Integration — make the built `apps/web/` app the server's root UI

**Owner:** Architecture (integration — closing the loop) · **Date:** 2026-07-27
**Baseline:** HEAD `87fc575` (compose stage `it4_compose-frontend` **merged**, prune stage
`it4_prune-backend` **merged**).
**Reconciles / supersedes:** [`docs/architecture/serve-and-integration.md`](serve-and-integration.md) — that
doc was written at HEAD `9bd3fe8` when compose/prune were still *designs*. This doc is the current
integration spec: it confirms what those stages actually landed and pins the remaining wiring to
verified ground truth.
**Consumes:** [`docs/architecture/frontend-composition.md`](frontend-composition.md) (the buildable app +
Vite config, now on disk at `apps/web/`) · [`docs/product/backend-prune-plan.md`](../product/backend-prune-plan.md) (the
prune decision, now settled).

This is the **final stage**: take the Vite bundle the composed `apps/web/` app emits, land it where the
server already serves from, replace the hand-written `apps/server/src/public/` placeholder, guarantee the
build runs before the server serves it, and define the end-to-end **Done** gate. It changes **no
feature code, no request-handling logic, and nothing in the reasoning/subscription engine** — only
the static-asset *source*, a build script, git handling, and one port value.

---

## 0. The whole picture in one paragraph

The compose stage already shipped `apps/web/vite.config.ts` (verified on disk) with `base: '/'`,
`build.outDir: '../src/server/public'`, `emptyOutDir: true`, and `resolve.dedupe` for React. The
server's `serveStatic` (`apps/server/src/app.js:61–80`) already serves `PUBLIC_DIR =
path.join(__dirname, 'public')` = `apps/server/src/public/`, maps `/` → `index.html`, SPA-falls-back every
unknown non-`/api/` path to `index.html`, and guards path traversal. So **`vite build` emits directly
into the directory the server already serves**; `emptyOutDir: true` **deletes the hand-written
placeholder in the same step** (that deletion *is* "replace the placeholder"); and the hashed
`/assets/*.js|css` URLs Vite writes into `index.html` resolve straight through `serveStatic` — **with
zero server-code change.** The only glue this stage adds: (1) a root build script so the bundle
exists before the server serves it, (2) `.gitignore` + `git rm --cached` for the now-generated
output, (3) aligning the listen port to **3000** (it binds 3001 today), and (4) the Done gate. The
subscription engine is not on this path and stays byte-for-byte as-is.

---

## 1. The build step

### 1.1 Command & output directory (already configured by the compose stage)

| Property | Value | Source (verified) |
|---|---|---|
| Build command | `npm --prefix web run build` → `vite build` | `apps/web/package.json` `scripts.build` |
| Vite root | `apps/web/` (config-file dir; no explicit `root` key, so it defaults to the dir Vite runs in, which is `apps/web/` under `--prefix web`) | `apps/web/vite.config.ts` |
| Entry | `apps/web/index.html` → `<script type="module" src="/src/main.tsx">` | `apps/web/index.html` |
| `base` | `'/'` — every emitted asset URL is absolute from origin root (`/assets/...`) | `apps/web/vite.config.ts:21` |
| `build.outDir` | `../src/server/public` (resolved = repo `apps/server/src/public/`) | `apps/web/vite.config.ts:27` |
| `build.emptyOutDir` | `true` — wipes the dir before writing | `apps/web/vite.config.ts:28` |

**What lands in `apps/server/src/public/` after a build:** `index.html` (a module-script entry that
references the hashed assets) + `assets/index-<hash>.js` + `assets/index-<hash>.css` (+ any
feature-imported static assets Vite fingerprints, e.g. fonts referenced by `design-tokens.css`).
Because `base: '/'`, those references are absolute (`/assets/...`) — exactly what `serveStatic`
resolves.

**Mapping to the compose stage:** the Vite config is the *contract* between the two stages. Compose
chose `outDir: '../src/server/public'` **specifically so this stage needs no `PUBLIC_DIR` repoint**.
This stage does not touch `apps/web/vite.config.ts`; it only *runs* it and wires it into the lifecycle.

### 1.2 Dev vs. build

- **Integrated / e2e run:** `npm start` (single Node process; serves the built bundle from
  `apps/server/src/public/`). This is what Playwright boots.
- **Live UI work:** `npm --prefix web run dev` (Vite HMR on `:5173`, proxies `/api` → `:3000` per
  `apps/web/vite.config.ts:30–34`) alongside `npm run dev` (server-only). Two-process dev; not used by
  the Done gate.

---

## 2. Switching the server from placeholder to built frontend

**No `serveStatic` code changes.** Everything below is already handled — confirmed line-by-line
against `apps/server/src/app.js`.

| Need | Already handled by `serveStatic` | Result for the Vite build |
|---|---|---|
| Serve UI at `/` | `app.js:63` — `pathname === '/'` → `/index.html` | Vite `index.html` renders at `/`. |
| Serve hashed assets | `app.js:64` maps any non-`/api/` path into `PUBLIC_DIR` | `/assets/index-<hash>.js\|css` resolve directly. |
| Deep-link / client routes | `app.js:65–72` — **SPA fallback**: missing file → `PUBLIC_DIR/index.html` at **200** | `/dashboard`, `/plans/:id` reload → shell boots → `BrowserRouter` resolves (compose §1.1). |
| Path-traversal safety | `app.js:64–65` — `path.normalize` + strip `../` + `startsWith(PUBLIC_DIR)` | unchanged. |
| API precedence | `app.js:170–184` — `/api/*` handled and returned before `serveStatic` | unchanged — every `/api/v1/*` feature call still routes first. |

**Asset paths / base.** `base: '/'` (build) + origin-root serving means no base rewrite is ever
needed — the app is served from the server's own origin, so the feature clients'
`API_BASE = '/api/v1'` (and `import.meta.env.VITE_API_BASE_URL ?? '/api/v1'`) all land on the live
API without a proxy (compose §0).

**MIME coverage — verify, don't assume.** `CONTENT_TYPES` (`app.js:31–37`) maps
`.html/.js/.css/.json/.svg`; anything else falls to `application/octet-stream`. Vite's HTML + JS +
CSS are covered. **If** the composed build fingerprints a font/image (`.woff2`, `.png`, `.ico`, …),
add that one extension to `CONTENT_TYPES` — a browser rejects a stylesheet-referenced `.woff2`
served as `octet-stream`. This is a **conditional one-line server edit**, gated on what the build
actually emits (task **S3**), and the *only* circumstance under which this stage touches server code.

**What to do with the old placeholder.** The three tracked files
(`apps/server/src/public/{index.html,app.js,styles.css}` — confirmed via `git ls-files`) are **deleted
from disk by `emptyOutDir: true` on the first build** and **untracked from git** in task **S2**
(`git rm --cached`). After that the directory holds only generated output, which is git-ignored.
No repoint of `PUBLIC_DIR` is needed — the placeholder is overwritten in place. `serveStatic`
degrades safely to `404 "Not found"` (`app.js:73–74`) if `index.html` is ever absent, so a
not-yet-built checkout fails loud rather than serving a stale UI.

> This resolves current-state-map open-question #1 (overwrite vs. repoint) and
> frontend-composition open-question #2 (track vs. gitignore): **overwrite in place, gitignore the
> output, build on start.**

### 2.1 Port: reconcile 3001 → 3000 (required for "renders at localhost:3000")

The app binds **3001** today (`config.js:33` defaults `PORT` to `'3001'`; `.env` and `.env.example`
set `PORT=3001`; `playwright.config.ts` targets `:3001`). To make the Done wording literally true,
align to **3000** in all four places (task **S4**), reading only through the `config` module (no
scattered `process.env`, per the config pack):

- `apps/server/src/config.js` — `port: Number(optional('PORT', '3000'))`.
- `.env.example` — `PORT=3000` (names/defaults doc).
- `.env` — `PORT=3000` (git-ignored working-tree file; edit by hand for this checkout).
- `playwright.config.ts` — `baseURL` and `webServer.url` → `http://localhost:3000/...`.

The dev proxy target in `apps/web/vite.config.ts` is already `:3000`, so the port move makes dev and
integrated modes agree without touching the Vite config. No secrets change.

---

## 3. Staying on the subscription engine — confirmed, by construction

This stage imports/edits nothing under `apps/server/src/agent/**`. The invariant is **verified**, not just
asserted:

- **Prune landed as KEEP, not delete.** The prune stage's settled decision (merged `it4_prune-backend`)
  was to keep `apps/server/src/agent/domain/*` and `apps/server/src/adapters.js` because they are still
  imported — confirmed on disk: `agent/domain/` still present, `adapters.js` still present,
  `app.js:16–17` requires `payments`/`messaging` which transitively require `adapters.js`, and
  `tools/build-check.js:71` still lists `adapters.js`. So the agent spine the dashboard depends on
  is intact.
- **The subscription engine is untouched.** Provider `claude_cli` (label **"Claude Subscription"**,
  `apps/server/src/agent/reasoning/providers/claudeCli.js`, present on disk) remains selectable in
  Settings and drives the host Claude CLI. Reasoning still resolves the operator-selected provider
  from persisted settings and fails loud when unconfigured — never a silent downgrade.
- **Only serving/config change.** The diff of this stage touches `package.json` (scripts),
  `.gitignore`, `config.js`/`.env*`/`playwright.config.ts` (port), and — *conditionally* —
  one line of `CONTENT_TYPES`. Zero engine files.

**Verified by:** `node tools/build-check.js` exiting 0 (the server graph composes unchanged) plus
the served `/settings` route listing "Claude Subscription" as a selectable provider (D5).

---

## 4. Build ordering & the small sequenced tasks

### 4.1 The ordering rule

**The web bundle must exist in `apps/server/src/public/` before the server serves a request.** Wire it
into the existing npm lifecycle so it is automatic and idempotent. Root `package.json` today:
`prestart: "npm run setup"`, `start: "node apps/server/src/index.js"`, `build: "npm run setup && node
tools/build-check.js"`. Change to (task **S1**):

```jsonc
"scripts": {
  "build:web": "npm --prefix web install && npm --prefix web run build",
  "prestart":  "npm run setup && npm run build:web",              // was: "npm run setup"
  "build":     "npm run setup && npm run build:web && node tools/build-check.js"
}
```

Resulting order (each arrow = "must finish before"):

```
npm start
  └─ prestart:  setup (db migrate + seed)  →  build:web (npm install → vite build → emits apps/server/src/public/)
  └─ start:     node apps/server/src/index.js   →  serveStatic reads the freshly-built apps/server/src/public/
```

- `npm start` (canonical run; also what `playwright.config.ts` boots) now always produces a fresh UI
  before listening. First run installs `apps/web/` deps (slower once); later runs are incremental.
- `npm run dev` stays server-only for API work (no rebuild).
- `npm run build` (the CI gate) builds the web app **and** runs the server orphan check, so a broken
  web build *or* a server orphan fails the gate.

Reproducibility: from a clean checkout, `npm install && npm start` migrates the DB, installs + builds
`apps/web/` into `apps/server/src/public/`, and serves the real dashboard at `:3000` — no manual steps.

### 4.2 Git handling of the generated output

The output is now a generated artifact → git-ignore it, don't commit it (hashed filenames churn every
build; a fresh checkout rebuilds from source):

```gitignore
# Built web UI (emitted by `vite build` into the server's static dir)
apps/server/src/public/
```

Then `git rm --cached -r apps/server/src/public/` to stop tracking the placeholder trio (they remain on
disk until the first `emptyOutDir` build overwrites them).

### 4.3 Sequencing — build must land before the server change

The build step (**S1**) must land **before** the serve/port cutover is asserted (**S5**), because the
server has no real UI to serve until the bundle exists. Placeholder untracking (**S2**) must follow
S1 so the tree still runs between the two. Order:

| # | Task | dependsOn | Done-when |
|---|---|---|---|
| **S1** | **Build wiring.** Add `build:web`; make `prestart` run `setup` then `build:web`; fold `build:web` into the `build` gate (§4.1). | compose (merged) | `npm start` builds `apps/web/` into `apps/server/src/public/` before listening; `npm run build` runs web build + orphan check. |
| **S2** | **Git handling.** Add `apps/server/src/public/` to `.gitignore`; `git rm --cached -r` the placeholder trio (§4.2). | S1 | placeholder no longer tracked; generated output ignored; working tree still runs. |
| **S3** | **Serve verification + conditional MIME.** `npm start`, load `http://localhost:3000/`, confirm the Vite bundle serves and the dashboard paints; inspect emitted asset extensions and, **only if** the build ships a type absent from `CONTENT_TYPES`, add that one extension (§2). | S1 | dashboard renders from the build; every emitted asset serves with a correct `Content-Type`. |
| **S4** | **Port → 3000.** Align `config.js` default, `.env`/`.env.example`, and `playwright.config.ts` (§2.1). | — (parallel to S1–S3) | app listens on `:3000`; Playwright boots against `:3000`. |
| **S5** | **Done gate.** Extend `tools/build-check.js` for D4 (assert `public/index.html` references `/assets/`); add Playwright specs for D1 (dashboard renders) and D2 (each feature reachable + one deep-link), with `data-testid`s per the e2e pack. | S1, S3, S4 | D1–D6 all pass on a clean `npm install && npm start`. |

---

## 5. Done — end-to-end acceptance checklist

Run from a clean tree: `npm install && npm start` (on `:3000` after S4), then verify each row.
**Done = all pass.** The headline requirement — *"the designed dashboard renders at localhost:3000
and the reachability check reports zero orphans"* — is **D1 ∧ D3**; the rest prove D1/D3 are real
and non-regressive.

| # | Criterion | Exact verification |
|---|---|---|
| **D1** | **Designed dashboard renders at `localhost:3000`.** | `npm start`; `curl -s http://localhost:3000/ \| grep -o '/assets/index-[^"]*\.js'` returns a hashed path (i.e. the **Vite** entry, **not** the placeholder `/app.js`). In a browser, `/` redirects to `/dashboard` and `DashboardApp` paints (KPI tiles / goals table). Automated: a Playwright spec asserts the dashboard root `data-testid` is visible at `baseURL` `:3000`. |
| **D2** | **All four features reachable through the shell/router.** | Nav shows **Dashboard / Entities / Plans / Settings**; `/dashboard`, `/entities`, `/plans`, `/plans/:id`, `/settings` each mount their feature; a deep-link reload of any (`curl -s http://localhost:3000/plans/abc \| grep '/assets/'`) returns the app HTML (SPA fallback, 200), not 404. Automated: one Playwright spec per feature clicks its nav link (+ one deep link) and asserts that feature's `data-testid`. |
| **D3** | **Reachability check reports zero orphans.** | `node tools/build-check.js` → exit **0**, prints `build-check: ok — … every src/ module is reachable from the entry`, orphan list **empty**. This is the **server** graph (`src/` only; `public/` and `apps/web/` are excluded by design — `build-check.js:29–32`). Serving the build under `public/` creates **no** new server orphan. |
| **D4** | **The web build produced a real entry** (closes the `apps/web/`-not-covered gap in D3). | `npm run build:web` exits 0 **and** `apps/server/src/public/index.html` exists and contains `<script type="module" src="/assets/…">`. Implemented as a tiny assertion appended to `tools/build-check.js`, run in `npm run build`. |
| **D5** | **Subscription engine intact** (regression guard). | `node tools/build-check.js` green (§3) **and** the served `/settings` route lists **"Claude Subscription"** as a selectable provider. |
| **D6** | **No existing feature regressed.** | `npm test` (server + migration unit tests) no worse than pre-change baseline; `npm run test:e2e` (Playwright, boots `npm start` on `:3000`) green incl. the new D1/D2 specs. |

---

## 6. Failure modes & fixes

| Symptom | Root cause | Fix |
|---|---|---|
| **Blank page at `/`** (200 HTML, empty screen, console 404 for `/assets/index-*.js`) | Build never ran, or `emptyOutDir` wiped the dir without a successful rebuild, so `index.html` references assets that aren't there. | Ensure `prestart` ran `build:web` (§4.1); re-run `npm run build:web` and confirm `apps/server/src/public/assets/` is populated. |
| **404 on refresh of `/dashboard` or `/plans/:id`** ("Cannot GET /…") | SPA fallback not reached — usually because the request matched a real file or hit `/api/`. For genuine client routes this should NOT happen: `serveStatic` already falls back to `index.html` (`app.js:65–72`). | Confirm `PUBLIC_DIR/index.html` exists (fallback needs it); confirm the route isn't accidentally under `/api/`. Verify with `curl -i http://localhost:3000/plans/abc` → `200` + HTML. |
| **Wrong asset base** (assets requested from a subpath like `/web/assets/…` or relative `./assets/…` that 404) | `base` set to anything other than `'/'`, or the app served from a non-root mount. | Keep `base: '/'` in `apps/web/vite.config.ts` (already set); the server serves from origin root, so absolute `/assets/*` is correct. Don't introduce a subpath mount. |
| **Font/image 404 or "resource interpreted as octet-stream"** | Build fingerprinted an extension absent from `CONTENT_TYPES`. | Add that one extension to `CONTENT_TYPES` in `app.js` (§2, task S3) — the only sanctioned server edit. |
| **Dashboard renders but API calls 404** | Port mismatch — UI on `:3000`, dev Vite proxy or client pointed elsewhere. | In integrated mode there is no proxy (same origin); ensure the server actually listens on `:3000` after S4. `curl http://localhost:3000/api/health` → `{"ok":true}`. |
| **Placeholder UI still shows after build** | Old `apps/server/src/public/app.js`/`index.html` still on disk (build didn't run with `emptyOutDir`, or a stale tracked copy was restored by git). | Run a real `vite build` (wipes via `emptyOutDir`); complete S2 (`git rm --cached`) so git can't restore the placeholder. |

---

## STATUS

- **Proven (verified with tools this session, HEAD `87fc575`):** Read `apps/server/src/app.js`
  `serveStatic` (`PUBLIC_DIR = apps/server/src/public`, `/`→`index.html`, `../`-strip + `startsWith`
  traversal guard, SPA fallback to `index.html` at 200, `CONTENT_TYPES` = html/js/css/json/svg,
  `/api/*` routed before static), `apps/server/src/index.js` (listens on `config.port`),
  `apps/server/src/config.js` (`PORT` defaults **3001**), `.env`/`.env.example` (`PORT=3001`),
  `playwright.config.ts` (`:3001`), root `package.json` scripts, `tools/build-check.js`
  (reachability excludes `public/` + `apps/web/`; still lists `adapters.js`), `.gitignore` (placeholder
  trio still git-tracked). Confirmed `apps/web/vite.config.ts` exists and emits to `../src/server/public`
  with `base:'/'` + `emptyOutDir:true` + React dedupe, and `apps/web/package.json` `build = vite build`.
  Confirmed the prune stage **kept** `agent/domain/*` and `adapters.js` (both present, still
  imported) and that `agent/reasoning/providers/claudeCli.js` (Claude Subscription) is present and
  untouched.
- **Unproven (design, not executed this stage):** No code/scripts changed and nothing run this
  session — no `vite build` executed, no bundle emitted, the dashboard has **not** yet rendered at
  `localhost:3000`, `npm test`/`npm run test:e2e` not run, and the conditional MIME need (S3) not yet
  observed against a real build. All are covered by S1–S5 and the Done gate D1–D6.
- **Open questions:** (1) Exact asset extensions the composed build emits — resolved empirically in
  S3 (drives the conditional `CONTENT_TYPES` edit). (2) Whether to hand-edit the git-ignored `.env`
  to `PORT=3000` now vs. rely on a fresh `setup` from the updated `.env.example` — S4 does both to be
  safe. (3) None blocking: compose and prune are both merged, so this stage has no unlanded upstream
  dependency.
