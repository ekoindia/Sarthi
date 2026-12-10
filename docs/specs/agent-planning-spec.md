# Agent Planning & Behavior Specification — Goal-Based Agent Builder Platform

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Derived from:** [`docs/product/prd.md`](../product/prd.md) §5, §7 and [`docs/specs/functional-spec.md`](functional-spec.md)
§4–§8, using the entities/enums/schema defined in [`docs/architecture/data-model.md`](../architecture/data-model.md).
**Scope note:** This document specifies agent *behavior* — the decision procedure an
agent runs, how it measures and re-plans, how humans steer it, the guardrails that bound
it, and how its output maps to the daily `.md` export. It does not specify the
underlying model/prompting/training architecture (explicitly out of scope per PRD §5.4,
§9.2) — it specifies the deterministic *contract* that architecture must satisfy: given
these inputs, produce these outputs, honoring these constraints, in this order.

---

## 0. How to read this document

Every object named below (`Goal`, `ProgressEvent`, `AgentPlan`, `Nudge`, `AgentFeedback`,
`PlanStatus`, etc.) is the entity/enum defined in `docs/architecture/data-model.md` §1–§3 — this
document does not redefine them, only specifies the *behavior* that reads and writes
them. Field references use the data-model's exact attribute names so an implementer can
trace every decision step to a concrete read or write.

---

## 1. The agent decision loop

### 1.1 Unit of planning

An agent plans **per (MicroEntrepreneur × Goal)** — one `AgentPlan` per active Goal, not
one plan per partner or one global campaign (PRD §5.2). A partner with three active
Goals is reasoned about three times, independently, even if the resulting `Nudge`s are
later consolidated for delivery (§5.2 below). This keeps the "why" traceable to one
Goal's data, never a blended justification.

### 1.2 Trigger cadence

The loop runs for every `active` Goal:
- **On a fixed daily cadence** (minimum, per PRD §5.2), ahead of the day's plan export
  cutoff (functional-spec §8.1).
- **Event-triggered**, ahead of the next scheduled cycle, when any of the following
  change the Goal's planning inputs:
  - a new `ProgressEvent` is recorded against the Goal (functional-spec §5.2, §5.5);
  - an `AgentFeedback` item becomes `active` or `revoked` whose scope matches this
    Goal/ME/segment/business (§3 below);
  - the Goal's own status changes (e.g. `paused` → `active`);
  - a Monthly Goal's period rolls over (new `current_period_start`/`current_period_end`).

A cycle that finds **no change** in any input since the last run still re-evaluates
guardrails (frequency window, quiet hours) because those are time-dependent even when
the underlying Goal data is static — a plan can go from `parked` to eligible again purely
because a fatigue window elapsed.

### 1.3 The pipeline

Each cycle, for one Goal `G` belonging to ME `M`, the agent runs the following ordered
steps. Steps are ordered because a later step may short-circuit to `parked`/`failed`
without needing to compute the ones after it (e.g. no point drafting message copy for a
Goal already `achieved` this period).

| # | Step | Reads | Writes / decides |
|---|---|---|---|
| 1 | **Ingest signals** | `Goal`, all `ProgressEvent`s in the current window, `Business` config, `MicroEntrepreneur` profile, prior `AgentPlan`/`Nudge` history for this Goal, `active` `AgentFeedback` scoped to this plan/goal/ME/segment/business | working context for this cycle |
| 2 | **Compute progress & pace** | applies the roll-up rule in data-model §2.2 | `progress_value`, `progress_pct`, `pace_status` |
| 3 | **Compute movement since last check** | current `ProgressEvent` vs. the immediately prior one | trend delta (e.g. "+₹4,000 in 3 days" or "flat for 6 days") — this is the raw material of "why" |
| 4 | **Decide: is a nudge warranted at all this cycle?** | `pace_status`, Goal `status`, fatigue counter, quiet hours, consent, `AgentFeedback` suppression | **park** (with `WithheldReason`) or **proceed** |
| 5 | **Draft the "what"** | gap-to-target, days remaining, trend delta | the nudge's substance |
| 6 | **Select the channel ("how")** | consent flags, `Business.default_channels_allowed`, urgency, channel-fatigue/rotation history, `preferred_channel` | `Nudge.channel` |
| 7 | **Construct the "why"** | the exact `ProgressEvent` value(s)/dates from step 3 | `Nudge.why` — must cite real numbers, never a generic template |
| 8 | **Construct the CTA** | gap-to-target sized against days remaining | `Nudge.cta` (+ optional `cta_link`) |
| 9 | **Apply active feedback** | matching `AgentFeedback` rows | may override/constrain steps 5–8; records which feedback ids were applied |
| 10 | **Assign priority, language, send_window** | Goal `priority`, ME `preferred_language`/`quiet_hours` | `Nudge.priority`, `language`, `send_window` |
| 11 | **Version & diff against prior plan** | previous `AgentPlan.version` for this Goal | new `AgentPlan.version`; `is_new_since_review` set if content materially changed |
| 12 | **Assign `PlanStatus`** | outcome of steps 4–11 | `verified` (carried over only if content is unchanged from an already-acknowledged version) / `running` / `parked` / `failed` |

**Step 4 in detail — the park/proceed gate**, evaluated in this order (first true wins):

1. Goal not `active` (e.g. `paused`, `achieved`, `missed`, `cancelled`) → **no plan is
   generated at all** for this cycle (not even a `parked` one — nothing to plan for a
   Goal not open for planning; functional-spec §4.6, AC5).
2. Current-period target already met (`pace_status = achieved` for a Monthly Goal's
   current period, or Goal `status = achieved` for a one-time Goal) → **park**,
   `withheld_reason = goal_already_achieved`.
3. Fatigue counter (`nudge_count_in_window`) at or above the effective cap (§4.1) →
   **park**, `withheld_reason = fatigue_cap`.
4. No consented, business-allowed, contactable channel exists for this ME (e.g. only
   channel with `_opt_in = true` is one the Business has disabled, or the contact field
   for that channel is missing) → **fail**, `withheld_reason = missing_contact` (this is
   a `failed` plan, not `parked` — it needs operator attention, functional-spec §7.3).
5. An `active` `AgentFeedback` with `directive_type = suppress_contact` matches this
   plan/ME/segment/business for the current date → **park**,
   `withheld_reason = operator_suppressed`.
6. Current time falls inside the ME's `quiet_hours` window for every viable channel →
   **park** for today, `withheld_reason = quiet_hours` (re-evaluated next cycle, not a
   standing park).
7. None of the above → **proceed** to steps 5–12.

### 1.4 Channel-selection policy (step 6, detail)

Channels are ranked from least to most intrusive by default:
`sms` → `whatsapp` → `email` → `call`. The agent selects the **least intrusive channel
that is consented, business-allowed, and has not already been tried for this Goal in the
current fatigue window**, escalating up the list only when:
- `pace_status = at_risk` or `missed` **and** time remaining is short (e.g. <20% of the
  period/deadline left), or
- a prior nudge on a lower-intrusion channel in this window produced no recorded
  progress movement, or
- an `AgentFeedback` `priority_change` directive explicitly raises urgency for this
  Goal/segment.

`call` is never the default first choice regardless of urgency — it is only selected
when the escalation conditions above are met **and** it is the ME's `preferred_channel`
or `call_opt_in = true` with no better-fit lower channel available, **and** it survives
the Call-specific guardrail (§4.4). `preferred_channel` is honored when it is itself
consented and business-allowed; it does not override the escalation ordering (a partner
who prefers SMS still gets SMS first even under mild urgency, but a partner who prefers
Call is not defaulted to Call for a routine on-track nudge).

### 1.5 Why every plan must be reproducible

Steps 1–12 are a function of stored data, not free judgment: the same `Goal` +
`ProgressEvent` set + `AgentFeedback` set + guardrail config must always yield the same
plan. This is what makes the "why" auditable (§6) and what makes re-planning after an
`AgentFeedback` change a traceable diff rather than a black-box re-roll.

---

## 2. Measuring movement & re-planning

### 2.1 The progress signal

`Goal.progress_value` / `progress_pct` / `pace_status` are **derived**, never stored
independently (data-model §2.2) — the agent always recomputes them from the underlying
`ProgressEvent`s at the start of each cycle (step 2), so a correction to historical data
(functional-spec §5.6) or a fresh `ProgressEvent` is reflected the very next cycle with
no separate "publish" step.

### 2.2 Monthly (recurring) goals

- Progress is windowed to the **current period only** (`current_period_start` →
  `current_period_end`); a `ProgressEvent` belongs to a period via its `period_key`.
- Achieving the target inside a period sets that period's `pace_status = achieved` but
  does **not** close the Goal — the agent's planning gate (step 4, rule 2) parks further
  nudges for the rest of that period, then re-arms automatically at the next
  `period_anchor_day` rollover.
- At rollover: if `direction = increase` with a Growth-% baseline mode, the effective
  `target_value` for the new period is recomputed from the just-closed period's actual
  (functional-spec §4.2) before the agent's next cycle runs — so the agent always plans
  against the *current* period's effective target, never a stale one.
- **Movement, for a Monthly goal, is inherently comparative**: the "why" a Monthly-goal
  nudge gives is framed against *pace within the period* ("48,000 of 50,000 with 4 days
  left, pace slipped after a flat week") — not just a cumulative percentage, because the
  business goal (PRD §1) is month-on-month growth, and a flat trend late in the period is
  the actionable signal even if the cumulative number still looks large.

### 2.3 One-time goals

- Progress is cumulative against a single `due_date`; there is no reset.
- Reaching `target_value` sets Goal `status = achieved` and **closes** it — the planning
  gate (step 4, rule 1) then permanently excludes this Goal from further cycles.
- Passing `due_date` unmet sets `status = missed`, also closing planning — a missed
  one-time Goal is a dashboard/reporting fact (functional-spec §7 pace status "missed"),
  not something the agent keeps nudging against.
- **Movement, for a one-time goal, is framed against the deadline**: the "why" leads with
  time-to-deadline and the absolute remaining gap ("2 of 2 documents still missing, 3
  days to compliance deadline"), since there is no period to compare pace within — urgency
  compounds monotonically as `due_date` approaches rather than resetting.

### 2.4 Re-planning is always a new version, never an edit

A re-plan **supersedes** the prior `AgentPlan` (increment `version`, set the old
version's `superseded_by`) rather than mutating it in place — this preserves the full
history of what the agent decided and why at each point, which is what the
"changed-since-review" audit trail (§3.3, §6) depends on. `is_new_since_review` is set
whenever the new version's `channel`, `rationale`, or any `Nudge`'s `what`/`why`/`cta`
differs materially from the version last acknowledged — a version bump with identical
content (e.g. re-run with no new data) does not need re-review.

---

## 3. Human-in-the-loop steering

### 3.1 What an operator/admin can give the agent

Per functional-spec §6.3–§6.4, every steering input becomes an `AgentFeedback` record
with a `scope`, a `directive_type`, and a `duration`:

| `directive_type` | What it constrains | Example |
|---|---|---|
| `channel_restriction` | Removes one or more channels from step 6's candidate set for the given scope | "No Call for this partner this month" |
| `suppress_contact` | Forces step 4 rule 5 → `parked` for the given scope/window | "Don't contact this partner this week" |
| `priority_change` | Shifts step 4's urgency thresholds and step 6's escalation sensitivity up or down | "Prioritize this Goal type more aggressively for Gold-tier partners" |
| `tone` | Constrains step 5's copy register (e.g. formality, directiveness) without changing the underlying "why" data | "Tone was too aggressive for this partner tier" |
| `other` | Free text, always available, applied at the agent's best-effort interpretation and always surfaced verbatim in the plan's rationale trail | anything not covered above |

`scope` (`plan` / `goal` / `micro_entrepreneur` / `segment` / `global`) determines which
future planning cycles the directive is matched against in step 1's ingest — a
`plan`-scoped item applies only if a subsequent cycle re-plans that exact Goal; a
`segment`-scoped item (e.g. all Gold-tier partners in a Business) matches step 1's ingest
for every Goal belonging to an ME carrying that tag/tier. `duration`
(`effective_from`/`effective_until`) bounds the window a directive is considered
`active`; it auto-transitions to `expired` once `effective_until` passes without needing
manual revocation.

### 3.2 How the agent incorporates a directive

Directives are applied at **step 9** of the pipeline — after the agent has drafted its
own reasoning (steps 5–8) from the data, so the plan's rationale can distinguish "what
the data says" from "what the operator asked us to do about it." A directive can:
- remove a channel from the candidate set before step 6 finalizes (`channel_restriction`);
- force the step-4 outcome to `parked` regardless of what steps 5–8 would have produced
  (`suppress_contact`);
- re-weight step 4/6's urgency thresholds (`priority_change`);
- constrain step 5's copy register without altering the factual "why" (`tone`);
- anything else, applied best-effort with the raw instruction text preserved
  (`other`).

A directive is never allowed to fabricate or suppress the factual basis of the "why" —
it can change channel, timing, tone, or priority, but it cannot make the agent claim
progress that didn't happen or hide a real at-risk status from the reviewer. This is a
hard constraint on the planning pipeline, not a configurable option.

### 3.3 Closing the loop — feedback effect visibility

Every `AgentFeedback` row accumulates `applied_in_plan_ids` — every `AgentPlan` version
whose step 9 actually incorporated it. At the next planning cycle after a directive is
submitted, the resulting plan (or explicit absence of a plan) must be traceable back to
it:
- If it changed a plan: that plan version's rationale carries a visible reference (e.g.
  "Reflects operator feedback from 2026-07-24: no Call this week") and the directive's
  `applied_in_plan_ids` is updated.
- If it had no applicable effect this cycle (e.g. conditions no longer match, or the
  Goal closed before the next cycle): the platform surfaces this explicitly rather than
  leaving the reviewer to infer it (functional-spec §6.3 step 7) — "No applicable plans
  this cycle" is a first-class outcome, not silence.

### 3.4 Acknowledgment vs. steering — two distinct actions

**Acknowledge** (functional-spec §6.2) is a passive trust signal — "I've seen this plan
version and it's fine" — and does not by itself change what the agent plans next.
**Nudge-the-agent** (this section) is the only mechanism that changes future planning
behavior. A plan that changes after acknowledgment is automatically un-acknowledged and
re-flagged (§6.6) — acknowledgment is version-scoped, never a standing approval.

---

## 4. Guardrails

Guardrails are evaluated **before** any nudge copy is finalized (they gate step 4, or
constrain steps 5–8) — they are hard constraints the agent cannot reason its way around,
distinct from the agent's own judgment about urgency/tone.

### 4.1 Frequency caps

- Each `Business` has a `nudge_frequency_cap` (nudges per partner per rolling 7 days;
  functional-spec §1.3), falling back to a platform default if unset.
- The agent tracks `nudge_count_in_window` per ME across **all** that ME's Goals (not
  per-Goal) — a partner with three active Goals sharing one cap prevents the "three
  goals, three separate agents, nine nudges a week" fatigue failure mode.
- When the cap is reached, step 4 rule 3 parks **every** Goal's plan for that ME for the
  remainder of the rolling window, not just the Goal that pushed over the cap — the cap
  is a partner-level ceiling, not a per-Goal allowance.
- Priority ordering when multiple Goals compete for the remaining cap headroom: `Goal.
  priority` (`urgent` > `high` > `normal` > `low`), then `pace_status` (`missed`/`at_risk`
  before `on_track`), then earliest `due_date`/period-end.

### 4.2 Quiet hours

- `MicroEntrepreneur.quiet_hours` (`{start, end, tz}`) defines a do-not-disturb window.
  Step 4 rule 6 parks the cycle if the *only* viable send time today falls inside it;
  otherwise step 10 sets `Nudge.send_window` to the nearest viable time outside quiet
  hours, still within the current plan day.
- Absent an ME-level override, the Business's `default_timezone` and a platform-default
  quiet window (e.g. no Call/SMS before 09:00 or after 20:00 partner-local time) apply.

### 4.3 Do-not-contact

- Per-channel consent (`sms_opt_in` / `whatsapp_opt_in` / `email_opt_in` / `call_opt_in`)
  is a hard filter at step 6 — a channel with consent `false` is never in the candidate
  set, full stop, regardless of urgency (functional-spec §2.3, AC2).
- `Business.default_channels_allowed` is a ceiling that further restricts the candidate
  set platform-wide for that Business, independent of individual consent (functional-spec
  §1.3, AC5) — e.g. a Business that disables Call removes it even for a partner who has
  `call_opt_in = true`.
- An `AgentFeedback` `suppress_contact` directive is a temporary, targeted do-not-contact
  instruction layered on top of the above (§3.1) — it expires per its `duration` and does
  not alter the underlying consent record.
- A partner or Goal set to `inactive`/`paused` is excluded entirely at ingest (step 1) —
  never reaches step 4.

### 4.4 Tone & compliance constraints for financial nudges

Because many Goals concern financial products (sales targets, trading balance), step 5's
copy drafting is constrained platform-wide, independent of any per-partner
`AgentFeedback`:
- **No guaranteed-outcome or return-promising language** (e.g. never "guaranteed
  returns," never implying certainty of earnings) — the nudge frames progress and gap,
  not a promise.
- **No coercive or shame-based framing** — urgency is conveyed via factual gap/deadline
  ("₹2,000 short with 4 days left"), never via pressure tactics or implying penalty
  beyond what the Goal/Business genuinely enforces.
- **Every claim in `why` must trace to a real `ProgressEvent`** (§1.5, §6) — no
  motivational filler presented as fact.
- **Call is a distinguished, higher-scrutiny channel** (PRD §11): every Call-channel plan
  is visually flagged in review queues regardless of acknowledgment status
  (functional-spec §6.6). A Business may opt into a stricter guardrail — **"Call requires
  approval before export"** — under which an unapproved Call `Nudge` is excluded from
  that day's `.md` export (`withheld_reason` semantics extend to an export-time
  exclusion) until an operator explicitly approves it; this is a per-Business
  configuration, not agent discretion.
- **Compliance-deadline Goals** (e.g. KYC document submission with a regulatory
  `due_date`) get factual, non-alarmist copy that states the deadline and required
  action plainly — the agent does not editorialize about consequences beyond what the
  Goal/Business has configured as the actual compliance requirement.

---

## 5. From internal plan to the daily `.md` export

### 5.1 Field mapping — `AgentPlan`/`Nudge` → `daily-plan.v1`

The daily export (data-model §5) is a direct rendering of the current-version,
export-eligible `Nudge`s. No field in the `.md` document is computed independently of
the underlying plan objects:

| `.md` field (data-model §5.4) | Source |
|---|---|
| `### {full_name} ({external_ref})` heading | `MicroEntrepreneur.full_name`, `external_ref` |
| `business` | `Business.name` (via ME's `business_id`) |
| `preferred_language` | `MicroEntrepreneur.preferred_language` (falls back to Business `default_locale`) |
| `goals_referenced` | every Goal with an export-eligible `Nudge` today, listed as `{Goal.external_ref} ({Goal.goal_type})` |
| `#### Nudge {id}` block `goal_ref` | `Nudge.goal_id` → Goal's `external_ref` |
| `plan_status` | the owning `AgentPlan.status` at export time |
| `channel` | `Nudge.channel` |
| `priority` | `Nudge.priority` |
| `language` | `Nudge.language` |
| `what` | `Nudge.what` |
| `why` | `Nudge.why` |
| `cta` / `cta_link` | `Nudge.cta` / `Nudge.cta_link` |
| `send_window` | `Nudge.send_window` |
| `## Withheld` table | `Nudge`s with `status = withheld`, keyed by `withheld_reason` |
| front-matter `totals` | derived counts over all included `Nudge`s at generation time |

### 5.2 Assembling one day's plan across all entrepreneurs

1. **Cutoff**: at the Business's (or platform default) configured review-window cutoff
   (functional-spec §8.1), the export job takes a snapshot of every Goal's **current**
   `AgentPlan` version.
2. **Inclusion filter**: a `Nudge` is included only if its owning `AgentPlan.status` is
   `verified` or `running` (acknowledgment is not required for inclusion, PRD §10) **and**
   it has not been excluded by a channel-approval guardrail (§4.4) still pending approval
   at cutoff. `parked` and `failed` plans contribute no `Nudge` to the body; they surface
   only in the `## Withheld` summary.
3. **Grouping**: included `Nudge`s are grouped first by `MicroEntrepreneur` (one `###`
   block per partner, so a partner with multiple active Goals gets one heading and
   multiple `#### Nudge` sub-blocks rather than being repeated) — this reflects the
   requirement that per-Goal reasoning stays distinct even when delivery is consolidated
   under one recipient (PRD §5.2).
4. **Business grouping**: for a platform-wide export, entrepreneur blocks are further
   sub-headed by `Business`; for a per-Business export, the file is scoped to that
   Business's partners only (functional-spec §8.2 naming convention).
5. **Totals & checksum**: front-matter `totals` (entrepreneur count, nudge count,
   channel breakdown) and `checksum` are computed over the final included set, after
   filtering — never over the pre-filter candidate set, so the numbers a Comms Platform
   or dashboard reads always match what's actually in the body.
6. **Finalization**: the rendered document is written as the `DailyPlanExport.md_document`,
   `status` set to `finalized`, and handed off — a late-breaking correction before
   consumption triggers an Operator-initiated re-run (functional-spec §8.1), which
   supersedes the prior file, both retained for audit.

### 5.3 What never appears in the export

- `parked`/`failed` plans' `Nudge` content (only their count + reason, in `## Withheld`).
- Any internal-only field (`rationale` prose stays inside the plan-review UI; the
  export's `why` is the same factual reasoning but is written to also serve as
  partner-facing-adjacent context for the Comms Platform, not raw internal notes).
- Anything the agent drafted but a directive (§3.2) overrode — only the final,
  post-directive version is exported; superseded versions remain in history, not in the
  day's file.

---

## 6. Explainability requirements

The platform's central trust mechanism (PRD §5.3) is that a human can **see, notice, and
acknowledge** what every agent is doing before it reaches a partner. This is not
satisfied by the export alone (which a human reviews only after the fact if at all) — it
must be true of every plan at generation time, inside the review UI (functional-spec
§6).

Non-negotiable requirements:

1. **Every `Nudge` carries a non-empty `why`, and it must be traceable to specific
   `ProgressEvent` data** — a value, a date, and (for Monthly goals) the period it
   belongs to. A "why" that is a generic template with no data reference is a spec
   violation, not a stylistic weakness.
2. **Every `AgentPlan` carries a `rationale`** distinct from any single `Nudge`'s `why` —
   the Goal-level reasoning (why this urgency, why this channel, why now) that a reviewer
   reads before drilling into per-nudge detail.
3. **Every plan visibly states which `AgentFeedback` (if any) shaped it** — per §3.3, a
   reviewer must never have to guess whether their steering was applied.
4. **Every plan's `PlanStatus` is visibly justified** — a `parked` plan shows its
   `withheld_reason`; a `failed` plan shows the specific unresolved condition (e.g. "no
   consented channel"); these are never left as a bare status chip with no explanation
   one click away.
5. **Changed-since-review is always explicit** — `is_new_since_review` drives a visible
   badge, and expanding a changed plan shows a diff against the last-acknowledged version
   (what changed, and — per #3 — why), not just the new content in isolation.
6. **Nothing in a plan is generated but hidden** — if the agent considered and rejected a
   channel, escalated priority, or suppressed a nudge, that reasoning is available on
   request even if not shown by default (progressive disclosure is acceptable; omission
   is not).

These requirements are what make §7's worked examples reviewable — a reviewer should be
able to reconstruct "why did the agent decide this" from what's on screen, without
needing to ask an engineer.

---

## 7. Worked examples

### 7.1 Example A — Sales goal, Monthly recurring, growth framing

**Setup:** Rekha Sharma (`ME-AEPS-10293`), AEPS Business, Goal `G-AEPS-88` — "₹50,000
AePS GTV — Aug 2026," `goal_type = monthly_recurring`, `metric = txn_value`,
`direction = increase`, `baseline_value` = July's actual (₹43,600), effective August
target = ₹50,000 (absolute mode, business-configured). `whatsapp_opt_in = true`,
`sms_opt_in = true`, `call_opt_in = false`. Today is 2026-08-14 (10 days into a 31-day
period; 4 days of relative flatness in the trend).

**Pipeline walk-through:**
1. Ingest: latest `ProgressEvent` = ₹48,000 as of 2026-08-11 (`value_kind = delta`
   summed); no new event since.
2. Progress & pace: `progress_pct` = 96%; elapsed fraction of period ≈ 87% (27/31 days) →
   `pace_status = at_risk` (ahead on raw %, but the *trend* has gone flat for the last 4
   days at a point where every remaining day matters more).
3. Movement: 0 change in the last 3 days vs. a ₹3,000–4,000/day pace in the first 10 days
   — this is the actionable signal, not the 96% headline number.
4. Gate check: Goal active, not yet achieved this period, fatigue counter 1 of cap 3 this
   week, no suppress directive, outside quiet hours → proceed.
5. What: "You're ₹2,000 short of this month's ₹50,000 AePS target with 4 days left."
6. Channel: WhatsApp (consented, not yet used this window, appropriate for `at_risk`
   without needing Call-level escalation — no prior nudge went unanswered this window).
7. Why: "Aug GTV is ₹48,000 (96% of target); pace slipped below track after a flat week
   (last progress 2026-08-11)."
8. CTA: "Do 3 more AePS cash-outs today to close the gap."
9. No active `AgentFeedback` for this scope this cycle.
10. Priority `high`, language `hi-IN` (ME's preferred), `send_window` 10:00–19:00 IST.
11. New version, `is_new_since_review = true` (last acknowledged version had `on_track`
    framing before the flat week).
12. `PlanStatus = running` (unacknowledged at generation).

This is the exact `Nudge N-2026-08-14-0417` shown in data-model §5.4 — this section is
its full behavioral derivation.

**Operator steering, one cycle later:** An Operator reviewing the plan queue notices
several AEPS partners in Rekha's tier are getting WhatsApp nudges timed mid-afternoon
when field partners are typically transacting, not reading messages. They submit
`AgentFeedback`: `scope = segment` (tier = the AEPS partner tier Rekha belongs to),
`directive_type = tone`, instruction "shift send timing earlier, partners check phones
before starting rounds, not mid-transaction," `duration = until changed`. Next cycle,
step 9 applies this: `send_window` shifts earlier (e.g. 08:00–10:00) for all matching
partners' plans; the new plan version's rationale reads "Reflects operator feedback from
2026-08-14: earlier send window for this tier," and the `AgentFeedback` row's
`applied_in_plan_ids` grows to include Rekha's (and every other matching partner's) new
plan version.

### 7.2 Example B — Non-sales goal, One-time, compliance deadline

**Setup:** Same partner, second Goal `G-KYC-5` — "PAN + address proof submission,"
`goal_type = one_time`, `metric = doc_submitted`, `target_value = 2`, `unit = count`,
`due_date = 2026-08-18` (4 days out). One document (PAN) submitted 2026-08-05; address
proof still outstanding.

**Pipeline walk-through:**
1. Ingest: `ProgressEvent` value = 1 (of 2), `value_kind = absolute`, `occurred_on =
   2026-08-05`; nothing since.
2. Progress & pace: `progress_pct` = 50%; days remaining = 4 → `pace_status = at_risk`
   (a compliance deadline with a document still missing and no movement in 9 days).
3. Movement: no change since 2026-08-05 — flat since the first document, an actionable
   stall.
4. Gate check: Goal active (not yet closed), no fatigue conflict (this Goal hasn't
   nudged this week; Rekha's per-ME cap accounts for both Goals together — see §4.1
   ordering below), proceed.
5. What: "Your KYC is incomplete — address proof still needed before 2026-08-18."
6. Channel: escalates past WhatsApp to a phone Call is *not* automatic here — `call_
   opt_in = false` for this ME, so Call is never in the candidate set regardless of
   urgency (§4.3). SMS is selected instead, as a second, terser channel alongside the
   WhatsApp already used for `G-AEPS-88` this window, since compliance urgency (4 days,
   flat 9 days) crosses the escalation threshold in §1.4 even though the channel
   ceiling caps it at SMS here.
7. Why: "1 of 2 required documents submitted (address proof outstanding since request);
   4 days remain before the compliance deadline."
8. CTA: "Upload your address proof today via the partner app or nearest distributor
   point."
9. No feedback active.
10. Priority `urgent` (compliance deadline, one-time, close to due date — outranks the
    Monthly Goal's `high` when both compete for this ME's remaining frequency-cap
    headroom this week, per §4.1's ordering rule).
11. New version (first plan for this Goal was `on_track` at 50% with 13 days left;
    now `at_risk` at the same 50% with only 4 left — the deadline pressure changed even
    though the raw progress number didn't, which is why the *why* must include days
    remaining, not just percent complete).
12. `PlanStatus = running`.

**If this stalls further:** were the address proof still missing at `due_date`, Goal
`status` auto-transitions to `missed` (functional-spec §4.6, AC2) and the agent's gate
check (step 4, rule 1) permanently excludes it from further planning — this Goal does
not get nudged forever; it becomes a dashboard fact for the Business Admin to
follow up on outside the agent loop.

### 7.3 Example C — Non-sales goal, One-time, trading balance top-up, with frequency-cap interaction

**Setup:** A different partner, Arjun Verma (`ME-TRD-40021`), Trading Business, Goal
`G-TRD-12` — "Add ₹10,000 trading balance," `goal_type = one_time`, `metric =
balance_amount`, `target_value = 10000`, no regulatory deadline, `due_date =
2026-09-01` (business-set, not compliance-driven). `whatsapp_opt_in = true`, `sms_opt_in
= true`, `email_opt_in = true`, `call_opt_in = true`. Arjun also has an active Monthly
sales Goal on the same platform.

**Cycle 1:** Balance at ₹4,000 of ₹10,000, on_track given days remaining. Agent sends a
WhatsApp nudge — standard case, `running`.

**Cycle 2 (next day):** Arjun's Monthly sales Goal *also* wants to nudge today (flat
pace, `at_risk`), and Arjun has already received one nudge this week for `G-TRD-12`. The
Business's `nudge_frequency_cap = 2` per rolling 7 days. Per §4.1, the cap is evaluated
**per ME across all Goals**: with 1 nudge already sent this window, only 1 more is
available. The Monthly sales Goal's `at_risk` + `high` priority outranks the one-time
balance Goal's `on_track` + `normal` priority (§4.1 ordering), so:
- The sales Goal's plan proceeds (`running`, `Nudge` included).
- The balance Goal's plan is `parked`, `withheld_reason = fatigue_cap` — this is visibly
  distinct in the review queue from a failure; the dashboard's Parked segment
  (functional-spec §7.3) shows it as an intentional, explainable hold, not an error.

**Operator steering:** A Business Admin reviewing the Trading dashboard notices balance
top-up goals keep losing the fatigue-cap race to sales goals platform-wide and wants
balance goals prioritized during the last week before their `due_date`. They submit
`AgentFeedback`: `scope = goal` (this Goal, or `segment` if they want it to apply to all
balance goals in the Business), `directive_type = priority_change`, instruction
"increase priority for balance top-up goals in their final week," `duration = until
date` (e.g. through end of quarter). Next cycle, step 9 raises this Goal's effective
priority weighting once it enters its final 7 days, so it now wins the fatigue-cap
ordering against a merely `at_risk` sales goal in that window — the resulting plan's
rationale states "Reflects operator feedback from [date]: elevated priority, final week
before deadline," and the `AgentFeedback.applied_in_plan_ids` records it.

---

## 8. Traceability to PRD / functional-spec / data-model

| Requirement | Where satisfied here |
|---|---|
| Agent decides what/how/why/CTA per partner×goal (PRD §5.1) | §1.3 pipeline steps 5–8 |
| Autonomous, per-Goal planning, daily minimum cadence, fatigue control (PRD §5.2) | §1.1, §1.2, §4.1 |
| Plans reviewable, new/changed visible, acknowledgment as trust signal not gate (PRD §5.3) | §2.4, §3.4, §6 |
| Nudge-the-agent steering, scoped, visible effect (PRD §5.4) | §3 |
| Monthly vs. one-time measurement and re-planning (PRD §3, data-model §2.2) | §2.2, §2.3 |
| Channel guardrails, Call risk flag (PRD §11) | §1.4, §4.3, §4.4 |
| Daily `.md` export contract (PRD §7, data-model §5) | §5 |
| verified/running/parked/failed semantics (functional-spec §7.3) | §1.3 step 12, §5.2 |
| See/notice/acknowledge trust requirement (PRD §5.3, functional-spec §6) | §6 |

---

**STATUS**
- **Proven:** Read `docs/product/prd.md`, `docs/specs/functional-spec.md` (in full, including the
  paginated remainder), and `docs/architecture/data-model.md` in full before writing, to ensure every
  entity, enum, and field name used here (`Goal`, `ProgressEvent`, `AgentPlan`, `Nudge`,
  `AgentFeedback`, `PlanStatus`, `WithheldReason`, etc.) matches those documents exactly
  rather than inventing parallel terminology. Authored `docs/specs/agent-planning-spec.md`
  covering all six requested elements: (1) the ordered decision-loop pipeline with an
  explicit park/proceed gate and channel-selection policy, (2) monthly-vs-one-time
  movement measurement and re-planning/versioning behavior, (3) the human-in-the-loop
  feedback mechanism mapped to the `AgentFeedback` entity with scope/directive/duration
  and closed-loop visibility, (4) guardrails (frequency cap, quiet hours, do-not-contact,
  tone/compliance, Call-specific gate), (5) the exact `AgentPlan`/`Nudge` →
  `daily-plan.v1` field mapping and cross-entrepreneur assembly procedure, (6)
  explainability requirements as non-negotiable, testable statements, and three worked
  examples (one Monthly sales goal, one One-time compliance/non-sales goal, one One-time
  non-sales goal exercising the fatigue-cap/priority-ordering interaction and operator
  steering) — the Monthly example intentionally reuses the exact `Rekha Sharma` /
  `G-AEPS-88` / `N-2026-08-14-0417` identifiers already shown in `docs/architecture/data-model.md` §5.4
  so the two documents visibly agree on one concrete instance end-to-end.
- **Unproven:** This is a behavior specification only — no agent, planner, or pipeline
  code was written or executed; no worked example was run against real data. The
  specific numeric defaults suggested (e.g. quiet-hours window, escalation thresholds,
  frequency-cap ordering weights) are illustrative defaults consistent with the PRD's
  framing, not confirmed business-set parameters (PRD §8's "baselines/targets are
  business-set at onboarding" applies here too).
- **Open questions:** Inherits PRD §11.2 items that bear directly on this document —
  whether any nudge class requires mandatory pre-export approval beyond the Call-specific
  guardrail (Q1, addressed here only as the existing per-Business Call gate, §4.4);
  whether/how delivery outcomes eventually feed back as a planning signal (Q2, out of
  scope for this pipeline as specified); and the exact frequency-cap numeric default and
  quiet-hours default window, both left as business-configurable per PRD §8.2/§11.2 Q5
  rather than asserted here.
