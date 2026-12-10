# Module Wiring — Reachability from the App Entry

**Owner:** Integration Architecture
**Status:** Draft v1
**Date:** 2026-07-26
**Addresses:** Verify-gate finding #2 (WIRING / reachability) — "source files under `src/` are built but
imported from nowhere reachable, so the running app doesn't contain them."
**Relationship to other docs:** [`docs/architecture/system-architecture.md`](system-architecture.md) owns component
boundaries and topology; [`docs/architecture/agent-engine-architecture.md`](agent-engine-architecture.md) §11 defines the
agent extraction seam that `agent/router.js` mounts. **This document owns the module-import graph**: which
runtime module is pulled in from the process entry, through which router/registry/factory, and how we prove
zero orphans remain.

---

## 0. Finding, restated and measured

The Verify gate estimated ~93 built-but-unreachable files. The bulk of that was the entire
`apps/server/src/agent/*` subsystem (engine, planner, domain, export, ports, reasoning) plus four standalone
per-entity `server.js` dev launchers — all built and unit-tested, but with **no HTTP surface requiring them**,
so absent from the running process.

**Current measured state (HEAD `8f9ddc4`):** the graph is already clean.

| Metric | Value |
| --- | --- |
| Non-test server modules under `src/server` (excl. `__tests__`, `public/`) | **91** |
| Reachable via `require()` from `apps/server/src/index.js` | **91** |
| **Orphans** | **0** |

Commit `8f9ddc4` ("mount agent-planning engine + remove dead entity launchers") performed the wiring: it added
`agent/router.js`, mounted it in `app.js`, and deleted the four dead launchers. **This document is the
authoritative wiring map that commit realized, plus the one residual edit that makes the check regression-proof.**
The `build-check.js` guard today is a *hand-curated list of module roots*, not a true reachability scan — a new
orphan added tomorrow would pass it silently. Closing that gap is the single integration task defined in §4.

---

## 1. The intended import chain (the spine)

Every runtime module must be reachable by following `require()` edges from the process entry. The spine:

```
node apps/server/src/index.js                      ← process entry (the only require.main)
  └─ ./app.js            createApp(db)         ← composition root: mounts every router + seam
       ├─ ./auth.js                            session/attachAuth
       ├─ ./payments.js  ─┐                    payments seam
       ├─ ./messaging.js ─┼─ ./adapters.js     provider factory (paymentProvider / messageSender)
       ├─ ./productsAdapter.js ─ ./entities/products/*  (routes → service → repository → domain,
       │                                        service.js → ../../bulk  ← pulls the whole bulk/ track)
       ├─ ./entities/businesses/index.js       createHandler(db) → controller/repository/auth/validation/db/enums
       ├─ ./entities/goals/index.js            createHandler(db) → …
       ├─ ./entities/achievements/index.js     createHandler(db) → … + rollup
       ├─ ./entities/microEntrepreneurs/index.js  createRequestHandler(db) → router/handlers/repository/domain/*
       └─ ./agent/router.js  ─ ./agent/index.js   agent facade → engine/planner/export/ports/reasoning/domain/config
```

Two structural rules that keep the graph honest:

- **One entry, one composition root.** `index.js` is the *only* file with a `require.main === module` launcher.
  `app.js#createApp(db)` is the *only* place routers and seams are mounted. Nothing self-mounts.
- **Facades, not deep reaches.** `app.js` requires each track through its **index/facade** (`entities/*/index.js`,
  `agent/index.js`, `adapters.js`), never a leaf. Everything under `agent/domain/*`, `agent/reasoning/*`,
  `bulk/domain/*`, `entities/*/domain/*` is an implementation detail reached transitively through its facade.

---

## 2. Reachability map — orphan inventory grouped by target wiring point

For each module group: **where it wires**, **why**, and **status**. "Historically orphaned" = flagged by the
Verify gate; "REACHED" = confirmed reachable from `index.js` at HEAD by the §5 scan.

### 2.1 Agent-planning subsystem — wire point: `app.js` → `agent/router.js` → `agent/index.js`

| Module(s) | Wired through | Why here | Status |
| --- | --- | --- | --- |
| `agent/index.js` | required by `agent/router.js:13` | Public facade of the track (engine, planner, export, store, reasoning) | REACHED |
| `agent/engine.js`, `agent/planner.js` | `agent/index.js:12,13` | Orchestrator + planning harness; router constructs `AgentEngine`/calls `planGoal` | REACHED (was orphaned) |
| `agent/export/dailyPlanExport.js`, `agent/export/assembleDailyPlan.js` | `agent/index.js:14,15` | `daily-plan.v1` `.md` render for `GET /api/v1/agent/daily-export` | REACHED (was orphaned) |
| `agent/ports/dataStore.js` | `agent/index.js:16` | `InMemoryDataStore` hydrated from live SQLite in `router.hydrateStore` | REACHED (was orphaned) |
| `agent/reasoning/reasoningClient.js` → `localComposer.js`, `anthropicComposer.js`, `validator.js` | `agent/index.js:17` | Reasoning seam; composers reached through the client | REACHED (was orphaned) |
| `agent/domain/*` (`progress`, `enums`, `channels`, `dates`, `escalation`, `feedback`, `gate`, `guardrails`) | `agent/index.js:18,20` + transitively via engine/planner | Decision-procedure internals | REACHED (was orphaned) |
| `agent/config.js` | `agent/index.js:19` | Reasoning-mode selection | REACHED |

*Route surface added:* `POST /api/v1/agent/plan`, `POST /api/v1/agent/sweep`, `GET /api/v1/agent/daily-export`
(mounted at `app.js:20,24,84,159`).

### 2.2 Provider seam — wire point: `payments.js` / `messaging.js` → `adapters.js`

| Module | Wired through | Why here | Status |
| --- | --- | --- | --- |
| `adapters.js` (`paymentProvider`, `messageSender`) | `payments.js:8`, `messaging.js:8` | Single provider factory; app code never imports a vendor SDK | REACHED |
| `payments.js`, `messaging.js` | `app.js:12,13` (payments/messaging seam routes) | `/api/checkout`, `/api/refund`, `/api/orders`, `/api/messages`, `/api/outbox` | REACHED |

### 2.3 Bulk-IO track — wire point: `entities/products/service.js` → `../../bulk`

| Module(s) | Wired through | Why here | Status |
| --- | --- | --- | --- |
| `bulk/index.js` (+ `importBatch`, `dailyPlanExport`, `failedRowsExport`, `lib/*`, `domain/*`) | `entities/products/service.js:16` (`require('../../bulk')`) | Products owns the bulk-upload staging/validation path; bulk is its file-parse + per-row validation library | REACHED |

### 2.4 Entity CRUD routers — wire point: `app.js` → `entities/*/index.js`

| Entity | Facade export | Wired at | Status |
| --- | --- | --- | --- |
| Businesses | `createHandler(db)` | `app.js:16,79` | REACHED |
| Goals | `createHandler(db)` | `app.js:17,80` | REACHED |
| Achievements | `createHandler(db)` (+ `rollup.js`) | `app.js:18,81` | REACHED |
| Micro-entrepreneurs | `createRequestHandler(db)` | `app.js:19,82` | REACHED |
| Products/Activities | `createProductsHandler(db)` via `productsAdapter.js` | `app.js:14,83` | REACHED |

Each entity facade transitively pulls in its own `controller`/`service`/`repository`/`auth`/`validation`/`db`/
`enums`/`domain/*`. All confirmed REACHED.

### 2.5 Shared infrastructure — reached by everyone

`config.js`, `db.js`, `auth.js` — required directly by `index.js`/`app.js` and transitively by every track. REACHED.

---

## 3. Genuinely dead files — delete list

| File | Verdict | Justification |
| --- | --- | --- |
| `apps/server/src/entities/businesses/server.js` | **DELETE** (done in `8f9ddc4`) | Standalone dev launcher (own `http.createServer` + `require.main`), superseded once `app.js` became the real bootstrap. Production mounts the entity via its `index.js` facade, not a per-entity listener. |
| `apps/server/src/entities/goals/server.js` | **DELETE** (done in `8f9ddc4`) | Same — dead entity launcher. |
| `apps/server/src/entities/achievements/server.js` | **DELETE** (done in `8f9ddc4`) | Same — dead entity launcher. |
| `apps/server/src/entities/microEntrepreneurs/server.js` | **DELETE** (done in `8f9ddc4`) | Same — dead entity launcher. |

**No other dead files.** Specifically retained:
- `apps/server/src/adapters.d.ts` — TypeScript declaration for the provider seam interface (`adapters.js` header
  points to it). It is documentation/type surface, not a require target; **keep**.
- `agent/domain/*` files with no *direct* `app.js` edge are **not** dead — they are reached transitively through
  `agent/index.js` and the engine/planner. Reachability, not directness, is the test.

Rule for future callers: a file is "dead" only if it is (a) unreachable from `index.js` **and** (b) not a
declaration/asset. Unreachable *and* code ⇒ either wire it (§2) or delete it (§3) — never leave it built-but-dark.

---

## 4. The ONE integration task (single short session)

**Wiring itself is complete at HEAD** (`8f9ddc4`, §2/§3). The residual, single-session task closes the *guard*
gap so a future orphan can never slip through: replace the hand-curated `build-check.js` module list with a real
graph reachability scan, and fail the build on any orphan.

**Scope — concrete edits at real, existing paths:**

1. **Add `scripts/reachability-check.js`** (new file) — walk `require()` edges from `apps/server/src/index.js`,
   enumerate every non-test `.js` under `src/server` (excluding `__tests__/`, `*.test.js`, and client `public/`),
   and print + non-zero-exit on any file not in the reached set. Full script body in §5.
2. **Edit `package.json`** — add `"reachability": "node scripts/reachability-check.js"` and chain it into
   `"build"`: `"build": "npm run setup && node tools/build-check.js && node scripts/reachability-check.js"`.
3. **Edit `tools/build-check.js`** — leave the load/compose smoke as-is (it proves modules *parse* and
   `createApp` composes); the reachability scan now owns the *no-orphan* guarantee, so the hand-maintained
   `modules` array no longer needs manual extension when a track is added. (Optional: trim its comment to point
   at `reachability-check.js` for the orphan guarantee.)

**Explicitly out of scope** (do not touch here): module internals, route behavior, the reasoning provider work
(finding #3), the `scopeBusinessId` security fix (finding #1). This task only adds the check and the npm wiring.

**Non-goal:** re-mounting anything — §2 shows every intended module is already in the graph; the task must leave
`git diff` on `app.js`/`index.js`/`agent/router.js` empty.

---

## 5. Verification check — reachable-from-entry, zero orphans

**Tool:** `scripts/reachability-check.js` (added by §4). Pure Node, no deps.

**Full script:**

```js
'use strict';
// Reachability guard: prove every non-test server module is require()-reachable from the
// process entry (apps/server/src/index.js). Exits non-zero and lists any orphan.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'server');
const ENTRY = path.join(SRC, 'index.js');

function resolveReq(fromFile, spec) {
  if (!spec.startsWith('.')) return null; // builtin / package — not our graph
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const t of [base, base + '.js', path.join(base, 'index.js')]) {
    if (fs.existsSync(t) && fs.statSync(t).isFile()) return t;
  }
  return null;
}

const reached = new Set();
const stack = [ENTRY];
while (stack.length) {
  const f = stack.pop();
  if (reached.has(f)) continue;
  reached.add(f);
  const code = fs.readFileSync(f, 'utf8');
  const re = /require\(\s*['"](../[^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(code))) {
    const r = resolveReq(f, m[1]);
    if (r) stack.push(r);
  }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const candidates = walk(SRC).filter(
  (f) => !f.includes(`${path.sep}__tests__${path.sep}`) &&
         !f.endsWith('.test.js') &&
         !f.includes(`${path.sep}public${path.sep}`) // client bundle, not in the node graph
);
const orphans = candidates.filter((f) => !reached.has(f)).map((f) => path.relative(ROOT, f)).sort();

if (orphans.length) {
  console.error(`reachability-check: FAIL — ${orphans.length} orphan(s) not reachable from apps/server/src/index.js:`);
  for (const o of orphans) console.error('  ' + o);
  process.exit(1);
}
console.log(`reachability-check: ok — all ${candidates.length} server modules reachable from index.js, 0 orphans`);
```

**How to run:**

```bash
node scripts/reachability-check.js     # standalone
npm run build                          # runs it as the final build gate (after §4 edit)
```

**Expected output (pass — matches HEAD today):**

```
reachability-check: ok — all 91 server modules reachable from index.js, 0 orphans
```

**Failure shape (if any module is ever built-but-unwired):** exit code `1` and one line per orphan under a
`reachability-check: FAIL` header — naming the exact file to wire (§2) or delete (§3).

**Scope of the check / known limitations (state, don't hide):**
- Static `require('…')`-string scan only. It does **not** follow dynamic `require(variable)` or `import()`.
  This codebase uses only static string requires, so the scan is exact today; if a dynamic require is
  introduced, add the target to a small allow-list in the script and note it here.
- `public/` client JS is excluded by design (loaded by the browser via `<script>`, not by Node `require`).
- `.d.ts` declarations are excluded (not `.js`), consistent with keeping `adapters.d.ts`.

---

## 6. Acceptance for this finding

- `node scripts/reachability-check.js` → `0 orphans`, exit `0`.
- `npm run build` runs the check and passes.
- `git diff` touches only `scripts/reachability-check.js`, `tools/build-check.js` (comment), and
  `package.json` — no module or route behavior changes.
