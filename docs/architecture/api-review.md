# API Contract Review — Goal-Based Agent Builder

**Role:** API Contract Review (advisory — no application code changed by this review)
**Reviewer:** API Contract Review agent
**Date:** 2026-07-28
**Method:** Read every mounted HTTP entry point under `apps/server/src/` (`app.js` and each
`entities/*/http.js` / `router.js` / `routes.js`, `auth.js`, `agent/router.js`,
`settings/http.js`), the frontend's API clients (`apps/web/src/features/**/api*.ts`), and the
design docs in `docs/` (`api-contract.md`, `auth-session-contract.md`). Then **started the
real server** (`node apps/server/src/index.js` against the seeded local SQLite DB, port 8977),
minted a valid signed session cookie with `auth.createSession()`, and sent live requests to
confirm which routes actually exist versus which are only documented. Server was stopped
after testing; no data was mutated beyond a transient in-memory session.

---

## 1. What the API surface actually is (as implemented, not as documented)

The codebase carries an extensive, well-written design document at `docs/specs/api-contract.md`
(a versioned REST surface with Businesses/ME/Products/Goals/Achievements CRUD, bulk-upload,
Agent Plans, Agent Feedback, Dashboards, Exports, async Jobs, cursor pagination, JSON Merge
Patch, `Idempotency-Key`, etc.). That document's own STATUS section says plainly: *"no
server, route, or client was implemented or run."* This review is about what actually runs
today, which is narrower than that document in several important ways.

**Mounted routes (verified in `apps/server/src/app.js`, live-tested where noted):**

| Group | Routes | Notes |
|---|---|---|
| Session | `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout` | Credential-verified, deny-by-default. Solid — see §2. |
| Businesses | `GET,POST /businesses`, `GET,PATCH,DELETE /businesses/{id}` | No bulk-upload route mounted. |
| Micro-entrepreneurs | `GET,POST /micro-entrepreneurs`, `GET,PATCH,DELETE /{id}` | No bulk-upload route mounted. |
| Goals | `GET,POST /goals`, `GET,PATCH,DELETE /{id}` | No bulk-upload route mounted. |
| Achievements | `GET,POST /achievements`, `GET,PATCH /{id}`, `POST /{id}/corrections` | No bulk-upload; correctly no `DELETE` (append-only ledger, matches contract). |
| Products/Activities | `GET,POST /products-activities`, `GET,PATCH,DELETE /{id}`, `POST /bulk-upload`, `GET,DELETE /imports/{id}`, `GET /imports/{id}/rows`, `POST /imports/{id}/commit` | Only entity with bulk-upload *routes* mounted — but see Finding 2, they don't work. |
| Agent | `POST /api/v1/agent/plan`, `POST /api/v1/agent/sweep`, `GET /api/v1/agent/daily-export` | **Not** the `/agent-plans`, `/agent-feedback` surface the contract and the frontend both name — see Finding 1. |
| Settings (LLM provider) | `GET,PUT /api/v1/settings/llm`, `PUT,DELETE /api/v1/settings/llm/key`, `POST /api/v1/settings/llm/test` | Fine, out of `docs/specs/api-contract.md`'s scope (that doc predates the LLM-provider track). |
| Payments / messaging seams | `POST /api/checkout`, `POST /api/refund`, `GET /api/orders`, `POST /api/messages`, `GET /api/outbox` | Unversioned (no `/v1`), pre-existing scaffolding, not part of the domain contract. |

**Not implemented anywhere in the assembled server, despite being fully specified in
`docs/specs/api-contract.md`:** `GET /agent-plans` (list/review queue), `GET /agent-plans/{id}`,
`GET /agent-plans/{id}/versions`, `POST /agent-plans/{id}/acknowledge`,
`POST /agent-plans/{id}/guardrail-approval`, the entire `GET,POST /agent-feedback` group,
`GET /dashboard/summary|goals|plans|trends`, `GET,POST /dashboard-segments`,
`GET /exports`, `GET /exports/{id}`, `GET /exports/{id}/download`,
`POST /exports/generate`, `GET /jobs/{jobId}`, and bulk-upload for every entity except
Products.

---

## 2. Findings

### Finding 1 — CRITICAL: The Plans UI and Dashboard call API routes that do not exist on the server

**What:** `apps/web/src/features/plans/api.ts` and `apps/web/src/features/dashboard/api/*.ts` are
written entirely against `docs/specs/api-contract.md`'s §7–§9 surface: `GET /agent-plans`,
`GET /agent-plans/{id}`, `POST /agent-plans/{id}/acknowledge`,
`POST /agent-plans/{id}/guardrail-approval`, `GET,POST /agent-feedback`,
`POST /agent-feedback/{id}/revoke`, `GET /jobs/{id}`, `GET /dashboard/summary`,
`GET /dashboard/goals`, `GET /dashboard/plans`, `GET /dashboard/trends`,
`GET,POST /dashboard-segments`. The `AppShell` mounts `PlansApp` at the `/plans` route
(`apps/web/src/app/AppShell.tsx:117-118`) and the Dashboard page similarly. The actual server
(`apps/server/src/agent/router.js`) only exposes `POST /api/v1/agent/plan`,
`POST /api/v1/agent/sweep`, `GET /api/v1/agent/daily-export` — a different, narrower shape
(single-goal plan / whole-business sweep / today's export) with no list, no acknowledge, no
feedback, no versions, no dashboards at all.

**Verified live** (server started against the seeded DB, valid `business_admin` session
cookie):
```
GET /api/v1/agent-plans?business_id=biz_demo
→ HTTP 404 {"error":{"code":"not_found","message":"No such agent route."}}

GET /api/v1/dashboard/summary?business_id=biz_demo
→ HTTP 404 {"error":{"code":"not_found","message":"No such API route."}}

POST /api/v1/agent-feedback
→ HTTP 404 {"error":{"code":"not_found","message":"No such agent route."}}

GET /api/v1/agent/daily-export?businessId=biz_demo   (the route that DOES exist)
→ HTTP 200 { "export": {...}, "markdown": "...", ... }
```

**Failure scenario:** A `business_admin` logs in, opens the **Plans** nav item (or the
Dashboard), and every list/acknowledge/feedback call 404s. The review queue never renders
plan data; "acknowledge" and "nudge the agent" actions are unusable. This directly
contradicts the task's stated goal — *"a business_admin can plan a goal, see it in the
Plans UI"* — the Plans UI as currently wired cannot see a plan produced by
`POST /api/v1/agent/plan`, because it never calls that endpoint or any endpoint the server
implements.

**Recommendation:** Pick one side and make the other match it — this is the single highest-
value fix in the whole API surface:
- **Cheaper option:** rewrite `apps/web/src/features/plans/api.ts` and
  `apps/web/src/features/dashboard/api/*.ts` to call the three routes that actually exist
  (`POST /agent/plan`, `POST /agent/sweep`, `GET /agent/daily-export`), and drop or
  hide the UI affordances (acknowledge, guardrail-approval, nudge-the-agent, dashboard
  segments) that have no server counterpart at all — don't ship dead buttons.
- **More complete option:** implement `GET /agent-plans` (backed by the `agent_plan` rows
  the engine already writes — check whether `AgentEngine`/`InMemoryDataStore` persist
  plans back to SQLite or only hold them in the request-scoped in-memory store; if the
  latter, a list endpoint has nothing durable to read from yet, which is a prerequisite
  gap bigger than routing) and `POST /agent-plans/{id}/acknowledge` at minimum, since
  those are the two the frontend's review-queue flow needs to be non-decorative.

  Example of the minimal missing endpoint, in the shape the frontend already expects
  (`apps/web/src/features/plans/api.ts:88-113`):
  ```
  GET /api/v1/agent-plans?business_id=biz_demo&acknowledged=false
  200
  {
    "data": [
      { "id": "plan-1", "goal_id": "g-1", "status": "running",
        "planned_for": "2026-07-28", "acknowledged_at": null, "...": "..." }
    ],
    "page": { "limit": 50, "next_cursor": null, "total_count": 1 }
  }
  ```

### Finding 2 — HIGH: Bulk-upload is non-functional even where routes exist

**What:** `apps/server/src/entities/products/routes.js` mounts
`POST /products-activities/bulk-upload`, but the native-http adapter that serves it
(`apps/server/src/productsAdapter.js`) never parses `multipart/form-data` — it only implements
a JSON-body reader, and hard-codes `file: undefined` on every request
(`productsAdapter.js:84`, with the comment *"multipart bulk-upload is out of scope for the
assembled server"*).

**Verified live:** posting an actual multipart body to
`POST /api/v1/products-activities/bulk-upload` returns
`400 {"error":{"code":"bad_request","message":"Malformed JSON body"}}` — the request body
reader tries `JSON.parse()` on the raw multipart payload before the route's own
"`file` is required" check ever runs. This endpoint cannot succeed under any input.

The other four entities (Businesses, Micro-entrepreneurs, Goals, Achievements) don't even
have a bulk-upload route mounted, despite `apps/server/src/bulk/` containing a complete,
well-tested domain implementation (`importBatch.js`, `dailyPlanExport.js`,
`domain/entities/*.js`) for exactly this. That logic is reachable only from unit tests
(`apps/server/src/bulk/__tests__/`), never from an HTTP route.

**Recommendation:** If bulk-upload is in scope for this release, wire a multipart parser
(even a minimal hand-rolled one for `multipart/form-data`, matching this codebase's
no-dependency style) into `productsAdapter.js` and mount the equivalent for the other four
entities using the same `apps/server/src/bulk` primitives. If it's explicitly out of scope for
now, remove or 501 the dead route rather than returning a misleading "Malformed JSON body"
for what looks like a client bug.

### Finding 3 — MEDIUM: `Idempotency-Key` is specified but almost entirely unenforced

**What:** `docs/specs/api-contract.md` §0.9 requires idempotency-key replay semantics on every
create-with-side-effect `POST`. The frontend's shared client
(`apps/web/src/features/entities/api/http.ts:58`) already sends the header when given a key.
Server-side, only `entities/products/service.js` (via `routes.js:66,93`) reads
`Idempotency-Key` at all — Goals, Achievements, and Businesses `create()` (in their
respective `controller.js`) never look at the header, so a retried `POST /goals` with the
same key and a transient network failure on the first attempt's response will create a
second Goal (blocked only incidentally by the unrelated `external_ref` unique constraint,
which doesn't help a legitimately-retried request that omits `external_ref` twice with a
generated value, or any entity where retried writes aren't naturally deduped by a business
key).

**Recommendation:** Either implement the header consistently (a small shared
"idempotency key → replay stored response for 24h" table/middleware, reusable across all
five entities' `create()`, mirroring what `products/service.js` already does) or update
`docs/specs/api-contract.md` §0.9 to scope the idempotency guarantee to Products only, so the
contract doesn't promise something four-fifths of the API doesn't deliver.

### Finding 4 — MEDIUM: No rate limiting anywhere, including `POST /api/v1/login`

**What:** `docs/specs/api-contract.md` §0.6 reserves `429` for upload endpoints; in practice
there is no rate limiting in the codebase at all (the only `429` handling found is
*outbound*, in the LLM provider clients reacting to upstream 429s —
`agent/reasoning/providers/{anthropic,openrouter}.js`). Most notably,
`POST /api/v1/login` (`entities/users/controller.js`) has no attempt-count throttling or
lockout.

**Verified live:** three consecutive wrong-password `POST /api/v1/login` calls in the same
second all returned `401` with no delay or block.

The login handler does the right thing on the things it controls — constant-time
comparison, a dummy-hash verify to avoid a user-enumeration timing oracle, byte-identical
error bodies for "no such user" vs "wrong password" (`entities/users/controller.js:19-27`)
— so this isn't a design gap in the handler itself, just a missing outer layer.

**Recommendation:** Add a basic per-IP-or-per-email attempt throttle in front of
`/api/v1/login` (e.g. exponential backoff or a fixed lockout window after N failures within
a rolling window). This is the one endpoint in the whole surface where the absence of rate
limiting is a credential-stuffing/brute-force exposure, not just an availability nicety.

### Finding 5 — LOW: Versioning is consistent on the domain API, inconsistent on the seam routes

**What:** Every entity/agent/settings/session route is correctly namespaced under
`/api/v1/...` (`app.js`, all entity `http.js` files). The payments and messaging seam
routes (`/api/checkout`, `/api/refund`, `/api/orders`, `/api/messages`, `/api/outbox`,
`app.js:119-142`) are unversioned. These appear to be pre-existing scaffolding unrelated to
the goal/agent domain rather than part of this review's target surface, but if they stay
long-term they should move under `/api/v1` too, or be explicitly documented as a separate,
intentionally-unversioned internal seam.

**Recommendation:** Low priority; note it so it doesn't get "grandfathered" into a v2
mismatch later.

### Finding 6 — LOW: `docs/specs/api-contract.md`'s own STATUS section is now stale

**What:** The document says *"no server, route, or client was implemented or run"* — true
when it was written, no longer true now that a real (if narrower) implementation exists.
Anyone reading that doc today would reasonably assume it's still purely aspirational, when
in fact roughly a third of it (Businesses/ME/Products/Goals/Achievements CRUD, auth) is
real and working, and the rest (Agent Plans, Agent Feedback, Dashboards, Exports-as-a-
resource, Jobs, cross-entity bulk-upload) is not.

**Recommendation:** Either (a) trim `docs/specs/api-contract.md` down to the sections that are
actually implemented and move the rest to a clearly-labeled "future/not yet built" doc, or
(b) add a per-section "Implemented ✅ / Not implemented ⛔" marker so a reader — human or
agent — doesn't have to re-derive it from source the way this review just did.

---

## 3. What's solid (worth preserving, not just criticizing)

- **Tenancy scoping is correctly deny-by-default across every entity.** Read
  `entities/goals/auth.js`, `entities/achievements/auth.js`,
  `agent/router.js:resolveScopeBusinessId` in full: an `operator` actor's `businessId` is
  `null` by construction and this is treated as "member of nothing," never "member of
  everything" — an Operator must explicitly pass `business_id`/`business_ids` (or
  `business_ids=all`) on every list, and a `business_admin`'s own `businessId` is pinned
  server-side and any mismatched value in the request body/query is rejected `403`
  (`entities/goals/auth.js:30-45`), never silently honored or silently ignored. This
  matches `docs/specs/api-contract.md` §0.2 exactly. Verified live: `GET /api/v1/goals` with a
  `business_admin` session and no `business_id` query param correctly scopes to that
  admin's own business with no leakage.
- **The session contract (`POST/GET/POST /api/v1/login|session|logout`) is implemented
  as specified** in `docs/specs/auth-session-contract.md` and is genuinely credential-verified:
  role/businessId come only from the stored `user` row, never request input
  (`entities/users/controller.js:45-53`), the cookie is HMAC-signed with a bounded `exp`
  (`auth.js:34-47`, `auth.js:79`), and unknown-email vs wrong-password are deliberately
  indistinguishable (`entities/users/controller.js:19-27,40-43`).
- **Error shape, pagination envelope, and status-code usage are consistent** across
  Goals/Achievements/Businesses/Micro-entrepreneurs/Products: the same
  `{error:{code,message,field_errors?}}` body, the same `{data,page:{limit,next_cursor,
  total_count}}` list envelope, `401` for no/bad session, `403` for scope violations,
  `404` for out-of-tenant existence (not confirmed), `409` for conflicts (duplicate
  `external_ref`, active-triple conflict, closed-period edit), `422` for cross-field
  validation — this is exactly `docs/specs/api-contract.md` §0.6's table, correctly followed on
  every entity that has it.
- **Achievements' upsert/correction split matches the ledger design precisely**:
  `POST /achievements` upserts on `(goal_id, occurred_on)`, `PATCH` is blocked once the
  period closes (`409 period_closed`, pointing the caller at `/corrections`), and
  `POST /achievements/{id}/corrections` is Operator-only and supersedes rather than
  overwrites (`entities/achievements/controller.js:148-299`). This is one of the more
  intricate parts of the domain contract and it's implemented faithfully.
- **`GET /api/v1/agent/daily-export` works end-to-end** — verified live, returns a
  `daily-plan.v1` markdown document with `export`, `markdown`, `checksum`, and `totals`,
  after running a fresh planning sweep. This is the one piece of the "agent loop" the task
  brief calls out that is actually reachable via the real API today.

---

## 4. Traceability to the review brief

| Review dimension | Verdict |
|---|---|
| Versioning strategy | Consistent `/api/v1` on the domain API (Finding 5 for the two unversioned seam routes). |
| Request/response schemas & validation | Consistent, thorough, per-field validation on every implemented entity (422 with `field_errors`). |
| Authentication & authorization | Real, credential-verified session; tenancy scoping correctly deny-by-default everywhere checked. Strong. |
| Idempotency for state-changing calls | Specified platform-wide, implemented for exactly one entity (Finding 3). |
| Rate limiting | Absent everywhere, most notably unthrottled login (Finding 4). |
| Error codes/shapes | Consistent `{error:{code,message,field_errors?}}`, consistent status-code semantics. Strong. |
| Pagination | Consistent cursor-based `{data,page}` envelope on every list endpoint that exists. Strong. |
| Backward compatibility | Not yet a live concern (no `v2` yet) — but the contract-vs-implementation drift in Finding 1 is itself a compatibility trap: the documented v1 surface promises routes the frontend already codes against and the server doesn't serve. |

---

**STATUS**

**Proven:**
- Read every mounted server route (`apps/server/src/app.js` and each entity's `http.js` /
  `router.js` / `routes.js`, `auth.js`, `agent/router.js`, `settings/http.js`) and the
  frontend's corresponding API clients (`apps/web/src/features/plans/api.ts`,
  `apps/web/src/features/dashboard/api/*.ts`, `apps/web/src/features/entities/api/http.ts`).
- Started the real server (`node apps/server/src/index.js`, port 8977) against the checked-in
  seeded SQLite DB, minted a valid signed `business_admin` session cookie via
  `auth.createSession()`, and sent live requests. Confirmed live: `GET /api/v1/session`
  returns the actor; `GET /api/v1/goals` correctly tenant-scopes with no `business_id`
  param; `GET /api/v1/agent/daily-export` returns a real `daily-plan.v1` document;
  `GET /api/v1/agent-plans`, `POST /api/v1/agent-feedback`, and
  `GET /api/v1/dashboard/summary` all 404 (Finding 1); `POST /products-activities/bulk-
  upload` with a real multipart body 400s with "Malformed JSON body" (Finding 2); three
  rapid wrong-password `POST /api/v1/login` calls all returned plain `401` with no
  throttling (Finding 4). Server was stopped after testing.

**Unproven:**
- Whether `agent_plan`/`nudge` rows the planning engine produces are persisted durably to
  SQLite or only held in the request-scoped `InMemoryDataStore` — this bears directly on
  how much work Finding 1's "implement `GET /agent-plans`" recommendation actually is, and
  this review did not trace `agent/engine.js`'s write path far enough to say either way.
- Whether the payments/messaging seam routes (Finding 5) are meant to be permanent or are
  placeholder scaffolding — inferred from naming/structure, not confirmed with the user.
- No load/concurrency testing was performed; all findings are from single-request,
  single-session manual verification.

**Open questions:**
- Is the Plans/Dashboard UI (Finding 1) meant to ship in this release, or is it known-
  disconnected scaffolding staged for a later track? If the former, this is the top-
  priority fix before calling the "end-to-end agent loop" requirement met — right now the
  loop stops at the API boundary between the working `agent/*` routes and the UI that
  doesn't call them.
- Should `docs/specs/api-contract.md` be trimmed to match reality now (Finding 6), or is the
  fuller documented surface (Agent Plans list/acknowledge, Agent Feedback, Dashboards,
  cross-entity bulk-upload) still the intended target for a near-term follow-up build?
