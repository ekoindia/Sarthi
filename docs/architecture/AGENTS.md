# TARA — every agent, what it does, when it runs

An "agent" here is a piece of automation with a job, a schedule, an audit trail and a place on the **Agents** page. Most are deterministic (rules over real data, no AI guess); AI is used in a few marked places. **Nothing leaves TARA to a partner without passing the gates in section 3.**

Related: [ARCHITECTURE.md](ARCHITECTURE.md), [DATA_TABLES.md](DATA_TABLES.md), [SCHEMA.md](SCHEMA.md).

## 1. The pipeline in one line

`Data in` (SBI copy 09:50, Calling Sheet hourly, Google Sheet syncs 10:10) → `Planner` decides per goal (10:30) → `CSP focus (supervisor)` picks one product per partner → `validator + auto-acknowledge` → `nudge export` → `rack senders` (WhatsApp 11:10, email 11:20 and 12:00) → `evaluation` 7 days later.
In parallel: scoring, forecast, opportunities and RM plan (11:35–11:50) feed the dashboards and the RMs' call lists.

## 2. The agents

### A. Messaging chain (decides and sends to partners)

| Agent | What it does | When | Writes | Gate |
|---|---|---|---|---|
| **Planner (Agent Sweep)** | Re-plans every active goal: which channel, what priority, when, what to say. Deterministic when the provider is `offline`; can use an LLM (Anthropic, OpenRouter, Claude CLI) if configured | daily 10:30 IST (`jobs/agentSweep`); also on demand | `agent_plan`, `nudge` | Each plan needs acknowledgement before sending |
| **CSP focus / "main agent" (Supervisor)** | Looks across all of one partner's goals and chooses the ONE product to push (the one that unlocks the DFS incentive slab, or the one furthest behind pace); withholds the other goals' nudges | every 90 seconds (stale CSPs first, then a rotating re-check) | `csp_focus_plan`, `nudge.withheld_reason` | Pure prioritisation; never sends |
| **Message verifier (Ring C)** | Last check before any message leaves: every number in it is re-read from the live database; a message that disagrees, or rests on stale goal data, is held and the reason recorded | on every export | `message_hold` | Blocks wrong messages |
| **Auto-acknowledge** | Stands in for the human "Acknowledge" click, but only for plans that are grounded in cited data, not generic fallbacks, and already passed validation | every minute | `agent_plan.acknowledged_at` | Safe bar only |
| **Nudge sender** | Takes acknowledged nudges, builds the message (WhatsApp template, email, voice note) and marks them handed to the sender; never re-sends one already attempted | every minute | `nudge.status`, `outbox` | Consent flags, one message per partner per day |
| **SARA digest (focus digest)** | Daily WhatsApp "scheme status + today's focus": real PMJJBY / PMSBY / APY / PMJDY target, achieved, remaining, and the next step. Seven message tones; a small bandit learns which tone works (delivered, and the scheme count went up) | daily | `csp_focus_digest_action`, `focus_digest_variant_stat` | Only for partners whose current focus is a DFS scheme |
| **E.Y.E.S — inactivity control** | Watches inactive partners: 3 days → message the partner; 5 days → also the District Coordinator; 7 days → the DC and the RM. Keeps memory checkpoints; escalates if nothing changes | called by the daily sweep (no timer of its own) | `csp_inactivity_state`, `csp_inactivity_action`, `csp_inactivity_escalation` | Consent and email on file |
| **Eric — rural commission assurance** | For the fixed ₹2,000 rural commission: finds each partner's gap in login days (target 21) and transactions, and sends a month-start (days 1–5) and month-end (day 24 onwards) reminder, once per window. Email only (no WhatsApp template exists) | daily system job; acts only inside the two windows | `csp_rural_commission_action` | Unique per partner, month and phase |
| **Feed agent** | The operator writes one message and picks the CSPs (by RM); it rides the WhatsApp hand-off | on demand | `agent_feed`, `agent_feed_target` | Same consent gates |
| **Playbooks (Jobs engine)** | Generic jobs: data source → conditions → recipients → messaging, with a run log and alerts | per job schedule | `job`, `job_run`, `job_recipient_state` | Per job |
| **Context refresh** | Keeps each partner's context snapshot and its completeness fresh so planning uses current data | periodic | `me_context_snapshot`, `context_refresh_run` | — |

### B. Business intelligence (feeds dashboards and RMs; no messages to partners)

| Agent | What it does | When (IST) | Writes |
|---|---|---|---|
| **Insights (AI)** | One sub-agent per product reviews that product's history and its own knowledge base; the main CSP agent merges them into the partner's focus advice. The only place real AI reasoning still runs | daily 11:00 | `agent_insight_run`, `agent_insight_knowledge` |
| **Growth scoring** | Grows or degrows every partner and every level above (CSP → RM → branch → …) on real commission (`bc_products`) and activity; raises escalations when a partner slips | 11:35 | `growth_run`, `growth_score`, `growth_escalation` |
| **Opportunity engine** | Values every way to earn more (slab uplift, lost rural bonus, PMJJBY, hardware) as a ceiling and a realistic figure; per-partner detail for the planner | 11:37 | `opportunity_run`, `opportunity`, `opportunity_csp` |
| **RM plan** | Each RM's daily target toward ₹1 crore across working days, plus a ranked call list with what to say; reactivation calls for inactive terminals; adapts to outcomes the RM recorded and to who the Calling Sheet shows as called. The RM dashboard marks "Called today" from the hourly sheet copy | 11:40 | `rm_daily_plan`, `rm_day_target`, `rm_plan_decision`, `rm_plan_run` |
| **Commission forecast** | Month estimate day by day; the real SBI figure replaces it when published; backtest and post-mortem | 11:50 | `forecast_run`, `forecast_month`, `forecast_daily` |
| **Product projection** | Every product and parameter projected the reference way (month-to-date ÷ days elapsed × days in month), same-window comparison with last month, click-through detail on the Dashboard | on demand | read-only |
| **Operational Head** | Ranks what needs attention across the business from real numbers (a reviewable list, not an opaque AI call) | daily | read-only views |
| **Agent evaluation** | For every message sent, 7 days later: did the goal go up? Compares with a baseline of un-messaged goals (lift in points), rolled up LHO > RBO > Branch > RM > CSP | 12:00 | `agent_eval_run`, `agent_eval_node`, `agent_eval_version` |

### C. Data and operations

| Agent | What it does | When (IST) | Writes |
|---|---|---|---|
| **Source sync** | Copies the SBI database into TARA, checks it against SBI's official scheme counts, makes the partner list agree (adds missing CSPs with no consent, fixes RMs, deactivates junk), records every difference | daily 09:50 | `src_*`, `source_sync_run`, `source_sync_issue` |
| **Calling Sheet copy** | Copies the whole sheet and maps it to contact, hierarchy and calling-log tables | hourly 09:00–20:00 | `csp_sheet_snapshot`, `sheet_csp`, `sheet_call_log`, `sheet_person` |
| **Sheet syncs** | Per product: sheet targets and progress → goals (eight syncs: PMJDY, APY, PMJJBY, PMSBY, mATM, passbook printing, total transactions, login days) | daily 10:10 | `goal`, `progress_event`, `sheet_sync_run` |
| **Ops Watchdog** | Resident checker: raises a finding if any mirror, sync, send, plan or backup is late or failing; resolves it when fixed | every 5 minutes | `ops_finding`, `ops_watchdog_run` |
| **Login Day calls** | Hands due Login Day calls to the voice AI (Voxbot) with a briefing per partner; the voice AI can ask TARA questions during the call. Needs Voxbot credentials (not set yet) | rack cron every 5 minutes, 09:00–19:00 | `login_day`, `login_day_call`, `login_day_call_question` |

### D. People-facing

| Agent | What it does |
|---|---|
| **RM Ask** | Plain-words Q&A for an RM about their own CSPs, answered only from stored data (the facts are shown). Never reaches another RM's partners |
| **Workspace agent** | The owner's chat. A tool loop over the business's data; prepares *proposals* (do-not-contact, schedule rules, Login Day, update a business) that only take effect after a human approves; accepts documents and images; can run on Claude CLI |

## 3. Safety gates (why a wrong or unwanted message cannot go out)

1. **Consent** — a partner with no consent for a channel is never contacted on it (new partners start with none).
2. **Acknowledge** — every plan needs an acknowledgement (human, or auto-acknowledge on the safe bar).
3. **Ring C verifier** — numbers are re-checked against live data; stale or disagreeing messages are held.
4. **One message per partner per day**, and the withheld reason is recorded.
5. **Do-not-contact** is changed only through the Workspace, by approval.
6. **Real sends only through the rack senders**; slab-push messages are switched off.
7. **Everything is logged** (activity log and per-agent action tables) and visible on the Agents page and the Schedule page.

## 4. Where to see each agent in the app

Agents overview (what each did today, last run, needs attention) · Schedule (every job and its next run) · Today and Dashboard (projection, Today view) · RM dashboard (plan and "Called today") · Settings (source-sync issues, provider) · Workspace (chat and proposals).
