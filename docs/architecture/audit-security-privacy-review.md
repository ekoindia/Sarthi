# Security & Privacy Review — User/Role/Permission Audit Trail

**Reviewer:** Security & Privacy Review agent (advisory)
**Date:** 2026-07-30
**Status:** Review of a *design* — PRD + data-model + API contract, plus the live auth/user
code the design instruments. **No audit-trail code exists yet** (migration `0008`, the
`entities/audit` module, and the capture call sites are all unbuilt). This review assesses
the design against the code it will attach to, and flags what the build must get right.
**This is design/compliance guidance, not legal advice.**

**Documents reviewed (read in full, live on 2026-07-30):**
[`docs/product/audit-trail-prd.md`](../product/audit-trail-prd.md) (PRD, FR1–FR11 / AC1–AC13 / §8 open
questions), [`docs/architecture/audit-data-model.md`](audit-data-model.md) (schema + migration
`0008`/`0009`), [`docs/specs/audit-api-contract.md`](../specs/audit-api-contract.md) (`GET
/api/v1/audit-log`). **Code read:** `apps/server/src/auth.js`,
`apps/server/src/entities/users/{adminController,adminAuth,repository,http}.js`,
`apps/server/src/settings/auth.js`, `apps/server/src/app.js` (mount points), `db/migrations/` listing.
**Prior posture aligned to:** [`docs/architecture/privacy-review.md`](privacy-review.md) (DPDP lens:
Eko = Data Fiduciary, staff/users = Data Principals; findings F-1, F-4).

---

## 0. Summary verdict

The design is **security-conscious and largely correct**: admin-only gating reuses the
proven per-resource auth pattern, immutability is enforced at three layers including
engine-level triggers, and PII minimisation is genuinely strong — the audit row stores
**only opaque IDs, role/status enums, and timestamps; no email, no name, no credential
material**. Capture coverage matches the code exactly.

Three issues are **must-fix before build/ship**, because they are either an internal
contradiction the build will resolve wrongly by default, or a compliance gap that is
already a known open finding for this app:

1. **Atomicity vs. capture-location contradiction** — the docs say capture lives in the
   *controller*, but the transactions live in the *repository*; implemented literally, the
   audit write would land **outside** the mutation's transaction, breaking FR11/AC11.
2. **The atomicity fix collides with the seed-exclusion rule (FR5)** — pushing capture into
   `repository.create` (required for atomicity) would make the seed path emit audit rows
   with `actor='system:seed'` and a possibly-NULL `business_id`, violating FR5 *and* the
   table's `NOT NULL` `business_id`.
3. **De-facto infinite retention** conflicts with DPDP storage-limitation/erasure — this
   directly extends existing finding **F-4** in `docs/architecture/privacy-review.md`.

Everything else is sound or nice-to-have. Details below; prioritised list in §7.

---

## 1. Access control — is admin-only enforcement correct and non-bypassable?

**Assessment: correct by design, with two gaps to close.**

### 1.1 What is right

- **Reuses the proven stack, not an ad-hoc check.** `audit-api-contract.md` §2.2 defines a
  dedicated `entities/audit/auth.js` (`isAuditReader`, `isOperator`, `scopeBusinessId`)
  mirroring `entities/users/adminAuth.js` and `apps/server/src/settings/auth.js:12`. Enforcement
  is at the controller/action layer, never UI-only — consistent with
  `prd-user-access-management.md` §4.5 and every existing `*/auth.js` gate.
- **Fails closed upstream.** `apps/server/src/auth.js#attachAuth` (auth.js:102–118) sets
  `req.auth` only for a valid signed cookie **and** re-reads the backing `user` row on every
  request, dropping the session if the row is missing or `status !== 'active'`
  (auth.js:110). So a deactivated admin's cookie stops resolving on the next request — the
  audit endpoint inherits live-revocation for free. No valid session ⇒ no `req.auth` ⇒
  `401`. This is the core control and it holds.
- **Capability-before-tenancy order** (contract §2.4): `standard_user` is rejected at the
  capability step (`403`) before any tenancy resolution, so "it's my own business" is never
  a workaround — same discipline as `adminController.js:47` (`requireBusinessAdmin`).
- **Deny-by-default tenancy for `business_admin`**: the query is scoped `WHERE business_id =
  scopeBusinessId(auth)` (= `req.auth.businessId`, never client input), and a foreign
  `business_id`/`business_ids` param → `403` (contract §2.4). A `business_admin` filtering by
  a foreign user's `entity_id` gets an empty `200`, never a cross-tenant existence signal —
  matching the anti-enumeration posture of `adminController.js#applyStatusChange`
  (indistinguishable `404`).
- **No routing bypass.** `/api/v1/audit-log` is a separate handler mounted like the others in
  `app.js` (~line 100–113); it does not overlap the `/api/v1/users` prefix match in
  `entities/users/http.js:80`.

### 1.2 Gap A (must-fix) — `business_id` semantics are defined two different ways

- `audit-data-model.md` §1.2 (line 86) says `business_id` is **always the *actor's*
  `req.auth.businessId`**.
- `audit-api-contract.md` §2.4 / §4.2 (line ~143, ~213) says tenancy scoping is **on the
  *target's* business** ("audit records whose target `user` belongs to their own business").

**Today these are identical** — a `business_admin` can only create/deactivate/reactivate
users in their own business, so actor-business == target-business for every M1–M3 row, and
there is **no live bypass**. But the two definitions diverge the instant any cross-business
or operator-initiated mutation path is added (explicitly anticipated in PRD §3.4). If the
column is stored as "actor's business" but the contract *documents* scoping as "target's
business," a future reviewer will assume a guarantee the schema does not provide.
**Fix:** state one definition in both docs. Recommended: `business_id` = the **target
user's** business at mutation time (that is the tenancy boundary a reader reasons about);
today it equals the actor's, so nothing changes operationally.

### 1.3 Gap B (nice-to-have) — mirror the fuller auth check

Contract §2.4 step 1 is `if (!req.auth) → 401`, but the live users controller uses a
stricter guard: `!ctx.auth || !ctx.auth.role || !ctx.auth.userId`
(`adminController.js:38–43`). Adopt the same three-field check in `entities/audit` so a
malformed/partial `req.auth` can never slip past as authenticated. Low risk (attachAuth only
ever sets all three), but cheap defence-in-depth and keeps the modules identical.

---

## 2. Immutability / tamper-resistance

**Assessment: strong at the application/engine layer; not forensic-grade — and that limit
should be stated honestly.**

### 2.1 What is right (three layers, `audit-data-model.md` §2)

1. **No write surface in code.** The `entities/audit` repository exposes an `insert` and a
   read only — no `update`/`delete` export (contract §6). Satisfies AC10 structurally.
2. **Engine-level triggers.** `trg_user_audit_log_no_update` / `trg_user_audit_log_no_delete`
   (`audit-data-model.md` §1.1, lines 68–78) `RAISE(ABORT, …)` on any `UPDATE`/`DELETE`, so
   even a future buggy statement rolls back loudly rather than silently mutating history.
   This is genuinely stronger than the discipline-only append-only ledgers elsewhere
   (`agent_plan`, `daily_plan_export`) and is the right call for an audit table.
3. **No mutating endpoint** — `GET` only; any other verb → `405` (contract §1).

### 2.2 Honest limits (nice-to-have, threat-model dependent)

- **Triggers are not tamper-proof against DB-file access.** The SQLite file (`data/app.db`)
  is stored **in the clear** on disk (`docs/architecture/privacy-review.md` line 97). Anyone with write
  access to that file can `DROP TRIGGER trg_user_audit_log_no_delete`, edit or delete rows,
  and recreate the trigger — leaving no trace. Immutability here is a **logical/app-layer**
  guarantee bounded by filesystem access control, **not** a cryptographic or WORM guarantee.
- There is **no integrity chaining** (e.g. each row carrying a hash of the prior row) and no
  off-box/append-only log shipping. For a low-to-moderate assurance internal audit trail this
  is acceptable; if the trail must survive an attacker (or insider) with host access — the
  usual reason to build an audit trail — add hash-chaining or ship records to write-once
  external storage. **Recommend documenting the assurance level explicitly** so no one over-
  relies on "immutable."
- **Rollback `0009` (`DROP TABLE`) destroys all history** (`audit-data-model.md` §3.2). The
  doc gates this behind a manual, reviewed operational step with a loud warning — correct
  posture; no change needed, just noted as the one sanctioned deletion path.

---

## 3. PII / sensitive-data exposure

**Assessment: the design is a model of minimisation — protect that property forward.**

### 3.1 What is right

- **The audit row carries no direct identifiers.** Fields are `id`, `business_id`,
  `actor_user_id`, `actor_role`, `target_entity_type`, `target_entity_id`, `action`,
  `changes`, `created_at` (`audit-data-model.md` §1.1). Every identifier is an opaque UUID;
  there is **no `email`, no name, no phone**. This is pseudonymous data, not a PII dump.
- **`changes` holds only role/status enum values** — `{"role":{"old":null,"new":"standard_user"},
  "status":{"old":null,"new":"active"}}` for create, `{"status":{...}}` for
  (de/re)activate (contract §4.3). **No password, no `password_hash`, no email** ever enters
  it (FR4/AC5). This matches the live invariant that credential material is never selected
  into any response (`adminController.js#serializeUser`, repository.js:59 — `password_hash`
  is never in a `SELECT`).
- **The response also carries no email** — the endpoint does not join to `user`, so an
  audit reader sees IDs, not contact data. Resolving an ID to a person requires a separate
  admin-scoped `GET /api/v1/users` call, which is itself gated.

### 3.2 What must be redacted / excluded — the forward rule (must-fix as a written constraint)

The current design leaks nothing. The risk is **future widening**. FR4/AC5 currently forbid
only *password* material. That rule must be **broadened and written into the data-model doc**
before any new field or action is captured:

- **Never capture into `changes`:** `password`, `password_hash`, session tokens, or any
  secret — already covered.
- **Add:** if a future endpoint audits an **email change, phone change, or any contact/PII
  field** (plausible once a profile-edit path exists), the old→new *values* are themselves
  personal data. At that point `changes` stops being pseudonymous and the whole table becomes
  a PII store subject to DPDP retention/erasure (§4). Recommended handling: **store the fact
  a field changed and its non-PII metadata, not the raw old/new PII values** (e.g. record
  `email` changed with a hash or a "redacted" marker), unless there is a documented lawful
  basis to retain the values. Decide this **before** the role-change/remove endpoints of PRD
  §3.4 land, not after.
- **`actor_role` `CHECK` includes `standard_user`** (`audit-data-model.md` §1.1) purely as a
  backstop; a `standard_user` can never be an actor on M1–M3. Harmless — no action.

### 3.3 Should the audit endpoint itself be audited?

Reads of `/api/v1/audit-log` generate **no** audit record in this design. Assessment:

- **Not a must-fix.** The endpoint is read-only and admin-gated; reads change no state.
- **Nice-to-have, and specifically for the `operator` branch.** An `operator` reads
  **platform-wide** — a genuine cross-tenant access to personal data (which businesses
  deactivated which users, and when). DPDP accountability favours logging *who queried whose
  audit trail*, especially cross-tenant. Recommend a lightweight read-access log for
  operator platform-wide reads (not necessarily business_admin own-scope reads). If added, it
  must **not** recurse into `user_audit_log` (use a separate access-log sink) to avoid
  unbounded self-referential growth.

---

## 4. Least-privilege & retention / DPDP concerns

**Assessment: least-privilege is fine; retention is a real, must-address compliance gap.**

### 4.1 Least-privilege (acceptable)

- `business_admin` reads only their own business's records (including actions by peer admins
  and about themselves) — appropriate for the "who deactivated my teammate" use case.
- `operator` platform-wide is broad but is the stated oversight persona (PRD §1). Pair it
  with the read-access logging in §3.3 rather than narrowing the role.
- `standard_user` excluded entirely — correct (FR7).

### 4.2 Retention / erasure (must-fix — extends existing F-4)

Under the DPDP lens already established for this app (`docs/architecture/privacy-review.md`: Eko = Data
Fiduciary, **staff/users are Data Principals**), `user_audit_log` is a **new store of
personal data about staff** — who did what, to whom, when. Two problems:

- **De-facto infinite retention.** The table is append-only, `DELETE` is blocked by trigger,
  and PRD §2.2 + `audit-data-model.md` §4 both *defer* any retention policy. The net effect
  is "keep forever by construction." That collides with DPDP storage-limitation and the
  erasure right (the same gap `docs/architecture/privacy-review.md` **F-4** already raises for
  `import_batch_row.raw_row`). "Deferred" is not a defensible posture for a *new* personal-
  data store shipping now.
  **Fix:** document the retention **basis and bound** now — an audit/legal-obligation lawful
  basis is a legitimate reason to *retain despite an erasure request*, but it must be a
  **stated, bounded** decision (e.g. "retained N years for security accountability under
  [basis]"), not an accidental infinity. And provide a **sanctioned purge path**: a future
  migration that drops `trg_user_audit_log_no_delete`, prunes past the retention window, then
  restores the trigger. The trigger correctly makes accidental deletion hard; the point is
  that *lawful* deletion must be *possible and reviewed*, not impossible.
- **Erasure linkage.** `actor_user_id` / `target_entity_id` are stored **by value, no FK**
  (`audit-data-model.md` §1.2), so if a user is later erased/anonymised in `user`, the audit
  rows still hold a pseudonymous identifier linkable to that person. Good for integrity, but
  it means erasure of a user does **not** erase them from the audit trail. **Decide and
  document** whether that residual identifier is retained under the audit lawful basis (most
  likely) or must be anonymised on erasure — do not leave it implicit.

Route both through the app's DPIA (privacy-review §6) rather than resolving here.

---

## 5. Capture completeness — is any mutation path un-audited?

**Assessment: coverage matches the code exactly today; the *mechanism* has two build traps
that would silently break coverage/atomicity.**

### 5.1 Coverage is complete against the live code (verified)

I grepped every write to the `user` table across `src/`:

- `INSERT INTO user` — **one** site: `repository.js:45` (`create`, = M1).
- `UPDATE user … SET status` — **one** site: `repository.js:116` (`changeStatus`, = M2/M3).
- `DELETE FROM user` — **none** (no hard-delete path exists).

`adminController.js:189` exports exactly `{ list, create, patch }`. So the PRD's enumerated
paths M1/M2/M3 (PRD §0.2) are the *complete* set of user/role/permission mutations that
exist. **No mutation path is missing from the capture plan today.** FR2's standing rule — a
future fourth write path is a bug if it ships without capture — is the right guard; there is
nothing uncaptured now.

### 5.2 Trap 1 (must-fix) — capture location contradicts atomicity

- PRD §5.3 / FR11 / AC11 and `audit-data-model.md` §1.2, §3 all require the audit write in
  the **same transaction** as the mutation.
- But `audit-api-contract.md` §8 says capture lives **"inside
  `entities/users/adminController.js`'s `create`/`patch` handlers"** — i.e. the *controller*.
- The transactions do **not** live in the controller. `repository.changeStatus` opens and
  **`COMMIT`s** entirely inside itself (`repository.js:91` `BEGIN` … `:119` `COMMIT`). A
  controller-level audit `INSERT` *after* `changeStatus` returns is **post-commit** — a crash
  in between leaves a deactivation committed with **no** audit record, violating FR1/AC11.
- `repository.create` (`repository.js:39–50`) has **no transaction at all** — a bare
  `INSERT`. A controller-level audit insert after it is a second, independent statement —
  also not atomic.

**Fix:** capture must be pushed **into the repository transaction** — extend `changeStatus`
to insert the audit row before its `COMMIT`, and wrap `create`'s user-`INSERT` + audit-
`INSERT` in a new `BEGIN/COMMIT`. Then **reconcile `audit-api-contract.md` §8**, which
currently mislocates the write. (The *decision* about what to capture can still be shaped by
the controller — it has `req.auth` — but the *write* must execute inside the repo
transaction, e.g. by passing an "audit context" down.)

### 5.3 Trap 2 (must-fix) — the atomicity fix collides with the seed exclusion (FR5)

The seed/bootstrap (`tools/setup.js`) calls the **same** `repository.create` with
`actorId='system:seed'` and **outside any HTTP request** (no `req.auth`). Today that is fine
because there is no capture. But once §5.2's fix puts the audit `INSERT` inside
`repository.create`:

- The seed path would start emitting audit rows with `actor_user_id='system:seed'` and a
  `business_id` that may be **NULL** for platform/operator seed rows — which **violates
  FR5** (seed is explicitly out of scope) **and** trips the table's `business_id NOT NULL`
  (and the `actor_role CHECK`), likely **crashing the seed**.

**Fix:** make capture **opt-in per call** — `repository.create` writes an audit row **only
when an explicit audit/actor context is passed** (the controller passes it; the seed passes
none). Do **not** make `repository.create` unconditionally audit. This keeps FR5 satisfied
while still achieving atomicity for the M1 admin path.

### 5.4 Adjacent, out-of-scope note

There is a **separate, pre-existing** un-built gap: denied *Business* mutations are not
logged (`apps/server/src/entities/businesses/__tests__/auditLog.test.js`, tracked as COV-01,
referencing a `progress_event_correction_log` ledger pattern). This PRD covers **successful
user/role/permission changes only** and does **not** close COV-01 — flagged so no one
assumes "the audit trail" now covers permission *denials*. It does not.

---

## 6. Positive controls confirmed (no action needed)

- Live-session revocation via per-request active-row re-read (`auth.js:110`) — the audit
  endpoint inherits it.
- `password_hash` structurally never selected (`repository.js:59`, `adminController.js:66`).
- Anti-enumeration `404`/empty-result parity (`applyStatusChange`).
- Last-admin guardrail (`repository.js:102–113`) correctly produces **zero** audit records on
  a `409 last_admin` refusal (FR3/AC4) — because the refusal returns *before* the `UPDATE`,
  the §5.2 in-transaction capture naturally never fires. Confirm this in the build's tests.
- Migration discipline: `0008` is genuinely the next unclaimed number
  (`db/migrations/` head = `0007_user_roles_status.sql`); runner-test file-list must be extended
  (already flagged in `audit-data-model.md` §3.3).

---

## 7. Prioritised findings

### Must-fix (before build merges / before ship)

| # | Finding | Affects (doc/file) |
|---|---|---|
| **MF-1** | **Capture location vs. atomicity contradiction** — audit write must execute *inside* the mutation transaction (`repository.js:91–119` for M2/M3; wrap the bare `INSERT` at `repository.js:39–50` for M1), not in the controller post-commit. §5.2 | `audit-api-contract.md` §8; build in `apps/server/src/entities/users/repository.js` |
| **MF-2** | **Seed path would emit forbidden audit rows** once capture is in `repository.create`; make capture opt-in per call so the seed (no `req.auth`) writes none. Prevents FR5 violation + `business_id NOT NULL` crash. §5.3 | build in `apps/server/src/entities/users/repository.js`; `tools/setup.js`; note in `audit-trail-prd.md` §4.1 FR5 |
| **MF-3** | **Retention/erasure undefined for a new personal-data store** — document a bounded retention basis + a sanctioned (trigger-drop → prune → restore) purge path; decide erasure-linkage of `actor_user_id`/`target_entity_id`. Extends F-4. §4.2 | `audit-trail-prd.md` §2.2/§8; `audit-data-model.md` §4; `docs/architecture/privacy-review.md` F-4 / DPIA |
| **MF-4** | **`business_id` defined as actor-business in one doc, target-business in another** — pick one (recommend target-business). No live bypass today; latent for PRD §3.4 paths. §1.2 | `audit-data-model.md` §1.2 vs `audit-api-contract.md` §2.4/§4.2 |
| **MF-5** | **Write the forward PII rule** — broaden FR4/AC5 beyond passwords: never store raw email/phone/contact old→new values in `changes`; if a field is PII, capture a redacted marker/hash unless a lawful basis is documented. Land before §3.4 endpoints. §3.2 | `audit-trail-prd.md` §4.1 FR4 / §3.4; `audit-data-model.md` §1.2 |

### Nice-to-have (hardening / assurance)

| # | Finding | Affects |
|---|---|---|
| **NH-1** | **Log operator platform-wide reads** of the audit trail (cross-tenant PII access) to a *separate* sink (not `user_audit_log`). §3.3 | `audit-api-contract.md` §2 |
| **NH-2** | **State the immutability assurance level**: triggers are logical/engine-level, not tamper-proof against host/DB-file access (cleartext `data/app.db`, privacy-review §97). Add hash-chaining or off-box shipping only if the threat model includes insiders/host compromise. §2.2 | `audit-data-model.md` §2 |
| **NH-3** | **Mirror the stricter auth guard** (`!auth||!role||!userId`, per `adminController.js:38–43`) in `entities/audit/auth`. §1.3 | `audit-api-contract.md` §2.4 |
| **NH-4** | Add the trigger-rejection test (UPDATE/DELETE ABORT; INSERT still succeeds) and the atomicity rollback test the docs already flag (`audit-data-model.md` §3.3, AC11). | build tests |

---

## STATUS

- **Proven (read/confirmed live on 2026-07-30):** the three audit design docs in full;
  `apps/server/src/auth.js` (fail-closed session, per-request active-row re-derivation at
  `auth.js:110`); `apps/server/src/entities/users/{adminController,adminAuth,repository,http}.js`
  — confirmed via grep that the **only** writes to `user` are the `INSERT` at
  `repository.js:45` and the `UPDATE` at `repository.js:116`, that `changeStatus` commits
  its transaction internally (`repository.js:91`/`:119`), that `repository.create` has no
  transaction, and that `adminController.js:189` exports exactly `{ list, create, patch }`
  (so capture coverage M1–M3 is complete against the code); `apps/server/src/settings/auth.js`
  and `apps/server/src/app.js` mount points; `db/migrations/` head = `0007`;
  `businesses/__tests__/auditLog.test.js` (pre-existing COV-01 denial-logging gap, out of
  scope here). Cross-checked against `docs/architecture/privacy-review.md` (DPDP posture, F-4).
- **Unproven:** No code was written or executed and **no tests were run** in this task — the
  audit trail is unbuilt (no migration `0008`, no `entities/audit` module, no capture call
  sites), so every finding is a review of *design + adjacent live code*, not of running
  behaviour. The atomicity, seed-collision, and trigger-rejection risks (MF-1, MF-2, NH-4)
  are reasoned from the code as read; they are not observed failures. This document changed
  no application, auth, or migration code.
- **Open questions:** (1) Retention period/basis and erasure-linkage decision (MF-3) — for
  the DPIA / privacy owner, not resolvable here. (2) Required immutability assurance level
  (NH-2) — depends on whether the threat model includes host/insider compromise; a product/
  security-owner call. (3) Whether operator read-access logging (NH-1) is in scope for this
  change or a follow-on. None of these blocks the hard requirements (admin-only, no-
  credential-leakage, in-transaction atomicity), which stand regardless of how they resolve.
</content>
</invoke>
