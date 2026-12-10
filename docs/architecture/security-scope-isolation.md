# Security Design — Deny-by-Default Business Scoping for the Agent Engine

_Author: security architecture · Date: 2026-07-26 · Priority: #1 (data-isolation bug, isolated task) · Scope: `apps/server/src/agent/router.js` only, plus a new test file. Does not touch auth, payments, KYC/AML, or any other Verify task._

This document specifies the fix for the cross-tenant isolation bug in `scopeBusinessId`. It is deliberately self-contained: no schema migration, no session-format change, no coupling to the wiring / LLM-provider / coverage tasks.

---

## 1. The vulnerability (precise)

**File:** `apps/server/src/agent/router.js:75-78`

```js
// business_admin callers are pinned to their own business; operators may target any
// business (or all, when none is supplied).
function scopeBusinessId(actor, requested) {
  if (actor.role === 'business_admin') return actor.businessId;
  return requested || null;          // ← the bug
}
```

The resolved value flows straight into `hydrateStore(db, businessId)` (`router.js:45-71`), which branches on truthiness:

```js
const businesses = businessId
  ? [db.prepare('SELECT * FROM business WHERE id = ? AND deleted_at IS NULL').get(businessId)].filter(Boolean)
  : db.prepare('SELECT * FROM business WHERE deleted_at IS NULL').all();   // ← loads ALL tenants
...
const where = businessId ? 'AND business_id = ?' : '';                    // ← no tenant filter when null
```

Two distinct isolation failures, both reachable by any authenticated **non-`business_admin`** caller (today that means any `operator`, per `auth.js:16` `ROLES = ['operator','business_admin']`):

1. **Cross-tenant read via an explicit id.** `scopeBusinessId` returns `requested` verbatim with **no membership check**. A caller sends `{ "businessId": "<any-other-tenant>" }` to `POST /api/v1/agent/plan` (or `/sweep`, or `?businessId=` on `/daily-export`) and the engine hydrates and returns that tenant's Businesses, MEs, Products, Goals, ProgressEvents, and daily-plan export.
2. **Platform-wide enumeration via `null`.** Omit `businessId` entirely → `requested || null` is `null` → `hydrateStore` takes the `.all()` branch and loads **every business in the database**. `/daily-export` even self-labels this `scope: 'platform'` and emits a cross-tenant markdown export.

This directly contradicts the tenant-isolation contract the rest of the app already enforces — `entities/products/authScope.js` and `entities/businesses/auth.js` (api-contract §0.2). The agent router is the one code path that ignores it. `business_admin` is unaffected (correctly pinned to `actor.businessId`); the bug is entirely in the non-admin branch.

**Severity: HIGH.** Authenticated cross-tenant confidentiality breach + full-platform enumeration, no special conditions required.

---

## 2. Membership model (what establishes membership)

There is **no user↔business membership table** in the schema (`db/migrations/0002_entities_goals.sql`); every domain row carries a `business_id` FK, but the *caller's* membership is carried only by the session. The membership anchor is therefore the session actor:

```
actor = { role: 'operator' | 'business_admin', businessId: string | null, userId: string }
```

- **`business_admin`** — member of exactly one business: `{ actor.businessId }`. Pinned at session creation (`auth.js:29-30`), never taken from request input.
- **`operator`** — `actor.businessId` is `null` by construction (`auth.js:30`: `businessId: role === 'operator' ? null : ...`). An operator therefore has **no business membership** and is, under deny-by-default, a member of **nothing** for the agent engine's purposes.

**Membership predicate (uniform, role-agnostic):** a caller is a member of business `b` iff `actor.businessId != null && String(b) === String(actor.businessId)`.

> **Deliberate scope decision.** Because operators carry no `businessId`, this fix denies platform-wide operators access to the agent engine until an *explicit, audited* membership mechanism exists. That is the required deny-by-default posture: “absent/null must never mean all.” Restoring legitimate platform-wide operator sweeps is **out of scope** for this task and must be done later the same way `entities/products/authScope.js` does it — an explicit opt-in list (`business_ids=all` / an id array the operator names), **never** via a silent `null`. It must not be reintroduced here.

---

## 3. Corrected authorization contract

Replace `scopeBusinessId` with `resolveScopeBusinessId(actor, requested) → string`. It **always returns a concrete, authorized `businessId` string, or throws** — it never returns `null`, `undefined`, or `'all'`, so the load-everything branch in `hydrateStore` becomes unreachable from the router.

| # | Condition | Result |
|---|-----------|--------|
| a | `requested` present **and** caller is a member of it (`requested === actor.businessId`) | return `requested` |
| b | `requested` present **and** caller is **not** a member | **throw** `AuthorizationError` (403, `forbidden`) |
| c | `requested` absent/null/empty **and** `actor.businessId` set | return `actor.businessId` (scope to own membership) |
| d | `requested` absent/null/empty **and** `actor.businessId` null (operator) | **throw** `AuthorizationError` (403, `business_scope_required`) — never “all” |

This satisfies the three contract requirements exactly:
- **(a) resolve only a business you are a member of** → rules (a)/(b).
- **(b) absent/null scopes to own membership, never all** → rules (c)/(d): null yields *your own* business or an error, never a platform load.
- **(c) unauthorized cross-business → an authorization error, not data** → rule (b) throws before any DB read.

**Defense in depth:** `hydrateStore` is additionally hardened to reject a falsy `businessId` (`throw new Error('hydrateStore requires a businessId')`), so even a future caller that forgets to scope cannot trigger the `.all()` path. The `.all()` (load-all) branches are removed; `hydrateStore` becomes unconditionally single-tenant.

### Error type & shape

A small local error class in `router.js` (keeps the task to a handful of files; mirrors the `ApiError` shape from `entities/products/errors.js` so the wire format matches api-contract §0.6):

```js
class AuthorizationError extends Error {
  constructor(code, message) {
    super(message);
    this.status = 403;
    this.code = code;               // 'forbidden' | 'business_scope_required'
  }
}
```

The route `catch` block (`router.js:145-149`) is updated to honor a thrown status/code instead of always emitting `400 / 'agent_error'`:

```js
} catch (err) {
  const status = err.status || err.statusCode || 400;
  const code = err.code || 'agent_error';
  sendJson(res, status, { error: { code, message: err.message } });
  return true;
}
```

On-wire response for a denied cross-tenant request:

```
HTTP/1.1 403 Forbidden
{ "error": { "code": "forbidden", "message": "businessId '<x>' is outside your scope" } }
```

and for a null/enumeration attempt by an operator:

```
HTTP/1.1 403 Forbidden
{ "error": { "code": "business_scope_required", "message": "A businessId within your scope is required" } }
```

---

## 4. Code-level change list

Two files. No other file needs to change.

### 4.1 `apps/server/src/agent/router.js` (modify)

1. **Add** the `AuthorizationError` class (top of file, after the `BASE` const).
2. **Replace** `scopeBusinessId` (lines 74-78) with `resolveScopeBusinessId(actor, requested)` implementing §3’s rules (a)–(d). Coerce with `String()` on both sides; treat `''` as absent.
3. **Harden** `hydrateStore` (lines 45-71): throw on a falsy `businessId`; delete the two-way `businessId ? … : …` branches and the `where === ''` fallback so the function is unconditionally single-tenant (the `SELECT ... WHERE id = ?` and `AND business_id = ?` forms only).
4. **Update the three call sites** to call `resolveScopeBusinessId` and to always pass a concrete id:
   - `plan` handler, line 100: `hydrateStore(db, resolveScopeBusinessId(actor, body.businessId))`.
   - `sweep` handler, line 110: `const businessId = resolveScopeBusinessId(actor, body.businessId);`.
   - `daily-export` handler, line 124: `const businessId = resolveScopeBusinessId(actor, url.searchParams.get('businessId'));`. Because `businessId` is now always truthy, the `scope: businessId ? 'business' : 'platform'` ternary (line 131) simplifies to `scope: 'business'`; the cross-tenant `'platform'` export is removed.
   - All three resolve calls sit **inside** the existing `try` (lines 92-144), so a thrown `AuthorizationError` is turned into a 403 by the updated `catch`. (Confirmed: `/plan` line 100, `/sweep` line 111, `/daily-export` line 124 are all within the try block.)
5. **Update** the `catch` block (lines 145-149) to honor `err.status`/`err.code` as shown in §3.
6. **Export** `resolveScopeBusinessId` from `module.exports` (line 153) so it can be unit-tested directly.
7. **Update** the stale comment at lines 74-75 (“operators may target any business (or all…)”) to describe deny-by-default.

### 4.2 `apps/server/src/agent/__tests__/router.scope.test.js` (new)

New test file (§5). Uses `node:test` + `node:assert/strict`, the same harness as the existing entity HTTP tests (`entities/businesses/__tests__/http.test.js`) and the top-level `openDb` (`apps/server/src/db.js`, which runs migrations). Seeds two businesses with goals, boots the real handler over `http.createServer`, and drives it with `fetch`, injecting `req.auth` from an `x-test-auth` header exactly as the entity tests do.

---

## 5. Required tests & expected assertions

Two tenants (`biz-A`, `biz-B`), each with one goal. Actors are injected via `req.auth` (`{ role, businessId, userId }`). Both the mandated isolation cases plus positive-path and unit coverage:

### T1 — operator cannot read another business's data _(mandatory)_
- **Arrange:** actor `{ role: 'operator', businessId: null, userId: 'op-1' }`.
- **Act:** `POST /api/v1/agent/plan` with `{ goalId: <biz-A goal>, businessId: 'biz-B' }`.
- **Assert:** status `403`; `body.error.code === 'forbidden'`; response contains **no** business/goal payload. Repeat for `/sweep` (body `businessId: 'biz-B'`) and `GET /daily-export?businessId=biz-B` → both `403`.

### T2 — operator cannot enumerate all businesses via null _(mandatory)_
- **Act:** `POST /api/v1/agent/sweep` with `{}` (no `businessId`) as the operator; and `GET /api/v1/agent/daily-export` with no `businessId`.
- **Assert:** status `403`; `body.error.code === 'business_scope_required'`; `body.planned` / `body.markdown` **absent**. Additionally, a **DB-level assertion** that the seeded store was never loaded platform-wide: the response never references `biz-B`’s goal id. (Guards against a regression where `null` silently re-enables `.all()`.)

### T3 — business_admin scoped to own business (positive path, no regression)
- **Arrange:** actor `{ role: 'business_admin', businessId: 'biz-A', userId: 'ba-A' }`.
- **Act:** `POST /api/v1/agent/plan` with `{ goalId: <biz-A goal> }` (no `businessId`).
- **Assert:** status `200`; a plan (or skip decision) for the `biz-A` goal is returned.

### T4 — business_admin cannot target a foreign business (no regression)
- **Act:** same admin sends `{ goalId: <biz-A goal>, businessId: 'biz-B' }`.
- **Assert:** status `403`, `code === 'forbidden'`. (Confirms admins can’t escape their pin via request input either.)

### T5 — `resolveScopeBusinessId` unit table (fast, no HTTP)
Direct calls against the exported function:

| actor | requested | expect |
|-------|-----------|--------|
| `{role:'business_admin', businessId:'A'}` | `undefined` | returns `'A'` |
| `{role:'business_admin', businessId:'A'}` | `'A'` | returns `'A'` |
| `{role:'business_admin', businessId:'A'}` | `'B'` | throws, `code:'forbidden'`, `status:403` |
| `{role:'operator', businessId:null}` | `'B'` | throws, `code:'forbidden'` |
| `{role:'operator', businessId:null}` | `undefined` | throws, `code:'business_scope_required'` |
| `{role:'operator', businessId:null}` | `''` | throws, `code:'business_scope_required'` (empty == absent) |

**Run:** `node --test apps/server/src/agent/__tests__/router.scope.test.js` (matches existing `node:test` usage; no new deps).

---

## 6. Rollout / backout

**Rollout**
1. Land both files in one commit (isolated from the wiring/LLM/coverage tasks).
2. Run `node --test apps/server/src/agent/__tests__/` — new scope tests plus the existing agent suite must pass.
3. Run the full server test suite to confirm no entity/route regressions.
4. This is a pure server-side authorization tightening — no migration, no session-format change, no client change required.

**Behavioral change to communicate:** platform `operator` sessions (which carry `businessId: null`) will now receive **403** from all three agent endpoints instead of a platform-wide result. This is intentional (see §2). `business_admin` sessions are unaffected. If a legitimate operator-driven platform sweep is in use, it must be re-enabled later via an explicit, audited membership/`business_ids` opt-in — **not** by relaxing this resolver.

**Backout**
- Revert the single commit. No data migration to unwind, no persisted state touched, so backout is clean and immediate.
- If only the operator-lockout needs mitigating (not the cross-tenant read fix), the safe partial step is to keep rules (a)/(b)/(c)/(d) but grant specific operators a real `businessId` at session creation — never to restore `requested || null`.

---

## 7. Non-goals

- Introducing a user↔business membership table or multi-business operators (future work; would replace the single-anchor predicate in §2 with a set-membership check — the contract in §3 is written to accommodate that with only rule (a)/(c) touched).
- Any change to `auth.js`, session format, payments, or the other three Verify tasks.
