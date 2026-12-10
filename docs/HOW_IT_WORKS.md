# TARA — how everything will work, and its schema

One document for the whole design: who the people are, how information flows, who decides what and when, and the tables behind it. It describes the system **as it will be** once the hierarchy and the per-CSP focus agent are built. Parts that already run today are marked **(live)**; parts still to build are marked **(new)**.

Related: [HIERARCHY_PLAN.md](HIERARCHY_PLAN.md) (the detailed decisions behind this), [ARCHITECTURE.md](ARCHITECTURE.md), [AGENTS.md](AGENTS.md), [DATA_TABLES.md](DATA_TABLES.md), [SCHEMA.md](SCHEMA.md) (every table today).

---

## 1. The idea in five lines

1. Every kiosk operator (**CSP / KO**) has **one focus agent**, with product agents (PMJJBY, PMSBY, APY, PMJDY, …) under it. **It is the only thing that plans for that CSP.**
2. **Everything else gives it information:** growth, forecast, opportunities, the SBI data, the Calling Sheet, RM outcomes, replies, the three logic blocks (**E.Y.E.S, Eric, SARA**), and anything the operator **feeds**.
3. From that, the focus agent produces **outputs for three audiences:** a message to the CSP, a call entry for the CSP's **RM**, and a task or message for the CSP's **DC**.
4. **The operator's own message is never rewritten.** It is delivered as written; the focus agent only places it.
5. Every message carries **which logic sent it and why**, and every dashboard shows that; any dashboard can be filtered to any node of the hierarchy (for example *LHO Chandigarh*).

## 2. The big picture

```
 SOURCES                              LEVELS WE KNOW                       THE CSP'S BRAIN
 ───────                              ──────────────                       ───────────────
 SBI database (09:50)  ─┐             SBI CO                                ┌─────────────────────────┐
 Calling Sheet (hourly) ─┼─► TARA's    └ LHO / Circle                        │   CSP FOCUS AGENT       │
 Branch master          ─┘  own DB       ├ RBO ─ Branch ─┐                  │   (one per CSP)         │
                                         └ AO ───────────┴─► CSP (KO) ◄─ RM │                         │
                                                              │  └ Sub(KO)   │  product agents:        │
                                                              └ DC ◄─ RM     │  PMJJBY PMSBY APY PMJDY │
                                                                             └───────────┬─────────────┘
 INPUTS TO THE FOCUS AGENT  (all written as "context items")                             │
  • Feed: operator message for any node  • E.Y.E.S: inactivity ladder         OUTPUTS    ▼
  • SARA: scheme status and slab         • Eric: ₹2,000 rural commission   ┌──────────────────────────────┐
  • Growth: slipping/growing, escalations • Opportunities: ways to earn    │ 1. message to the CSP        │
  • Forecast  • RM outcomes  • Calling-sheet calls  • CSP replies          │    (WhatsApp / email / AI    │
                                                                           │     call; SMS, app: later)   │
                                                                           │ 2. entry on the RM's call    │
                                                                           │    list ("Call RM")          │
                                                                           │ 3. task / message to the DC  │
                                                                           └──────────────────────────────┘
```

## 3. The hierarchy

Two chains meet at the CSP.

```
 BANK SIDE                                   EKO FIELD SIDE
 SBI CO                                      RM  (owns one or more circles)
  └ LHO / Circle (7)                          └ DC  (district coordinator; "TBA" = no DC yet)
     ├ RBO ─ Branch (375)  ──────────┐
     └ AO (33; spans RBOs)  ─────────┴──► CSP / KO (554)  ◄── DC, RM
                                            └ Sub(KO) (to confirm)
```

- **Giving something to a node reaches that node and everything under it, and nobody else.** LHO Chandigarh → its 8 RBOs → 116 branches → its 167 CSPs.
- Live facts: each circle has exactly one RM (Vandana = Patna; Amuda = Chandigarh; Shiwani = Lucknow, New Delhi, Maharashtra, Mumbai Metro, Jaipur); each named DC belongs to one RM; the sheet's RBO is only a number (1–7), the real RBO name is in the branch master (304 of 565 CSPs).
- The RBO key always includes the circle, because "RBO 3" exists in every circle.

## 4. What the focus agent does

**Reads** (the CSP's context items plus its product agents' views) → **decides** (the one product to focus on, what to say, which channel, when; and what the RM and DC should do) → **writes** (outputs for the CSP, the RM and the DC).

Rules it follows:
- **One focus product per CSP:** the one that unlocks the DFS slab, or else the one furthest behind pace. The other products' messages are held.
- **Consent first:** no consent for a channel → never on that channel. New partners start with none.
- **One message per CSP per day** (the operator's fed message counts as that message and goes first).
- **Verifier:** every number in a message is re-read from live data just before it leaves; stale or disagreeing messages are held and the reason recorded.
- **Do-not-contact** is changed only through the Workspace, by approval.

## 5. Who gives it information (context items)

Every input uses the same shape, so the focus agent reads one list:

| Source | `kind` | Example |
|---|---|---|
| Operator feed | `feed_message` | "Diwali reminder: keep the kiosk open till 8 pm" (verbatim) |
| **E.Y.E.S** | `inactivity` | 5 days without a transaction, checkpoint 5, must tell the DC |
| **Eric** | `rural_commission_gap` | needs 3 more login days and 40 transactions for the ₹2,000, month-end window |
| **SARA** | `scheme_status` | PMJJBY 11/14, PMSBY 24/25, APY 3/4, PMJDY 9/10; Slab-2 is 1 PMJJBY from Slab-3 |
| Growth | `growth_alert` | commission fell ₹12,000 below the best of the last two months |
| Opportunities | `opportunity` | higher balance slab worth ₹800 a month |
| RM outcome | `rm_outcome` | "Will do" on 19 Oct, follow up on 21 Oct |
| Sheet | `sheet_call` | called on 21 Oct, Connected, remark "technical issue" |
| CSP | `reply` | CSP replied "yes" to a message |

**The three logic blocks keep their rules exactly** and stop sending on their own:
- **E.Y.E.S:** 3 days inactive → the CSP; 5 days → also the DC; 7 days → the DC and the RM.
- **Eric:** ₹2,000 rural commission; login-day target 21 and a transaction target; windows days 1–5 and 24 onwards; once per partner per window; email only until a WhatsApp template exists.
- **SARA:** the DFS slab table (Slab-1 … Super Slab), "3 of 4 schemes" rule, the four scheme gaps, the message tones and the learning of which tone works.

## 6. How the RM plan is decided (live, 11:40 IST daily)

| Step | Rule |
|---|---|
| Who is eligible | Active CSPs of that RM |
| Left out | Spoke in the last 3 days · said "will do" in the last 2 days · called in the last 2 days (sheet log) · not reachable 3 days running (paused 3 days) |
| Order | Sharp falls first (commission down ₹1,000 or more vs the best of the previous two months, biggest first) → then the most money at stake → then CSPs with zero transactions this month |
| Money at stake | The biggest of: gap to its usual commission, gap to this month's pace, the fall from its best; ×1.5 if growth escalated it; plus balance-slab and DFS-slab uplift |
| How many | 50 calls per RM per day, plus 5 reactivation calls for inactive terminals |
| Priority | **Call first:** not reachable (retry), escalated, zero this month though it ran last month, or fell ₹5,000+. **Important:** follow-up due, fell ₹1,000+, or in the top quarter by money at stake. Otherwise **Call** |
| Daily target | Each CSP's share = its best commission ÷ everyone's; × the business goal (₹1 crore) → rupees → transactions at its own rupees-per-transaction; daily = (target − transactions so far) ÷ working days left (Sundays and holidays excluded) |

In the new design the same rules run **per CSP inside its focus agent**; the RM's list is simply every CSP whose plan includes "Call RM" for that RM, ordered by the rules above. The RM sees beside each CSP: reminder, city and category, active/inactive, call count, last month's slab and the distance to this month's, with the details one click away.

## 7. The operator's feed

1. Pick a node (SBI CO, LHO, RBO, Branch, AO, RM, DC, or one CSP) → the CSPs under it are expanded.
2. Pick who gets it (CSP, RM, DC) and the channels; write the message, optionally an image or voice.
3. **Preview** shows, per CSP, "will receive" or the exact reason it won't (no consent, do-not-contact, no phone/email, inactive, channel off, template not approved).
4. Send. The message goes **as written**. The focus agent decides only the slot and the channel among those allowed.
5. The feed page shows delivery per CSP, the logic chip, and the replies.

## 8. Channels

| Channel | State |
|---|---|
| WhatsApp (template or free text in the 24-hour window) | **live**; templates must be approved |
| Email | **live** |
| AI call (Voxbot) | **live** for Login Day; same path for feeds later |
| Call RM / task for DC | **live** as the RM list; DC task **new** |
| SMS | **not built** |
| App notification | **not built** |

Content: text, text + image, voice. Spam control: one message per CSP per day; the same limits for RM, DC and bank contacts; they never drop an operator's fed message.

## 9. Provenance: "this message went from this logic"

Every outgoing message records `logic` (eyes, eric, sara, feed, planner, rm_outcome, reply), `because` (the fact, in words), the context items used, the audience and channel, and for a feed the operator and feed name. The E.Y.E.S, Eric and SARA dashboards show only their own messages grouped by their own steps; the message log, CSP journey and agent pipeline show every message with a logic chip and a "because" line; all can be filtered to any node.

## 10. A normal day (India time)

| Time | What happens |
|---|---|
| 08:38–08:50 | SBI reports download; official scheme counts exported |
| **09:50** | SBI database sync into TARA; partner list reconciled |
| every hour, 09:00–20:00 | Calling Sheet copy (contacts, hierarchy, calling log) |
| 10:10 | Google Sheet goal syncs |
| 10:30 | Planner re-plans every goal; E.Y.E.S runs |
| 11:00 | Insights (per-product AI review) |
| every 90 s | **Focus agents re-check their CSPs** and place outputs (new feed items are picked up here) |
| 11:10 / 11:20 / 12:00 | WhatsApp send / email send / email retry |
| 11:35 – 11:50 | Growth scoring, opportunities, **RM plan (11:40)**, commission forecast |
| 12:00 | Agent evaluation (did messages work, 7 days later) |
| through the day | RMs mark calls; the hourly sheet copy shows "Called today"; Watchdog checks every few minutes |

## 11. The schema

### 11.1 Already live (the parts this design reuses)
`business`, `micro_entrepreneur` (the CSP), `goal`, `product_activity`, `progress_event`, `contact_consent`, `agent_plan`, `nudge`, `csp_focus_plan`, `message_hold`, `rm_daily_plan`, `rm_day_target`, `rm_plan_decision`, `growth_score`, `growth_escalation`, `opportunity_csp`, `forecast_*`, `agent_eval_node`, `src_*` (SBI copy), `sheet_csp`, `sheet_call_log`, `sheet_person`, `csp_branch`, `csp_inactivity_*`, `csp_rural_commission_action`, `csp_focus_digest_action`, `agent_feed`, `agent_feed_target`. Full list: [SCHEMA.md](SCHEMA.md).

### 11.2 New tables (all carry `business_id`)

**The hierarchy**
| Table | Columns | Purpose |
|---|---|---|
| `org_node` | `id`, `business_id`, `level` (co, circle, ao, rbo, branch, rm, dc, district, state, sub_ko), `key`, `name`, `parent_id`, `status` (active / unassigned / unknown), `csp_count`, `active_count`, `synced_at`; unique (business, level, key) | every circle, RBO, branch, AO, RM, DC … |
| `org_path` | `node_id`, `ancestor_id`, `depth` | closure table: "all CSPs under node X" in one lookup |
| `org_contact` | `node_id`, `role`, `name`, `email`, `mobile`, `source` | who to reach at a node (escalations read this) |
| `csp_org` | `business_id`, `csp_code`, `micro_entrepreneur_id`, `circle_id`, `rbo_id`, `branch_id`, `ao_id`, `rm_id`, `dc_id`, `district_id`, `state_id`, `rbo_source`, `sources` (JSON), `synced_at` | the CSP's place in every chain; one row per CSP |
| `org_issue` | `run_id`, `business_id`, `kind`, `code`, `detail`, `created_at` | what did not map cleanly (RBO unknown, circle name conflict, AO conflict, DC unassigned …) |

**The focus agent's input and output**
| Table | Columns | Purpose |
|---|---|---|
| `csp_context_item` | `id`, `business_id`, `csp_code`, `source_agent`, `kind`, `payload` (JSON), `priority` (`operator_verbatim`, `must_notify`, `normal`), `must_notify` (audiences), `valid_from`, `valid_until`, `feed_id`, `consumed_by_plan_id`, `created_at` | everything any agent or feed wants the focus agent to know about one CSP |
| `csp_focus_output` | `id`, `plan_id` (→ `csp_focus_plan`), `business_id`, `csp_code`, `audience` (csp, rm, dc, branch_contact, rbo_contact, lho_contact), `channel`, `recipient`, `template_id`, `send_at`, `status`, `nudge_id`, `logic`, `because`, `context_item_ids` (JSON), `feed_id`, `operator` | what was decided for the CSP, the RM and the DC; one row per audience and channel |

**The feed**
| Table | Columns | Purpose |
|---|---|---|
| `agent_feed` (extend) | `+ content_type` (text, text_image, voice), `+ media_ref`, `+ verbatim` (always 1), `+ send_together` | the operator's message |
| `agent_feed_target` (extend) | `+ audience`, `+ channel`, `+ recipient`, `+ blocked_reason` (consent, dnc, no_contact, inactive, channel_off, needs_template), `+ consumed_at` | per CSP and recipient: delivered or why not |

**Spam control and provenance**
| Table | Columns | Purpose |
|---|---|---|
| `contact_log` | `business_id`, `recipient`, `channel`, `day`, `output_id` | who was messaged when |
| `nudge` (extend) | `+ logic`, `+ because` | so the existing dashboards show the logic without new joins |

### 11.3 How the tables connect

```
 business ─1────< org_node >──(parent_id)── org_node
                     │ ▲── org_path (node, ancestor)      org_node ─< org_contact
                     │
 micro_entrepreneur ─1──1─ csp_org ──► org_node (circle, rbo, branch, ao, rm, dc, district, state)
        │
        ├──< csp_context_item >── agent_feed (feed_id)        ◄── E.Y.E.S, Eric, SARA, growth,
        │        │ consumed_by                                     opportunities, RM outcomes,
        │        ▼                                                 sheet calls, replies
        ├──< csp_focus_plan  1───< csp_focus_output ──► nudge ──► (WhatsApp / email / call)
        │                              │ audience = rm  ──► rm_daily_plan (RM's call list)
        │                              │ audience = dc  ──► DC task / message
        │                              └─► contact_log
        │
 agent_feed ─< agent_feed_target ──► micro_entrepreneur;  ─< feed_hop
```

## 12. Build order

1. **Hierarchy:** migration 0082 (`org_*`, `csp_org`), the mapper from `src_csp`, `sheet_csp`, `sheet_person`, `csp_branch`; run after each sheet copy; clean the `org_issue` list.
2. **Context and outputs:** `csp_context_item`, `csp_focus_output`, provenance columns on `nudge`.
3. **Feed through the focus agent:** scope/audience/target tables, preview, verbatim delivery, replies; old direct path runs side by side for one day, then is removed.
4. **Move the three logic blocks behind the focus agent:** SARA first, then Eric, then E.Y.E.S, each compared for a day with its old path.
5. **Dashboards:** logic chip and "because" line; node selector on every dashboard; the new Feed screen.
6. **Wire the rest:** growth, forecast, opportunities and evaluation write context items; Watchdog watches the mapper and the issues.
7. **Second business:** level names and sheet columns become settings.

## 13. Still to confirm

1. **DO / AO:** is the administrative office a parallel parent of the branch (what the data shows) or strictly between LHO and RBO?
2. **Sub(KO) and RL:** what exactly are they, and do they get messages?
3. **Missing RBO names:** where can the full branch → RBO list come from? 261 CSPs have none today.
4. **RM and DC copies:** do they see only their own task, or also a copy of what the CSP received? (default: their own task, with the CSP's context beside it)
5. **Fed message on a day the CSP already got one:** it replaces the lowest-priority automated message for that day (default).
