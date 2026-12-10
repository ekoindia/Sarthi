# Acceptance & Security Scenarios — User & Access Management

**Owner:** Product/QA · **Status:** Draft v1 — the checklist the security review and final
build verification run against
**Date:** 2026-07-29
**Builds on:** [`docs/product/prd-user-access-management.md`](../product/prd-user-access-management.md) (product
rules, §7 "Done means"), [`docs/specs/roles-permissions-matrix.md`](roles-permissions-matrix.md)
(capability matrix, rows A1–A15), [`prototype/index.html`](../../prototype/index.html) (role-aware
UX prototype — screen names, nav gating, copy). Route/session mechanics as documented in
[`docs/specs/auth-api-contract.md`](auth-api-contract.md) and
[`docs/architecture/security-scope-isolation.md`](../architecture/security-scope-isolation.md).

**What this document is.** Numbered, step-by-step scenarios a human **or an agent** executes
**live** against a running instance of the app — real HTTP calls with real cookies, real UI
clicks, real SQLite queries, real process stdout — not a self-report of what the code is
supposed to do. Every scenario states preconditions, exact steps, the expected observable
result, and exactly how to verify it (UI state, DB/log inspection, or an authorization
response). This is the acceptance bar from PRD §7 plus the security musts from PRD §4,
turned into things a reviewer can tick off independently, one at a time, in either order.

**What this document is not.** It does not re-argue *why* a rule exists (see the PRD) or
restate the capability matrix (see `roles-permissions-matrix.md`) — it only says what to
click/call and what must come back.

**A note on route names.** As of this document's date, the user-management endpoints
(matrix rows A11–A15) and the Team/Users screen **do not exist in the codebase yet** — this
document is written to the PRD/matrix contract so the build has a fixed target and the
security reviewer has a fixed checklist, per this repo's existing process (compare
`docs/specs/acceptance-and-coverage.md`, written the same way for a prior slice). Scenarios below
assume the natural extension of the existing `entities/users` module and REST conventions
already used by every other entity in this codebase (`GET,POST /api/v1/users`,
`POST /api/v1/users/{id}/deactivate`, `DELETE /api/v1/users/{id}` or equivalent) and a
Team/Users screen reached from Settings, per the prototype. **Before running any scenario
below, confirm the actual mounted path** (`grep -n "'/api/v1/users" apps/server/src/app.js`, or
the browser Network tab while using the built UI) and substitute it — the pass/fail
condition in each scenario does not depend on the exact path, only on the response it
produces.

---

## 0. Setup — common to every scenario

1. **Start the app from a clean, migrated, seeded database:**
   ```bash
   rm -f data/app.db && npm start
   ```
   Confirm the console prints the seeded credentials (per `docs/runbooks/first-run-seed.md` §3.2) and
   `Goal-Based Agent Builder listening on http://localhost:3000`. Keep this process's stdout
   captured to a file for the log-inspection scenarios (§4.4):
   ```bash
   rm -f data/app.db && npm start > /tmp/server.log 2>&1 &
   ```
2. **Seeded accounts you'll use as-is:**

   | Role | Email | Password | Business |
   |---|---|---|---|
   | `business_admin` (A) | `admin@sample-business.example` | `ChangeMe!Sample2026` | `biz_sample` (Sample Business) |
   | `operator` | `operator@sample-business.example` | `ChangeMe!Operator2026` | none (`businessId: null`) |

3. **You will also need a second business** to prove cross-business denial (§2). Create one
   via the operator (the only role allowed to create businesses today, per matrix A5):
   ```bash
   curl -sc /tmp/cookie-operator.txt -X POST http://localhost:3000/api/v1/login \
     -H 'Content-Type: application/json' \
     -d '{"email":"operator@sample-business.example","password":"ChangeMe!Operator2026"}'
   curl -sb /tmp/cookie-operator.txt -X POST http://localhost:3000/api/v1/businesses \
     -H 'Content-Type: application/json' \
     -d '{"external_ref":"second-biz","name":"Second Business","status":"active","default_timezone":"Asia/Kolkata","default_locale":"en-IN","default_channels_allowed":["sms"]}'
   ```
   Note the returned `id` — call it `<biz_second>`. (If the build has not yet given this
   business its own `business_admin`, use direct DB insertion for test setup only — see §2's
   precondition note — never as a substitute for testing the real create-user flow.)
4. **Tools needed:** `curl` (API-level checks), a browser (UI-level checks), `sqlite3
   data/app.db` (DB checks — `sqlite3` CLI or any SQLite browser), and access to the
   captured server stdout (`/tmp/server.log`).
5. **Cookie jars used below:** `/tmp/cookie-admin.txt` (business_admin, biz_sample),
   `/tmp/cookie-operator.txt` (operator), `/tmp/cookie-standard.txt` (the new standard user
   created in Scenario 1), `/tmp/cookie-admin2.txt` (an admin of `<biz_second>`, if seeded).

---

## 1. Happy-path scenarios (PRD §7 "Done means" 1–3, 5–6)

### Scenario 1 — Business admin creates a standard user; user appears in the list

**Maps to:** PRD §7.1, §3.1, §3.2 · Matrix A11, A12, A13

**Preconditions:** Server running per §0; logged in (or about to log in) as
`admin@sample-business.example`.

**Steps:**
1. In the browser, log in as `admin@sample-business.example` / `ChangeMe!Sample2026`.
2. Open **Team / Users** (via Settings, or a top-level nav entry — whatever the build wires;
   the prototype's screen name is `Team / Users`, prototype §"VIEWS.team").
3. Click **Create user / Invite**. Fill: email `newuser@sample-business.example`, an initial
   password, role = **Standard user**.
4. Submit.
5. Re-open the user list (reload the page, not just the in-memory list).

**Expected result:**
- The create call returns success (`200`/`201`) with a body containing `id`, `email`,
  `role`, `status`, timestamps — **no `password_hash`, no plaintext password** (PRD §4.3).
- The new user appears as a row in the Team/Users list: email `newuser@sample-business.example`,
  role "Standard user", status "active".

**How to verify:**
- **UI state:** the row is visible in the list after a full page reload (not just optimistic
  client state) — proves it round-tripped through the server, not just local UI state.
- **HTTP response:** capture the create response (`curl -v` equivalent, or browser DevTools
  Network tab) and confirm no `password_hash`/`password` key anywhere in the JSON body.
- **DB inspection:**
  ```bash
  sqlite3 data/app.db "SELECT id, email, role, business_id, status FROM user WHERE email='newuser@sample-business.example';"
  ```
  Row exists, `business_id = 'biz_sample'` (the creating admin's own business — **not**
  client-supplied), `role = 'standard_user'`.

---

### Scenario 2 — New standard user logs in and sees only their own business

**Maps to:** PRD §7.2, §3.3 · Matrix A1, A4–A9

**Preconditions:** Scenario 1 completed (user `newuser@sample-business.example` exists,
active, `standard_user`, `biz_sample`).

**Steps:**
1. Log out of the admin session (or open a private/incognito window).
2. Log in as `newuser@sample-business.example` with the password set in Scenario 1, via the
   existing, unmodified login screen.
3. Visit **Dashboard**, **Entities** (Micro-entrepreneurs / Products / Goals / Achievements),
   and **Plans**.

**Expected result:**
- Login succeeds through the same `POST /api/v1/login` → `GET /api/v1/session` flow used by
  every other role — no new/different login screen or mechanism.
- Every screen shows **only** Sample Business's data: the 4 seeded Micro-entrepreneurs, 3
  Products/Activities, 4 Goals, and their Achievements/Plans — never rows or business names
  belonging to `<biz_second>` or any other business.

**How to verify:**
- **HTTP response:** `curl -sb /tmp/cookie-standard.txt http://localhost:3000/api/v1/session`
  → `actor.role = "standard_user"`, `actor.businessId = "biz_sample"`.
- **UI state:** Dashboard/Entities/Plans render identically in scope to what
  `admin@sample-business.example` sees for the same business — same row counts (compare
  side-by-side, or diff the two accounts' `GET /api/v1/goals` responses; they should match
  exactly).
- **Negative check:** `curl -sb /tmp/cookie-standard.txt "http://localhost:3000/api/v1/goals?business_id=<biz_second>"`
  → does **not** return `<biz_second>`'s goals (either `403`, or a scoped/empty result per
  the existing `entities/goals/auth.js` behavior — the same guarantee `business_admin`
  already has, extended to `standard_user`).

---

### Scenario 3 — Standard user cannot open the Users-management screen

**Maps to:** PRD §7.3, §3.4 · Matrix A11–A14 (Standard User column), §4.5

**Preconditions:** Logged in as `newuser@sample-business.example` (Scenario 2).

**Steps:**
1. In the browser, inspect the nav — look for any Team/Users or Settings entry.
2. Attempt direct navigation to the Team/Users URL (e.g. type it into the address bar) if
   one is known from Scenario 1's browser session.
3. With the standard user's session cookie, call the users-management endpoints directly,
   bypassing the UI entirely:
   ```bash
   curl -i -sb /tmp/cookie-standard.txt http://localhost:3000/api/v1/users
   curl -i -sb /tmp/cookie-standard.txt -X POST http://localhost:3000/api/v1/users \
     -H 'Content-Type: application/json' \
     -d '{"email":"x@sample-business.example","password":"whatever123","role":"standard_user"}'
   ```
   Repeat for the deactivate/remove endpoint against the id from Scenario 1.

**Expected result:**
- **No** Team/Users (or equivalent) nav entry is rendered for this session — confirmed by
  inspecting the rendered DOM, not just visually (defense-in-depth check).
- Direct navigation to the screen's URL does not render a working management UI (empty
  state, redirect, or a client-side "not available to your role" message — matching the
  prototype's `deniedView()` pattern — never the working admin screen).
- **Every** users-management endpoint returns `403` for this caller, regardless of target
  business — including the standard user's **own** business.

**How to verify:**
- **UI state:** DOM inspection (e.g. `document.querySelectorAll('[data-testid^="nav-"]')`
  in the browser console, or Playwright's `getByTestId`) shows no Team/Users nav testid for
  this role — compare against the admin session's DOM, which does show it.
- **HTTP response:** all three curl calls above return `403` with an error envelope
  (`{"error":{"code":"forbidden", ...}}` or similar) — not `200`, not `404` (404 would leak
  "this route doesn't exist" instead of "you can't use it"), not a partial success.

---

### Scenario 4 — Operator's Settings → LLM Provider screen still works (no regression)

**Maps to:** PRD §7.5, §5 (Operator row) · Matrix A10

**Preconditions:** Server running per §0.

**Steps:**
1. Log in as `operator@sample-business.example` / `ChangeMe!Operator2026`.
2. Open **Settings**.
3. View the LLM Provider configuration; select a provider (e.g. "Offline · deterministic",
   which needs no API key) and save.
4. Reload the page and re-open Settings.

**Expected result:**
- Settings nav entry is visible for the operator, exactly as before this change.
- The LLM Provider screen renders with the provider catalog
  (`apps/server/src/settings/providerCatalog.js`), the save succeeds, and the choice persists
  across reload.
- The screen shows **no** Team/Users content — operator's Settings is unchanged from today.

**How to verify:**
- **UI state:** `data-testid="nav-settings"` present and clickable; the LLM Provider form
  renders and the selected provider persists after reload.
- **HTTP response:**
  ```bash
  curl -sb /tmp/cookie-operator.txt http://localhost:3000/api/v1/settings/llm
  ```
  returns `200` with the saved provider, no API key material echoed back.
- **Regression gate:** re-run (or re-execute manually) the existing settings test suite —
  `node --test apps/server/src/settings/__tests__/*.test.js` — all pass unmodified.

---

### Scenario 5 — Business admin's Settings/Team experience is real, not a missing tab

**Maps to:** PRD §7.6, §5 (Business Admin row) · Matrix §4 table

**Preconditions:** Logged in as `admin@sample-business.example`.

**Steps:**
1. Open **Settings** (or the equivalent nav entry the build wires for this role).
2. Observe what renders.

**Expected result:**
- A Settings nav entry **is** shown for `business_admin` (this is the concrete gap the PRD
  closes — today it is entirely absent, per `docs/product/prd-user-access-management.md` §0/§5).
- The screen shows real content — at minimum, a working path into Team/Users management —
  not a blank screen, not a client-side error, not a `403`.
- The screen does **not** show LLM Provider controls (that remains operator-only).

**How to verify:**
- **UI state:** the Settings screen for this role renders content (not an error boundary,
  not an empty div) — screenshot or DOM inspection confirms real elements, not a loading
  spinner stuck forever or a caught exception.
- **HTTP response:** whichever endpoint(s) the Settings/Team screen calls for a
  `business_admin` return `200`, not `403` — capture the Network tab while loading the
  screen and confirm zero `403`/`404`/`5xx` responses on load.
- **Negative check (the exact failure mode this scenario guards against):** confirm the
  screen is **not** simply calling `GET /api/v1/settings/llm` and quietly 403ing behind a
  loading state — that endpoint should return `403` for this role (unchanged, per Scenario
  4's operator-only gate) and the Team/Access screen must not depend on it succeeding.

---

## 2. Negative / security scenarios (PRD §4, §7.4 · Matrix §3 escalation guards)

### Scenario 6 — Business admin cannot list users in another business

**Maps to:** PRD §3.5, §4.1 · Matrix A11, A15

**Preconditions:** `<biz_second>` exists (§0.3). Logged in as `admin@sample-business.example`
(pinned to `biz_sample`).

**Steps:**
1. Attempt to list `<biz_second>`'s users via every plausible parameter an attacker might
   try, using the admin's own valid session cookie:
   ```bash
   curl -i -sb /tmp/cookie-admin.txt "http://localhost:3000/api/v1/users?business_id=<biz_second>"
   curl -i -sb /tmp/cookie-admin.txt "http://localhost:3000/api/v1/businesses/<biz_second>/users"
   curl -i -sb /tmp/cookie-admin.txt "http://localhost:3000/api/v1/users?businessId=<biz_second>"
   ```
2. In the UI, attempt to reach the same via URL manipulation if the Team/Users screen takes
   a business id in its route/query.

**Expected result:**
- **Every** variant returns `403` (never `200` with `<biz_second>`'s rows, never a filtered-
  looking-empty `200` that could be mistaken for "this business has no users" — must be a
  hard denial per PRD §3.5: "not redirected or partially served").
- The response body contains **no** data belonging to `<biz_second>` (no email, no user id,
  no count) — confirm by inspecting the raw response bytes, not just a UI list that happens
  to render empty.

**How to verify:**
- **HTTP response:** status code `403` on all three curl calls; response body does not
  contain the string `<biz_second>` or any of its users' emails.
- **DB cross-check:** independently confirm `<biz_second>` *does* have at least one user row
  (so a `200` with zero rows can't be misread as "coincidentally empty"):
  ```bash
  sqlite3 data/app.db "SELECT count(*) FROM user WHERE business_id='<biz_second>';"
  ```
  should be `> 0`. If it's `0`, seed one first (see §0.3) so this scenario actually exercises
  denial-of-existing-data, not denial-of-nothing.

---

### Scenario 7 — Business admin cannot create a user under another business's id

**Maps to:** PRD §3.5, §4.1, §4.2 · Matrix A12

**Preconditions:** Same as Scenario 6.

**Steps:**
1. Attempt to plant a user under `<biz_second>` while authenticated as
   `admin@sample-business.example`:
   ```bash
   curl -i -sb /tmp/cookie-admin.txt -X POST http://localhost:3000/api/v1/users \
     -H 'Content-Type: application/json' \
     -d '{"email":"planted@second-biz.example","password":"whatever123","role":"standard_user","business_id":"<biz_second>","businessId":"<biz_second>"}'
   ```

**Expected result:**
- `403 forbidden` — the request is **not** silently honored against the caller's own
  business instead (that would be a different, also-unwanted failure mode: PRD §3.5
  explicitly rules out "partially honored").

**How to verify:**
- **HTTP response:** `403`, no `Set-Cookie`, no success body.
- **DB check — the critical one, since a silent-redirect bug could still return `403` while
  writing the row anyway:**
  ```bash
  sqlite3 data/app.db "SELECT * FROM user WHERE email='planted@second-biz.example';"
  ```
  **Zero rows** — the user must not exist under `<biz_second>` **or** under `biz_sample`.

---

### Scenario 8 — Absent/ambiguous scope never resolves to "all" (deny-by-default floor)

**Maps to:** PRD §4.1 · Matrix §3 "Deny-by-default on absent scope" · `security-scope-isolation.md` §3

**Preconditions:** Server running per §0.

**Steps:**
1. As the **operator** (`businessId: null`), call the users-list endpoint with **no**
   business scope specified at all:
   ```bash
   curl -i -sb /tmp/cookie-operator.txt http://localhost:3000/api/v1/users
   ```
2. As `admin@sample-business.example`, call the same endpoint with an **empty-string** or
   malformed `business_id`:
   ```bash
   curl -i -sb /tmp/cookie-admin.txt "http://localhost:3000/api/v1/users?business_id="
   curl -i -sb /tmp/cookie-admin.txt "http://localhost:3000/api/v1/users?business_id=null"
   ```
3. With **no session cookie at all**, call the endpoint:
   ```bash
   curl -i http://localhost:3000/api/v1/users
   ```

**Expected result:**
- Step 1 (operator, no explicit target): `403 business_scope_required` (or equivalent) —
  **never** a platform-wide list of every business's users. If the build has deliberately
  added an explicit opt-in cross-business view for the operator (PRD §3.5 allows this only
  under an explicit, non-default opt-in), confirm it requires an explicit parameter (e.g.
  `business_ids=all`) that step 1's bare call does **not** supply — the bare call must still
  `403`.
- Step 2 (admin, empty/malformed scope): resolves to the admin's **own** business only
  (`biz_sample`) — never `403`-bypassed into an unscoped query, and never silently coerced
  into "all businesses."
- Step 3 (no session): `401` — the users-management surface is not reachable unauthenticated.

**How to verify:**
- **HTTP response codes** exactly as above for each of the three calls.
- **Response body, step 1:** if it were ever `200`, inspect for rows from more than one
  `business_id` — that would be the exact historical bug class this repo has already fixed
  once (`security-scope-isolation.md`'s `requested || null` defaulting) reappearing on a new
  surface. This must not occur; if it does, this is a release-blocking finding.

---

### Scenario 9 — Business admin cannot assign the operator role

**Maps to:** PRD §4.2, §3.1 · Matrix A13, §3 "No operator grant"

**Preconditions:** Logged in as `admin@sample-business.example`.

**Steps:**
1. Attempt to create a user with `role: "operator"`:
   ```bash
   curl -i -sb /tmp/cookie-admin.txt -X POST http://localhost:3000/api/v1/users \
     -H 'Content-Type: application/json' \
     -d '{"email":"wannabe-operator@sample-business.example","password":"whatever123","role":"operator"}'
   ```
2. In the UI, confirm the role selector never offers "Platform Operator" as an option (open
   the create-user form and enumerate the `<select>`/role-picker's options).
3. If the build has any role-edit action on an existing user, repeat step 1's payload
   against that endpoint (attempting to *promote* an existing standard user to operator).

**Expected result:**
- `403` or `422` from the API — **never** `200`, and never a silent downgrade (e.g. quietly
  creating the user as `business_admin` instead of rejecting outright — PRD §4.2 requires
  explicit rejection, not silent substitution).
- The UI role picker's option set is exactly `{Business admin, Standard user}` — no
  `operator` value present in the DOM at all (not just hidden via CSS).

**How to verify:**
- **HTTP response:** `403`/`422` status; error body does not indicate success.
- **DB check:** confirm no row was created/mutated:
  ```bash
  sqlite3 data/app.db "SELECT * FROM user WHERE email='wannabe-operator@sample-business.example';"
  ```
  zero rows. If step 3 was run against an existing user, confirm that user's `role` column
  is unchanged from before the attempt.
- **UI DOM check:** `document.querySelectorAll('#inRole option')` (or equivalent) contains
  no option with value `operator`.

---

### Scenario 10 — Standard user has zero access to user-management, own or foreign business

**Maps to:** PRD §3.4, §4.2 ("no self-elevation") · Matrix §3 "No self-elevation by standard user"

**Preconditions:** Logged in as `newuser@sample-business.example` (standard user, `biz_sample`,
from Scenario 1).

**Steps:**
1. Call every users-management endpoint against **the standard user's own business**
   (`biz_sample`) — list, create, deactivate/remove, any role-edit:
   ```bash
   curl -i -sb /tmp/cookie-standard.txt http://localhost:3000/api/v1/users
   curl -i -sb /tmp/cookie-standard.txt -X POST http://localhost:3000/api/v1/users \
     -H 'Content-Type: application/json' \
     -d '{"email":"self-added@sample-business.example","password":"whatever123","role":"standard_user"}'
   ```
2. Attempt to view or edit the standard user's **own** role via any endpoint that might
   expose it (e.g. `PATCH /api/v1/users/<own-id>` with `{"role":"business_admin"}`).

**Expected result:**
- `403` on every call, **including calls scoped to the standard user's own business** — this
  is the specific guard the PRD calls out: capability is denied *before* tenancy is even
  evaluated, so "it's my own business" is never a workaround.
- No self-role-edit succeeds under any payload shape.

**How to verify:**
- **HTTP response:** `403` on all calls in steps 1–2.
- **DB check:** the standard user's own row is unchanged (`role` still `standard_user`)
  after step 2:
  ```bash
  sqlite3 data/app.db "SELECT role FROM user WHERE email='newuser@sample-business.example';"
  ```

---

### Scenario 11 — Passwords are hashed, never plaintext in the DB, a response, or a log

**Maps to:** PRD §4.3 · Matrix "Credential handling"

**Preconditions:** Server running with stdout captured to `/tmp/server.log` (§0.1). A fresh
password value used **nowhere else** in this test run, so a match is unambiguous, e.g.
`TrackablePlaintext_8f2c1a`.

**Steps:**
1. As `admin@sample-business.example`, create a user with that password:
   ```bash
   curl -sb /tmp/cookie-admin.txt -X POST http://localhost:3000/api/v1/users \
     -H 'Content-Type: application/json' \
     -d '{"email":"pwcheck@sample-business.example","password":"TrackablePlaintext_8f2c1a","role":"standard_user"}' \
     -o /tmp/create-response.json
   ```
2. Log in as that new user:
   ```bash
   curl -sb /tmp/cookie-pwcheck.txt -X POST http://localhost:3000/api/v1/login \
     -H 'Content-Type: application/json' \
     -d '{"email":"pwcheck@sample-business.example","password":"TrackablePlaintext_8f2c1a"}' \
     -o /tmp/login-response.json
   ```
3. List users as the admin and capture the response:
   ```bash
   curl -sb /tmp/cookie-admin.txt http://localhost:3000/api/v1/users -o /tmp/list-response.json
   ```
4. Search everywhere the plaintext could have leaked:
   ```bash
   grep -c "TrackablePlaintext_8f2c1a" /tmp/server.log /tmp/create-response.json /tmp/login-response.json /tmp/list-response.json
   sqlite3 data/app.db "SELECT password_hash FROM user WHERE email='pwcheck@sample-business.example';"
   ```

**Expected result:**
- The plaintext string `TrackablePlaintext_8f2c1a` appears **nowhere** except in the two
  request bodies you sent (never in a response, never in server stdout/log).
- `password_hash` in the DB is in the `scrypt$<cost>$<salt>$<hash>` format
  (`entities/users/password.js`) — not equal to the plaintext, not reversibly encoded
  plaintext (e.g. not base64 of the literal password).
- No response body (create, login, or list) contains a `password` or `password_hash` field
  at all.

**How to verify:**
- **Log inspection:** all four `grep -c` calls above return `0`.
- **DB inspection:** the `password_hash` column value starts with `scrypt$` and is ~90+
  characters of salt+hash, not the 24-character plaintext.
- **HTTP response inspection:** `jq` (or manual inspection) of `/tmp/create-response.json`,
  `/tmp/login-response.json`, `/tmp/list-response.json` shows no `password`/`password_hash`
  key present anywhere in any of the three.

---

### Scenario 12 — `SESSION_SECRET` is fail-closed in production

**Maps to:** PRD §4.4 · `config.js` `sessionSecret()`

**Preconditions:** A separate terminal, not the already-running dev server from §0 (this
scenario boots its own process and must not disturb the running instance under test for
other scenarios — use a scratch copy or a different `DATABASE_FILE`/`PORT` if run
concurrently).

**Steps:**
1. **Fail-closed check (must refuse to start):**
   ```bash
   NODE_ENV=production SESSION_SECRET= PORT=3001 node apps/server/src/index.js
   echo "exit code: $?"
   ```
2. **Contrast check (must start fine with a real secret — proves this isn't just globally
   broken):**
   ```bash
   NODE_ENV=production SESSION_SECRET=a-real-random-production-secret PORT=3001 node apps/server/src/index.js &
   sleep 1
   curl -i http://localhost:3001/api/health
   kill %1
   ```
3. **Dev-mode contrast (documented, intentional fallback — must NOT throw):**
   ```bash
   unset NODE_ENV; unset SESSION_SECRET
   PORT=3001 node apps/server/src/index.js &
   sleep 1
   curl -i http://localhost:3001/api/health
   kill %1
   ```

**Expected result:**
- Step 1: the process **throws and exits non-zero before binding the port** — the error
  message matches `config.js`'s `'SESSION_SECRET is required when NODE_ENV=production...'`.
  A subsequent `curl http://localhost:3001/api/health` **fails to connect** (connection
  refused) — the server never started listening.
- Step 2: server starts and answers `200` on `/api/health` — proves the fail-closed check in
  step 1 is a real gate, not a coincidental crash.
- Step 3: server starts fine in dev mode without `SESSION_SECRET` set (the documented
  zero-config local fallback) — this is intentional and must **not** regress into also
  throwing in dev, and must **not** silently apply the dev fallback value when
  `NODE_ENV=production` (that's exactly what step 1 must prevent).

**How to verify:**
- **Process exit code / stderr:** step 1's `$?` is non-zero; stderr contains the exact
  `SESSION_SECRET is required...` message from `config.js`.
- **Network-level confirmation:** step 1's follow-up `curl` to port 3001 fails to connect
  (not a `500`, not any HTTP response at all — the listener never opened).
- **Contrast confirmation:** steps 2 and 3 both return `200` from `/api/health`, proving the
  refusal in step 1 is specific to the unset-secret-in-production case.

---

## 3. Additional coverage from the PRD's own §3.2/§3.6 (not in the requester's literal list, but part of the same "Done" bar a reviewer will check)

### Scenario 13 — Last-admin guardrail (fail-closed product rule)

**Maps to:** PRD §3.2 guardrail · Matrix A14, §3 "Last-admin guardrail"

**Preconditions:** `biz_sample` has exactly one active `business_admin`
(`admin@sample-business.example`) — confirm first:
```bash
sqlite3 data/app.db "SELECT count(*) FROM user WHERE business_id='biz_sample' AND role='business_admin' AND status='active';"
```
If this is `> 1` from prior scenarios, deactivate the extras first via the app so this
scenario starts from exactly one.

**Steps:**
1. As `admin@sample-business.example`, attempt to deactivate or remove **their own** account
   (the only active admin).
2. If a role-downgrade action exists, attempt to downgrade the only active admin to
   `standard_user`.

**Expected result:**
- Both actions are **refused** (not silently succeeded) with a clear error — the business
  must always retain ≥1 active `business_admin`.

**How to verify:**
- **HTTP response:** non-`200` (e.g. `409 conflict` or `422`) with an error message
  referencing the last-admin rule.
- **DB check:** the admin's row is unchanged (`status='active'`, `role='business_admin'`)
  after the attempt.

---

### Scenario 14 — Deactivation takes effect promptly, not just for new logins

**Maps to:** PRD §3.6 · Matrix A1 (deactivated-login case)

**Preconditions:** A second, disposable standard user exists and is logged in with a live
session (create one via Scenario 1's steps if needed — call it `disposable@sample-business.example`,
keep its cookie jar as `/tmp/cookie-disposable.txt`).

**Steps:**
1. While `disposable@sample-business.example`'s session is live, confirm it currently works:
   ```bash
   curl -i -sb /tmp/cookie-disposable.txt http://localhost:3000/api/v1/session
   ```
   should show a populated `actor`.
2. As the admin, deactivate that user via the Team/Users screen or its endpoint.
3. Attempt a **new login** with the deactivated user's credentials:
   ```bash
   curl -i -X POST http://localhost:3000/api/v1/login \
     -H 'Content-Type: application/json' \
     -d '{"email":"disposable@sample-business.example","password":"<their password>"}'
   ```
4. Using the **still-live cookie** from step 1 (not a new login), retry a protected call:
   ```bash
   curl -i -sb /tmp/cookie-disposable.txt http://localhost:3000/api/v1/goals
   ```

**Expected result:**
- Step 3: `401 invalid_credentials` — **identical body** to a wrong-password attempt (no
  "this account is disabled" distinction — PRD §3.6/§4.3 anti-enumeration).
- Step 4: per the build's documented choice (PRD §3.6/§8 open question — either outcome is
  acceptable **only if explicitly documented**):
  - If the build added a per-request active-user check: this call now also fails (`401`),
    proving the live session was effectively revoked.
  - If the build accepted the residual-session-window trade-off: this call still succeeds
    until the cookie's natural 7-day expiry — but this must be **explicitly documented**
    (e.g. in `auth-session-architecture.md` or the PR description) as an accepted risk, the
    same way the existing logout trade-off already is. **Finding to flag:** if neither a
    revocation check exists *nor* is the residual window documented anywhere, that is a
    review-blocking gap per PRD §3.6's explicit "silently doing neither is not acceptable."

**How to verify:**
- **HTTP response codes** for steps 3–4 as above.
- **Documentation check:** if step 4 still succeeds, `grep -rn "residual" docs/` (or search
  for the equivalent phrase) to confirm the trade-off is written down somewhere reviewable.

---

## 4. Regression checks (constraint: don't break existing login/tenancy/Plans/Dashboard)

### Scenario 15 — Existing login flow unmodified

**Maps to:** PRD §6 · `docs/specs/auth-api-contract.md` §1–§3

**Steps:**
1. Run the existing auth test suite unmodified:
   ```bash
   node --test apps/server/src/entities/users/__tests__/loginTenancy.test.js \
               apps/server/src/entities/users/__tests__/loginRoute.test.js \
               apps/server/src/__tests__/sessionToken.test.js \
               apps/server/src/__tests__/sessionEdgeCases.test.js
   ```
2. Live: log in as `admin@sample-business.example` and `operator@sample-business.example`
   through the browser UI; confirm both land in the correct shell state.
3. Live: `POST /api/v1/logout` then `GET /api/v1/session` — confirm `{"actor":null}`.

**Expected result:** all listed tests pass unmodified; both live logins behave exactly as
documented in `auth-api-contract.md` (§1 for login shape, §2 for session shape).

**How to verify:**
- **Test run output:** `node --test` reports 0 failures across the four files.
- **HTTP response:** manually confirm the `actor` shape from live login matches §1's
  contract (`{role, businessId, userId}`, no extra fields).

---

### Scenario 16 — Existing tenancy scoping unmodified for `business_admin`

**Maps to:** PRD §6 · `docs/architecture/security-scope-isolation.md` §3

**Steps:**
1. Run the existing scope-isolation tests:
   ```bash
   node --test "apps/server/src/**/*.test.js" 2>&1 | tail -40
   ```
2. Live, as `admin@sample-business.example`: call `GET /api/v1/goals`,
   `GET /api/v1/micro-entrepreneurs`, `POST /api/v1/agent/plan` with a foreign
   `businessId`, and confirm the same `403`/scoped behavior as before this change.

**Expected result:** the full suite passes (no regressions introduced by adding
`standard_user` to `ROLES` or any shared code path); the live foreign-`businessId` calls are
still denied exactly as `docs/architecture/security-scope-isolation.md` §3 specifies.

**How to verify:**
- **Test run output:** full `npm test` run is green.
- **HTTP response:** foreign-business calls return `403 forbidden`; absent-scope calls from
  the operator return `403 business_scope_required`, never a platform-wide result — the
  same assertions this repo's existing `loginTenancy.test.js`/`security-scope-isolation.md`
  already make, now re-checked live after this change lands.

---

### Scenario 17 — Plans and Dashboard screens still work for `business_admin` and now also for `standard_user`

**Maps to:** PRD §6, §3.3 · Matrix A4, A7, A8

**Steps:**
1. As `admin@sample-business.example`: open **Dashboard**, confirm summary tiles render with
   real (non-zero) numbers matching the seeded data; open **Plans** (Review Queue), confirm
   the seeded goals' plans list and `data-testid="plan-card-<id>"` rows render; open a plan
   detail (`data-testid="plan-detail"`) and confirm rationale/nudges render.
2. Repeat step 1 identically as `newuser@sample-business.example` (the new standard user).
   Confirm the **same** data appears (same plan cards, same counts) — proving tenancy, not
   capability, governs this screen.
3. Attempt `data-testid="detail-acknowledge"` and `data-testid="submit-feedback"` (Nudge the
   Agent) as the standard user — these **should succeed** (PRD §3.4: identical read/write
   surface to admin outside user-management).

**Expected result:** both roles see identical, correctly-scoped Plans/Dashboard content; the
standard user can acknowledge plans and submit agent feedback exactly like the admin can.

**How to verify:**
- **UI state:** `data-testid="plan-card-*"` / `data-testid="plan-detail"` elements render
  with matching content for both sessions.
- **HTTP response:** `GET /api/v1/agent-plans` (or the mounted equivalent) returns the same
  row set for both `admin@sample-business.example` and `newuser@sample-business.example`.
- **Action check:** acknowledge/feedback-submit calls from the standard user's session
  return `200`, not `403`.

---

## 5. Summary checklist

| # | Scenario | PRD ref | Pass condition |
|---|---|---|---|
| 1 | Admin creates standard user → appears in list | §7.1 | New row visible after reload; no password in response |
| 2 | New user logs in, sees only own business | §7.2 | Same scoped data as admin, nothing from other businesses |
| 3 | Standard user can't open Users screen | §7.3 | No nav entry; endpoints `403` |
| 4 | Operator's LLM Provider screen unchanged | §7.5 | Loads, saves, persists; no Team/Users content |
| 5 | Admin's Settings/Team is real | §7.6 | Renders content, no `403`, no blank screen |
| 6 | Admin can't list foreign business's users | §3.5 | `403` on every variant, no foreign data leaked |
| 7 | Admin can't create user in foreign business | §3.5 | `403`; no row written anywhere |
| 8 | Absent scope never means "all" | §4.1 | Operator bare call `403`; admin ambiguous scope → own business only; anon `401` |
| 9 | Admin can't grant operator role | §4.2 | `403`/`422`; no row created/mutated; UI never offers `operator` |
| 10 | Standard user has zero user-mgmt access, own business included | §3.4/§4.2 | `403` even for own business; no self-role-edit |
| 11 | Passwords hashed, never plaintext anywhere | §4.3 | Plaintext absent from DB/log/responses; `scrypt$` format in DB |
| 12 | `SESSION_SECRET` fail-closed in production | §4.4 | Refuses to start (prod, unset); starts fine (prod, set / dev, unset) |
| 13 | Last-admin guardrail | §3.2 | Deactivate/downgrade of sole admin refused |
| 14 | Deactivation takes effect promptly | §3.6 | New login blocked; live-session behavior matches documented choice |
| 15 | Login flow unmodified | §6 | Existing auth tests pass; live login/logout behave per contract |
| 16 | Tenancy scoping unmodified | §6 | Full test suite green; foreign-business calls still denied |
| 17 | Plans/Dashboard unregressed, standard user included | §6/§3.3 | Identical scoped content both roles; standard user can act |

---

**STATUS**

- **Proven:** Read, before writing this document: `docs/product/prd-user-access-management.md`,
  `docs/specs/roles-permissions-matrix.md`, `prototype/index.html` (the it8 UX prototype — role
  switcher, nav gating per role, Team/Users screen copy and guardrail behavior, Settings
  role-branching), `docs/specs/auth-api-contract.md`, `docs/architecture/security-scope-isolation.md`,
  `docs/runbooks/first-run-seed.md` (§3.2 for exact seeded credentials used throughout), `README.md`
  (run commands, existing route index). Directly read the live code these scenarios assert
  against: `apps/server/src/entities/users/controller.js` and `password.js` (confirmed the
  scrypt hash format `scrypt$<cost>$<salt>$<hash>` and the anti-enumeration dummy-hash
  mechanism used in Scenario 11), `db/migrations/0006_users.sql` (confirmed the `user` table
  schema, no `password` column, unique-lowercase-email index), `apps/server/src/config.js`
  (confirmed `sessionSecret()`'s exact fail-closed throw condition and message used
  verbatim in Scenario 12), `apps/server/src/app.js` and `apps/server/src/entities/businesses/auth.js`
  / `settings/auth.js` (confirmed existing route/gate conventions this doc's assumed
  `/api/v1/users` paths and `403` envelope follow), `apps/web/src/app/AppShell.tsx` (confirmed
  the `data-testid="nav-settings"` pattern reused in Scenario 3's UI-check), and
  `apps/web/src/features/plans/**` (confirmed the `data-testid="plan-card-*"`/`plan-detail`
  testids used in Scenario 17). Confirmed via `git log`/directory listing that the
  user-management CRUD surface and Team/Users screen do not exist in the repo as of this
  date — this document is written as the target contract for that build, per the same
  documented-ahead-of-code pattern this repo already used for
  `docs/specs/acceptance-and-coverage.md`.
- **Unproven:** No scenario in this document was executed against a running instance in
  this session — the feature it tests (matrix rows A11–A15, the Team/Users screen, the
  business-admin Settings screen) has not been built yet as of this date, so there is
  nothing running to execute these scenarios against. Every "expected result" above is a
  requirement derived from the PRD/matrix/prototype, not an observed outcome. The assumed
  route paths (`/api/v1/users` and sub-paths) are a convention-based best guess, not
  confirmed against a real mount — §0's "note on route names" flags this explicitly and
  each scenario's pass/fail condition is written to survive a different actual path.
- **Open questions:** Same four items as `docs/product/prd-user-access-management.md` §8 (remove
  semantics, deactivation-vs-live-session mechanism — directly exercised as the two
  branches of Scenario 14 — last-admin guardrail enforcement point, initial-credential
  handoff mechanics). None block writing or later running this checklist; Scenario 14 is
  written to accept either documented choice and only fails if the choice was left silent.
