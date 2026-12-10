# Privacy / DPDP Review — Goal-Based Agent Builder

**Reviewer:** Privacy / DPDP Review agent (advisory)
**Date:** 2026-07-28
**Scope of review:** the *implemented* code and migrations in this repository as merged on `main` (auth/session, seed, agent engine, LLM reasoning layer, daily `.md` export, bulk import). This is **design and compliance guidance, not legal advice**, and no application behaviour was changed by this review — it is read-only advisory per the reviewer's role.
**Regulatory lens:** India's Digital Personal Data Protection Act, 2023 (DPDP). Under DPDP the Eko business is the *Data Fiduciary*; the micro-entrepreneurs are *Data Principals* who **never log in** (so the platform must exercise notice/consent/retention *on their behalf* — see `docs/architecture/security-privacy.md` §0).

> **Does this app handle personal data? YES.** It holds a rich store of personal data about micro-entrepreneurs (name, phone, email, location, tier, financial progress) plus staff login credentials. A DPIA is recommended before production (see §6).

---

## 1. Personal-data inventory

Fields are grouped by the person they describe. "Sensitivity" is a privacy judgement, not a DB type.

### 1.1 Micro-entrepreneur (the Data Principal being nudged) — `micro_entrepreneur` table (`db/migrations/0002_entities_goals.sql`)

| Field | Personal data? | Sensitivity | Purpose | Where stored | Where else it flows |
|---|---|---|---|---|---|
| `full_name` | Yes (identifier) | Medium | Address the person in nudges / review UI | SQLite `micro_entrepreneur.full_name` | **Daily `.md` export** (`renderEntrepreneurBlock`), review UI. **Not** sent to LLM. |
| `phone_e164` | Yes (contact) | High | Channel target for sms/whatsapp/call | `micro_entrepreneur.phone_e164` | Assembled into the export object as `contact` **but NOT rendered into the `.md`** (see §3, Positive P2). Not sent to LLM. |
| `email` | Yes (contact) | High | Channel target for email | `micro_entrepreneur.email` | Same as phone — assembled, not rendered. |
| `geo_state`, `geo_city` | Yes (location) | Medium | Segmentation, quiet-hours/timezone | `micro_entrepreneur.geo_*` | Dashboard segmentation only. Not in `.md`, not in LLM prompt. |
| `tier` | Derived/commercial | Low-Med | Segmentation | `micro_entrepreneur.tier` | Dashboard only. |
| `preferred_language`, `preferred_channel` | Behavioural pref | Low | Compose in the right language/channel | `micro_entrepreneur.*` | **Sent to LLM** (`policy` block), and to `.md`. |
| `whatsapp/sms/email/call_opt_in` | **Consent record** | High (consent) | Lawful-basis gate for each channel | `micro_entrepreneur.*_opt_in` | Consumed by the guardrail gate; never externalised. |
| `quiet_hours`, `tenure_start`, `status` | Yes (behavioural) | Low | Send-timing, lifecycle | `micro_entrepreneur.*` | Internal. |
| `external_ref` | Pseudonymous ID | Medium | Cross-system join key | everywhere | In `.md` (this is the intended join key to the Comms Platform). |
| `me_tag.tag` | Free-text label | Low-Med | Segmentation | `me_tag` | Dashboard. |
| financial progress (`progress_event.value`, `goal.target_value`, `progress_value`, `progress_pct`) | Yes (financial behaviour about a named person) | **High** | Goal tracking; the substance of every nudge | `goal`, `progress_event` | **Metrics sent to LLM** (`facts` block); numbers surface in `.md` nudge text (`what`/`why`). |
| `progress_event.note`, `import_batch_row.raw_row` | Potentially free-text PII | Medium | Audit / import staging | `progress_event.note`, `import_batch_row.raw_row` (raw JSON of the uploaded row) | Internal; see F-4 (retention). |

### 1.2 Staff users (Data Fiduciary's own operators/admins) — `user` table (`db/migrations/0006_users.sql`)

| Field | Personal data? | Sensitivity | Purpose | Where stored | Notes |
|---|---|---|---|---|---|
| `email` | Yes | Medium | Login identity | `user.email` (unique on `lower(email)`) | Login lookup only. |
| `password_hash` | Credential | **High** | Authentication | `user.password_hash` | scrypt, salted, never plaintext — good (§3 P4). |
| `created_by`/`updated_by`, `acknowledged_by`, `corrected_by`, `uploaded_by`, `owner_id` | Actor identity (staff `userId`) | Low | Audit trail | many tables | Opaque user ids, not names. |

### 1.3 Session token — `apps/server/src/auth.js`

Signed (HMAC-SHA256) cookie payload = `{ role, businessId, userId, iat, exp }`. **No name/email/phone in the token.** `HttpOnly`, `SameSite=Lax`, server-side `exp`. Good minimisation. (Gap: no `Secure` flag — see F-2.)

### 1.4 Government IDs / Aadhaar / PAN / bank / UPI / biometrics / device identifiers

**None are collected or stored as structured fields.** No column for Aadhaar, PAN, bank account, UPI VPA, IP address, or device id exists in any migration. One product *label* is `"AePS Cash-out"` / `"Aadhaar-enabled..."` in the seed (`tools/lib/seedData.js`) — this is a **product-name string, not a stored Aadhaar number**. Positive finding (P1). Caveat: `import_batch_row.raw_row` is free-form and could carry such IDs if a customer uploads them (see F-4).

---

## 2. Findings (with severity)

Severity: **High** = likely unlawful/leaky in production · **Medium** = should fix before go-live · **Low** = hygiene/defence-in-depth · **Positive** = a control done well.

| # | Severity | Finding |
|---|---|---|
| **F-1** | **High** | **`SESSION_SECRET` falls back to a hard-coded value.** `apps/server/src/config.js:29` returns `'dev-insecure-session-secret-change-me'` when unset; `apps/server/src/settings/secrets.js:25` uses the *same* string as the AES master-key fallback. If either env var is unset in a real deployment, session cookies are **forgeable** and the encrypted LLM-key store is decryptable by anyone with the source — a forged cookie can set any `businessId` and read another tenant's PII, defeating the deny-by-default tenancy. `npm run setup` writes a random `SESSION_SECRET`, but nothing *fails closed* if it doesn't. |
| **F-2** | Medium | **Session cookie lacks the `Secure` flag.** `apps/server/src/auth.js` sets `HttpOnly; SameSite=Lax; Max-Age=604800` but not `Secure`, so the session cookie can be sent over plain HTTP and captured in transit. `docs/architecture/security-privacy.md` §1.2 itself requires `Secure`. |
| **F-3** | Medium | **Unstructured error object logged to console with potential PII.** `apps/server/src/entities/products/routes.js:25` does `console.error('[entities/products] unexpected error', err)`. A thrown DB/validation error can embed field values (e.g. a `name`, an `external_ref`, or an offending row) in its message/stack, so PII may reach stdout/log aggregation. Low blast radius today (products carry little PII), but the pattern, if copied to `microEntrepreneurs`/`achievements` routes, would log names/phones. |
| **F-4** | Medium | **No retention / erasure mechanism, and `import_batch_row.raw_row` retains raw uploaded PII indefinitely.** No column, migration, job, or code path implements retention limits, purge, or DPDP erasure (§7 of DPDP). `import_batch_row.raw_row` stores the *verbatim* uploaded row as JSON (names, phones, and whatever else the customer's file contained, including free-text that could carry Aadhaar/PAN) and there is no TTL or scrubbing after commit. `deleted_at` columns exist (soft-delete) but soft-delete is not erasure. |
| **F-5** | Low-Med | **No notice/consent *record for staff-entered* data, and consent is per-channel only.** The `*_opt_in` flags are a good consent signal for *sending*, but there is no captured evidence of *notice given to the micro-entrepreneur at collection* (DPDP §5), and no consent-event ledger (timestamp, purpose, version) — only a current boolean. `docs/architecture/security-privacy.md` flags a consent-event ledger as "RECOMMENDED (new work)"; it remains unbuilt. |
| **F-6** | Low | **Third-party/cross-border transfer of personal data via the LLM provider is possible but currently minimised.** When a business_admin selects the Anthropic API or OpenRouter provider (Settings), the plan prompt (`apps/server/src/agent/reasoning/providers/prompt.js`) is sent to that external, likely-overseas service. Today the prompt contains **no direct identifiers** (see P3) — only metrics, language, channel, and prior `why` text. Residual risk: the free-text `why`/`instruction`/operator directives *could* be authored to contain a name, and financial metrics about a (pseudonymous) person still leave the country. This needs a transfer assessment and a note in the customer contract, not a code fix. |
| **F-7** | Low | **Seed ships demo PII and default passwords.** `tools/lib/seedData.js` creates real-looking names/phones (`Rekha Sharma`, `+919812345001`) and fixed default passwords (`ChangeMe!Sample2026`, `ChangeMe!Operator2026`). Acceptable for a demo, but the seed must never run against production, and the default admin password must be force-rotated on first real login. |

### Positive findings (controls done well — keep these)

- **P1 — No sensitive government/financial identifiers are collected.** No Aadhaar/PAN/bank/UPI/biometric/device columns exist. Strong data minimisation at the schema level.
- **P2 — The daily `.md` export minimises contact PII.** `assembleDailyPlan` computes a `contact` (phone/email) but `renderNudgeBlock` (`apps/server/src/bulk/dailyPlanExport.js`) **never writes it into the `.md`** — the export carries only `full_name` + `external_ref`, leaving the Comms Platform to resolve the actual phone/email from the join key. This deliberately keeps the boundary artifact from being a phone-number dump.
- **P3 — The LLM never receives direct identifiers.** `prompt.js` `userMessage()` sends only `facts` (metrics), `policy` (channel/language), and `history` (prior channel/`why`). No `full_name`, `phone_e164`, or `email` is ever placed in a prompt. This is exactly the "no PII in the model context" property `docs/architecture/security-privacy.md` §1.5 asks for.
- **P4 — Credentials are handled correctly.** scrypt (N=16384), per-password salt, constant-time verify, dummy-hash timing equalisation, byte-identical 401 to prevent email enumeration, never logged/echoed (`password.js`, `controller.js`).
- **P5 — Deny-by-default tenancy is real.** No valid session ⇒ no actor attached ⇒ 401; `businessId` is read from the signed session, never request input (`controller.js` invariant); `business_admin` with NULL `business_id` throws rather than widening scope. This is the core privacy control against cross-tenant PII exposure.
- **P6 — LLM API keys are encrypted at rest** (AES-256-GCM, `secrets.js`) and never logged — subject to F-1's shared-fallback caveat.

---

## 3. Concrete recommendations

Ordered by priority. These are advisory for the owning tracks; the reviewer did **not** change application code.

1. **(F-1, do first) Fail closed on a missing secret in production.** In `config.js`, if `NODE_ENV === 'production'` (or a `FACTORY_ENV` marker) and `SESSION_SECRET`/`APP_SECRET` are unset, **throw at boot** instead of returning the dev default. Keep the dev fallback only for local runs. This turns a silent tenancy-bypass into a loud startup failure.
2. **(F-2) Add `Secure` to the session and logout cookies** (`apps/server/src/auth.js`), gated on production so local HTTP dev still works. One-line change: append `; Secure` when not in dev.
3. **(F-3) Never log raw error objects on PII-bearing routes.** Log `err.message`/`err.code` and a stable request id, not the whole `err`, and scrub before logging. Apply the same rule preemptively to the `microEntrepreneurs`/`achievements`/`goals` route error handlers.
4. **(F-4) Add a retention & erasure story.** (a) Define a retention period per entity in `docs/architecture/data-model.md`; (b) add a purge/anonymise job for `import_batch_row.raw_row` after a batch commits (it is staging data, not a system of record); (c) implement a DPDP §12/§13 erasure path that hard-deletes or irreversibly anonymises a micro-entrepreneur on request, including their `progress_event.note` free-text. Land as a new numbered migration + job, never inline DDL.
5. **(F-5) Add a consent/notice-event ledger.** A small append-only table `consent_event(business_id, micro_entrepreneur_id, channel, action, purpose, source, occurred_at, actor)` so each opt-in/opt-out is timestamped and auditable, and record that notice was given at collection. This is the DPDP-defensible upgrade from a mutable boolean.
6. **(F-6) Document the LLM transfer and constrain free-text.** Add a data-transfer note to the customer contract/notice covering the selected provider and its region; add a lightweight PII-scrub/lint on `instruction`/operator-directive free-text before it enters the prompt so a stray name can't leak. Prefer providers with a no-training / zero-retention data policy, and record that choice.
7. **(F-7) Guard the seed and force password rotation.** Make `tools/seed.js` refuse to run when non-seed business rows exist (it already detects `skip` mode — keep that), and require a password change on the seeded admin's first login before production use.
8. **(Process) Maintain a Record of Processing Activities (RoPA)** derived from §1 of this doc, and re-run this review whenever a migration adds a column to `micro_entrepreneur`, `progress_event`, or `import_batch_row`.

---

## 4. Where personal data is logged / put in prompts / shared — summary answers to the mandated flags

- **Personal data written to logs/console?** One instance: `console.error(... , err)` on the products route (F-3) — low today but a pattern to correct. Server startup log (`index.js:15`) prints only a URL — no PII. Credentials and secrets are explicitly never logged (P4, P6).
- **Personal data placed in prompts sent to AI?** **No direct identifiers.** Only metrics/channel/language/prior-`why` (P3). Residual free-text risk in operator directives (F-6).
- **Over-collection beyond stated purpose?** Not observed at the schema level — the model is lean and no sensitive IDs are collected (P1). `raw_row` is the one place unbounded data can enter (F-4).
- **Missing consent/notice?** Per-channel send-consent exists; *collection notice* and a consent-event audit trail are missing (F-5).
- **Unencrypted sensitive storage?** The SQLite DB (`data/app.db`) stores names/phones/emails **in the clear** at the DB-file level (field-level encryption is not implemented; `docs/architecture/security-privacy.md` lists it as RECOMMENDED/new work). Passwords and LLM keys *are* protected. Recommend OS/disk-level encryption for the DB volume and restricted file permissions, plus field-level encryption for `phone_e164`/`email` if the threat model warrants.
- **Cross-border / third-party sharing?** Two boundaries: (a) the daily `.md` handed to the **Comms Platform** (intended, minimised — P2); (b) the **LLM provider** when a real API provider is selected (F-6). Both need contractual/notice coverage.

---

## 5. Data-flow at a glance

```
micro-entrepreneur PII (name, phone, email, location, financials)
      │  (staff-entered or bulk import → import_batch_row.raw_row = verbatim, retained: F-4)
      ▼
   SQLite data/app.db  ── cleartext at DB level (F-4/unencrypted note) ── tenant-scoped by business_id (P5)
      │
      ├──► Agent planner ──► LLM prompt: metrics + channel + language ONLY, no name/phone/email (P3)
      │                        └─► external provider if selected (cross-border: F-6)
      │
      └──► Daily .md export: full_name + external_ref + nudge text; NO raw phone/email (P2)
                 └─► handed to Comms Platform (third-party boundary; intended)
```

---

## 6. Is a DPIA needed?

**Yes — a DPIA (Data Protection Impact Assessment) is recommended before production**, for these reasons:
1. The platform performs **systematic, large-scale processing of personal + financial-behaviour data about individuals who cannot exercise their own rights** (they have no login) — a classic high-risk trigger.
2. It drives **automated/AI-assisted decisioning** (which person to nudge, how, why) that materially targets those individuals.
3. It involves a **third-party AI processor and a cross-boundary hand-off** to a separate Comms Platform.
4. Open items F-1 (secret fallback → potential cross-tenant PII exposure), F-4 (no retention/erasure), and F-5 (no consent-event/notice trail) are exactly the risks a DPIA exists to surface and close.

The DPIA should ratify the retention schedule (F-4), the consent/notice model (F-5), the LLM transfer basis (F-6), and the residual "cleartext DB" decision, and record the tenancy control (P5) as the primary safeguard.

---

## 7. Honesty note

This is **design and compliance guidance, not legal advice**, and reflects the code as read on 2026-07-28. The reviewer ran **no** automated scanner and executed **no** application code; findings come from reading the source and migrations. Nothing here was fixed — every item in §3 is a recommendation for the owning track and/or the customer's legal/DPO function. Consult qualified counsel and your DPO before relying on any of this for a DPDP filing.
