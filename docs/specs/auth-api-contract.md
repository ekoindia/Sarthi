# Auth API Contract — `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout`

**Owner:** API Design, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-28
**Relationship to other docs:** [`docs/architecture/auth-session-architecture.md`](../architecture/auth-session-architecture.md)
owns the design (why credential verification replaces the old client-trusting mint, the
signed-cookie scheme, the field-name trace into `resolveScopeBusinessId`, and the
deny-by-default invariants) — this document does not redefine any of that reasoning, it
pins the exact wire contract for the three endpoints it specifies. [`docs/specs/api-contract.md`](api-contract.md)
owns every other endpoint's conventions (envelope, pagination, `0.2` auth-scope model,
`0.6` error shape) — this document is an **addition** to that same contract at the same
versioned base path, and reuses its envelope/error/status conventions verbatim rather
than inventing a parallel style. Where this document and `api-contract.md §0.2` disagree
on whether a session exists, this document wins — it is what actually implements the
"session exists and resolves to a role + tenant pin" assumption `api-contract.md §0.2` and
its own open-questions section left unresolved.

**Scope note:** These three routes are the **only** unauthenticated-reachable routes in
the platform (login must be callable with no cookie; session-read must be callable with
no cookie to answer "am I logged in?"). Every other endpoint in `api-contract.md` keeps
requiring a valid session exactly as already specified there — nothing here loosens that.

---

## 0. Conventions reused from `api-contract.md` (not restated in full)

- **Base path:** `/api/v1`, per `api-contract.md §0.1`. Paths below are written in full
  (`/api/v1/login`, not `/login`) since these three are commonly referenced bare.
- **Error envelope — identical shape, reused verbatim** (`api-contract.md §0.6`):
  ```json
  { "error": { "code": "invalid_credentials", "message": "Incorrect email or password." } }
  ```
  `field_errors` is included only when present, same as every other endpoint.
- **Status code table** (`api-contract.md §0.6`) applies unchanged: `400` malformed,
  `401` no/invalid/expired session, `403` forbidden, `422` well-formed but fails
  validation. This document does not introduce new codes outside that table.
- **JSON body, `Content-Type: application/json; charset=utf-8`** on every response, same
  as every existing route in `apps/server/src/app.js`.
- **Cookie name and scheme:** `session` (`auth.js` `COOKIE_NAME`), the signed
  `base64url(payload).base64url(HMAC-SHA256)` token described in full in
  `auth-session-architecture.md §2` — reused unchanged, including the `iat`/`exp`
  hardening added there. This document only pins *when* the header is/isn't sent and
  what its attributes are, not the signing scheme itself.
- **What replaces what:** these three **replace** `POST /api/login`, `POST /api/logout`,
  `GET /api/me` (`app.js:107-132`) at the versioned path — the old unversioned routes are
  removed, not left dual-mounted (`auth-session-architecture.md §1`).

---

## 1. `POST /api/v1/login`

**Auth scope:** none required (this is how a session is obtained). Must be reachable with
no cookie present.

### Request

```json
{ "email": "admin@trading.example", "password": "correct horse battery staple" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `email` | string | yes | Case-normalized (lower-cased) before lookup. |
| `password` | string | yes | Plaintext over TLS/localhost; never logged. |

**No other field is read.** `role` and `businessId` in the body are ignored outright —
not read, not echoed, not accepted as a hint (`auth-session-architecture.md §1, §4
invariant 3`). Sending them is not an error (a client replaying an old `/api/login` body
during migration doesn't hard-fail); they are simply not consulted.

`400 bad_request` if the body is malformed JSON or either field is missing/not a string —
mirrors the existing `bad_request` code already used for this class of error at
`app.js:118`:
```json
{ "error": { "code": "bad_request", "message": "email and password are required." } }
```

### Success response

`200`, header `Set-Cookie: session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
(the exact attribute string `createSession` already returns — unchanged by this contract):

```json
{
  "actor": {
    "role": "business_admin",
    "businessId": "b-1",
    "userId": "u-42"
  }
}
```

Body shape is **exactly** `resolveActor`'s output — same three fields, same names, as
`GET /api/v1/session` below and as every `req.auth`/`req.actor` consumer already expects
(`auth-session-architecture.md §3`). For an `operator` login, `businessId` is `null`:

```json
{ "actor": { "role": "operator", "businessId": null, "userId": "u-9" } }
```

### Error cases

| Case | Status | Body | `Set-Cookie`? |
|---|---|---|---|
| Missing/malformed `email` or `password` | `400` | `{ "error": { "code": "bad_request", "message": "email and password are required." } }` | No |
| No user row for `email` | `401` | `{ "error": { "code": "invalid_credentials", "message": "Incorrect email or password." } }` | No |
| Row exists, password mismatch | `401` | **identical** body to the row above, byte-for-byte | No |
| Row exists but is inactive/disabled (if the users table carries such a flag) | `401` | same `invalid_credentials` body — inactive is not distinguished from wrong-password, same anti-enumeration rationale | No |

**Unknown-email and wrong-password are intentionally the same `401 invalid_credentials`**
— distinguishing them would let a caller enumerate registered emails
(`auth-session-architecture.md §1` step 2). No variant of this endpoint ever returns
`404` for "no such user."

A data-integrity failure that only a corrupt seed could produce — an admin row with a
NULL `business_id` — is not a *client* error; `createSession` throws at mint
(`auth.js:29`), which the handler maps to `500 internal_error` (the existing catch-all at
`app.js:189`), not a `200`. This should never occur in a correctly seeded system; it is
listed here only because `auth-session-architecture.md §4` calls it out as a fail-closed
path worth pinning.

---

## 2. `GET /api/v1/session`

**Auth scope:** none required — this route answers "who, if anyone, is logged in?" and
must be callable with no cookie.

### Request

No body, no query params.

### Response — always `200`, never `401`

This is the **one deliberate exception** to the `401`-on-absent-session rule that every
other endpoint in `api-contract.md` follows (including `POST /api/v1/logout` below, which
still behaves like every other route). The frontend `AppShell`/`useShellSession` calls
this exact route to decide "render the app" vs. "redirect to `/login`," and a `200` keeps
that a normal branch rather than a caught error (`auth-session-architecture.md §1`).

**Valid session cookie:**
```json
{
  "actor": {
    "role": "business_admin",
    "businessId": "b-1",
    "userId": "u-42"
  }
}
```

**Absent, invalid, tampered, or expired cookie:**
```json
{ "actor": null }
```

This is the exact shape the frontend `AppShell` consumes: `actor: null` ⇒ redirect to the
login screen; a populated `actor` ⇒ render the shell using `actor.role` and
`actor.businessId` (never a client-side default — this is what replaces
`apps/web/src/app/session.ts`'s `DEFAULT_SESSION`, `auth-session-architecture.md §1`).

### Error cases

None. There is no `400`/`401`/`403`/`404`/`422` response from this route by design — any
failure to resolve a session collapses to the `{ "actor": null }` body at `200`. (A
malformed `Cookie` header, an unparseable payload, a bad signature, and an expired `exp`
all take this same path — `resolveActor` returning `null` is indistinguishable from "no
cookie at all" to the caller, which is intentional: it gives an attacker no signal about
*why* their forged/stale cookie failed.)

---

## 3. `POST /api/v1/logout`

**Auth scope:** none required — logout must succeed even against an already-expired or
already-cleared cookie (idempotent "already logged out" case, below), so it does not
401 on absent auth the way a normal protected route would.

### Request

No body required. (A body, if sent, is ignored — same posture as `login`'s unknown
fields, `readBody` already tolerates an empty request.)

### Success response

`200`, header `Set-Cookie: session=; Path=/; HttpOnly; Max-Age=0` (clears the cookie by
expiring it immediately — identical mechanism to the current `/api/logout` at
`app.js:122-129`, carried over unchanged):

```json
{ "ok": true }
```

A subsequent `GET /api/v1/session` reports `{ "actor": null }`
(`auth-session-architecture.md §1`).

### Error cases

**None — logout is unconditionally `200`, including the "already logged out" case.**
Calling it with no cookie, an already-expired cookie, or a tampered cookie all return the
same `200 { "ok": true }` with the same clearing `Set-Cookie` — there is nothing to fail:
the caller's post-condition ("I have no session") is already satisfied or becomes
satisfied by this call either way. This mirrors the existing `/api/logout` behavior
(`app.js:122-129`, which never inspects `req.auth` before clearing) and matches the
`api-contract.md §0.6` status table's spirit (no error code exists for "there was nothing
to undo" on an idempotent clear).

Because sessions are stateless signed cookies with no server-side session table, "logout"
is purely client-cookie-clearing — there is no server session to invalidate, so no
`404`/`409` "session not found" variant applies (`auth-session-architecture.md §2` trade-off).

---

## 4. Field-shape consistency (the contract this whole document exists to pin)

The `actor` object is **byte-identical in field names and nesting** across all three
surfaces that produce or consume it:

| Surface | Shape |
|---|---|
| `POST /api/v1/login` success | `{ "actor": { "role", "businessId", "userId" } }` |
| `GET /api/v1/session` (logged in) | `{ "actor": { "role", "businessId", "userId" } }` |
| `GET /api/v1/session` (logged out) | `{ "actor": null }` |
| Internal `req.auth` / `req.actor` (every entity/agent router) | `{ "role", "businessId", "userId" }` — same object, same fields |

No endpoint wraps `actor` differently, renames a field, or adds an entity-specific
variant. This is deliberate: the frontend `AppShell` reads the exact same three fields
`resolveScopeBusinessId` and every `entities/*/auth.js` already consume server-side
(`auth-session-architecture.md §3`), so there is exactly one actor shape in the system,
not one per layer.

`role` is one of `"operator" | "business_admin"` (`auth.js` `ROLES`). `businessId` is
`null` for `operator`, a non-null business id string for `business_admin` — never an
empty string, never `"all"` (`auth-session-architecture.md §4` invariant 1). `userId` is
always present when `actor` is non-null.

---

## 5. Endpoint index (addition to `api-contract.md §11`)

| Group | Routes |
|---|---|
| Auth/Session | `POST /api/v1/login` · `GET /api/v1/session` · `POST /api/v1/logout` |

---

## 6. Traceability

| Requirement (this task) | Where satisfied |
|---|---|
| `POST /api/v1/login` — request body, success actor payload, `Set-Cookie` | §1 |
| `GET /api/v1/session` — current-user/session payload the frontend `AppShell` consumes | §2 |
| `POST /api/v1/logout` — clear-cookie semantics | §3 |
| Every error case with status code: bad credentials, unauthenticated session fetch, already-logged-out | §1 error table (`400`/`401`), §2 (no error responses — collapses to `{actor:null}` `200`), §3 (no error responses — idempotent `200`) |
| Consistency with existing endpoint conventions (envelope, error codes, status codes, cookie headers) | §0 (explicit reuse map), error codes `bad_request`/`invalid_credentials` chosen to match the existing `bad_request`/`unauthorized` family in `api-contract.md §0.6` and `goals/controller.js` |
| Concrete JSON examples for every case | §1–§3 |

---

**STATUS**
- **Proven:** Read `docs/architecture/auth-session-architecture.md` in full (the design this contract
  implements) and `docs/specs/api-contract.md` in full (the envelope/error/status conventions
  this contract must match) before writing. Cross-checked the exact current behavior of
  the routes being replaced by reading `apps/server/src/app.js` (current `/api/login:107-121`,
  `/api/logout:122-129`, `/api/me:130-132`, the catch-all 404/500 envelope at
  `app.js:183/189`) and `apps/server/src/auth.js` (`createSession`, `resolveActor`,
  `attachAuth`, the exact `Set-Cookie` attribute strings and `COOKIE_NAME`) so every shape
  and header value below matches what the code actually produces today, not an assumed
  convention. Also confirmed the existing error-code vocabulary (`bad_request`,
  `unauthorized`, `forbidden`, `not_found`, `validation_error`) by grepping
  `entities/goals/controller.js`, `entities/achievements/controller.js`,
  `entities/businesses/controller.js`, `entities/microEntrepreneurs/auth.js`, and
  `agent/router.js`, and chose `invalid_credentials` as the one new code this contract
  introduces (no existing code fit "bad credentials" without conflating it with
  `unauthorized`, which the codebase reserves for "no/invalid session" on protected
  routes, a distinct case from "login attempt with wrong password").
- **Unproven:** This is a design document only — no route was implemented or run against
  a live server; the `POST /api/v1/login`, `GET /api/v1/session`, `POST /api/v1/logout`
  handlers described here do not yet exist in `apps/server/src/app.js` (that implementation is
  the separate "Auth + session (server)" build task this contract feeds). Nothing below
  was contract-tested against a running instance.
- **Open questions:** None specific to this contract — it fully resolves the "authored
  as, resolving to a role + tenant pin" open item `api-contract.md §12`'s open-questions
  section left for a future login design. Whether a future rate-limit on `/login` is
  needed (brute-force mitigation) is out of scope here — the `429` status already exists
  in `api-contract.md §0.6` for upload endpoints only; extending it to login is a separate,
  explicit decision this document does not make.
