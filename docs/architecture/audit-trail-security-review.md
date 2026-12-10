# Security & Privacy Review — Audit Trail (admin-only read + PII handling)

**Reviewer:** Security & Privacy Review agent (advisory) · **Date:** 2026-07-30
**Status:** Review of a **design** (three specs) against the **live code** it will attach to.
No audit-trail code exists yet — migration `0008`, the `entities/audit` module, and the
capture call sites are all unbuilt. This document verifies the design's security/privacy
posture and states, as a prioritized checklist, what the build must get right. **This is
design/compliance guidance, not legal advice.**

## What was reviewed

**Design docs (read in full):**
[`docs/architecture/audit-trail-architecture.md`](audit-trail-architecture.md),
[`docs/architecture/audit-log-migration.md`](audit-log-migration.md),
[`docs/specs/audit-api-contract.md`](../specs/audit-api-contract.md).
**Live code (read & confirmed 2026-07-30):** `apps/server/src/auth.js`,
`apps/server/src/db.js`, `apps/server/src/app.js` (mount/dispatch),
`apps/server/src/entities/users/{adminController,adminAuth,repository,password}.js`,
`apps/server/src/settings/auth.js`.
**Aligned to prior posture:** [`docs/architecture/privacy-review.md`](privacy-review.md) (DPDP: Eko =
Data Fiduciary; staff = Data Principals; findings F-1 retention, F-4) and the sibling
[`docs/architecture/audit-security-privacy-review.md`](audit-security-privacy-review.md) — this review
does **not** restate that document's three atomicity/seed findings; it focuses on the five
concerns in this review's mandate and cross-references where they overlap.

## Verdict at a glance

The design is **security-conscious and, on data minimisation, genuinely strong**: the audit
row stores only opaque IDs, role/status enums, a business id, and a timestamp — **no email,
name, phone, or credential material**. Admin gating reuses the proven per-resource auth
module pattern. Immutability is enforced at three layers including engine-level triggers,
and `PRAGMA foreign_keys = ON` / per-file migration transactions (`apps/server/src/db.js:33-40,49`)
mean those triggers and the `business_id` FK will actually fire.

Five items need attention before ship, none of them a redesign. The two that matter most are
**structural, not documented**: today the redaction guarantee (concern 3) and the
fail-closed guarantee (concern 5) both rest on *convention at a not-yet-written call site*,
and the code already contains a concrete leak vector (`repository.findById` selects
`password_hash`). Make both structural.

---

## Prioritized checklist

Severity: **P0** = must fix before build/ship · **P1** = should fix before ship · **P2** =
track / document.

### ☐ P0-1 — [Concern 3] `changes` capture must have a structural redaction guard, not a convention

**Verified.** `password.hash` is applied in the controller and the repository "never sees or
hashes a plaintext" (`repository.js:38-52`) — so **plaintext passwords cannot reach the audit
row**, good. But the *hash* is a different story:

- `repository.findById` **selects `password_hash`** (`apps/server/src/entities/users/repository.js:28`),
  and `create()` returns `findById(id)` (`repository.js:51`). So the row object that M1's
  capture site will have in hand **does contain `password_hash`**.
- The architecture doc's defence (`audit-trail-architecture.md` §3.2, §5.2) is that capture
  "never reads the hash column" — but that is a **behavioural promise about code not yet
  written**, not a structural barrier. The schema `CHECK`s in `0008` do not constrain the
  contents of the `changes` JSON blob (`audit-log-migration.md` §3.1). Nothing stops a future
  refactor that does a generic `{old,new}` row-diff from serialising `password_hash` (and any
  later-added `token`/`secret`/`otp` column) straight into `changes`.

**Remediation (tie to build):** In the new `entities/audit` writer, make redaction a property
of `append(db, record)` itself, not of its callers:

1. **Allowlist the fields that may appear in `changes`.** For the mutations in scope, that is
   exactly `role` and `status`. `append` throws if `changes` contains any key outside the
   allowlist. This turns FR4/AC5 into a structural invariant a reviewer can prove by reading
   one function.
2. Belt-and-suspenders **denylist**: reject any key matching `/password|hash|secret|token|otp|
   credential/i` (and any value that looks like a bcrypt/argon hash) with a loud throw, so a
   future column added to `user` fails audit-write review loudly instead of leaking silently.
3. Have M1/M2/M3 build `changes` from **named scalars** (`role`, `status`) they already hold —
   `changeStatus` already reads only `{id, business_id, role, status}` into `target`
   (`repository.js:97-99`), so M2/M3 are clean; **M1 must not pass the `findById` row** (which
   carries `password_hash`) into capture. Capture the assigned `role` and literal
   `status:'active'` instead.

### ☐ P0-2 — [Concern 5] Fail-open vs fail-closed: decide **fail-closed**, and make it *loud, not breaking-by-accident*

**The decision.** Because `audit.append` runs **inside the same transaction** as the mutation
(`audit-trail-architecture.md` §3.1, §3.3), a throw in `append` rolls the whole transaction
back — **the user/role/permission change also fails**. This is **fail-closed**: no mutation
commits without its audit record. For an accountability log this is the correct default (it
satisfies atomicity AC11 and the principle "if you can't audit it, don't do it") and this
review **endorses keeping it**.

But fail-closed has a sharp edge that directly answers the mandate ("logging failures cannot
*silently* break the underlying operations"): a bug in capture — a bad `action` value, a
non-serialisable `changes`, a `NOT NULL`/`CHECK` violation — would take down **create /
deactivate / reactivate for real admins**, loudly (HTTP 500), not silently. That is
acceptable *only if* such failures are unreachable for valid inputs. Two failure modes must be
explicitly forbidden:

- **The silent-unaudited anti-pattern (forbid):** wrapping `append` in a `try/catch` that
  swallows the error and lets the mutation `COMMIT` anyway. That would produce a committed
  mutation with **no** audit row — the exact "silently break the audit guarantee" outcome.
  **There must be no such catch.** A failed append must roll back and surface as 500.
- **The accidental-breakage mode (engineer out):** an `append` that can throw on a *legitimate*
  mutation. Prevent it — see remediation.

**Remediation (tie to build):**
1. **Make `append` total for valid mutations.** Validate/normalise inputs (enum `action`,
   allowlisted `changes`, JSON-serialise) **before** `db.exec('BEGIN')`, so that once inside
   the transaction the `INSERT` cannot fail for any legitimate M1/M2/M3 call. The only
   residual throw is a genuine storage failure (disk/corruption), where failing the mutation
   is the *correct* fail-closed outcome.
2. **Do not swallow.** No `try/catch` around `append` that commits regardless. Document in the
   `entities/audit` module header: "append failure fails the request 500 and rolls back the
   mutation — by design."
3. **Prove it with tests** so fail-closed never triggers in practice: one capture test per
   mutation path asserting the audit row is written and the mutation succeeds; one asserting a
   forced `append` failure rolls back the mutation (no orphan user, no orphan audit row).
4. **Resolve the cross-doc contradiction that would silently defeat this** (see P1-3): if the
   build follows `audit-api-contract.md` §8 literally (capture "inside the mutation handlers in
   `adminController.js`"), the write lands **outside** the repository transaction → the mutation
   commits, then the audit write runs, and an append failure leaves an **unaudited committed
   mutation** — i.e. fail-*open*, the opposite of the intended posture. Capture **must** live in
   `repository.js` inside the txn (`audit-trail-architecture.md` §3.1 is correct; the contract's
   §8 wording is not).

### ☐ P1-1 — [Concern 1] Admin-only read: reuses primitives correctly; close the two ways it can become bypassable

**Verified (genuinely admin-only, no new identity path):**
- The read gate reuses the exact primitives: `attachAuth` (`apps/server/src/auth.js:98-121`)
  resolves `req.auth` from the HMAC-signed cookie, **re-derived from the live `user` row per
  request**, and drops the session if the row is missing or `status !== 'active'`; a
  tampered/expired cookie makes `resolveActor` return `null` (`auth.js:66-93`). There is **no
  default-open branch** — no `req.auth`, no access.
- A **non-admin / unauthenticated request is rejected**: the planned `entities/audit/auth.js`
  (`audit-api-contract.md` §2.2) mirrors `entities/users/adminAuth.js` and `settings/auth.js`
  (both read live), and the controller runs **capability-before-tenancy** exactly like
  `adminController` (`adminController.js:38-62`): no `req.auth` → 401; not an audit reader
  (`standard_user`, unauthenticated) → 403; `business_admin` naming a foreign `business_id` →
  403; `business_admin` query forced to `WHERE business_id = req.auth.businessId`. This is not
  a new bypassable path — it is the same gate, in a new module.

**Two conditions the build must not miss (else it becomes bypassable):**
1. **The gate lives in the controller, so the router must not answer before the gate runs.**
   In `apps/server/src/app.js:161-175`, resource handlers are dispatched by path prefix and each is
   `return`ed on match. The audit handler must be mounted so `/api/v1/audit-log` reaches the
   **gated** controller — and the controller's **first** statements must be `requireAuth` then
   `isAuditReader`, before any DB read (mirror `adminController.list` `adminController.js:79-93`).
   A handler that queries first and checks later is the classic bypass. **Add a test** hitting
   the route with no cookie (→401), `standard_user` (→403), and a `business_admin` with a
   foreign `business_id` (→403).
2. **Scope enforcement must be at the query layer, deny-by-default.** For `business_admin`, the
   `WHERE business_id = ?` must be applied in the repository SQL (not filtered in JS after a
   broad fetch), so a bug in param handling cannot widen scope. Mirror `repository.listByBusiness`
   (`repository.js:60-67`), which is structurally scoped.

**Note (design choice, not a bug):** this endpoint deliberately grants **`operator`** read
access (`audit-api-contract.md` §2.3), whereas user *management* is `business_admin`-only
(`adminAuth.js`, operator gets 403 there). So the audit read is a **wider** capability than any
existing user-facing surface: a platform operator can read cross-business who-did-what. That is
defensible for a platform operator but is a real cross-tenant data flow — see P1-2.

### ☐ P1-2 — [Concern 4] PII & retention: minimisation is strong; retention and operator-read are the gaps

**Verified (strong minimisation).** The stored actor/change data is **pseudonymous and
minimal**: `actor_user_id` (opaque UUID), `actor_role` (enum), `target_entity_id` (opaque
UUID), `action` (enum), `changes` (role/status enums only), `business_id`, `created_at`
(`audit-log-migration.md` §3). **No email, name, phone, or free text** — a clear improvement
over the export/import surfaces the base [`privacy-review.md`](privacy-review.md) flagged.
Actor/target are stored **by value, no FK to `user`** (§3.2), so erasing/deactivating a user
does not orphan or mutate a historical row.

**Gaps to address:**
1. **This is still personal data under DPDP.** An audit row links a *specific person* (by id,
   re-identifiable via a `user` join) to an action and a timestamp. It is pseudonymous, not
   anonymous. So DPDP **storage-limitation** and **purpose-limitation** apply.
2. **Retention is unbounded by construction, and that collides with tamper-resistance.** The
   migration explicitly defers retention; the table grows monotonically forever
   (`audit-log-migration.md` §8) and the triggers make deletion impossible without a further
   migration. Indefinite retention of personal data is exactly base finding **F-1**. **Decide
   and document a retention period** with its lawful basis (an accountability/security log
   typically has a legitimate basis to be retained *longer* than operational data, but it must
   still be **bounded**). Because deletion is trigger-blocked, a purge must be a **reviewed
   migration** that drops the triggers, purges by `created_at` cutoff, and re-adds the triggers
   — a deliberately high-friction, audited operation. Prefer **archive-then-purge** (export the
   window to an append-only store, then delete) over silent in-place deletion.
3. **Right-to-erasure interaction.** When a Data Principal/staff erasure request lands, state
   the policy up front: the audit trail retains `actor_user_id`/`target_entity_id` under the
   accountability/legal basis and is **not** erased row-by-row (erasing an audit trail on
   request defeats its purpose), but this exemption must be **written down** in the retention
   note and the DPIA, not assumed.
4. **Operator cross-tenant read is unminimised and unlogged.** An `operator` sees platform-wide
   audit data (P1-1 note). Two mitigations: (a) document the operator's need-to-know basis; (b)
   note that **reads of the audit log are themselves not audited** — there is no capture on
   `GET /api/v1/audit-log`. For a compliance log, "who read the audit trail" is often itself of
   interest. Flag as a follow-on (a read-access log is out of scope for this change but should
   be a tracked decision, not an accidental omission).

### ☐ P1-3 — [Concern 5, overlap] Resolve the capture-location contradiction across the specs

Covered under **P0-2 step 4** and in the sibling review's finding #1: `audit-trail-architecture.md`
§3.1 (capture in the **repository**, inside the txn) is correct and is what makes both atomicity
(AC11) *and* fail-closed hold; `audit-api-contract.md` §8's "inside the mutation handlers in
`adminController.js`" wording, taken literally, puts the write outside the transaction and turns
the posture fail-open. **Pick the repository location; correct the contract's §8 sentence** so the
build cannot implement the wrong one by reading the contract alone.

### ☐ P2-1 — [Concern 2] Tamper-resistance: three app-layer layers are good; name the residual (no storage-layer WORM)

**Verified (append-only at the application/engine layer).** Three independent layers, all
consistent with what the code will support:
- **No writer exists** except `append` (one `INSERT`); the module exports no update/delete
  (`audit-log-migration.md` §6.1, `audit-api-contract.md` §6) — mirrors `repository.js`
  exposing only `create`/`changeStatus`, never a `DELETE FROM user`.
- **Engine triggers** `trg_user_audit_log_no_update` / `_no_delete` `RAISE(ABORT …)` on any
  `UPDATE`/`DELETE` (`audit-log-migration.md` §4). Confirmed these will fire: the runner
  applies the file and the connection runs with triggers active (`apps/server/src/db.js:33-40`).
- **No write route** on the resource (`audit-api-contract.md` §1, §6) — 405 on any non-GET.

**Residual risks to state honestly (these are the "resistant" in tamper-*resistant*, not
tamper-*proof*):**
1. **Storage-layer access bypasses all three.** The triggers stop `UPDATE`/`DELETE` *through a
   SQL connection*. Anyone with filesystem access to `data/app.db` (or the WAL) can rewrite the
   SQLite file directly; there is no hash-chain, signature, or WORM medium. For a low-to-medium
   assurance bar this is acceptable; if the audit trail must be **tamper-evident against an
   insider with DB/host access**, recommend a lightweight **hash chain** (each row stores
   `prev_hash`/`row_hash` over its immutable fields) added as a future nullable column, and/or
   periodic export to an append-only external store. Flag, don't build.
2. **A migration can drop the triggers.** Append-only is only as strong as migration review —
   `0009_rollback` (`audit-log-migration.md` §5) `DROP TABLE`s the whole trail, and any future
   migration could drop the triggers then mutate. Keep the documented operational precondition
   (§5: never run `0009` against real history without an explicit security-owner sign-off) and
   treat any migration touching `user_audit_log` as security-sensitive review.
3. **`business_id` FK to `business(id)`** is safe *only because* `business` is soft-deleted,
   never hard-deleted (`audit-log-migration.md` §3.2). If a hard-delete of `business` is ever
   introduced, this FK could block an audit `INSERT` (turning a legitimate user mutation into a
   fail-closed 500) or orphan. Track alongside any future business hard-delete.

---

## Sign-off statement — residual risks

Reviewed the audit-trail **design** (architecture + migration + API contract) against the live
auth, user-repository, and migration-runner code. Subject to the checklist above — in
particular **P0-1** (structural redaction guard) and **P0-2** (fail-closed made loud-not-fragile,
capture inside the repository transaction) being implemented and tested — the design is
**sound and approvable for build**. The five mandated properties are, on the design:

1. **Admin-only read, reusing existing primitives** — *satisfied by design* (reuses
   `attachAuth` + per-resource auth module + capability-before-tenancy); conditional on P1-1's
   controller-gate-first wiring and a 401/403 test.
2. **Tamper-resistant / append-only, not modifiable via any endpoint** — *satisfied at the
   app/engine layer* (three layers, triggers will fire); residual: no storage-layer WORM /
   hash-chain (P2-1).
3. **No cleartext secrets in old→new capture** — *not yet structurally guaranteed*; plaintext
   is safe, but `password_hash` is reachable at the M1 capture site (`repository.js:28,51`).
   **P0-1 must land** to make this an invariant rather than a convention.
4. **PII / retention** — *minimisation is strong*; residual: **no bounded retention policy**
   (DPDP storage-limitation, base finding F-1) and unlogged operator cross-tenant reads (P1-2).
5. **Logging failures cannot silently break operations** — *the decision is **fail-closed***
   (endorsed): an audit-write failure fails the whole request loudly and rolls back the
   mutation, and **no committed mutation is ever left unaudited**. Residual: this requires
   `append` to be total for valid inputs and to never be wrapped in an error-swallowing catch
   (P0-2), and requires capture to live in the repository transaction, not the controller
   (P1-3).

**Top residual risks after remediation:** (a) tamper-evidence stops at the SQLite file boundary
— an actor with host/DB access is out of scope of the three layers (P2-1); (b) retention is
unbounded until a policy is set, keeping personal data indefinitely (P1-2); (c) audit-log reads
are themselves unaudited (P1-2). None blocks build; all should be tracked.

---

## STATUS

- **Proven (read/confirmed live 2026-07-30):** `apps/server/src/auth.js` (`attachAuth` re-derives
  from the live `user` row and drops non-active/missing; `resolveActor` rejects tampered/expired
  → 401; no default-open); `apps/server/src/db.js` (per-file migration transaction; `PRAGMA
  foreign_keys = ON`; triggers/FK in `0008` will be enforced); `apps/server/src/entities/users/`
  `adminController.js` (capability-before-tenancy, `serializeUser` excludes `password_hash`),
  `repository.js` (sole `user` writer; **`findById` selects `password_hash` at line 28**;
  `create` returns that row; `changeStatus` transactional, reads only `{id,business_id,role,
  status}`), `adminAuth.js` / `settings/auth.js` (per-resource auth-module pattern the audit
  gate reuses); `apps/server/src/app.js:100-175` (mount/dispatch point). Cross-read against the three
  target design docs and the sibling `docs/architecture/audit-security-privacy-review.md` and
  `docs/architecture/privacy-review.md`.
- **Unproven:** No audit-trail code, migration, endpoint, or test exists or was run in this
  task — this is a review of a design. The append-only triggers' `UPDATE`/`DELETE` rejection,
  the admin-gate 401/403 behaviour, atomicity/rollback (AC11), and the redaction guard are
  **design guarantees to be verified by the build's tests**, not results measured here.
- **Open questions:** (1) Retention period + lawful basis for the audit trail (DPDP
  storage-limitation) — unresolved, deferred by the specs, must be decided (P1-2). (2) Whether
  audit-log reads should themselves be logged (P1-2). (3) Whether the assurance bar requires
  tamper-*evidence* (hash-chain/WORM) beyond app-layer append-only (P2-1). (4) The specs'
  capture-location contradiction must be resolved to "repository, inside the transaction"
  before build (P0-2/P1-3).
</content>
</invoke>
