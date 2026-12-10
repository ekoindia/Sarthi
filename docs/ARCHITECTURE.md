# TARA — architecture and workflow

TARA is the operating system for a network of micro-entrepreneurs (CSPs / kiosk partners). Today it runs one business, **SBI Kiosk** (goal: ₹1 crore commission a month). Everything is built so a second business can be added without sharing any data with the first.

Related documents: [AGENTS.md](AGENTS.md) (every agent), [DATA_TABLES.md](DATA_TABLES.md) (which data is in which table) and [SCHEMA.md](SCHEMA.md) (every table and column).

---

## 1. The big picture

```
  SBI portal ──(08:38)──► rack: daily reports ──► rack: csp_data.db ─┐
                                                                      │ mirror every 10 min (database file only)
  Google Calling Sheet ───────────────────────────────────────────┐   ▼
                                                                  │  /app/data/ops_feed/csp_data.db
                                                                  │   │
                                        hourly 9am–8pm IST        │   │ 09:50 IST source sync
                                                                  ▼   ▼
                                  ┌────────────────────────  TARA database (SQLite, one file)  ───────────┐
                                  │  src_*  (SBI copy)   sheet_*  (Calling Sheet copy)   TARA's own tables │
                                  └──┬───────────────┬───────────────┬───────────────┬────────────────────┘
                                     │               │               │               │
                               Planning agents   Dashboard / Today   RM portal     Workspace (chat)
                               growth, forecast, projection, usage   plan, Ask     Claude agent with tools
                               opportunities,                                       proposals the owner approves
                               RM plan, watchdog
                                     │
                                     ▼
                        nudges (WhatsApp / email / call) ──► rack senders ──► partners
```

**One rule:** TARA reads only its own database. Two daily/hourly jobs fill it (the SBI database copy and the Calling Sheet copy); the agents never read the raw sources.

## 2. Where it runs

| Piece | Where | Notes |
|---|---|---|
| TARA app | Docker container `orchestrator-new` on the rack (122.176.147.78, ssh port 2222) | Node 22, `node:sqlite`, one process: HTTP API + schedulers. Live at `https://indev.eko.in/orchestrator/` |
| Database | `/app/data/app.db` (volume) | SQLite in WAL mode. Backed up 3 times a day by `/home/shumit/ORCH_NEW/backup.sh` (plus the original 02:00 backup) |
| Web app | React + TypeScript (Vite), built into the container | `web/src` |
| SBI source files | `/home/shumit/sbikisok` on the rack | `daily_reports/` (raw SBI reports, 08:38 IST), `csp_data.db` (the daily database), `dashboard_agent/dashboard_qa.py` (reference method). TARA only ever sees `csp_data.db`, copied to `/app/data/ops_feed/` |
| Senders | `/home/shumit/ORCH_NEW/senders` (cron on the rack) | Python scripts: WhatsApp (11:10), email (11:20 and 12:00), Login Day calls (every 5 min 9–19). They fetch today's real nudges from TARA, send through the WhatsApp/Gmail MCP services and report back |
| Claude CLI | `/home/shumit/ORCH_NEW/claude_cli`, login in `claude_home` | Used by the Workspace agent when the provider is `claude_cli` (needs a one-time sign-in) |

## 3. Code layout

```
migrations/            numbered SQL files (0001 … 0081); applied automatically at start
src/server/
  app.js               routes: mounts every module below under /api/v1/…
  index.js             starts the HTTP server and every scheduler
  auth.js, rateLimit.js, securityHeaders.js   sessions, roles, limits
  entities/            partners (micro-entrepreneurs), products, goals, activities, RM portal, importers
  sourceSync/          index.js (SBI database copy + reconcile), sheetMap.js (Calling Sheet tables),
                       mapped.js (shows the copy under the old names), scheduler.js
  jobs/                growthScoring, commissionForecast, opportunities, rmPlan, agentSweep, insights,
                       nudgeSender, sheetSync, sheetSnapshot, opsWatchdog, playbooks, focusDigest, …
  productProjection/   projection by product/parameter (reference method)
  today/, dashboard/, usage/, schedule/, connectors/, consent/, loginDay/, workspace/, users/, settings/
web/src/
  app/                 shell, section map (sections.ts), find box (Ctrl+K)
  features/            dashboard, today, messages, calls, schedule, workspace, rm, loginDay, entities (Partners) …
  ui/                  shared card design system (cards.tsx/.css), formatting helpers
```

## 4. Tenancy and security

- **Tenant = business.** Every table has `business_id` or hangs off a table that does. A test (`tenantIsolation.test.js`) fails the build if a new table is not classified.
- **Roles:** `operator` (the owner / Eko staff, all businesses), `business_admin` (one business), `standard_user`, RM logins (see only their own CSPs), guests of a Workspace.
- Sessions and login limits; security headers; the Security badge on the dashboard summarises the checks.
- **Consent first:** `contact_consent` / the consent flags on each partner decide whether a message may be sent. A partner added by the source sync starts with **no consent**.
- **Safe defaults:** SLAB push messages are OFF; real sends happen only through the rack senders, and only for nudges TARA has planned and acknowledged.

## 5. The daily workflow (India time)

| Time | What happens | Where it is written |
|---|---|---|
| 08:38 | SBI reports download on the rack | `daily_reports/` |
| about 08:40 | Rack builds its daily database | `csp_data.db` |
| every 10 min | Mirror of that one file into the container | `/app/data/ops_feed/csp_data.db` |
| 08:50 | Official SBI scheme counts exported (APY, PMJJBY, PMSBY) | `scheme_snapshot.json` |
| **09:50** | **Source sync:** copy everything into `src_*`; check against SBI's official counts; make the partner list agree (add missing CSPs without consent, fix RMs, deactivate junk, fill empty phones); record every disagreement | `src_*`, `source_sync_run`, `source_sync_issue`, `micro_entrepreneur` |
| **hourly 09:00–20:00** | **Calling Sheet copy** → contacts, hierarchy, infrastructure, calling log | `csp_sheet_snapshot`, `sheet_csp`, `sheet_call_log`, `sheet_person` |
| 10:10 | Google Sheet goal syncs (eight syncs: targets and progress per product) | `goal`, `progress_event` |
| 10:30 | Planner (Agent Sweep) re-plans every goal; E.Y.E.S inactivity control runs right after it | `agent_plan`, `nudge`, `csp_inactivity_*` |
| 11:00 | Insights (AI review per product) | `agent_insight_*` |
| every minute | Auto-acknowledge and the nudge sender pick up plans; every 90 seconds the supervisor re-checks each partner's focus | `nudge`, `csp_focus_plan` |
| 11:10 | WhatsApp send (rack) — reads today's acknowledged nudges | `nudge`, `external_send_run` |
| 11:20 / 12:00 | Email send (second run retries failures) | `nudge`, `outbox` |
| 11:35 | Growth scoring: every partner growing or slipping, with escalations | `growth_*` |
| 11:37 | Opportunities: every revenue lever, valued as ceiling and realistic | `opportunity*` |
| 11:40 | RM plan: each RM's daily target and call list, adapted to what RMs recorded and what the sheet shows was called | `rm_daily_plan`, `rm_day_target`, `rm_plan_decision` |
| 11:50 | Commission forecast: month estimate, day by day, replaced by SBI's real figure when it arrives | `forecast_*` |
| 12:00 | Agent evaluation: did the messages work | `agent_eval_*` |
| through the day | RMs mark calls; the hourly sheet copy shows "Called today" on their list; Watchdog checks every few minutes that all of the above really ran | `rm_daily_plan.status`, `ops_finding` |
| 09:00–19:00 | Login Day calls handed to the voice AI (when configured) | `login_day_call` |

The Schedule page in the app shows this list live, with the last run of each job. Nobody has to press Run.

## 6. The agents

There are 25 pieces of automation in four groups: the messaging chain (planner, supervisor, verifier, auto-acknowledge, nudge sender, SARA digest, E.Y.E.S, Eric, feed agent, playbooks, context refresh), business intelligence (insights, growth scoring, opportunities, RM plan, forecast, projection, operational head, evaluation), data and operations (source sync, sheet copy, sheet syncs, watchdog, Login Day calls) and the people-facing ones (RM Ask, Workspace). Each one's purpose, schedule, tables and safety gate is in **[AGENTS.md](AGENTS.md)**.

## 7. Business rules worth knowing

- `monthly_achievements.commission` in the SBI database is **not** real commission; real commission is `bc_products` (September: ₹83.0 lakh).
- Commission projection = projected transactions × last published month's commission per transaction (penalties excluded).
- The month in progress is the running month (October now); labels say "counted up to 21 October".
- Do-not-contact is changed only through the Workspace.
- The official SBI month-to-date counts are slightly above the daily numbers; the official figure is the one to trust.

## 8. Deployment and checks

1. Run the server tests from the repo root (`node --test …`) and the web tests from `web` (`npx vitest run`).
2. Take a backup (`backup.sh`) before any migration.
3. Tar `migrations src web/src scripts docs`, copy to the rack, extract in the repo, `docker compose build orchestrator`, `docker compose up -d orchestrator`, wait about 45 seconds, check the container is healthy and the site returns 200.
4. Migrations apply on start. Everything else is idempotent and safe to re-run.

## 9. Known gaps and decisions waiting on the owner

- Claude CLI needs a one-time sign-in on the rack.
- Voxbot credentials (voice AI) are not set, so Login Day calls are not placed.
- WhatsApp: `tara_target_gap_v1` must be approved as a MARKETING template, and its message text should be reviewed first (the period shows as "2026-10"). The SARA digest text changed shape on 22 October, which made the sender create a new template instead of reusing the approved one.
- No off-server backup destination yet; key rotation and an SSO provider are not set up.
- Hard stop at the message limit and Content-Security-Policy enforcement are not switched on.
- The Watchdog has no check yet for the source-sync run; the table-to-purpose guide is in DATA_TABLES.md.
