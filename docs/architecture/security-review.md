# Security Review — Scheduled Context Refresh Job + Context-Grounded Planning

_Reviewer: automated security audit · Date: 2026-08-01 · Branch: `docs/privacy-dpdp-review`_

**Scope:** the Context Refresh feature set and its wiring — the job track
(`apps/server/src/jobs/contextRefresh/**`), its assembly seam (`apps/server/src/contextRefreshScheduler.js`,
`apps/server/src/agent/contextRefreshJob.js`), the new agent HTTP routes (`apps/server/src/agent/router.js`),
the per-Business store additions (`apps/server/src/agent/ports/sqliteDataStore.js`), the migration
(`db/migrations/0009_context_refresh.sql`), the context-grounded prompt surface
(`apps/server/src/agent/reasoning/providers/**`, `prompt.js`), and the new context UI
(`apps/web/src/components/context/**`, `apps/web/src/app/ContextPanel.tsx`). The LLM secret store
(`settings/secrets.js`) and session auth (`auth.js`, `config.js`) were re-read as the trust
context the feature depends on. **Method:** source read of the changed server/TS files plus a
repo-wide scan for hardcoded secrets, unsafe sinks (`eval`, `Function`, `innerHTML`,
`dangerouslySetInnerHTML`), `child_process`/shell use, dynamic SQL, and outbound network hosts.
**No application code was changed by this review. I did NOT run the test suites in this pass.**

_(This file rolls per change set — it supersedes the frontend-redesign review that previously
occupied it.)_

## Change story

Most consequential first — what a reviewer should judge from a phone:

- **API / tenancy tier — one real issue (MEDIUM).** `sqliteDataStore.listContextRefreshRuns`
  returns rows where `scope='platform' OR business_id=?`, and `agent/router.js`
  `GET /api/v1/agent/context-refresh/runs` returns them verbatim. A **platform** run's counts
  and `failed_me_ids` aggregate **every tenant**, so a business_admin of Business A sees
  other businesses' micro-entrepreneur IDs and platform-wide refresh volume. **Why it matters:
  a per-business audit card leaks cross-tenant identifiers and activity counts.**
- **Schema tier — additive and well-constrained.** `db/migrations/0009_context_refresh.sql` adds
  `me_context_snapshot` + `context_refresh_run` and `ALTER ... ADD COLUMN` on `agent_plan`/`nudge`.
  Foreign keys to `business`/`micro_entrepreneur`, `CHECK` constraints on every enum/date column,
  no destructive change. **Why it matters: the new tables can't hold malformed status/date/trend
  values, and business_id is FK-anchored for the isolation the query layer relies on.**
- **Auth / payments / secrets logic tier — none touched.** No change to `auth.js`, session
  minting, password handling, or any payment/KYC path. The ranked list filed
  `apps/web/src/styles/tokens.css` under this tier, but it is **CSS design tokens only** — no logic.
  **Why it matters: the feature adds surface but does not alter how callers are authenticated or
  how money/PII flows.**
- **New outbound calls only to expected LLM hosts.** The context-grounded prompt reuses the
  existing provider adapters, which call `api.anthropic.com` and `openrouter.ai` (base URLs from
  config, never from request input) or spawn the local `claude` CLI with `shell:false`. **Why it
  matters: no new SSRF-style egress and no request-controlled destination.**
- **The platform sweep is server-only; the HTTP route hard-blocks platform scope.** The
  cross-tenant `createPlatformContextStore` is reachable only from the in-process scheduler;
  `POST /context-refresh` rejects `scope:'platform'` with 400 and otherwise runs through the same
  deny-by-default `resolveScopeBusinessId`. **Why it matters: no HTTP caller can drive a
  cross-business enumeration.**
- **Risk residuals:** LLM API keys are encrypted with a key derived from `SESSION_SECRET` when
  `APP_SECRET` is unset (no key separation); any authenticated business member — including a
  `standard_user` — can trigger a business-wide refresh + re-plan (LLM token spend).

## Findings

### 1. MEDIUM — Cross-tenant disclosure of platform-run counts and ME IDs via `/context-refresh/runs`
- **Location:** `apps/server/src/agent/ports/sqliteDataStore.js` — `listContextRefreshRuns()`
  (`WHERE (scope = 'platform' OR business_id = ?)`); exposed by `apps/server/src/agent/router.js`
  `GET ${BASE}/context-refresh/runs`, which returns `store.listContextRefreshRuns({ limit })`
  directly in the response body.
- **Issue:** Platform-scoped runs have `business_id = NULL` and carry `refreshed_count` /
  `unchanged_count` / `failed_count` / `failed_me_ids` aggregated across **all** businesses.
  `failed_me_ids` is a JSON array of `micro_entrepreneur` IDs that can belong to other tenants.
  A `business_admin` or `standard_user` of one business calling this route therefore receives
  other tenants' ME identifiers and platform-wide refresh activity — a tenant-isolation break in
  an endpoint documented as "Recent Context Refresh run history **for the caller's Business**".
  (Operators are separately denied here because `resolveScopeBusinessId` requires a business
  scope, so the audience for the leak is precisely business-scoped users.)
- **Fix (concrete):** For business-scoped callers, either (a) exclude platform runs entirely
  (`WHERE business_id = ?`), or (b) if a "a platform refresh touched your MEs" signal is wanted,
  project a redacted row for `scope='platform'`: drop `failed_me_ids` and the cross-tenant counts,
  keeping only `{ id, scope:'platform', started_at, finished_at, status }`. Do the redaction in
  `listContextRefreshRuns` (or a dedicated business-facing serializer) so no route can echo the
  raw aggregate. Add a test asserting a business_admin never sees another business's ME id.

### 2. LOW–MEDIUM — LLM API-key encryption key is not separated from the session secret
- **Location:** `apps/server/src/settings/secrets.js` — `resolveMasterSecret()` =
  `opts.masterSecret || APP_SECRET || SESSION_SECRET || DEV_FALLBACK_SECRET`.
- **Issue:** In a deployment that sets only `SESSION_SECRET` (the one `config.js` enforces in
  production) and leaves `APP_SECRET` unset, the AES-256-GCM key that protects stored provider
  API keys is derived from the **same** secret used to sign session cookies. A single leak then
  both forges sessions and decrypts `data/secrets.enc`. Also, `secrets.js` reads `process.env`
  directly and has no independent production guard — it only inherits protection from `config.js`
  refusing to boot without `SESSION_SECRET`.
- **Fix:** Require a distinct `APP_SECRET` in production (throw when `NODE_ENV==='production'`
  and `APP_SECRET`/`opts.masterSecret` are unset, mirroring `config.sessionSecret()`), so key
  material for at-rest encryption is separated from cookie signing.

### 3. LOW — Any authenticated business member can trigger a business-wide refresh + re-plan
- **Location:** `apps/server/src/agent/router.js` — `POST ${BASE}/context-refresh` (and `/sweep`,
  `/daily-export`) gate only on `resolveScopeBusinessId`, i.e. membership, not role.
- **Issue:** A `standard_user` can trigger a synchronous business-wide snapshot refresh and a
  re-plan `drain`, which fans out LLM provider calls (cost / resource amplification) and takes
  the overlap guard that can briefly block an operator's run. This matches the existing posture
  of `/plan` and `/sweep`, so it is a consistency note, not a regression.
- **Fix:** If refresh/sweep are meant to be operator/admin actions, add a role check
  (`business_admin`/`operator`) to the write routes; otherwise document that any member may
  incur provider spend.

### 4. LOW / INFO — Operator-configurable `claude` CLI path is spawned
- **Location:** `apps/server/src/agent/reasoning/providers/claudeCli.js` — `cliPath =
  settings.get('llm.claude_cli.path') || DEFAULT_CLI`, passed to `spawn(cliPath, args, {shell:false})`.
- **Issue:** The spawned binary path comes from an `app_setting`. It is **not** writable through
  the validated Settings API (`settings/validation.js` accepts only `provider`, `openrouterModel`,
  `apiKey`), so it is not remotely reachable today — but it is arbitrary command execution if any
  future route or a direct `app_setting` write ever sets it.
- **Fix (defense in depth):** allowlist/validate the path (must resolve to a `claude`-named
  executable) or drop the setting and pin `DEFAULT_CLI`.

### 5. INFO — Raw internal error text persisted and returned to clients
- **Location:** `apps/server/src/jobs/contextRefresh/runContextRefresh.js` —
  `context_refresh_error: String((err && err.message) || err)`, surfaced via `/context-refresh/runs`.
- **Issue:** The scheduled/platform refresh is snapshot-only over pure functions (no provider,
  no secrets in scope), so today this text cannot carry credentials; still, echoing raw error
  strings to API clients is a habit worth avoiding. Low risk.
- **Fix:** Store a coded/short reason for the client and keep the full message server-side (logs).

## What was checked and is clean

- **SQL injection:** every dynamic-SQL site in the change set builds column/`SET` fragments from
  fixed allowlists (`updateContextRefreshRun`'s `put()` allowlist, `bizClause`'s `?`-placeholder
  IN-lists, `sortClause`'s whitelisted `ORDER BY` strings) and binds all values as parameters.
  No user string reaches SQL text.
- **Tenant isolation (write path):** `POST /context-refresh` blocks `scope:'platform'` and routes
  bounded scopes through deny-by-default `resolveScopeBusinessId`; the per-Business
  `insertContextRefreshRun` forces `business_id = this.businessId`. The cross-tenant
  `createPlatformContextStore` has no HTTP surface. (Read path exception: Finding 1.)
- **Shell / command injection:** the only `child_process` use (`claudeCli.js`) spawns with
  `shell:false`, passes the prompt as an argv element, caps stdout (2 MiB), and hard-times-out.
- **Outbound hosts:** provider egress is limited to `https://api.anthropic.com` and
  `https://openrouter.ai/api/v1`; base URLs come from config, never from request input.
- **Secrets at rest & in transit:** AES-256-GCM + `scrypt`, random IV + auth tag per record,
  file written `0600`, `data/secrets.enc` and `.env` are gitignored; keys are read per-call and
  never logged or placed in error messages. Repo scan found no committed secrets, `.env`, or keys.
- **Session auth:** HMAC-SHA256 signed cookie, `timingSafeEqual` compare, server-side `exp`
  enforcement, live `user`-row revocation on every request; `SESSION_SECRET` fail-closed in
  production. No `eval`/`new Function`/`innerHTML`/`dangerouslySetInnerHTML` in `apps/web/src`.
- **Schema:** `0009` is additive with FKs and `CHECK` constraints on all enum/date columns.
- **Dependencies:** no new runtime dependency added by this track (`node:*` built-ins only).

## Overall risk verdict

**LOW–MEDIUM.** The feature is implemented defensively — parameterized SQL, deny-by-default
tenant scoping on writes, no new egress, encrypted-and-gitignored secrets, safe `spawn`. The one
issue worth fixing before this ships to a multi-tenant production is **Finding 1** (a
business-scoped user can read platform-run aggregate counts and other tenants' ME IDs through
`/context-refresh/runs`). Findings 2–5 are hardening recommendations, not active exploits given
the current routes. With Finding 1 addressed and Finding 2 (key separation) adopted for
production, this change set is low risk.
