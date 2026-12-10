# SBI Kiosk hierarchy — schema, how it connects, and the plan

Yes: the hierarchy in the Feed agent is for **SBI Kiosk** (the only business running today). Today the Feed agent knows only one level, **RM → CSP**. The rest of the hierarchy (circle, RBO, branch, AO, DC) is already in TARA's data, but scattered and partly inconsistent. This document defines one proper hierarchy, how every level connects, and the steps to build it. **Nothing here is built yet** — it is the design for your approval.

Related: [DATA_TABLES.md](DATA_TABLES.md), [SCHEMA.md](SCHEMA.md), [AGENTS.md](AGENTS.md).

---

## 1. What the live data says (checked 22 Oct on SBI Kiosk: 554 partners, 542 active)

| Level | How many | Where it comes from today | Problem found |
|---|---|---|---|
| **Circle (LHO)** | 7 (Patna 191, Chandigarh 167, Lucknow 109, New Delhi 36, Maharashtra 30, Mumbai Metro 3, Jaipur 3) | Calling Sheet "Circle (LHO)"; also `csp_branch.lho` | Names differ between sources: sheet says "New Delhi", the branch master says "Delhi" (68 CSPs disagree) |
| **RBO** | 9 | Sheet column "RBO" and `csp_branch.rbo` | The **sheet's RBO is just a number (1–7)**, repeated in every circle, so it identifies nothing on its own. The real RBO name (SAHARSA, GIRIDIH, …) exists only in the branch master, and only for 304 of 565 CSPs (261 have none) |
| **Branch** | 375 | Branch code + name, in both sources | Clean: every branch belongs to exactly one RBO. 5 CSPs have no branch |
| **AO** (administrative office, e.g. "AO ROHTAK") | 33 | Sheet "AO" + "AO Email ID" | An AO spans several RBOs and branches inside one circle, so it is a **second parent of a branch, not a level in the RBO chain**. 1 branch has two AOs |
| **RM** | 3 (Vandana, Shiwani, Amuda) | `micro_entrepreneur.rm_name`, sheet | **Each circle has exactly one RM**: Vandana = Patna; Amuda = Chandigarh; Shiwani = Lucknow + New Delhi + Maharashtra + Mumbai Metro + Jaipur |
| **DC** (District Coordinator) | 10 names | Sheet "District Coordinator" (+ mobile, email) | Each named DC belongs to **one** RM and one circle (Vijay covers two small circles). "**TBA**" is used as a placeholder under 4 circles (no DC yet) |
| **District / State** | 118 districts, 13 states | Sheet, branch master | Fine, used for geography filters only |
| **CSP** | 554 | `micro_entrepreneur` (+ `src_csp`, `sheet_csp`) | 51 terminals are marked Inactive in the sheet |

Contacts available now (`sheet_person`): all 374 branches have an email, 9 of 10 DCs, 9 of 33 AOs, 5 of 7 circle heads, 6 of 9 RBOs, all 3 RMs.

## 2. The hierarchy: two trees over the same CSPs

The CSP is the leaf of two different chains. Both are needed (the bank side for reporting and escalation to the bank, the Eko side for who works the CSP).

```
 BANK SIDE (SBI)                                    EKO FIELD SIDE
 ─────────────────                                  ──────────────
 Circle (LHO)  ────────────┐                         RM  (owns one or more circles)
   │                       │                          │
   ├─ RBO ─ Branch ─┐      ├─ AO (admin office)       └─ DC  (district coordinator)
   │                │      │    └─ many branches            │
   └────────────────┴──────┴──────────► CSP  ◄─────────────┘
                                          (every CSP has ONE circle, RBO, branch, AO, RM, DC)
```

Rules that follow from the data:
1. `circle → rbo → branch → csp` is a strict tree (the RBO key must include the circle, because the sheet's "RBO 3" exists in every circle).
2. `circle → ao → csp` is a second chain; an AO sits inside one circle, a branch may be linked to an AO.
3. `rm → dc → csp` is a strict tree; `rm → circle` is one-to-many (an RM owns whole circles).
4. DC "TBA" is **not a person**. It means "unassigned" and is stored as no DC.

## 3. Schema (new migration 0082; every table carries `business_id`)

```
 business 1 ─────────< org_node >───────── self (parent_id)
                          │  ▲
                          │  └── org_contact (name, email, mobile) 0..n per node
                          │
 micro_entrepreneur 1 ── 1 csp_org  ─── circle_id, rbo_id, branch_id, ao_id, rm_id, dc_id ──► org_node
                          │
 agent_feed 1 ───< agent_feed_scope >──► org_node          (what the operator picked)
 agent_feed 1 ───< agent_feed_target >── micro_entrepreneur (the CSPs it expanded to — exists today)
 org_issue (what did not map cleanly)
```

### `org_node` — every person-group in the hierarchy
| Column | Meaning |
|---|---|
| `id` | stable id (hash of business + tree + level + key) |
| `business_id` | tenant |
| `level` | `circle`, `rbo`, `branch`, `ao`, `rm`, `dc`, `district`, `state` |
| `key` | unique within (business, level): circle name; `circle|RBO name`; branch code; AO name; RM name; `rm|DC name`; `district|state`; state |
| `name` | what people read ("Saharsa", "Branch 7115 Chhatapur") |
| `parent_id` | next level up in its own chain (rbo→circle, branch→rbo, ao→circle, dc→rm, district→state); null for circle, rm, state |
| `status` | `active` / `unassigned` (the TBA placeholder) / `unknown` (RBO not verified) |
| `csp_count`, `active_count` | refreshed by the sync |
| `synced_at` | when the sync last saw it |

### `org_contact` — who to reach at a node
`node_id`, `role` (head, AO, DC, RM, branch manager), `name`, `email`, `mobile`, `source` (sheet / branch master). A node can have several contacts; escalations (E.Y.E.S: DC at 5 days, DC + RM at 7 days) read from here instead of from sheet columns.

### `csp_org` — the CSP's place in every chain (one row per CSP)
`business_id`, `csp_code` (PK with business), `micro_entrepreneur_id`, `circle_id`, `rbo_id`, `branch_id`, `ao_id`, `rm_id`, `dc_id`, `district_id`, `state_id` (all → `org_node`), `rbo_source` (branch master / sheet number / unknown), `synced_at`.
This flat row makes "all CSPs under node X" a single indexed lookup for any level, without walking trees.

### `agent_feed_scope` — what the operator picked for a feed
`feed_id`, `node_id`, `level`, `mode` (`include` / `exclude`). The feed still expands into the existing `agent_feed_target` rows (one per CSP, delivered through the WhatsApp hand-off), so sending is unchanged; the scope is the audit trail ("sent to RBO Saharsa and branch 7115 except …").

### `org_issue` — everything that did not map cleanly (like `source_sync_issue`)
`run_id`, `business_id`, `kind`, `code`, `detail`. Kinds: `circle_name_conflict`, `rbo_unknown`, `branch_missing`, `ao_conflict`, `dc_unassigned`, `rm_circle_conflict`, `csp_not_in_sheet`.

### How this lines up with what already exists
| Existing | Becomes |
|---|---|
| `csp_branch` (565 rows: branch, RBO, LHO) | the **branch master input** for RBO and branch nodes (kept, read-only) |
| `sheet_csp` / `sheet_person` | the **sheet input** for circle, AO, DC, RM and their contacts |
| `growth_score.level` (business, circle, district, rm, csp) | same `level` vocabulary; its node keys can point at `org_node.key` |
| `agent_eval_node.level` (lho, rbo, branch, rm, csp) | same; `lho` is renamed circle in the display, keys already include the circle for RBO |
| `agent_feed_target.rm_name` | stays; gains the full path through `csp_org` |

## 4. Mapping rules (the canonical answers)

1. **Circle name:** one canonical list (Patna, Chandigarh, Lucknow, New Delhi, Maharashtra, Mumbai Metro, Jaipur). "Delhi" in the branch master maps to "New Delhi". Unknown names raise `circle_name_conflict`, never create silent duplicates.
2. **RBO:** name from the branch master via the branch code; if the branch is not in the master, the node is `RBO <sheet number>` under the CSP's circle with status `unknown`, and `org_issue rbo_unknown` is raised (today 261 CSPs).
3. **Branch:** keyed by branch code; name and email from the sheet.
4. **AO:** keyed by AO name, parent = the circle; a branch seen with two AOs keeps the majority AO and raises `ao_conflict`.
5. **RM:** from the sheet/`src_csp` (same value the RM plan uses). An RM's circles are derived, not typed.
6. **DC:** `TBA`/blank → no DC (`dc_unassigned` shown on the page as "DC to be assigned"); otherwise parent = the CSP's RM.
7. **Inactive terminals** stay in the hierarchy (flagged) so counts match the sheet; the Feed agent only targets **active** CSPs with consent, as now.

## 5. The Feed agent with the full hierarchy

- **Picking:** a tree you can open level by level and tick: Circle → RBO → Branch, or RM → DC, or AO, or District/State. Each node shows how many CSPs are in it, how many are active, how many have a phone and consent. A box above lets you pick several nodes at once and exclude some.
- **Preview before sending:** the exact number of people who will get the message, split by circle and RM, and who is left out (no phone, no consent, inactive).
- **Sending:** unchanged — one message per CSP per day through the WhatsApp hand-off, consent and the one-per-day rule enforced.
- **After sending:** each feed shows the scope picked and the delivery result per node, and the effectiveness roll-up (agent evaluation) is shown at the same node.

## 6. Plan

| Phase | What | Output | Done when |
|---|---|---|---|
| **1. Decide** | You confirm section 2 (two trees), the canonical circle list and the DC "TBA" rule; and answer the open questions below | signed-off rules | you reply |
| **2. Schema + mapper** | Migration 0082 (`org_node`, `org_contact`, `csp_org`, `agent_feed_scope`, `org_issue`); `orgMap` that builds all nodes from `src_csp`, `sheet_csp`, `sheet_person` and `csp_branch`; runs after each sheet copy; idempotent | tables filled for SBI Kiosk; tests incl. the tenancy guard | every active CSP has a `csp_org` row; issues listed |
| **3. Clean up the data** | Work the `org_issue` list: the 261 CSPs with no RBO name, the Delhi/New Delhi names, the 5 CSPs with no branch, the one AO conflict, DCs still "TBA" | issue count falling; the branch master filled where the bank gave it | the owner accepts the remaining list |
| **4. API** | `GET /org/tree` (levels, counts), `GET /org/node/:id/csps`, `POST /feed` accepts `scopes` (node ids, include/exclude) and expands them | endpoints with tests | expansion matches `csp_org` exactly |
| **5. Feed screen** | Tree picker, counts, preview, exclude, scope shown on past feeds | the new Feed page in the app | you can send a test feed to one branch and see exactly who is in |
| **6. Use it elsewhere** | E.Y.E.S escalation contacts and the RM/DC lists read `org_contact`; growth scoring and agent evaluation use the same keys; Schedule/Watchdog watch the mapper and `org_issue` | one hierarchy everywhere | no module builds its own copy of the hierarchy |
| **7. Second business** | The level names and the sheet columns they come from become settings per business | a second tenant can define its own levels | later, when there is one |

Effort estimate: phases 2 and 4 are about a day each, phase 5 about a day, phase 3 depends on the bank's data (the RBO names), phase 6 half a day.

## 7. Questions only you can answer

1. **AO:** is "AO ROHTAK" the bank's administrative office that the CSP's branch reports to? (The data says an AO spans several RBOs, so I treat it as a parallel chain, not a level under RBO.)
2. **Where do the 261 missing RBO names come from?** The branch master only covers 304 of 565 CSPs. Can the bank or the SBI report give the full branch → RBO list? Until then they show as "RBO 3 (not verified)".
3. **DC "TBA":** treat as "no DC yet" and, for those CSPs, show the RM as the contact? (This is my default.)
4. **Feed permission:** should an RM be able to feed their own CSPs only, with the owner able to feed anyone? (My default: owner and business admin only, as today.)

---

## 8. Update from the whiteboard (23 Oct)

The whiteboard changes the design in six ways. My reading of it, then what it adds to the schema and the plan. Two items I could not read with certainty are marked **(confirm)**.

### What the whiteboard shows
```
 SBI CO ── LHO ── DO(?) ── RBO ── Branch ── CSP (KO) ── Sub(KO) ── RLs(?)
   ▲ input enters at ANY level                │  │
                                              DC RM   (both attached to the KO; "temp." and "spam." marked on them)
 SBI inventory ─┐
 Kiosk data ────┴──► KO   (the CSP record is built from the bank's inventory + our own data)

 Channels: SMS · WhatsApp · Mail · App notification · Call AI · Call RM · DC      Content: text · text + image · voice
 Top right: "Reply 1" — replies come back
```
1. **Input enters at any level.** A message given to *LHO Chandigarh* is for that LHO only: every RBO, branch and CSP **under it** and nobody else. Given to a branch, it is for that branch's CSPs. The same at SBI CO (everyone), RBO, or a single KO.
2. **The chain is longer at the top and bottom:** SBI CO above the LHO; a **DO** level between LHO and RBO **(confirm: is DO the "AO"/administrative office in the sheet? My data says an AO spans several RBOs inside one circle, so I keep it as a parallel parent of the branch unless you say it is strictly between LHO and RBO)**; and **Sub(KO) → RLs** under the CSP **(confirm: Sub(KO) = the CSP's sub-kiosk operators; what is RL?)**.
3. **The KO record is built from two inputs**, "SBI inventory" (the bank's CSP master) and "Kiosk" (our own data). That is exactly the source sync (SBI database) plus the sheet and branch master we already copy; the hierarchy must keep saying which input each fact came from.
4. **DC and RM hang off the KO, and they are recipients of information, not planners.** Their plan for a CSP is made by that CSP's **focus agent** (see section 9); nothing is sent to them directly by the Feed agent.
5. **Channels:** SMS, WhatsApp, Mail, App notification, Call AI, Call RM, DC. Today only WhatsApp, email and AI call (Login Day) work. **SMS and App notification do not exist yet.** Call RM = an entry on the RM's call list; DC = a task/message to the DC.
6. **"temp." and "spam."** next to DC/RM: the message uses a **template** per channel, and **spam control** limits how often anyone is messaged (one per CSP per day today; the same rule must cover DC, RM and bank-side contacts).
7. **Replies** ("Reply 1") come back to the sender and must be attached to the same feed, node and CSP.

### What this adds to the schema
| Change | Detail |
|---|---|
| `org_node.level` gains `co` (SBI CO, single root), optionally `do`, and `sub_ko` (parent = the CSP) | `csp_org` stays one row per KO; sub-KOs are nodes under the CSP |
| **Scope is a subtree** | `agent_feed_scope(feed_id, node_id, mode)` expands as "node and everything under it". To make this one lookup for any level, add `org_path(node_id, ancestor_id, depth)` (closure table), so "all CSPs under LHO Chandigarh" = rows where `ancestor = that node` |
| **Audience is separate from scope** | new `agent_feed_audience(feed_id, audience, channel, template_id)` where `audience` is one of `csp`, `rm`, `dc`, `branch_contact`, `rbo_contact`, `lho_contact`; so one feed can say "CSPs under LHO Chandigarh by WhatsApp, their DCs by email, their RM as a call task" |
| **One row per recipient and channel** | `agent_feed_target` gains `audience`, `channel`, `recipient` (phone/email/user), `template_id`, so spam control and delivery status are tracked per person per channel |
| **Content** | `agent_feed.content_type` (`text`, `text_image`, `voice`), `agent_feed.media_ref` |
| **Spam control** | `contact_log(business_id, recipient, channel, day)`; a rule table `contact_limit(channel, audience, max_per_day, max_per_week)`; the feed preview shows who is dropped by it |
| **Replies** | `feed_reply(feed_id, target_id, channel, received_at, text)`; shown on the feed and on the CSP |
| **Provenance** | `csp_org.sources` JSON: which of "SBI inventory" / "Kiosk" / sheet / branch master each field came from |

### Plan changes
- **Phase 2** also builds `org_path` and the audience/recipient tables.
- **New phase 4b — audiences and channels:** resolve each audience to real contacts (CSP phone, RM, DC, branch/RBO/LHO contacts from `org_contact`); only WhatsApp, email and AI call send today; SMS and App notification stay switched off and visible as "not connected yet".
- **Phase 5 (Feed screen):** step 1 pick the node (SBI CO / LHO / RBO / Branch / AO / RM / DC / single KO), step 2 pick who gets it and on which channel, step 3 preview with counts and what spam control drops, step 4 send. Replies appear on the feed afterwards.
- **Phase 6:** the same scope picker is reused for Login Day (a call day is already per circle) and for the RM plan.

### Example: "give something to LHO Chandigarh"
Scope = node *LHO Chandigarh* → its 8 RBOs → 116 branches → its 167 CSPs (and their sub-KOs if you want them). Audience = CSPs by WhatsApp + their RM (Amuda) as a call task + the DCs under her (Anil Sharma, Narottam; "TBA" gets no message). Spam control drops anyone already messaged today. Nothing outside Chandigarh is touched.

---

## 9. One focus agent per CSP is the only planner (23 Oct, from the owner)

The owner's rule: **every CSP has its own focus agent** (with its product agents under it), **every other agent feeds its context into that CSP's focus agent**, and **the focus agent alone makes the plan** — for the CSP, and for the CSP's RM and DC (they receive what to do about that CSP). A feed is *information*, never a direct send.

```
 Feed (any node: LHO / RBO / branch / one KO)      Other agents: growth, forecast, opportunities,
        │  expands to the CSPs under the node         E.Y.E.S, Eric, evaluation, sheet calling log,
        ▼                                             SBI data, RM outcomes, replies
   context item per CSP  ◄───────────────────────────────────┘
        │
        ▼
   ┌───────────── CSP FOCUS AGENT (one per CSP) ─────────────┐
   │ reads: its context items + its product agents' views     │
   │        (PMJJBY, PMSBY, APY, PMJDY … each a sub-agent)    │
   │ decides: ONE focus, what to say, which channel, when     │
   └───────┬──────────────────┬───────────────────┬───────────┘
           ▼                  ▼                   ▼
   message to the CSP    entry on the RM's     task/message to the
   (WhatsApp / email /   call list (Call RM)   DC (info + what to do)
   AI call; SMS/app later)
```

### What this means for the design
1. **The Feed agent stops sending.** Today `agent_feed_target` is appended straight to the WhatsApp export (shape `feed`), bypassing the focus agent. In the new design a feed creates one **context item per CSP in scope**; the CSP's focus agent decides whether, when, on which channel and in what words the CSP hears it, within consent and the one-message-per-day rule. **A message the operator writes is delivered exactly as written** (see the rule below): the focus agent decides only the order and the slot, never the words, and it cannot drop it.
2. **RM and DC plans are projections of the CSP plans.** The RM's call list already comes from the planner; it becomes "every CSP focus plan whose output includes Call RM for this RM". The DC sees "every CSP in my district whose focus plan includes a DC task". No separate RM-level or DC-level planner.
3. **Every agent writes context the same way.** One table of context items per CSP (source agent, kind, text/data, valid until, priority). The focus agent reads them all; this replaces each agent having its own side channel.
4. **Product agents stay per CSP and per product** and report to the focus agent (this is the existing per-goal planner → CSP focus merge, now fed by context items too).
5. **Replies come back as context** for the same CSP's focus agent, which decides the next step.

### Schema additions (on top of section 8)
| Table | Purpose |
|---|---|
| `csp_context_item(id, business_id, csp_code, source_agent, kind, payload, priority, valid_from, valid_until, feed_id, consumed_by_plan_id, created_at)` | everything any agent or feed wants the focus agent to know for this CSP; `kind` examples: `feed_message`, `growth_alert`, `rm_outcome`, `reply`, `escalation` |
| `csp_focus_plan` (exists) + `csp_focus_output(plan_id, audience, channel, recipient, template_id, send_at, status, nudge_id)` | what the focus agent decided for the CSP, the RM and the DC, one row per audience and channel |
| `agent_feed_scope` (section 8) | what was picked; expands to `csp_context_item` rows, not to sends |
| `agent_feed_target` | becomes a **tracking** table: per CSP in scope, whether the item was consumed and what came out (message sent, RM task, DC task, dropped by spam/consent) |

### Plan changes
- **Phase 2:** also creates `csp_context_item` and `csp_focus_output`.
- **New phase 4c — feed through the focus agent:** the feed API writes context items; the supervisor/focus planner reads them on its next 90-second pass; the nudge sender and the RM/DC lists read `csp_focus_output`. The old `shape 'feed'` direct hand-off is removed only after one day of side-by-side checking (same people reached, nobody twice).
- **Phase 6:** growth, forecast, opportunities, E.Y.E.S, Eric and evaluation each switch to writing `csp_context_item` instead of their own paths.

### Questions this raises
1. Should an RM or DC ever see a message that went to the CSP (a copy), or only their own task about the CSP? (My default: only their own task, with the CSP's context shown beside it.)
2. For a `must_deliver` feed, may the focus agent delay it beyond today if the CSP already got a message today? (My default: no, it replaces the lowest-priority message for that day.)

---

## 10. Eric, E.Y.E.S and SARA are logic, and the logic stays (23 Oct, from the owner)

Eric, E.Y.E.S and SARA are not separate agents. Each is a **block of business logic** — the rules and numbers that decide *what is true about a CSP and what should be said*. In the new design they keep every rule they have today, but they stop acting on their own: each one **writes a context item for the CSP's focus agent** (section 9), and the focus agent decides the channel, timing and wording.

| Logic | What it knows (kept exactly) | Today it acts by | In the new design it emits | The focus agent then |
|---|---|---|---|---|
| **E.Y.E.S** (inactivity control) | The ladder: 3 days without a transaction → message the CSP; 5 days → also the DC; 7 days → the DC and the RM. Inactivity days are real transaction days (not the daily sheet rewrite); memory checkpoints per CSP; escalate if nothing changes | Called by the daily sweep; messages and escalates itself | `kind = inactivity`, with `days_inactive`, the checkpoint reached and the **audiences the ladder requires** (csp / dc / rm) | Places the CSP message, a DC task at 5 days, a DC + RM task at 7, at the right time and channel |
| **Eric** (rural commission assurance) | The fixed ₹2,000 rural commission: login-day target 21 and the transaction target; each CSP's gap; two windows a month (days 1–5 and 24 onwards), once per partner per window; email-only until a WhatsApp template exists | A daily job that emails the CSP inside the windows | `kind = rural_commission_gap`, with login days done/needed, transactions done/needed, the window and the money at stake | Chooses when in the window and which channel is allowed; keeps "once per window" |
| **SARA** (scheme achievement) | The DFS slab table (Slab-1 … Super), "3 of 4 schemes" rule, each CSP's PMJJBY/PMSBY/APY/PMJDY target, achieved, remaining and the next step; the message tones and the learning of which tone works | Builds the daily digest and the WhatsApp export itself | `kind = scheme_status`, with the four counts, the slab now, the slab to reach, the cheapest next enrolments, and the tone suggestion | Picks the one focus product (the supervisor's job today), merges it with everything else, and writes one message |

### Rules for these blocks in the new design
1. **Logic lives in one place and is called, not copied.** The ladder, the windows and the slab rules stay in their modules (`inactivityControl`, `ruralCommission`, `focusDigest` + `agent/domain/slabRules.js`); the hierarchy and the focus agent never re-implement them.
2. **They are inputs, not senders.** After the change none of the three sends a message by itself. They output the *facts and the required audiences*; the focus agent turns them into messages, RM tasks and DC tasks inside consent, one-message-a-day and the template rules.
3. **Their required audiences are respected.** E.Y.E.S's "tell the DC at 5 days, the DC and RM at 7" becomes a `must_notify` list on the context item; the focus agent may choose channel and wording but may not drop a required DC/RM task.
4. **Per-node effects are free.** Because they run per CSP and the hierarchy is `csp_org`, "how many CSPs under LHO Chandigarh are at the 5-day inactivity step" is one query.
5. **Their audit tables stay** (`csp_inactivity_action`, `csp_rural_commission_action`, `csp_focus_digest_action`), now written when the focus agent actually delivers their item.

### Plan impact
- **New phase 4d — move the three logic blocks behind the focus agent:** each module gets an `emit(csp)` that returns the context item (no sending); the old direct path runs in parallel for one day with a comparison (same CSPs reached, nobody twice); then the direct path is switched off.
- Order: **SARA first** (it already goes through the planner), then **Eric** (smallest, once a month), then **E.Y.E.S** (it has escalations to the DC and RM, so it is the most sensitive).
- The Schedule page keeps showing them as logic blocks with their last run and the number of items emitted.

---

## 11. A message the operator feeds goes out as written (23 Oct, from the owner)

When you feed a message, **it is sent. The words are not changed, shortened or replaced by the focus agent.** The focus agent still plans everything around it, but it is a *delivery* job, not an editing job.

| Question | Rule |
|---|---|
| Who may change the words? | Nobody after you press send. The text, and any image or voice you attached, goes to the CSP exactly as written. The preview you see is the message that is sent. |
| What does the focus agent decide? | Only **when** (the slot today) and **on which channel** among the ones you allowed. It places your message first; its own automated message for that CSP waits. |
| Does it count as the day's one message? | Yes. A fed message is that CSP's message for the day, and it **displaces** the automated one (which moves to the next day), so the CSP never gets two. If two fed messages hit the same CSP on the same day, they go in the order created, one per day, the second tomorrow, unless you mark the feed "send together" (then the texts go as one message, in order). |
| What can stop it? | Only the hard stops, and the preview lists each one before you send: **no consent for that channel**, **do-not-contact**, **no phone/email on file**, **inactive terminal** (unless you include inactive ones), and **a channel that is not connected**. Nothing else: not spam control, not the focus agent's own plan. |
| What if it is stopped? | It is never dropped silently. The feed shows each CSP that did not get it and the exact reason, and the operator can fix it (for example get consent) and send again to just those CSPs. |
| WhatsApp rules | A free-text message to a CSP outside the 24-hour window needs an approved template. A fed message that is not an approved template is shown in the preview as "needs template approval" and goes the moment it is approved; nothing is rewritten to make it fit. |
| RM and DC | If you choose RM and DC as audiences, they get the same text, as written, as information. |

What stays with the focus agent: the CSP's **own** automated messages (SARA, Eric, E.Y.E.S, product nudges) — those it merges, orders and words. The line is simple: **your words are yours; its words are its own.**

Schema impact: `agent_feed.verbatim = 1` (always), `agent_feed_target.blocked_reason` (consent / DNC / no_contact / inactive / channel_off / needs_template), and `csp_context_item.priority = 'operator_verbatim'`, which the focus agent places first and cannot edit. The preview endpoint returns, per CSP, either "will receive" or the blocking reason, so what you approve is exactly what happens.

---

## 12. Every dashboard shows which logic a message went out from (23 Oct, from the owner)

The dashboards where you select and look (E.Y.E.S, Eric, SARA, the message log, the CSP journey, the agent pipeline) keep working the same way after the focus agent becomes the sender. The only change is that **every message that went carries its origin**, and each dashboard shows it: *"this message went because of this logic"*.

### What is recorded on every outgoing message
| Field | Meaning | Example |
|---|---|---|
| `logic` | which block produced the reason | `eyes`, `eric`, `sara`, `feed`, `planner` (product nudge), `rm_outcome`, `reply` |
| `because` | the fact the logic found, in words | "No transaction for 5 days (checkpoint 5)", "Needs 2 more login days and 14 transactions for the ₹2,000 rural commission", "PMJJBY 3 short of Slab-2" |
| `context_item_ids` | the context items the focus agent used to write or place it | one or more, so a message built from SARA + a feed shows both |
| `audience` / `channel` | who it went to and how | CSP by WhatsApp, DC task, RM call entry |
| `sent_by` | for a fed message: the operator and the feed | "Sumit, feed 'Diwali reminder'" |

If one message was built from several logics (for example SARA's slab status and E.Y.E.S's inactivity), it lists **all** of them, with the main one first; the focus agent's choice of main logic is shown ("chose E.Y.E.S over SARA because …").

### Where it shows
- **E.Y.E.S dashboard:** only messages whose logic includes `eyes`, grouped by ladder step (3 / 5 / 7 days), with the CSP, the days inactive, and the DC/RM tasks it created.
- **Eric dashboard:** only `eric`, grouped by window (month start / month end), with login days and transactions needed.
- **SARA dashboard:** only `sara`, with the four scheme counts, the slab, the tone, and whether the count went up afterwards (the learning signal).
- **Message log / CSP journey / agent pipeline:** every message with a **logic chip** ("E.Y.E.S", "Eric", "SARA", "Fed message", "Product nudge") and a one-line "because …"; click it for the context items behind it.
- **Feed page:** per CSP, delivered or the blocking reason, with the same chip, and the replies.
- **Select-and-see works at any node:** choose LHO Chandigarh (or an RBO, branch, RM, DC, one CSP) and every dashboard filters to the CSPs under it, so "which E.Y.E.S messages went in LHO Chandigarh this week" is one selection.

### Schema impact
- `csp_focus_output` (section 9) gains `logic`, `because`, `context_item_ids` (JSON), `feed_id`, `operator`.
- `nudge` gets the same `logic` and `because` (copied when the focus agent creates the nudge), so the existing dashboards, which read `nudge`, can show them without new joins; old rows show "Product nudge" or the shape they have today.
- The existing action tables stay (`csp_inactivity_action`, `csp_rural_commission_action`, `csp_focus_digest_action`) and are written when the message is actually delivered, so each logic's own dashboard keeps its history.

### Plan impact
- **Phase 2:** add the provenance columns above.
- **Phase 4d (moving E.Y.E.S, Eric and SARA behind the focus agent):** the logic and `because` are filled at the same time each block starts emitting context.
- **Phase 5/6:** add the logic chip and filter to the dashboards listed above; add the node selector to them (reusing the Feed screen's tree picker).
- Check before switching off an old path: for one day, every message sent has a `logic` and a `because`; any message without one is a bug.

> Update: `agent_feed_scope`, `agent_feed_audience`, `feed_delivery`, `feed_reply` and `contact_limit` described above were never used and were removed in migration 0085. What an operator feeds is a `context_item` plus `feed_hop` rows.
