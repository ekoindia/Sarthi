# Frontend Composition — one buildable web app from the four designed islands

**Owner:** Architecture · **Date:** 2026-07-27
**Depends on:** `docs/architecture/current-state-map.md` (ground truth for HEAD `657fca7`).
**Scope (this stage only):** *compose* the four designed `apps/web/` features into ONE
buildable app — a single entry, a shell/router that mounts each feature, and a Vite build
config. **Out of scope (other stages):** pruning the backend, and wiring the server to
serve the build (this doc only *chooses* an output dir the serve stage can consume).

> **Non-goal — do not rewrite the features.** Every feature App is mounted as-is via its
> existing named export. The only new code is the shell (entry + router + nav + one
> canonical session that adapts to each feature's prop shape). No file under
> `apps/web/src/features/**` is edited.

---

## 0. What we are composing (from the current-state map §1)

| Feature | Named export | Props it needs | Notes |
|---|---|---|---|
| **dashboard** | `DashboardApp()` (`features/dashboard/DashboardApp.tsx`) | none | Renders `DashboardPage`; imports `entities/design-tokens.css`. **Default landing.** |
| **entities** | `EntitiesApp({ initialTab? })` | none required | Self-contained internal tab switcher. |
| **plans** | `PlansApp({ viewer, businesses?, initialPlanId? })` (barrel `plans/index.ts`) | `viewer: PlansViewerContext`, `businesses: BusinessRef[]` | Wraps its own `PlansViewerProvider`. Deep-links to a plan via `initialPlanId`. |
| **settings** | `SettingsApp({ viewer? })` (barrel `settings/index.ts`) | `viewer: Partial<Session>` | Wraps its own `SessionProvider`; self-gates to operators. |

**Facts that shape the shell (verified against source):**

- **All four are React 18.3.1**, zero runtime deps beyond React. The shell may add deps
  (react-router) freely; the features must keep resolving `react`/`react-dom` from a
  single `apps/web/node_modules`.
- **API base is already correct for same-origin serving.** `entities/api/http.ts` hard-codes
  `API_BASE = '/api/v1'`; dashboard reuses it; `plans/api.ts` and `settings/api/settingsApi.ts`
  use `import.meta.env.VITE_API_BASE_URL ?? '/api/v1'`. Served from the node server's own
  origin, **no rewrite is needed** — every call lands on `/api/v1/*`. In dev we proxy `/api`.
- **Prop-shape mismatch is the one real integration cost.** The four entries take different
  props and there are **two duplicated `SessionContext`s** (entities `{role,businessId,userName}`,
  settings `{role,userName}`) plus plans' own `PlansViewerContext {role,businessId,businessName,actorName}`.
  The shell holds **one** canonical session and *adapts* it per feature (see §2). We do **not**
  merge the feature contexts — that would edit feature code.
- **Default session is `operator`** in both feature contexts, so with no auth the shell can
  render every route (incl. dashboard at `/`) immediately. This is what makes
  "Done = dashboard renders at localhost:3000" reachable without an auth system.

---

## 1. Entry + shell + router

### 1.1 The single web entry

Vite's project root is **`apps/web/`**. The entry is the standard Vite pair:

- **`apps/web/index.html`** — the one HTML entry. `<div id="root">` + `<script type="module" src="/src/main.tsx">`.
- **`apps/web/src/main.tsx`** — creates the React root and renders the shell inside a router:

```tsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppShell } from './app/AppShell';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  </React.StrictMode>,
);
```

`BrowserRouter` (clean paths) works because the node server already **SPA-fallbacks any
unknown path to `index.html`** (current-state-map §2.2) — a deep link like `/plans/abc`
reloads to the app, then the client router resolves it.

### 1.2 The shell — `apps/web/src/app/AppShell.tsx`

One canonical session, a nav, and the route table. The shell owns the *only* place that
adapts the session to each feature's expected shape.

```tsx
import React from 'react';
import { NavLink, Route, Routes, Navigate, useParams } from 'react-router-dom';
import { DashboardApp } from '../features/dashboard/DashboardApp';
import { EntitiesApp } from '../features/entities/EntitiesApp';
import { PlansApp } from '../features/plans';       // barrel
import { SettingsApp } from '../features/settings';  // barrel
import { useShellSession, toPlansViewer, toEntitiesSession, toSettingsViewer } from './session';
import { useBusinessRefs } from './useBusinessRefs';
import { EntitiesSessionProvider } from '../features/entities/session/SessionContext';
import '../features/entities/design-tokens.css';    // shared token layer (already imported by dashboard/entities)

export function AppShell() {
  const session = useShellSession();               // one source of truth (§2)
  const businesses = useBusinessRefs();            // fetched once for Plans (§2, gap)

  return (
    <div className="app-shell">
      <header className="app-nav">
        <span className="app-brand">Goal-Based Agent Builder</span>
        <nav>
          <NavLink to="/dashboard">Dashboard</NavLink>
          <NavLink to="/entities">Entities</NavLink>
          <NavLink to="/plans">Plans</NavLink>
          {session.role === 'operator' && <NavLink to="/settings">Settings</NavLink>}
        </nav>
      </header>

      <main className="app-main">
        <Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<DashboardApp />} />
          <Route path="/entities" element={
            <EntitiesSessionProvider value={toEntitiesSession(session)}>
              <EntitiesApp />
            </EntitiesSessionProvider>
          } />
          <Route path="/plans" element={
            <PlansApp viewer={toPlansViewer(session)} businesses={businesses} />
          } />
          <Route path="/plans/:planId" element={<PlanRoute session={session} businesses={businesses} />} />
          <Route path="/settings" element={<SettingsApp viewer={toSettingsViewer(session)} />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function PlanRoute({ session, businesses }) {
  const { planId } = useParams();
  return <PlansApp viewer={toPlansViewer(session)} businesses={businesses} initialPlanId={planId} />;
}
```

> **Import note:** `EntitiesApp`/`DashboardApp` are named exports with **no barrel** — import
> them by file path. `PlansApp`/`SettingsApp` have barrels (`plans/index.ts`, `settings/index.ts`)
> — import from the folder. `SettingsApp` and `PlansApp` each wrap their *own* provider
> internally, so the shell only passes props; `EntitiesApp` does **not**, so the shell wraps it
> with the feature's existing `SessionProvider` (re-exported here as `EntitiesSessionProvider`).

### 1.3 Route table (path → feature)

| Path | Renders | Session/props injected by shell | Notes |
|---|---|---|---|
| `/` | — | — | **Redirect → `/dashboard`** (default landing). |
| `/dashboard` | `DashboardApp` | none | **Done-condition target:** this renders at `localhost:3000`. |
| `/entities` | `EntitiesApp` | wrapped in entities `SessionProvider(value=toEntitiesSession)` | Feature drives its own sub-tabs. |
| `/plans` | `PlansApp` | `viewer`, `businesses` | Review queue. |
| `/plans/:planId` | `PlansApp` | `viewer`, `businesses`, `initialPlanId=:planId` | Deep-link / dashboard drill-down. |
| `/settings` | `SettingsApp` | `viewer=toSettingsViewer` | Nav link hidden for non-operator; component also self-gates. |
| `*` | — | — | Redirect → `/dashboard` (client-side; server already SPA-falls back). |

---

## 2. Shared shell concerns — reuse vs. gaps

| Concern | Reuse what exists | Gap the shell must fill |
|---|---|---|
| **Design tokens / base CSS** | `entities/design-tokens.css` is already imported by dashboard & entities; each feature ships its own scoped CSS (`plans.css`, `settings.css`). Shell imports `design-tokens.css` once at the top. | Small nav/layout CSS (`app-shell.css`) — new, ~30 lines. |
| **Canonical session** | Both feature `SessionContext`s default to `operator`, so nothing breaks if the shell passes nothing. | **One** `useShellSession()` returning `{ role, businessId, businessName, userName }`, plus three pure adapters — `toEntitiesSession` (`{role,businessId,userName}`), `toSettingsViewer` (`{role,userName}`), `toPlansViewer` (`{role,businessId,businessName,actorName:userName}`). Until auth (S1) exists, `useShellSession` returns a hard-coded operator default — matching the features' own defaults. **We do not merge the two duplicate contexts** (that's feature code); the shell is the single adapter point. |
| **`businesses` list for Plans** | `entities/api/businesses.ts` → `listBusinesses()` returns `ListResponse<Business>`; `Business` has `{id, external_ref, name}` which **is** the `BusinessRef` shape Plans wants. | New `useBusinessRefs()` hook: calls `listBusinesses()` once, maps `data → BusinessRef[]`, returns `[]` while loading. ~15 lines, reuses the existing API client (no new fetch layer). |
| **Nav / layout** | — | New `AppShell` header + `<main>` (§1.2). Settings link gated on `role === 'operator'`. |
| **Routing dep** | None exists (features are router-agnostic by design). | Add **`react-router-dom` v6** in the shell's `apps/web/package.json`. Justified: the requirement asks for a real route table + default landing; features stay router-free. |

**Explicitly NOT changed:** no edits to `apps/web/src/features/**`, no merging of the two
`SessionContext`s, no new API/fetch layer. Composition only.

---

## 3. Vite config sketch — `apps/web/vite.config.ts`

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';   // already a devDep in the feature test harnesses

export default defineConfig({
  root: __dirname,                 // project root is apps/web/ (index.html lives here)
  base: '/',                       // server serves assets from origin root; SPA-fallback handles deep links
  plugins: [react()],
  build: {
    outDir: '../src/server/public', // land where the server's hard-coded PUBLIC_DIR already looks
    emptyOutDir: true,              // clears the hand-written placeholder (index.html/app.js/styles.css)
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' }, // dev: API calls (default /api/v1) hit the running node server
  },
});
```

**Decisions & rationale**

- **Entry:** `apps/web/index.html` → `apps/web/src/main.tsx` (Vite convention; root = `apps/web/`).
- **Output dir → `../src/server/public`.** The server hard-codes
  `PUBLIC_DIR = apps/server/src/public` and SPA-falls back to its `index.html`
  (current-state-map §2.2). Emitting the build there means the **serve stage needs zero
  server-code change** — and `emptyOutDir` deletes the placeholder, which *is* the
  "replace the placeholder" outcome the serve stage owns. **Fallback** if the serve stage
  prefers to keep `apps/server/src/public/` clean in git: set `outDir: 'dist'` and have the serve
  stage repoint `PUBLIC_DIR` (or copy). Recommendation: use `../src/server/public` — least
  server churn; the serve stage decides gitignore handling. (Answers current-state-map open
  question #1.)
- **Base `/`.** Vite emits hashed assets under `/assets/*`; `serveStatic` maps URL paths into
  `PUBLIC_DIR`, so `/assets/index-*.js` resolves directly.
- **Dev vs build.** `vite` (dev) serves `apps/web/` with HMR on :5173 and proxies `/api` → node
  :3000. `vite build` emits the static bundle to `outDir`. `vite preview` optional.
- **Single React copy.** `npm install` in `apps/web/` creates one `apps/web/node_modules`; Vite resolves
  react from there. The nested per-feature `package.json`/`node_modules` (entities, settings)
  are **test-only** and don't participate in the Vite graph — but see the risk below.

**`apps/web/package.json` (new).** deps: `react@^18.3.1`, `react-dom@^18.3.1`,
`react-router-dom@^6`. devDeps: `vite@^5`, `@vitejs/plugin-react@^4.3.4`,
`typescript@^5.7.3`, `@types/react@^18.3`, `@types/react-dom@^18.3`. scripts:
`{ "dev": "vite", "build": "vite build", "preview": "vite preview" }`.

**`apps/web/tsconfig.json` (new).** `jsx: "react-jsx"`, `module: "ESNext"`,
`moduleResolution: "bundler"`, `lib: ["DOM","DOM.Iterable","ESNext"]`, `types: ["vite/client"]`
(so `import.meta.env` typechecks for plans/settings).

**Risk to watch:** the nested `entities/package.json` and `settings/package.json` declare
`"type": "module"`. They shouldn't affect Vite's `.tsx` graph, but if resolution surprises
appear, scope them out via Vite `resolve`/`optimizeDeps` rather than editing feature files.

---

## 4. File-level change list (sized for one short session)

**New files (7) — all additive, all under `apps/web/`:**

1. `apps/web/package.json` — shell deps + `dev`/`build`/`preview` scripts.
2. `apps/web/tsconfig.json` — jsx + bundler resolution + `vite/client` types.
3. `apps/web/index.html` — single HTML entry (`#root` + module script).
4. `apps/web/src/main.tsx` — React root render inside `<BrowserRouter>`.
5. `apps/web/src/app/AppShell.tsx` — nav + layout + route table (§1.2/§1.3).
6. `apps/web/src/app/session.ts` — `useShellSession()` + `toPlansViewer`/`toEntitiesSession`/`toSettingsViewer` adapters (§2).
7. `apps/web/src/app/useBusinessRefs.ts` — fetch+map businesses for Plans, reusing `entities/api/businesses.ts` (§2).
8. `apps/web/vite.config.ts` — the config in §3.
9. `apps/web/src/app/app-shell.css` — ~30 lines of nav/layout styling.

*(9 small files; items 5–7 are the only ones with real logic, ~40–60 lines total.)*

**Existing files touched: none in the feature tree.** Composition reuses every feature
via its current export. (The `.gitignore` line for the build output and the server serve
wiring are the **serve stage's** edits, not this one.)

---

## 5. Small sequenced tasks (with dependsOn)

| # | Task | dependsOn | Done-when |
|---|---|---|---|
| **T1** | Scaffold the web app: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/index.html`, `apps/web/src/main.tsx` (renders a placeholder inside `<BrowserRouter>`). `npm install` in `apps/web/`. | — | `apps/web/` installs; `vite` dev server boots and renders an empty shell. |
| **T2** | Shell session layer: `apps/web/src/app/session.ts` (canonical session + 3 adapters) and `apps/web/src/app/useBusinessRefs.ts`. | T1 | Adapters typecheck against each feature's prop types; `useBusinessRefs` maps `Business → BusinessRef`. |
| **T3** | `AppShell` + route table + nav + `app-shell.css`; wire `main.tsx` to render `<AppShell/>`. Mount all four feature Apps via §1.2. | T2 | `/dashboard`,`/entities`,`/plans`,`/plans/:id`,`/settings` all render; `/` redirects to `/dashboard`; Settings link hidden for non-operator. |
| **T4** | `apps/web/vite.config.ts` (§3): root, `base:'/'`, `outDir:'../src/server/public'`, react plugin, dev `/api` proxy. | T3 | `vite build` emits a hashed bundle into `../src/server/public`; `vite dev` proxies `/api` to :3000. |

**Sequencing rationale:** shell+entry scaffold first (T1), then the session/data seam the
routes depend on (T2), then the router that mounts features (T3), then the build config that
packages it (T4). T4 last so the output dir/base are chosen against a working, routed shell.
Serving the emitted bundle and pruning the backend are **separate stages** that depend on T4.

---

## STATUS

- **Proven (verified with tools this session):** Read all four feature entry components,
  both `SessionContext`s, `entities/api/http.ts` (`API_BASE='/api/v1'`),
  `plans/api.ts` + `settings/api/settingsApi.ts` (`VITE_API_BASE_URL ?? '/api/v1'`),
  `entities/api/businesses.ts` (`listBusinesses` → `{id,external_ref,name}` = `BusinessRef`),
  the `plans`/`settings` barrels, both feature `package.json`s (React 18.3.1), the entities
  `vitest.config.ts` (`@vitejs/plugin-react` present), and `apps/server/src/public/index.html`.
  Confirmed via current-state-map §2.2 that `PUBLIC_DIR` is hard-coded to `apps/server/src/public`
  with SPA fallback.
- **Unproven (design, not yet executed):** No code was written or run this stage — no
  `vite build`/`vite dev` has been executed, no bundle emitted, the dashboard has **not** yet
  been rendered at `localhost:3000`. The `"type":"module"` nested-package interaction with
  Vite is a flagged risk, not tested. react-router-dom is a proposed (not yet installed) dep.
- **Open questions:** (1) Canonical session source once auth/S1 lands — the shell hard-codes
  an operator default for now (matches feature defaults). (2) Should the build output be
  git-tracked in `apps/server/src/public/` or gitignored + built on `prestart`? — deferred to the
  serve stage. (3) Does the reachability/build gate need extending to assert the web build
  produced an entry (it currently covers `src/` only)? — deferred (current-state-map §5).
