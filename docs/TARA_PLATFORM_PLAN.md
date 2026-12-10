# TARA Platform: rebuild plan (6 weeks)

**Goal:** any company can sign up, connect its own data (its own Postgres, MySQL or SQL Server database, a CSV/Excel file or a Google Sheet), invite its team, and use everything TARA does today: the dashboard, goals, plans, agents, forecasts, reports, mail and WhatsApp. It runs on laptops and phones (installable app). TARA itself can store its data in **PostgreSQL** (default) or **SQLite** (small single-company installs).
**Decided 8 Dec 2026:** rebuild on a new stack and move the hand-over date. It replaces the earlier 10-day plan, which has been removed.
**Start:** 9 Dec 2026. **First outside company using it:** ~29 Dec. **Hand-over:** ~20 Jan 2027.
**Eko's current TARA keeps running untouched** on the rack until the new one matches its figures (Week 6).

---

## The stack (decided 8 Dec 2026: server in Go)

The server is written in **Go**. The screens stay in **TypeScript + React**, because phones and laptop browsers can only run web code; that is also what makes the app installable from a link.

| Part | Choice | Why |
| --- | --- | --- |
| Server language | **Go 1.27** | Fast, low memory, one small binary with no runtime to install; simple to read and maintain; strong standard library. |
| Screens | **TypeScript + React 19** + **Vite** + **TanStack Router & Query** + **Tailwind CSS 4** + **shadcn/ui** + **ECharts** | The only practical way to build an installable app for phone and laptop from one code base. |
| Delivery shape | **One binary**: the built screens are embedded in the Go server (`embed`) | A company self-hosts by running one file or one container. |
| HTTP and API | Go standard library `net/http` + **Huma** (OpenAPI 3.1 from Go types, input validation) → typed TypeScript client generated for the screens | The API documents itself; the screens and the server can't drift apart. |
| Database layer | **Bun** query builder (PostgreSQL, SQLite, MySQL, SQL Server dialects) + **goose** migrations | One code base runs on **PostgreSQL or SQLite**, chosen by `DATABASE_URL`. |
| Drivers | **pgx** (Postgres), **modernc.org/sqlite** (pure Go, no C compiler needed) | Builds the same on Windows, Linux and Mac. |
| Company data kept apart | `org_id` on every row, enforced in one query layer; **Postgres Row-Level Security** as a second lock | A company can never read another's data, even after a coding mistake. |
| Sign-in | Built in, on vetted libraries: **argon2id** passwords, server-side sessions (only a hash of the token stored), email check, password reset, invites, roles, **Google/Microsoft sign-in** (`x/oauth2` + `go-oidc`), **2-step login** (TOTP) | Works on both databases, no extra service to run. People always set their own passwords. |
| Background jobs | A job table on the same database, a worker inside the binary, per-company schedules | Replaces the Python cron senders; nothing extra to run. |
| Customer data connectors | **pgx**, **go-sql-driver/mysql**, **go-mssqldb**, CSV, **excelize** (Excel), Google Sheets API, webhook | Read-only; column-mapping screen; hourly incremental sync. |
| AI | Official **Anthropic Go SDK** (Claude), provider setting per company | Same agents as today, per company. |
| Messages | Email per company (SMTP / Gmail / SES); **WhatsApp Cloud API** per company | Each company sends as itself. |
| Payments | **Razorpay** (test mode first) | Plans and usage limits enforced on the server. |
| Phone and laptop | One responsive app; **PWA** (installable, instant updates) + **Android APK** (Trusted Web Activity) | Laptop: sidebar layout. Phone: bottom tabs, cards, 44 px touch targets. |
| Tests | `go test` with every database test run on **both Postgres and SQLite** (embedded Postgres locally, a Postgres service in CI); **Vitest** for screens; **Playwright** at 360 px and 1366 px; company-isolation tests | Proves it works on both databases and both screen sizes. |
| Delivery | Small distroless **Docker** image + `docker compose` (app + Postgres); **GitHub Actions** CI/CD; staging; one-click rollback | Any company can self-host with one command, or use ours. |
| Watching it run | `log/slog` structured logs, **OpenTelemetry**, health checks, own error tracking, `pg_dump` / file backups | No customer data leaves the server. |

## Where the code lives

The new platform is built in the `platform/` folder of this repo (it can be split into its own repo later). The current TARA code outside `platform/` is left exactly as it runs on the rack today (7 Dec state) and is only fixed, not extended, until Eko moves over in Week 6. The installable-app work started on 8 Dec under the old 10-day plan was taken out of the repo and is rebuilt inside the platform in Week 1.

---

## Week-by-week checklist

### Week 1 (9–15 Dec): Foundations, sign-in, company accounts
- [ ] Layout: Go module in `platform/` (`cmd/tara`, `internal/...`) and the screens in `platform/web`; `golangci-lint` + `gofmt`, strict TypeScript; CI running lint, type check and tests on Postgres and SQLite.
- [ ] Database layer: Bun + goose migrations, `DATABASE_URL` chooses Postgres or SQLite; `docker compose` with Postgres for local work.
- [ ] Sign-in: sign-up with email check, sign-in, forgot password, invites by email with a role, Google sign-in; 2-step login for admins.
- [ ] Organisations: a company signs up and becomes its own organisation; roles Owner, Admin, Manager, Member, Viewer.
- [ ] Company data kept apart: `org_id` everywhere + Postgres Row-Level Security; a test that signs in as company A and tries every API with company B's ids.
- [ ] App shell: laptop sidebar, phone bottom tabs, sign-in and sign-up pages.
- [ ] Installable app (PWA): manifest, icons from the current logo, a small service worker that never caches `/api/`, offline page.
- [ ] Instant updates: build id on every build, `GET /api/v1/version`, "New version available" bar, minimum app version (426), kill switch; API versioning rule written down.
- [ ] Health, version, build id, structured logs.

**Done when:** two companies can sign up on a phone and a laptop, invite people, and cannot see each other.

### Week 2 (16–22 Dec): Bring your own data
- [ ] A general data model instead of SBI-only tables: hierarchy levels named by the company (e.g. Leader → Manager → Field officer → Partner), partners/outlets, metrics the company defines (transactions, amount, commission, enrolments…), daily figures, targets.
- [ ] Connectors, all **read-only**:
  - [ ] PostgreSQL, MySQL, SQL Server: host, port, database, a read-only user; "Test connection"; SSL by default.
  - [ ] CSV / Excel upload with a template.
  - [ ] Google Sheet link, read every hour.
  - [ ] Webhook / REST push for companies that prefer sending data.
- [ ] Column-mapping screen: pick a table or write a SELECT, map its columns to TARA's fields, preview 20 rows before saving.
- [ ] Sync jobs: hourly, incremental by a changed-at column, with a run log and clear error messages.
- [ ] Connection secrets encrypted at rest (key from the server's environment); never shown again after saving.
- [ ] Onboarding wizard: company details → connect data → map → set monthly goal → invite team.

**Done when:** a test company with data in its own Postgres and another with an Excel file both see their own figures in TARA.

### Week 3 (23–29 Dec): The everyday screens
- [ ] Today, Dashboard (trends, rankings), Partners (list → cards on phone), Hierarchy, Goals, Plans, Reports, Activity log.
- [ ] Monthly plan split by previous performance (today's Monthly Plan agent, made general).
- [ ] Export to Excel/PDF; leader view-only logins.
- [ ] Every screen checked at 360 px and 1366 px; offline notice; Lighthouse ≥ 90 for accessibility and best practices.
- [ ] First outside company (pilot) onboarded on staging.

**Done when:** the pilot company uses Today, Dashboard and Partners daily on phone and laptop. (Christmas falls in this week; the pilot may slip by 2–3 days.)

### Week 4 (30 Dec–5 Jan): Agents, made general
- [ ] Agent engine: planner and nudger per company, schedules per company, activity log of every action.
- [ ] Watchdog and report checks (figures recounted from the source before anything is sent).
- [ ] Commission/revenue forecast, growth scoring, opportunity engine, inactive-partner watch: driven by the company's own metrics, not SBI names.
- [ ] Ask TARA (plain-words questions over the company's own data, facts shown) with Claude.
- [ ] SBI-specific rules (EASE grading, scheme names, BC directives) become an **"SBI kiosk" template pack** that Eko switches on; other companies don't see it.

**Done when:** the pilot company gets a correct daily plan and forecast from its own data.

### Week 5 (6–12 Jan): Messages, plans and payments, admin
- [ ] Email per company (SMTP / Gmail / SES), daily leader report with the check, inbox reader with the leaders-only reply rule.
- [ ] WhatsApp Cloud API per company: its own number and templates; send only after the company's admin approves.
- [ ] Plans (Free / Team / Business), usage counters, warning at 80 %, read-only soft stop at 100 %; Razorpay in test mode; Eko on an internal plan.
- [ ] Company admin console: users, roles, connectors, schedules, plan and usage, audit log, data export and delete.
- [ ] Privacy policy, terms, consent screens (DPDP).

**Done when:** a company can pay in test mode and its leaders get a checked daily report by mail.

### Week 6 (13–20 Jan): Move Eko over, harden, hand over
- [ ] Eko's data moved in through the same connectors (rack `csp_data.db` + SBI reports + Calling Sheet), SBI template pack on.
- [ ] Run old and new TARA side by side for 3 days; every leader figure must match before switching.
- [ ] Security review (auth, isolation, secrets, injection in mapped SELECTs), load test, backups and restore drill.
- [ ] Staging, canary and one-click rollback; runbook.
- [ ] Android APK by link; device check on Android, iPhone and laptop browsers.
- [ ] Hand-over pack: setup guide, self-host guide (`docker compose up`), admin guide, API docs, known limits.

**Done when:** Eko runs on the new TARA with matching figures, and a new company can sign up, connect its database and use it without our help.

---

## Rules that stay

- Nothing reaches Eko's live server, and nothing is sent to CSPs, DCs, RMs or leaders, without your explicit "deploy" / go-ahead.
- Customer databases are only read, never written. Their credentials are encrypted and never logged.
- I never set or handle anyone's passwords; companies and people set their own.
- Every figure sent to leaders is checked against its source first.

## Known limits

- **6 weeks is the honest size** for matching today's TARA. If it must be shorter, Weeks 4–5 (agents, messages, payments) are what slip; sign-in, data isolation and connectors do not.
- **Customer databases must be reachable** from our server (a public address with an allow-listed IP, or a VPN/SSH tunnel). Companies that can't open a connection use CSV, Google Sheet or webhook instead.
- **SQLite mode** is for one company on one server. Many companies need Postgres.
- **iPhone:** installed from Safari's Share menu; no Play-Store-style prompt.

## Things only you or Eko can do

- [ ] A Postgres server for production (managed, or on the rack).
- [ ] Google and Microsoft sign-in app registrations (client ids) for "Sign in with Google/Microsoft".
- [ ] Razorpay business account and KYC; live keys entered by the account owner.
- [ ] Android signing key; legal review of privacy policy and terms.

## What today's TARA does (the new one must match all of it)

- **Screens:** Today, Dashboard (trends, rankings), Partners (CSPs), hierarchy and leader view-only pages, Goals, Plans, Agents overview, Activity log, consent screens, per-business chat workspace.
- **Data in:** daily sync from the CSP dashboard database and SBI scheme report, hourly Calling Sheet copy, partner reconciliation.
- **Agents and numbers:** Monthly Plan (Rs 1 crore split by previous performance), RM daily plan and call plan, commission forecast, Grow/Degrow scoring, opportunity engine, inactive-partner watch, SBI directives and EASE grading fed into plans, RM Ask (plain-words Q&A from the database).
- **Checks:** Ops Watchdog, leader report check (figures recounted from the Calling Sheet and the dashboard database before sending).
- **Messages:** daily leader report and RM mails, inbox reader (replies with checked figures to leaders and the kiosk team), WhatsApp weekly focus digest on approved templates.
- **Accounts:** operator, business admin, leader (view only), RM, guest; signed session cookie.

