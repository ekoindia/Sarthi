# PRD — Goal-Based Agent Builder Platform

**Owner:** Product, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26

---

## 1. Problem Statement & Business Context

Eko Bharat operates multiple internal businesses (e.g. AePS/cash-out, DMT/remittance,
trading/investment products, lending, and others as the group adds them), each of which
sells through its own network of micro-entrepreneurs — partners who transact on behalf
of end customers and earn commission/margin for doing so. Today, pushing these partners
toward the actions that grow their earnings (or that satisfy compliance/product
requirements, such as document submission or maintaining a minimum trading balance) is
done ad hoc: manual outreach lists, one-off SMS blasts, or local distributor
follow-up. This does not scale across businesses, is not measurable at the individual
partner level, and gives no consistent way to see *why* a given partner was, or wasn't,
nudged.

Each business already owns its own partners, products, and definition of "success" for
a partner (a sales target, a document checklist, a balance threshold). What is missing
is a shared platform that:

- Lets any Eko business onboard its partners, products/activities, and goals without
  needing bespoke tooling per business.
- Turns each partner's goal into a living, measurable trajectory (progress vs. target)
  rather than a static target.
- Uses that trajectory to autonomously decide, per partner, what nudge to send, through
  which channel, and why — and hands that decision to a downstream system that actually
  delivers it.
- Gives Eko's own staff visibility into and control over what the AI agents are
  deciding, across all businesses at once or drilled into one.

This PRD defines the requirements for that platform: the **Goal-Based Agent Builder
Platform**. It is a decision and planning layer. It does not itself send messages or
make calls — a separate, downstream **Communication Platform** is responsible for
execution (see §7).

### Why now
- Multiple Eko businesses are independently asking for "nudge our partners toward X,"
  each treating it as a one-off integration. A shared object model (Business →
  Micro-entrepreneur → Product/Activity → Goal → Achievement) lets every business plug
  into the same platform instead of re-building nudge logic per business.
- Sales-goal nudging (increase month-on-month earnings) and non-sales nudging (submit
  documents, top up trading balance) are structurally the same problem — a measurable
  goal, a progress signal, and a channel-appropriate message — and should not require
  two different systems.

---

## 2. Personas

The platform has two classes of user and one class of recipient who never logs in.

### 2.1 Eko Business Admin
Represents one internal Eko business (e.g. the trading business, the AePS business).
Owns the data that defines what "success" means for their partners.
- Registers/maintains their business's micro-entrepreneurs, products/activities, and
  goals (monthly and one-time), either manually or via bulk upload.
- Records or imports achievement/progress data for their partners' goals.
- Views their business's segment of the dashboard and the nudge plans agents are
  building for their partners.
- Does **not** need to understand agent internals — needs confidence that the right
  partners are being nudged toward the right goals, and a way to flag when a plan looks
  wrong.

### 2.2 Platform Operator
An Eko-wide (cross-business) role responsible for the health of the nudging system
itself.
- Reviews AI-agent-generated nudge plans across businesses — what's being sent, to whom,
  why, and through which channel.
- Nudges/adjusts agent behavior when a plan looks off (wrong tone, wrong channel, nudging
  a partner who already achieved the goal, over-messaging a partner, etc.) — this is
  operator-to-agent feedback, distinct from the agent-to-partner nudge.
  See §5.4 for what "nudging the agent" covers and does not cover.
- Monitors the platform-wide dashboard, investigates anomalies, and is accountable for
  the daily plan output (§7) being complete and sane before it reaches the Communication
  Platform.
- May work across all businesses or be scoped to a subset, depending on org design
  (open question, §11).

### 2.3 Micro-entrepreneur / Partner (recipient, not a platform user)
The Eko partner being nudged — e.g. a local agent selling a financial product, a
retailer, a trading customer-facing partner. **Never logs into this platform.** They
experience the platform only as messages/calls arriving through the Communication
Platform's channels (SMS, WhatsApp, Email, Call). Their consent/opt-out preferences and
contact data are inputs to the platform (as part of the Micro-entrepreneur object) but
they have no UI of their own here.

---

## 3. Core Object Hierarchy

The platform's data model is the shared backbone every business plugs into. At PRD
altitude, the hierarchy is:

```
Business
 └── Micro-entrepreneur        (belongs to exactly one Business)
 └── Product / Activity        (belongs to exactly one Business)
 └── Goal                       (per Micro-entrepreneur, tied to a Product/Activity)
      ├── type: Monthly (recurring, resets each period) | One-time (single target)
      └── Achievement            (progress records against a Goal, over time)
```

- **Business** — an internal Eko business unit. The top-level tenant boundary: every
  Micro-entrepreneur, Product/Activity, and Goal is scoped to exactly one Business.
  Businesses do not see each other's partners or goals by default (see §11 on
  cross-business partners).
- **Micro-entrepreneur** — an Eko partner, scoped to one Business. Carries identity,
  contact channels/consent, and whatever attributes the business needs for
  segmentation (e.g. tenure, geography, tier). Is the nudge *recipient*.
- **Product / Activity** — what the goal is about. "Product" for sales goals (a specific
  financial product/service the partner sells), "Activity" for non-sales goals (submit
  KYC documents, add trading balance, complete a training module). Scoped to one
  Business.
- **Goal** — a measurable target for one Micro-entrepreneur against one Product/Activity.
  Two lifecycle types:
  - **Monthly** — recurring; progress and target reset each calendar month (e.g. "₹X
    sales this month," "increase earnings N% month-on-month").
  - **One-time** — a single target with no recurrence (e.g. "submit PAN + address proof,"
    "add ₹Y trading balance once").
- **Achievement** — a progress record against a Goal: what the partner has done so far,
  as of when. This is the signal agents read to know where a partner stands and what
  movement (or lack of it) has happened since the last check. Achievements accumulate
  over the life of a Goal; for Monthly goals they reset with the period, for One-time
  goals they close out the Goal when the target is met.

This hierarchy is the contract every business, and every AI agent, operates against. It
is described here at the concept level only — data schema, field lists, and screen
layout are explicitly out of scope for this document.

---

## 4. Management Capabilities

Five management capabilities, one per object type below the Business level (Business
itself is also managed the same way). Each of the five supports:

- **Manual CRUD** — create, view, edit, deactivate/delete a single record through the
  UI, with validation appropriate to the object (e.g. a Goal cannot be created for a
  Micro-entrepreneur outside its Business).
- **Bulk upload** — import many records at once (e.g. file-based) for initial
  onboarding and ongoing sync, with a review/validation step before records are
  committed, and a way to see what succeeded vs. failed per row.

| # | Capability | Manual CRUD | Bulk upload | Primary owner |
|---|---|---|---|---|
| 1 | Businesses | ✅ | ✅ | Platform Operator (business admins cannot create/delete their own tenant) |
| 2 | Micro-entrepreneurs | ✅ | ✅ | Business Admin (own business only) |
| 3 | Products / Activities | ✅ | ✅ | Business Admin (own business only) |
| 4 | Goals (Monthly & One-time) | ✅ | ✅ | Business Admin (own business only) |
| 5 | Achievements | ✅ | ✅ | Business Admin (own business only); may also be system-fed from upstream sources (out of scope for this PRD — see §9) |

Common requirements across all five:
- Every create/edit/delete is attributable (who, when) and reversible or soft-deleted
  where the object has downstream dependents (e.g. deleting a Micro-entrepreneur with
  active Goals must not silently orphan agent plans already in flight).
- Bulk upload failures are surfaced per-record, not as an all-or-nothing batch failure,
  so a business admin can fix and re-submit only the bad rows.
- All five are scoped by Business — a Business Admin only ever sees/edits their own
  business's records; the Platform Operator can see across businesses for oversight
  (§6) but management of business-owned data (2–5) stays with the Business Admin as the
  default responsibility owner.

---

## 5. AI-Agent Capability — Autonomous Nudge Planning

This is the platform's core intelligence layer, sitting on top of the object hierarchy
in §3.

### 5.1 What the agent does
For each active Goal on each Micro-entrepreneur, an AI agent is responsible for
building and maintaining a **nudge plan**: a decision about whether, when, and how to
prompt that partner toward achieving their goal, based on their current Achievement
data relative to the Goal's target and timeline.

Each nudge decision the agent produces must specify:
- **What** — the substance of the nudge (e.g. "you're ₹2,000 short of this month's
  target with 4 days left," "please upload your address proof").
- **How** — the channel: SMS, WhatsApp, Email, or Call. The agent chooses the channel
  appropriate to the goal's urgency, the partner's known channel preference/consent,
  and what has already been tried.
- **Why** — the reasoning tied to the partner's actual progress data (the Achievement
  record), not a generic template — this is what makes the plan reviewable and
  trustworthy to a human operator.
- **CTA (call to action)** — the specific action the platform wants the partner to take
  next.

### 5.2 Agents build plans autonomously, per partner
Agents work per Micro-entrepreneur × Goal, not as a single global campaign — a partner
with three active goals may get three different reasoned nudges (or a merged one; the
platform requirement is that the *reasoning* is per-goal even if delivery is
consolidated). Agents re-plan on a recurring cadence (at minimum daily, ahead of the
plan export in §7) as new Achievement data arrives, and must avoid re-nudging a partner
who has already met a goal or who was already nudged very recently through the same
channel (fatigue/frequency control is a platform requirement, not left to agent
judgment alone).

### 5.3 Reviewing agent plans
Operators and Business Admins need to easily see, at a glance, what every agent is
planning for every partner before it goes out — not just today's final export, but the
reasoning behind it. This is called out explicitly by the business because it is the
main trust mechanism for an otherwise autonomous system: a human must be able to
**see, notice, and acknowledge** a plan, especially anything unusual (e.g. a Call
being suggested, or a partner being nudged unusually often).

Requirements (behavior, not screen design):
- Plans must be reviewable before they are finalized into the day's output.
- It must be obvious which plans are new/changed since last reviewed, so a returning
  operator isn't re-reading everything.
- An operator/admin must be able to acknowledge a plan (mark as reviewed) — this is a
  lightweight trust signal, not a hard approval gate (see open question in §11 on
  whether any plan requires approval *before* export).

### 5.4 Nudging the agent
Operators (and Business Admins for their own business's plans) can give feedback that
adjusts agent behavior going forward — e.g. "don't use Call for this segment," "this
partner should not be contacted this week," "prioritize this goal type more
aggressively." This is distinct from the agent's nudge *to the partner*: it is a
human's steering input *to the agent's planning process*. The platform must:
- Let this feedback be given in the context of a specific plan/partner/goal (not only
  as a global setting).
- Make it visible whether/how a given piece of feedback changed subsequent plans, so
  operators can trust that their input is being applied and not silently dropped.

Out of scope for this PRD: the underlying model/prompting/training approach by which
agents generate plans or incorporate feedback — that is a design/build-time concern,
not a product requirement here.

---

## 6. Platform-Wide Segmented Dashboard

A single dashboard gives visibility into everything the platform is doing, with the
ability to segment down into a specific slice. At requirement level (not a screen
design):

- **Platform-wide view** — cross-business totals: partners nudged, goals in progress
  vs. achieved, plans generated today, channel mix, plans pending review.
- **Segmentation** — the same metrics must be viewable filtered by at minimum:
  Business, Goal type (Monthly vs. One-time), Channel, and Achievement status
  (on-track / at-risk / achieved / missed). Business Admins see their business's slice
  by default; Platform Operators can pivot across all businesses or into one.
- **Plan visibility** — the dashboard is where the "easily see, notice, and acknowledge"
  requirement from §5.3 lives operationally: surfacing today's plans, what changed, and
  what still needs acknowledgment, not just aggregate counts.
- **Trend, not just snapshot** — month-on-month earnings movement (the platform's core
  sales KPI) and goal-achievement rates must be viewable as a trend, since the
  platform's entire purpose is to move these numbers over time, not just report a
  point-in-time state.

Exact widgets, chart types, and layout are a design-phase decision, not part of this
PRD.

---

## 7. Daily Plan Output → Communication Platform

The Goal-Based Agent Builder Platform's output for the day is a **`.md` file** — a plain
document listing today's finalized nudge plan per partner (what, how, why, CTA, per
§5.1), handed to a separate, downstream **Communication Platform**, which is solely
responsible for actually executing sends/calls. This platform does not itself dispatch
SMS/WhatsApp/Email/Call — it plans and hands off.

Requirements:
- One `.md` output represents one day's finalized plan, generated after the review
  window described in §5.3 (i.e., it should reflect any operator acknowledgment/
  adjustment made before cutoff, not a stale snapshot).
- The file must contain, for every partner-goal nudge scheduled that day: the partner
  identity, the channel, the message intent (what/why/CTA), and enough context that the
  Communication Platform can execute without needing to query this platform back for
  reasoning.
- The hand-off is one-directional for execution (this platform produces the plan; the
  Communication Platform executes it) — whether/how delivery outcomes flow back into
  this platform as future Achievement or feedback signal is a separate integration
  question, flagged in §11, not designed here.
- Because this file is the sole instruction set the Communication Platform acts on,
  its completeness and correctness by end of the operator review window is a
  correctness-critical requirement, not a nice-to-have export.

Exact file structure/format is a design-time decision; this PRD only requires that the
artifact be a daily, human-readable `.md` plan sufficient for downstream execution.

---

## 8. Success Metrics

Grouped by what they measure — the business outcome the platform exists to move, and
the platform's own operating health.

### 8.1 Business outcome metrics (the point of the platform)
- **Month-on-month earnings growth** among nudged micro-entrepreneurs vs. a
  non-nudged/baseline cohort, per Business.
- **Goal achievement rate** — % of active Goals (Monthly and One-time, tracked
  separately since their dynamics differ) that reach target within their period/
  deadline, before vs. after platform adoption per Business.
- **Non-sales goal completion rate** — e.g. % of document-submission or
  balance-top-up goals completed, since these are explicitly in scope alongside sales.
- **Time-to-achievement** — median days from goal assignment (or from falling
  behind pace) to achievement, for nudged vs. non-nudged partners.

### 8.2 Platform adoption & operating metrics
- **Business onboarding**: number of Eko businesses live on the platform; time from a
  new business's first bulk upload to its first live agent plan.
- **Coverage**: % of active Micro-entrepreneurs with at least one active Goal being
  actively planned for.
- **Plan review health**: % of daily plans acknowledged by an operator/admin before
  export cutoff (§5.3); average time-to-acknowledgment.
- **Operator trust signal**: rate of operator "nudge the agent" adjustments per 1,000
  plans generated (a proxy for how often agent output needs correcting — trending down
  over time is healthy).
- **Daily export reliability**: % of days the `.md` plan (§7) is produced complete and
  on time for the Communication Platform.
- **Nudge fatigue guardrail**: % of partners receiving more than N nudges in a rolling
  window (threshold TBD with the business) — should stay near zero, confirming
  frequency control (§5.2) is working.

Baselines, target values, and measurement windows are to be set per Business at
onboarding (each business's starting point differs) — this PRD defines *what* is
measured, not the numeric targets.

---

## 9. Scope

### 9.1 In scope
- Business, Micro-entrepreneur, Product/Activity, Goal, and Achievement management
  (manual CRUD + bulk upload) for any number of Eko internal businesses.
- Support for both Monthly (recurring) and One-time Goal types.
- AI agents that autonomously generate per-partner, per-goal nudge plans (what/how/
  why/CTA) across SMS, WhatsApp, Email, and Call as planned channels.
- Operator/admin review UX for agent plans, including acknowledgment and the ability to
  give the agent adjustment feedback (§5.4).
- A platform-wide, segmentable dashboard (§6).
- Daily `.md` plan generation as the platform's execution hand-off artifact (§7).
- Multi-business tenancy with business-scoped data ownership.

### 9.2 Out of scope (for this PRD / this phase)
- **Actual message/call delivery** — sending SMS/WhatsApp/Email or placing calls is the
  Communication Platform's job, not this platform's. This platform stops at the `.md`
  plan.
- **Partner-facing UI or app** — the micro-entrepreneur is a recipient, not a user; no
  partner login, app, or self-service surface is part of this platform.
- **Screen-level UI/UX design and data schema design** — explicitly deferred to the
  design/engineering phase per the task brief; this document defines product
  requirements only.
- **Underlying AI/agent model architecture** — how agents are built, prompted, or
  trained is a technical design decision, not covered here.
- **Delivery outcome ingestion** (e.g. did the SMS get read, did the call connect) —
  flagged as an open integration question (§11), not committed as in-scope here.
- **Commission/payout calculation logic** — the platform consumes earnings/Achievement
  data to plan nudges; it does not compute or own commission calculation, which lives
  in each business's own systems.
- **Cross-business partner identity resolution** (recognizing that the same real person
  is a partner in two different Eko businesses) — not assumed or built for in this
  phase (see §11).

---

## 10. Key Assumptions

- Each Business already has (or will bulk-upload) reliable Micro-entrepreneur contact
  data and channel consent; the platform does not independently verify consent
  validity beyond what's provided.
- Achievement data is either entered by Business Admins or fed from an upstream
  business system on a cadence fast enough for agents to plan against — daily, at
  minimum, to support the daily plan cadence in §7.
- Businesses are willing to define their Goals in the Monthly/One-time model described
  in §3; goal types more complex than these two (e.g. multi-stage or conditional goals)
  are not assumed to be needed for v1.
- The Communication Platform referenced in §7 exists (or will exist) as a separate,
  already-scoped system capable of consuming a daily `.md` plan and executing it — its
  design is out of this PRD's scope, but its existence is assumed as a dependency.
- One partner belongs to exactly one Business in this phase (see out-of-scope note on
  cross-business identity).
- "AI agents build plans autonomously" is acceptable to the business without a
  mandatory human-approval gate before every send — review/acknowledgment (§5.3) is
  the trust mechanism, not blocking approval, unless stated otherwise by the business
  (flagged as an open question, §11).

---

## 11. Risks & Open Questions

### 11.1 Risks
- **Autonomous nudging without a hard approval gate risks partner-facing mistakes at
  scale** (wrong channel, wrong tone, over-messaging) before a human catches it in
  review — the acknowledgment model in §5.3 is a detection mechanism, not a
  prevention mechanism, unless the business decides otherwise.
- **Bulk-upload data quality** (stale contact info, wrong consent flags, mis-scoped
  goals) directly degrades agent plan quality and partner experience; the platform's
  validation step at import is the main safeguard.
- **Cross-business inconsistency** in how "Goal," "Achievement," or "nudge fatigue" is
  defined could make the platform-wide dashboard (§6) misleading if businesses interpret
  the shared object model differently — needs shared definitions/guardrails at
  onboarding, not just flexible fields.
- **Daily `.md` export as a single point of failure**: since the Communication Platform
  acts solely on that file (§7), any gap, delay, or corruption in generation directly
  stops partner communication for the day with no fallback described here.
- **Channel misuse risk (Call, in particular)**: Call is the most intrusive/costly
  channel; agents choosing it inappropriately has outsized cost and partner-trust
  impact compared to SMS/WhatsApp/Email — may warrant a stricter guardrail than other
  channels (see open question below).

### 11.2 Open Questions
1. Does any class of nudge (e.g. Call, or nudges to a partner near a compliance
   deadline) require **mandatory human approval before export**, rather than
   post-hoc acknowledgment? (Affects §5.3 and §8.1's plan-review metric.)
2. How do **delivery outcomes** from the Communication Platform (delivered, read,
   call connected, partner replied) flow back into this platform as future
   Achievement or planning signal — is that a v1 requirement or a later phase?
3. Can a real person be a Micro-entrepreneur under **more than one Business**
   simultaneously, and if so, should nudges be coordinated across businesses to avoid
   contact-fatigue on the same person? (Currently assumed out of scope, §9.2/§10.)
4. Who is authorized to create/delete a **Business** itself — is this strictly a
   Platform Operator action, or can it be self-service for a new Eko business unit?
5. What is the **frequency-control threshold** (max nudges per partner per rolling
   window) referenced in §8.2 — is this a platform-wide default or set per Business?
6. Is Achievement data expected to be **manually entered, bulk-uploaded, or
   system-integrated** per business in practice — this materially affects data
   freshness and therefore how "live" agent plans can actually be (§10 assumes daily
   minimum, unconfirmed per business).
7. What Business Admin / Platform Operator **authentication and access model** is
   assumed (e.g. Eko SSO) — not defined in this PRD, needed before design phase.

---

**STATUS**
- **Proven:** Read all existing files under `docs/` (`docs/specs/upstream/product-spec.md`
  and the six `docs/architecture/capabilities/*.md` capability packs) before writing — confirmed
  none define a prior Goal-Based Agent Builder PRD or conflicting object model; the
  upstream doc is an unrelated AePS-reactivation strategy artifact and the capability
  packs are generic technical patterns (DB migrations, storage, messaging outbox,
  payments, e2e tests, config), not product requirements, so nothing there constrained
  or duplicated this PRD's content. Wrote `docs/product/prd.md` covering problem/context,
  personas, object hierarchy, the five management capabilities, the AI-agent nudge
  capability, the segmented dashboard, the daily `.md` hand-off, success metrics,
  explicit in/out-of-scope, assumptions, risks, and open questions, per the brief.
- **Unproven:** No implementation, schema, or UI exists yet — this is a requirements
  document only, not verified against any running system. Numeric targets/thresholds
  (success metric baselines, nudge-frequency cap) are intentionally left as
  business-set parameters, not asserted numbers.
- **Open questions:** See §11.2 — approval-gating for high-risk channels, delivery-
  outcome feedback loop, cross-business partner identity, Business-creation
  authorization, frequency-control ownership, Achievement data-source model, and
  auth/access model are all unresolved and flagged for the business/design phase.
