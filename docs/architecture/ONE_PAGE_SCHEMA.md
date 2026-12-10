# TARA — the whole working and its schema, on one page

Data flows down this page. Every table carries `business_id`. `*` = key column. `→` = points to another table.

## 1. DATA IN (copied every day or hour, never typed)
| Table | Holds | Key columns | Filled |
|---|---|---|---|
| `src_csp` | every CSP of the SBI database | `code*`, name, `rm_name`, district, branch_code, state, mobile, circle | 09:50 daily |
| `src_daily` | what each CSP did each day | `code*`, `date*`, pmjjby, pmsby, pmjdy, apy, passbook, txn_count, txn_gtv, matm | 09:50 |
| `src_month_target`, `src_month_actual` | monthly target and total per CSP | `code*`, `month*`, scheme counts | 09:50 |
| `src_bc_product`, `src_bc_payment` | SBI's real commission and payments | `code*`, `month*`, product, commission | 09:50 |
| `src_scheme_snapshot` | SBI's official month-to-date counts | `code*`, apy, pmjjby, pmsby | 08:50 |
| `sheet_csp` | the whole Calling Sheet, one row per CSP | `code*`, circle, rbo, branch_code, ao_name, rm_name, dc_name, emails, mobiles, terminal_status, `extra` (JSON of all other columns) | hourly |
| `sheet_call_log` | who was called, when, by whom | `code*`, `call_date*`, status, call_type, owner, remarks | hourly |
| `csp_branch` | branch master (real RBO names) | `external_ref*`, branch_code, rbo, lho | fixed |
| `micro_entrepreneur` | **the CSP** (partner list) | `id*`, `external_ref` (= code), rm_name, status, phone, consent flags | reconciled 09:50 |
| `source_sync_run`, `source_sync_issue`, `org_issue` | what each run did, and what did not match | kind, code, detail | each run |

## 2. WHERE EACH CSP SITS (the hierarchy; every part has an agent)
| Table | Holds | Key columns |
|---|---|---|
| `org_node` | every circle, RBO, branch, AO, RM, DC, district, state, SBI CO | `id*`, `level` (co, circle, ao, rbo, branch, rm, dc, district, state, sub_ko), `key`, name, `parent_id` → org_node, status, csp_count |
| `node_agent` | the agent of that part | `node_id*` → org_node, name, knowledge (JSON) |
| `org_path` | everything above a part (and itself) | `node_id*`, `ancestor_id*`, depth |
| `org_contact` | who to reach at a part | `node_id` → org_node, role, name, email, mobile |
| `csp_org` | where one CSP sits in every chain | `csp_code*` → micro_entrepreneur, circle_id, rbo_id, branch_id, ao_id, rm_id, dc_id, district_id, state_id (all → org_node) |

## 3. WHAT THE AGENTS KNOW (the context)
| Table | Holds | Key columns |
|---|---|---|
| `goal`, `product_activity`, `progress_event` | each CSP's targets and progress per product | `micro_entrepreneur_id`, target_value, progress_value |
| `context_item` | **a piece of information for an agent**; saved once at a part (or one CSP); every CSP under it reads it through `org_path` | `id*`, `scope_node_id` → org_node **or** `csp_code` (exactly one), source_agent (feed, eyes, eric, sara, growth …), kind, payload (JSON), priority (operator_verbatim, must_notify, normal), valid_from, valid_until, `feed_id` |
| `growth_score`, `opportunity_csp`, `forecast_*` | how each CSP is growing, what could be earned, the forecast | `node_key`, level, status, monthly_inr |
| `csp_inactivity_*`, `csp_rural_commission_action`, `csp_focus_digest_action` | E.Y.E.S, Eric and SARA's own records | CSP, step or window, action |
| `contact_consent`, `message_hold` | who agreed to be contacted, and what was held | channel, reason |

## 4. THE PLAN (the CSP's focus agent decides)
| Table | Holds | Key columns |
|---|---|---|
| `agent_plan` | the plan for each product goal | `id*`, goal_id, channel, priority, status |
| `csp_focus_plan` | **the one product to push for this CSP** | `id*`, micro_entrepreneur_id, focus_goal_id, focus_reason, status |
| `csp_focus_output` | **what it decided, per audience and channel** | `id*`, `plan_id` → csp_focus_plan, csp_code, `audience` (csp, rm, dc, branch/rbo/lho contact), `channel` (whatsapp, email, sms, ai_call, app, rm_call, dc_task), send_at, status, **`logic`**, **`because`**, context_item_ids |
| `rm_daily_plan`, `rm_day_target` | the RM's call list and daily target | `plan_date*`, rm_name, `external_ref`, rank, priority, daily_target_txns, reasons, status (open, done, promised, unreachable) |

## 5. WHAT WENT OUT (tracking)
| Table | Holds | Key columns |
|---|---|---|
| `nudge` | every message | `id*`, micro_entrepreneur_id, channel, what, status, scheduled_for, **`logic`**, **`because`** |
| `agent_feed` | what you fed | `id*`, message, **`mode`** (message or context), content_type, media_ref, verbatim=1, send_together |
| `feed_hop` | **every step the message took, per CSP** | `feed_id`, `csp_code`, `step`, `event` (fed, received, passed_down, reached_focus_agent, sent, blocked, replied), level, node_id → org_node, detail, at |
| `agent_eval_node` | did it work, 7 days later | level, key, sent, acted |

## How it fits together (one line each)
1. **Data in** → `micro_entrepreneur` + `sheet_csp` + `csp_branch` → **orgMap** builds `org_node`, `node_agent`, `org_path`, `csp_org` (hourly and 09:50).
2. You **feed** something at a part → `agent_feed` (+ a hop per CSP), and **one** `context_item` is saved at that part's agent.
3. Every CSP under that part reads it through `org_path` → each CSP's **focus agent** (`csp_focus_plan`) combines it with E.Y.E.S, Eric, SARA, growth and the RM's notes.
4. It writes `csp_focus_output` (a message, an RM call, a DC task, each with `logic` + `because`) → `nudge` and `rm_daily_plan`.
5. Everything is tracked: `feed_hop` (the path), `csp_focus_output` (sent or why not), `contact_log`.

**Built and live:** sections 1, 2, `agent_feed` (+ `mode`), `feed_hop`, `context_item`, `csp_focus_output`, `contact_log`, `nudge.logic/because`, operator instructions (hold / focus / info).
**Removed (never used):** `agent_feed_scope`, `agent_feed_audience`, `feed_delivery`, `feed_reply`, `contact_limit` (migration 0085).

**Added (migration 0086):** `agent_input` (what each agent in the hierarchy received, from which agent above, and how many CSPs it reaches) and `csp_product_agent` (one agent per CSP per product: its plan and insight, read by the CSP focus agent).

**Added (migration 0087):** a unique index on `csp_focus_output.nudge_id`. Every send and the backfill look a message up by it; without it each lookup scanned the whole table.

**Added (migration 0088):** `product_agent_input` (what each product agent under a CSP received from the CSP's agent: instructions that apply to its product, passed down from any part above, and the CSP's own readings). The signals (last call, RM outcome, growth, biggest lever) now enter at the top and are summed into `context_item` rows (kind `rollup`) at every agent down the hierarchy, each recorded in `agent_input`. E.Y.E.S, Eric and SARA are not in this chain: they act on the CSP directly and are recorded one message at a time in `csp_focus_output`.

**Added (no new tables): SBI directives** (`src/server/org/sbi.js`). What SBI's FI Department told the BCs (the 29 Sep BC review minutes and the EASE 9.0 monthly grading notice) is saved as `context_item` rows of kind `sbi_directive`, one per topic with a fixed id (`sbi:<business>:<topic>`), at the top agent (the SBI CO) and passed down with `agent_input` rows: down the bank chain from the top agent, and straight to the RM/DC chain, which does not sit under a circle. Scheme topics also reach the matching product agent (`product_agent_input`). They are information, never an instruction: they cannot hold or redirect a message. Effects on plans, all off until the feed has run for the business: the RM plan calls CSPs with no transaction for over 7 days (SBI's own definition, from `src_daily`) first, at most 40% of an RM's day, and carries the nominee campaign and each scheme's scorecard marks; the focus planner weighs schemes at the same pace by scorecard marks and Eko's standing; the watchdog warns when more than 5% of CSPs have had no transaction for over 30 days. `GET /api/v1/org/sbi` returns the scorecard with what TARA can and cannot measure.
