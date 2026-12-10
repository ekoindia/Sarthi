# Product Information Architecture — Goal-Based Agent Builder Platform

**Owner:** Product/Design, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Derived from:** [`docs/product/prd.md`](../product/prd.md), [`docs/architecture/data-model.md`](../architecture/data-model.md),
[`docs/specs/functional-spec.md`](functional-spec.md), [`docs/specs/agent-planning-spec.md`](agent-planning-spec.md)
**Scope note:** This is the **design-phase IA** — screens, navigation, and flows, with
entities and the daily `.md` contract restated only at the depth needed to drive
prototyping. It does not redefine schema (see `data-model.md`) or agent behavior (see
`agent-planning-spec.md`) beyond what a screen needs to show, and it does **not**
specify visual design (layout, color, type) — that is the next phase, built on the Eko
Factory Design Language tokens already supplied.

---

## 1. Personas & jobs-to-be-done

| Persona | Logs in? | Core jobs | Scoped to |
|---|---|---|---|
| **Platform Operator** | Yes | Monitor platform-wide health; review/acknowledge plans across businesses; steer agents (nudge-the-agent); manage Businesses; own daily export correctness; configure guardrails (Call-approval, frequency cap) | All Businesses, pivotable to one |
| **Business Admin** | Yes | Onboard/maintain their own Micro-entrepreneurs, Products/Activities, Goals, Achievements (manual + bulk); review/acknowledge their business's plans; steer agents for their own partners | One Business only |
| **Micro-entrepreneur / Partner** | Never | Recipient of nudges via SMS/WhatsApp/Email/Call, delivered by the downstream Communication Platform | N/A — no UI |

Both logged-in roles share the same screens; the platform-wide vs. single-business
scope is a filter/permission state, not a separate app. Where a screen or action is
role-restricted, it is called out in §5.

---

## 2. Entity hierarchy (condensed — see `data-model.md` for full schema)

```
Business  (tenant boundary)
 ├── Micro-entrepreneur          — the nudge recipient
 ├── Product / Activity          — what a Goal is about
 └── Goal  (ME × Product/Activity, monthly_recurring | one_time)
      └── Achievement / ProgressEvent  — dated progress records → rolls up to Goal progress
           └── (feeds) AgentPlan → Nudge → DailyPlanExport(.md) → Communication Platform
```

Every entity below Business supports two edit paths everywhere in the UI: **manual
CRUD** (form, single record) and **bulk upload** (CSV, per-Business, upsert on
`external_ref`/code, per-row validation with a pre-commit diff preview, partial commit
on failure). AgentPlan/Nudge/AgentFeedback/DailyPlanExport are platform-generated, not
bulk-importable.

| Entity | Key fields shown in UI | Manual CRUD | Bulk upload CSV (upsert key **bold**) |
|---|---|---|---|
| **Business** | code, name, vertical, status, channels allowed, frequency cap, timezone, admins | Operator only | `businesses.csv` — **business_code**, name, type, status, default_channels_allowed, nudge_frequency_cap, timezone, business_admin_emails, notes |
| **Micro-entrepreneur** | code, name, phone/email, per-channel consent, preferred channel/language, tier/geo/tenure, status | Business Admin (own business) | `micro_entrepreneurs.csv` — **me_code**, full_name, phone, email, sms/whatsapp/email/call_consent, preferred_language, tenure_months, region, tier, status |
| **Product/Activity** | code, name, kind (product/activity), default metric/unit, category, status | Business Admin | `products_activities.csv` — **product_code**, name, type, default metric/unit, category, status |
| **Goal** | code, ME, product/activity, type (monthly/one-time), metric, target, unit, baseline, period or due date, priority, status, live progress % | Business Admin | `goals.csv` — **goal_code**, me_code, product_code, goal_type, metric, target, unit, baseline_mode/value, period or deadline, priority, status |
| **Achievement (ProgressEvent)** | goal, observed value, as-of date, source, note | Business Admin (Operator for historical correction on closed goals) | `achievements.csv` — **goal_code + as_of_date**, observed_value, note |

Bulk upload is always scoped to one Business (implicit from the uploader's session for
a Business Admin; explicit `business_ref` column for a Platform Operator uploading
Businesses themselves). Every upload flow is: **upload → per-row validation & diff
preview → confirm → partial commit → per-row result (success/error) download.**

---

## 3. The AI agent model (condensed — see `agent-planning-spec.md` for the full pipeline)

One agent runs **per Micro-entrepreneur × Goal**, at minimum daily and on data/feedback
events, producing one `AgentPlan` (status `verified` / `running` / `parked` / `failed`)
which emits zero or more `Nudge`s. Each `Nudge` is fully self-contained:

| Field | Meaning |
|---|---|
| **What** | The substance of the nudge, sized to the actual gap-to-target |
| **How** | Channel — SMS, WhatsApp, Email, or Call — chosen least-intrusive-first, escalating only under urgency/consent/history rules; Call is never a default |
| **Why** | Reasoning that cites real Achievement data (value, date) — never a generic template |
| **CTA** | The specific next action the partner should take |

**Review & "nudge the agent"** (the platform's core trust mechanism):
- Every plan is reviewable before export; plans **new/changed since last review** are
  visibly flagged so a returning reviewer sees deltas, not a full backlog.
- **Acknowledge** = a lightweight, version-scoped "seen, OK" signal. It does **not**
  gate inclusion in the daily export (Verified/Running plans both export) unless a
  Business has opted into a stricter per-Business guardrail (e.g. "Call requires
  approval before export").
- **Nudge the agent** = structured feedback (`channel_restriction` / `suppress_contact`
  / `priority_change` / `tone` / `other`), scoped to a plan / goal / partner / segment /
  business, with a duration. It changes *future* planning, distinct from acknowledgment.
  Every feedback item's effect (or explicit "no effect this cycle") is traceable back
  from the plan it shaped.
- A plan that changes after acknowledgment is automatically un-acknowledged and
  re-flagged — acknowledgment is never a standing approval.

---

## 4. Screen inventory & navigation map

### 4.1 Navigation map

```
App Shell (persistent left nav + top bar: business scope switcher, role, alerts)
│
├── Dashboard (home)                                   [platform-wide | segmented]
│    └── Segment drill-down (Business / Goal type / Channel / Pace / Plan status)
│
├── Agent Plan Review  ★ hero surface
│    ├── Review Queue (list, filters, "new/changed" badge)
│    ├── Plan Detail (per ME×Goal — what/how/why/CTA, rationale, diff, feedback trail)
│    └── Nudge-the-Agent panel (from queue row or plan detail)
│
├── Daily Plan Output
│    ├── Export History (list, status, re-trigger)
│    └── Export Detail / Preview (rendered .md, withheld summary, download/hand-off)
│
├── Entity Management
│    ├── Businesses            (list, detail, new/edit, bulk upload)      [Operator]
│    ├── Micro-entrepreneurs   (list, detail, new/edit, bulk upload)      [Business Admin]
│    ├── Products / Activities (list, detail, new/edit, bulk upload)      [Business Admin]
│    ├── Goals                 (list, detail, new/edit, bulk upload)      [Business Admin]
│    └── Achievements          (per-Goal log, manual entry, bulk upload)  [Business Admin / Operator correction]
│
└── Admin / Settings
     ├── Guardrails (frequency cap, quiet hours, Call-approval toggle)     [Operator / Business Admin]
     └── Business Admin assignment                                       [Operator]
```

### 4.2 Screen inventory

| # | Screen | Purpose | Primary actions | Reached from |
|---|---|---|---|---|
| 1 | **App shell** | Persistent chrome: nav, business-scope switcher (Operator: all/one; Admin: locked to own), pending-review count badge | Switch scope, jump to any section | Always present |
| 2 | **Dashboard (platform-wide)** | At-a-glance platform health: nudges today, plans pending ack, channel mix, MoM earnings trend, achievement-rate trend, fatigue-guardrail indicator, export status | Apply segment filters; drill into a slice; jump to Review Queue or Export | App shell → Dashboard |
| 3 | **Dashboard (segmented view)** | Same metrics filtered/sliced by Business, Goal type, Channel, Pace status, Plan status (composable, shareable URL/state) | Compose filters; save as segment; drill to underlying plans/goals | Dashboard → filter, or a saved segment link |
| 4 | **Agent Plan Review Queue** ★ | The main "see, notice, acknowledge" surface — every ME×Goal plan, default-filtered to unacknowledged, newest/most-changed first; Call-channel plans visually distinguished | Filter (business/channel/pace/status/changed-only); open a plan; bulk-acknowledge routine plans | Dashboard, App shell nav |
| 5 | **Agent Plan Detail** ★ | Full reasoning for one ME×Goal plan: rationale, per-nudge what/how/why/CTA, Achievement data behind the "why," diff vs. last-acknowledged version, applied-feedback trail | Acknowledge; Nudge the Agent; view Goal/ME detail; view plan version history | Review Queue row click; Goal detail "current plan" link |
| 6 | **Nudge-the-Agent panel** | Structured feedback form scoped to the plan/goal/ME/segment/business in context | Select directive type, scope, duration, reason; submit | Plan Detail, Review Queue row |
| 7 | **Export History** | Log of past daily exports: date, status (draft/finalized/handed_off), row/nudge counts, warnings | Open an export; re-trigger regeneration (Operator) | App shell nav → Daily Plan Output |
| 8 | **Export Detail / Preview** | Rendered `.md` for a given day (or in-progress draft ahead of cutoff): summary totals, per-entrepreneur nudge blocks, withheld summary | Download `.md`; view withheld reasons; jump to a Failed plan's detail to fix it | Export History row click; Dashboard "export status" widget |
| 9 | **Business List / Detail / New-Edit** | Manage Businesses: profile, channels allowed, frequency cap, timezone, assigned admins, dependent counts | Create/edit/deactivate; assign admins; bulk upload | App shell nav → Entity Management → Businesses [Operator] |
| 10 | **Micro-entrepreneur List / Detail / New-Edit** | Manage partners: identity, contact + consent, segmentation attrs, active-goals summary, achievement/nudge history | Create/edit/deactivate; bulk upload; jump to "New Goal" for this ME | Entity Management → Micro-entrepreneurs |
| 11 | **Product/Activity List / Detail / New-Edit** | Manage what goals are about; shows Goals currently referencing each | Create/edit/deactivate; bulk upload | Entity Management → Products/Activities |
| 12 | **Goal List / Detail / New-Edit** | Manage measurable targets per ME; detail always shows all five measurable dimensions (metric/target/unit/period-or-deadline/baseline) together, current progress, pace status, and a link to the current Agent Plan | Create/edit/pause/cancel; bulk upload; jump to Plan Detail; jump to Achievement log | Entity Management → Goals; or from ME detail |
| 13 | **Achievement Log (per Goal)** | Chronological progress entries feeding the Goal's rollup | Record entry; bulk upload; (Operator) historical correction on closed periods | Goal Detail → Achievements |
| 14 | **Guardrails / Settings** | Per-Business or platform-default: nudge frequency cap, quiet hours, Call-approval gate toggle | Edit thresholds/toggles | App shell nav → Admin/Settings |

★ = the hero surfaces called out in the brief: **Agent Plan Review Queue** and **Agent
Plan Detail** are where "easily see, notice, and acknowledge what every agent is
planning" is operationalized, and where "nudge the agent" happens in context. These
get the most design investment in the next phase.

### 4.3 Primary flows (cross-reference)

- **Onboard a new Business → live plans**: Businesses (new/edit) → Micro-entrepreneurs
  (bulk upload) → Products/Activities (bulk upload) → Goals (bulk upload) →
  Achievements (bulk upload or wait for first data) → first `AgentPlan`s appear in
  Review Queue at next planning cycle.
- **Daily operating loop**: Dashboard (check pending-review count) → Review Queue
  (acknowledge routine plans, open unusual ones — esp. Call) → Plan Detail (inspect
  why, optionally Nudge the Agent) → Export Detail (confirm today's `.md` looks
  complete before/at cutoff).
- **Fix a Failed plan**: Dashboard or Review Queue filtered to Plan status = Failed →
  Plan Detail (shows unresolved condition, e.g. "no consented channel") → jump to
  Micro-entrepreneur detail to fix contact/consent data → plan re-evaluates next cycle.

---

## 5. Daily output contract — the `.md` handed to the Communication Platform

One file per plan day (per-Business or platform-wide combined, per configuration),
schema-versioned (`daily-plan.v1`) so the Comms Platform can parse deterministically.
Fixed section order; fixed per-nudge field labels; nothing else is emitted. Full
front-matter/field spec lives in `data-model.md` §5 — this is the same contract, shown
as a concrete worked example for prototyping.

### 5.1 Structure

1. YAML front-matter (schema, export id, plan date, totals, checksum)
2. `# Daily Nudge Plan — {date}` (H1)
3. `## Summary` (totals paragraph/table)
4. `## Nudges by Entrepreneur` — one `###` block per partner, one `####` sub-block per nudge
5. `## Withheld` *(optional)* — parked/failed nudges with reason, for operator transparency only
6. `## Notes` *(optional)*, plus a non-editable machine-generated footer

### 5.2 Concrete example

```markdown
---
schema: daily-plan.v1
export_id: 7e2a9f10-4c3b-4e2a-9c1a-6d0f8b2e5a41
plan_date: 2026-08-14
generated_at: 2026-08-14T04:30:00Z
scope: business
business_ref: AEPS
totals:
  entrepreneurs: 2
  nudges: 3
  by_channel: { sms: 1, whatsapp: 1, email: 0, call: 0 }
checksum: sha256:9f1c2e...
---

# Daily Nudge Plan — 2026-08-14

## Summary
2 entrepreneurs, 3 nudges scheduled today. Channel mix: WhatsApp 1, SMS 2. Generated
2026-08-14 04:30 UTC, after the 04:00 IST review cutoff.

## Nudges by Entrepreneur

### Rekha Sharma (ME-AEPS-10293)
- business: AEPS
- preferred_language: hi-IN
- goals_referenced: [G-AEPS-88 (monthly_recurring), G-KYC-5 (one_time)]

#### Nudge N-2026-08-14-0417
- **goal_ref:** G-AEPS-88
- **plan_status:** verified
- **channel:** whatsapp
- **priority:** high
- **language:** hi-IN
- **what:** You're ₹2,000 short of this month's ₹50,000 AePS target with 4 days left.
- **why:** Aug GTV is ₹48,000 (96% of target); pace slipped below track after a flat
  week (last progress 2026-08-11).
- **cta:** Do 3 more AePS cash-outs today to close the gap.
- **send_window:** { earliest: "10:00", latest: "19:00", tz: "Asia/Kolkata" }

#### Nudge N-2026-08-14-0418
- **goal_ref:** G-KYC-5
- **plan_status:** running
- **channel:** sms
- **priority:** urgent
- **language:** hi-IN
- **what:** Your KYC is incomplete — address proof still needed before 2026-08-18.
- **why:** 1 of 2 required documents submitted (address proof outstanding since
  request); 4 days remain before the compliance deadline.
- **cta:** Upload your address proof today via the partner app or nearest distributor
  point.
- **send_window:** { earliest: "09:00", latest: "20:00", tz: "Asia/Kolkata" }

### Arjun Verma (ME-TRD-40021)
- business: TRADING
- preferred_language: en-IN
- goals_referenced: [G-TRD-12 (one_time)]

#### Nudge N-2026-08-14-0512
- **goal_ref:** G-TRD-12
- **plan_status:** running
- **channel:** sms
- **priority:** normal
- **language:** en-IN
- **what:** You're ₹6,000 away from your ₹10,000 trading balance top-up.
- **why:** Balance is ₹4,000 of ₹10,000 target; on track with 18 days remaining to
  2026-09-01.
- **cta:** Add ₹6,000 or more to your trading balance this week.
- **send_window:** { earliest: "10:00", latest: "19:00", tz: "Asia/Kolkata" }

## Withheld
| Entrepreneur | Goal | Reason |
|---|---|---|
| Arjun Verma (ME-TRD-40021) | G-TRD-12-B (Monthly sales) | fatigue_cap — ME already at weekly nudge cap (2/2) |

## Notes
None.

---
*This file is machine-generated by the Goal-Based Agent Builder Platform. Do not edit
manually — corrections must be made in the platform and will be reflected in the next
export cycle.*
```

### 5.3 What makes this contract stable
- Field labels and enum wire-values are fixed within `daily-plan.v1`; additive changes
  ship as `v2` and are announced.
- `why` always cites real Achievement values/dates — never generic filler — so the
  Comms Platform's message body is trustworthy without a callback.
- `checksum` + `export_id` let the Comms Platform de-duplicate and detect corruption.
- Parked/Failed plans never contribute a nudge block — only a `## Withheld` line, so
  the Comms Platform only ever sees actionable, export-eligible instructions.

---

**STATUS**
- **Proven:** Read `docs/product/prd.md`, `docs/architecture/data-model.md`, `docs/specs/functional-spec.md`
  (including its paginated remainder), and `docs/specs/agent-planning-spec.md` in full before
  writing, so every entity name, field, enum, and the `daily-plan.v1` example in this
  document is consistent with those (the worked example reuses the same
  Rekha Sharma / `G-AEPS-88` / `N-2026-08-14-0417` instance already established in
  `data-model.md` §5.4 and `agent-planning-spec.md` §7.1, plus a second entrepreneur to
  show grouping and a withheld row). Wrote `docs/specs/product-ia.md` covering all five
  requested sections: personas/jobs, condensed entity hierarchy with manual+bulk edit
  paths, the agent model (plan/nudge/review/feedback), a full screen inventory with a
  navigation map and the two hero review surfaces called out, and the daily `.md`
  contract with a concrete multi-entrepreneur example. No visual/layout design was
  produced, per instruction — screens are named and mapped, not laid out.
- **Unproven:** No prototype, wireframe, or code exists yet; this is an information
  architecture document only, not validated with users or built. Screen list and nav
  map are a first-pass IA proposal, not confirmed against user testing.
- **Open questions:** Inherits the unresolved items from `docs/product/prd.md` §11.2 that bear
  on IA — whether any plan class needs mandatory pre-export approval beyond the
  Call-approval guardrail (affects whether Export Detail needs an "approve" action, not
  just "preview"), and whether delivery-outcome feedback becomes a future screen/tab on
  Plan Detail. Also open: whether Business Admins need a distinct "my queue" landing vs.
  Operators' cross-business queue as separate top-level nav items, or whether the single
  scope-switcher pattern in §4.1 is sufficient — recommend validating in the next
  (wireframe) phase.
