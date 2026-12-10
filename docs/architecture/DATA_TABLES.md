# Which data lives in which table

TARA reads **only its own database**. Two things fill it every day.

## 1. The SBI database → `src_*` tables (daily sync at 09:50 IST)
Source: the rack's `csp_data.db` (SBI daily reports), mirrored every 10 minutes. Module: `apps/server/src/sourceSync`.

| Table | What it holds | Used by |
|---|---|---|
| `src_csp` | Every CSP: name, RM, district, branch, state, mobile, circle | partner list, growth scoring, forecast |
| `src_daily` | Per CSP per day: PMJJBY, PMSBY, PMJDY, APY, passbook, transactions, GTV, mATM | projection, growth, forecast, RM plan |
| `src_month_target` / `src_month_actual` | Monthly targets and month totals per CSP | projection, RM Ask |
| `src_bc_product` | SBI's real commission per CSP, month and product | forecast, growth, opportunities |
| `src_bc_payment` | Commission payable / paid / penalty | RM Ask |
| `src_scheme_snapshot` | SBI's official month-to-date APY / PMJJBY / PMSBY counts | checked against `src_daily` |
| `source_sync_run`, `source_sync_issue` | Each run and everything that did not agree | Settings / Watchdog |

The same sync makes `micro_entrepreneur` (the partner list) agree with `src_csp`: adds missing CSPs with **no consent**, sets the RM from the source, makes junk codes inactive, fills empty phones. Names are reported, never changed.

The agents read these tables through `sourceSync/mapped.js`, which shows them under the old names (`csp_master`, `daily_ftd`, `bc_products`, …) one business at a time.

## 2. The Calling Sheet → `sheet_*` tables (every hour, 9 am to 8 pm IST)
Source: the Google Calling Sheet, copied whole into `csp_sheet_snapshot`, then mapped by `sourceSync/sheetMap.js`.

| Table | What it holds | Used by |
|---|---|---|
| `sheet_csp` | Contacts (CSP, RM, DC, AO, branch, RBO, circle), infrastructure (mATM, passbook printer, GPS), balances, Message, Priority, remarks, and `extra` = every other column (month commission, slabs, scores …) | RM plan, opportunities, forecast (DFS slabs), RM Ask |
| `sheet_call_log` | One row per CSP per call day: status, type, count, owner, remarks | RM plan (who was called recently), **RM dashboard "Called today"**, RM Ask |
| `sheet_person` | Directory of every RM, DC, AO, branch, RBO, circle head with contact and CSP count | contacts |

## 3. TARA's own working tables (written by the agents)
`goal`, `nudge`, `rm_daily_plan` (today's call list), `rm_day_target`, `rm_plan_decision`, `growth_*`, `forecast_*`, `opportunity_*`.

## The morning (IST)
08:38 SBI reports download → 08:50 official scheme counts exported → **09:50 SBI database sync** → sheet copy every hour from 09:00 → Google Sheet goal syncs 10:10 → 11:35–11:50 planning agents (growth, opportunities, RM plan, forecast) → 11:10 WhatsApp send reads the plan.
