# PRD — Context Freshness, Grounded Rationale & Completeness Gate

**Owner:** Product · **Status:** Draft, for review · **Date:** 2026-08-01
**Type:** CHANGE to the existing Goal-Based Agent Builder Platform (see [`docs/product/prd.md`](../prd.md),
[`docs/architecture/data-model.md`](../../architecture/data-model.md), [`docs/specs/agent-planning-spec.md`](../../specs/agent-planning-spec.md)).
**Design reference:** [`docs/product/changes/DESIGN-CHANGE.md`](DESIGN-CHANGE.md) is the approved UI spec for
this change (screens, components, tokens); [`prototype/redesign.html`](../../../prototype/redesign.html)
is the clickable visual reference. This PRD does not restate either — it defines the product
requirements they were built to satisfy, plus the field-level and behavioral decisions the design
doc explicitly left to product (DESIGN-CHANGE.md §9).

This PRD does **not** specify implementation or architecture (data pipelines, job schedulers,
prompt engineering, storage). It specifies *what* must be true of the product.

---

## 0. Why this change

Today, an `AgentPlan`'s context — the `MicroEntrepreneur` profile and the rolled-up
`ProgressEvent`/`Goal` data it reads — is only ever as fresh as the last manual edit or bulk
upload (see `docs/architecture/data-model.md` §1.2, §1.5). There is no recurring re-pull, no visible age on
that context, no way for an operator to see *which* context facts drove a given nudge, and no
check that a plan was even built on enough data to be trustworthy. `docs/product/changes/DESIGN-CHANGE.md` §1.5
names these as three honest gaps; this PRD makes each one a committed, testable requirement:

1. **Scheduled Context Refresh Job** — keep partner context current on a recurring cadence.
2. **Context-Grounded Plan Generation with Rationale** — cite the context that drove each nudge.
3. **Context Completeness Gate** — refuse (or clearly relabel) a plan built on too little context.

All three share one existing surface — the `AgentPlan`/`Nudge` pipeline and its `verified /
running / parked / failed` states (`docs/specs/agent-planning-spec.md` §1.3 step 12) — and one existing
gate — `apps/server/src/agent/domain/gate.js`'s park/proceed decision (`docs/specs/agent-planning-spec.md`
§1.3, step 4). Nothing here introduces a parallel plan-status system or a second gate.

---

## 1. Minimum required context fields & the rationale-citation field list

Two related but distinct field sets. Defining both here (rather than per-capability) because
capability 2 and capability 3 both read from them and must stay in lock-step — a field cannot be
citable as evidence if its absence wouldn't also count against completeness.

### 1.1 Minimum required context fields (feeds capability 3, the gate)

The fields whose presence is checked before plan generation. Sourced from the existing
`MicroEntrepreneur` and rolled-up `Goal`/`ProgressEvent` data (`docs/architecture/data-model.md` §1.2, §1.4,
§2.2) — no new fields are added to the data model by this PRD; this is a *readiness check* over
fields that already exist.

| # | Field | Source entity | Why it's required |
|---|---|---|---|
| 1 | At least one consented, contactable channel (`phone_e164`+opt-in or `email`+opt-in) | `MicroEntrepreneur` | Without this the plan has nowhere to send a nudge — already a `failed`/`missing_contact` condition today; folded into the same completeness view for one honest picture. |
| 2 | `geo_state` or `geo_city` | `MicroEntrepreneur` | Location is a standing evidence signal (§1.2) and a segmentation input; a plan with no location context reads as templated. |
| 3 | `tier` | `MicroEntrepreneur` | Drives segment-level framing and is a headline evidence signal. |
| 4 | `tenure_start` | `MicroEntrepreneur` | Tenure framing ("14-mo partner") is a citable signal; also a proxy for profile completeness at onboarding. |
| 5 | At least one `ProgressEvent` in the current window (period for Monthly, lifetime for One-time) | `ProgressEvent` (rolled up per `docs/architecture/data-model.md` §2.2) | Without a progress reading there is no trend to cite — this is the single most important field; its absence is what most often forces a generic fallback. |
| 6 | A prior-period or prior-reading `ProgressEvent` to diff against (for trend/movement framing) | `ProgressEvent` | Movement ("+12% MoM", "flat for 4 days") is the agent-planning-spec's core "why" signal (`docs/specs/agent-planning-spec.md` §1.3 step 3); a single reading with no history can still pass the gate but cannot cite a trend delta (see §3 edge cases). |
| 7 | At least one `Achievement`/award record OR an explicit "no awards yet" state | rollup over `ProgressEvent`/Goal achievement | An award is a strong evidence signal when present; its *absence* must be a known, recorded fact (not a blank we can't distinguish from "we never checked") — see §3 edge cases on how this is satisfied without new data entry. |
| 8 | `preferred_channel` or `quiet_hours` set (at least one, not necessarily both) | `MicroEntrepreneur` | Needed so channel/timing framing is partner-specific rather than defaulted platform-wide. |

**Pass threshold:** 6 of 8 fields populated (matches the `6/8` example in `docs/product/changes/DESIGN-CHANGE.md`
§6.3; the exact number is confirmed here, not left open). Fields 1 and 5 are **hard-required**
regardless of the 6/8 threshold — a missing contactable channel or zero progress history blocks
generation outright even if the other 6 fields are populated, because there is nothing to plan
against. See §4.3 (Context Completeness Gate, functional requirements) for the full pass/fail
logic.

### 1.2 Context pieces available for rationale citation (feeds capability 2)

Every citable piece maps to one of the 8 fields above or a derived signal from it, so "grounded"
and "complete" are the same underlying data, viewed two ways:

| Evidence chip | Derived from | Example (matches `docs/product/changes/DESIGN-CHANGE.md` §3) |
|---|---|---|
| Performance trend | `ProgressEvent` history (field 5+6) | "📈 Sales trend +12% MoM" |
| Pace vs. target | `Goal.progress_pct` / `pace_status` | "68% of target, 4 days left" |
| Location | `geo_state`/`geo_city` (field 2) | "📍 Jaipur" |
| Tier | `tier` (field 3) | "Gold-tier partner" |
| Tenure | `tenure_start` (field 4) | "🗓 14-mo tenure" |
| Award / achievement | achievement rollup (field 7) | "🏆 Gold-tier award, July" |
| Channel history | prior `Nudge`s this window | "First WhatsApp attempt this week" |
| Operator feedback applied | `AgentFeedback` (existing, `docs/specs/agent-planning-spec.md` §3) | "Reflects operator feedback from 2026-07-24" |

Channel history and operator feedback are **not** counted toward the 8-field completeness check
(§1.1) — they are plan-history facts, not partner-profile facts, and a brand-new partner can
legitimately lack them without being "incomplete." They remain valid evidence chips when present.

---

## 2. Capability 1 — Scheduled Context Refresh Job

### 2.1 Problem / goal
Partner context (performance, achievements, awards) is currently a snapshot from onboarding or
the last manual edit/bulk upload. Plans silently drift from reality between updates, and no one —
operator or Business Admin — can tell how old the context behind any given plan is. Goal: make
context recency a scheduled, visible, and configurable property of the platform, not an accident
of when someone last touched a record.

### 2.2 In scope
- A recurring (daily or weekly, operator-configurable) job that re-pulls each active partner's
  latest performance, achievement, and award data into their profile.
- Per-partner and per-run visibility of freshness: when a partner's context was last refreshed,
  and whether the current data is within or past the configured cadence ("fresh" vs. "stale").
- Operator control surface in Settings: cadence selection (Off/Daily/Weekly + day/time), run
  history (last 5 runs: timestamp, duration, refreshed/unchanged/failed counts), and an on-demand
  "Run now."
- Per-partner "Refresh now" from the Entities screen (one partner, out of band).
- Surfacing refresh failures per partner (not just per run) so a specific partner's staleness has
  a reason, not just an age.

### 2.3 Out of scope
- The upstream source system(s) the refresh pulls from and the integration mechanism — explicitly
  deferred as an architecture concern (`docs/product/changes/DESIGN-CHANGE.md` §9; PRD §11 Q6 in `docs/product/prd.md`).
- Real-time/streaming context updates — this is a scheduled batch job, not a live feed.
- Automatically re-triggering plan generation the instant a refresh completes — re-planning
  cadence is governed by the existing agent loop (`docs/specs/agent-planning-spec.md` §1.2), which
  already re-plans on new `ProgressEvent` data; this job is a new *data* input, not a new
  *trigger* mechanism.
- Historical backfill of context prior to this change shipping.

### 2.4 User stories
- As a **Platform Operator**, I want to set a daily or weekly cadence for context refresh so that
  every partner's profile reflects recent performance without anyone manually re-uploading data.
- As a **Platform Operator**, I want to see the last run's status (succeeded/partial/failed) and
  when the next run is scheduled, so I know whether today's plans are built on current data.
- As a **Platform Operator**, I want to trigger an out-of-band refresh ("Run now") when I know
  upstream data just changed, without waiting for the next scheduled run.
- As a **Business Admin**, I want to see, per partner, when their context was last refreshed, so I
  can tell whether a plan I'm reviewing is trustworthy or built on stale data.
- As a **Business Admin**, I want to manually refresh a single partner's context when I've just
  corrected their upstream data and don't want to wait for the platform-wide job.

### 2.5 Functional requirements
1. Cadence is configurable per the options in `docs/product/changes/DESIGN-CHANGE.md` §6.1 (Off / Daily / Weekly
   + day-of-week + time-of-day). Default on first use is **Off** — the job does not run until an
   operator explicitly enables it (no silent behavior change for existing deployments).
2. Each run updates, for every `active` `MicroEntrepreneur`: the latest performance rollup
   (current `ProgressEvent` window), achievement/award state, and a `refreshed_at` timestamp for
   that partner.
3. A partner is "fresh" if `refreshed_at` falls within the configured cadence window; "stale"
   otherwise. This state is what `ContextFreshnessBadge` renders (`docs/product/changes/DESIGN-CHANGE.md` §5).
   Freshness must be computable and displayable even if the job has never run (state renders as
   "—"/unknown, per DESIGN-CHANGE.md §7 backward-safe rule).
4. Run history retains at minimum the 5 most recent runs with: start time, duration, count
   refreshed / unchanged / failed. A failed count must be traceable to the specific partners that
   failed (linkable from the run row, per `docs/product/changes/DESIGN-CHANGE.md` §6.1).
5. "Run now" triggers an out-of-band run outside the schedule; disabled while a run is already in
   progress (no overlapping runs for the same scope).
6. Per-partner "Refresh now" (Entities screen) refreshes exactly one partner's context
   immediately, independent of the platform-wide schedule, and updates that partner's
   `refreshed_at` and freshness badge on completion.
7. A refresh that changes context data on a partner does **not** by itself retroactively alter an
   already-generated `AgentPlan` — the next planning cycle picks up the new context per the
   existing agent loop trigger rules (`docs/specs/agent-planning-spec.md` §1.2).

### 2.6 Edge cases
- **Job never run / disabled:** freshness badge shows "—" (unknown), never a false "fresh" or
  "stale" — per DESIGN-CHANGE.md §7's backward-safe rule.
- **Partial failure (some partners refresh, others fail):** the run is recorded as "Partial," not
  "Failed" outright; failed partners individually show "stale" with a reason, not silently
  treated as refreshed.
- **Refresh succeeds but returns no changed data:** counted as "unchanged," not "failed" — the
  partner's `refreshed_at` still advances (their context was checked and confirmed current), so
  freshness reflects "last checked," not "last changed."
- **Overlapping triggers** (scheduled run and manual "Run now" collide): only one run executes at
  a time per scope; the second request is queued or rejected with a clear status, never run
  concurrently against the same partner set.
- **Upstream source unavailable for the whole run:** the run status is "Failed" (not partial), the
  prior freshness data is preserved (not wiped), and the failure is visible in Settings via
  `FailLoudBanner` (existing component, reused per `docs/product/changes/DESIGN-CHANGE.md` §6.1) plus each
  affected partner shows "stale," never a false-fresh state.
- **A partner is deactivated between refresh cycles:** excluded from the run (only `active`
  partners are refreshed), consistent with the existing agent loop's exclusion of inactive
  partners (`docs/specs/agent-planning-spec.md` §4.3).

### 2.7 Impact on existing features — what must NOT break
- **Existing plan generation and the daily `.md` export** (`docs/product/prd.md` §7) must continue to run
  on their existing cadence regardless of refresh cadence/state — a stale-context partner still
  gets planned for (possibly flagged per capability 3), never silently dropped from the export
  pipeline because of a refresh failure.
- **Entities CRUD and bulk upload** (`docs/product/prd.md` §4) remain the primary, authoritative way to
  create/edit a partner's profile; the refresh job **updates** performance/achievement/award data
  on top of that record, it does not replace or bypass manual/bulk edits to identity, consent, or
  contact fields.
- **Dashboard totals and existing KPIs** must not double-count or shift due to a refresh alone —
  refresh changes context data and freshness state, not `Goal`/`Nudge` counts by itself.
- Existing partners with no refresh history yet (pre-rollout) must render with the same layout and
  no error state — freshness is additive, not a required field.

### 2.8 Open questions
- Is refresh cadence set once platform-wide, or configurable per Business? (`docs/product/changes/DESIGN-CHANGE.md`
  doesn't resolve this; the Settings screen as designed reads as one operator-wide control.)
- What is the actual upstream source of performance/achievement/award data, and does its own
  update cadence ever exceed what a daily/weekly pull can usefully capture? (Architecture
  question, explicitly deferred — `docs/product/changes/DESIGN-CHANGE.md` §9.)
- Should a "Failed" run alert anyone proactively (e.g. notify the operator) or is the Settings
  status chip + dashboard KPI (capability 3, §4) sufficient as pull-based visibility?
- Retention window for run history beyond the 5 most recent rows shown in the UI — is longer
  history needed for audit/compliance, and if so where does it live?

---

## 3. Capability 2 — Context-Grounded Plan Generation with Rationale

### 3.1 Problem / goal
`AgentPlan.rationale` today is a single prose paragraph (`docs/architecture/data-model.md` §1.6); an operator
cannot tell whether a given nudge is genuinely individualized or a well-written template. Goal:
make every plan's rationale explicitly cite the specific context signals that drove it, and make
those citations visible in the same review surface operators already use.

### 3.2 In scope
- Citing which of the context pieces in §1.2 drove the plan's overall rationale (`AgentPlan`
  level) and, where applicable, the specific driving signal behind each individual nudge's "why"
  (`Nudge` level).
- Surfacing those citations as evidence chips in the Plans reading pane and list, per
  `docs/product/changes/DESIGN-CHANGE.md` §6.2 (1).
- A "grounded (n)" indicator on the plan list card reflecting the citation count.

### 3.3 Out of scope
- The prompt/pipeline mechanism by which the agent produces citations — a build-time/architecture
  concern (`docs/product/changes/DESIGN-CHANGE.md` §9; `docs/specs/agent-planning-spec.md` explicitly excludes
  model/prompting architecture from product-level specs, and this PRD follows the same line).
- Changing the underlying planning decision logic (park/proceed gate, channel selection, fatigue
  caps) — this capability only requires that the *existing* decision, whatever it is, states its
  evidence. It does not change what the agent decides, only what it must show its work for.
- Citing feedback/directives is already partially covered by existing behavior
  (`docs/specs/agent-planning-spec.md` §3.3 — a plan already must state which `AgentFeedback` shaped it);
  this PRD extends that same principle to partner-context signals, it does not re-specify §3.3.

### 3.4 User stories
- As a **Platform Operator**, I want to see exactly which partner facts (trend, location, tier,
  awards) drove a nudge, so I can trust the plan is individualized rather than templated.
- As a **Platform Operator**, when reviewing a plan I disagree with, I want to see the evidence it
  was built on so I can tell whether the *facts* were wrong (context problem) or the *decision*
  was wrong (agent judgment problem) — these require different fixes.
- As a **Business Admin**, I want each nudge's "Why" to point at the specific signal (e.g. "flat
  trend last 4 days") rather than a generic statement, so I can explain the nudge to the partner
  if asked.
- As an **Operator auditing plan quality**, I want a quick visual signal (e.g. "grounded (3)") in
  the plan list so I can spot ungrounded or thin plans without opening each one.

### 3.5 Functional requirements
1. Every `AgentPlan.rationale` must include, at minimum, one evidence citation drawn from the
   fields available per §1.2, when at least one such field was available at generation time. A
   plan generated with zero available evidence fields cannot claim grounding (see capability 3 —
   this is exactly the condition the completeness gate exists to catch upstream).
2. Each citation identifies which underlying field/signal it came from (so the UI can render it as
   a typed `EvidenceChip`, not free text) — e.g. "performance trend," "location," "tier," "award,"
   "tenure," per the table in §1.2.
3. A `Nudge`'s "why" **may** additionally cite the single specific signal that most directly drove
   that nudge (`docs/product/changes/DESIGN-CHANGE.md` §5, `EvidenceChip` in `NudgeBlock`'s Why row) — this is
   additive to the existing requirement that "why" trace to real `ProgressEvent` data
   (`docs/specs/agent-planning-spec.md` §4.4, §6.1); it does not relax that requirement, it makes the
   trace visible as a discrete chip rather than only as prose.
4. The citation set for a plan must be internally consistent with what's actually in the partner's
   profile at generation time — a chip must not appear for a field that was empty/unknown when the
   plan was generated (no fabricated evidence). This directly extends the existing non-negotiable
   rule that a directive "cannot make the agent claim progress that didn't happen"
   (`docs/specs/agent-planning-spec.md` §3.2) to context citations.
5. The plan list's "grounded (n)" count reflects the number of distinct evidence citations on that
   plan's rationale (not counting per-nudge citations separately, to avoid double-counting the
   same signal).
6. A plan generated **before** this change shipped (no citations at all) must render its existing
   plain-prose rationale unchanged — no retroactive fabrication of citations for historical plans
   (`docs/product/changes/DESIGN-CHANGE.md` §7 backward-safe rule).

### 3.6 Edge cases
- **Stale context at generation time:** a citation is valid at the moment of generation even if
  the underlying data later goes stale — the plan's freshness badge (capability 1) communicates
  *when* the cited data was current, so an operator can judge an old citation appropriately rather
  than the citation being silently dropped or silently re-validated.
- **Only one evidence field available:** the plan is still "grounded (1)" — grounding is a
  spectrum, not a binary; the completeness gate (capability 3), not this capability, decides
  whether *too little* evidence should block generation altogether.
- **Trend citation with no prior reading to diff against** (field 6 in §1.1 absent): the plan may
  still cite a single progress reading (e.g. "48% of target") but must not fabricate a trend delta
  ("+12%") it cannot support — the chip renders as a point-in-time value, not a movement claim.
- **Conflicting signals** (e.g. strong historical trend but a very recent stale/missing update):
  cite both — the rationale is not required to resolve the tension, only to show the evidence
  honestly; resolving it is the existing planning-decision logic's job (out of scope, §3.3).
- **Segment-level / fallback plans** (capability 3's generic fallback): must carry **no** context
  citations at all, even if some fields happen to be populated — citing individual-partner facts
  on a plan explicitly labeled as *not* individualized would contradict the label
  (`docs/product/changes/DESIGN-CHANGE.md` §6.2 case 3). This is a hard rule, not a styling choice.

### 3.7 Impact on existing features — what must NOT break
- **The existing `rationale` and `why` fields and their non-negotiable explainability
  requirements** (`docs/specs/agent-planning-spec.md` §6, items 1–2) remain fully in force — citations
  are an addition to these fields' content, not a replacement mechanism that could let a plan skip
  having a real rationale/why.
- **`RationaleCard` and `NudgeBlock`** continue to render correctly for a plan with zero citations
  (pre-rollout or genuinely evidence-free) — falls back to today's plain body, per
  `docs/product/changes/DESIGN-CHANGE.md` §5 component table.
- **The daily `.md` export** (`docs/product/prd.md` §7, `docs/architecture/data-model.md` §5) is unaffected — citations
  are a review-UI concept; the export's `why` field remains the same factual reasoning text it is
  today (`docs/specs/agent-planning-spec.md` §5.3 — internal rationale prose stays inside the review UI).
- **Operator feedback visibility** (`docs/specs/agent-planning-spec.md` §3.3) continues to work exactly
  as specified — feedback citations and context citations are both present in the rationale but
  are distinct citation types, not merged into one undifferentiated list.

### 3.8 Open questions
- Should the number/type of required citations vary by plan complexity (e.g. a plan spanning two
  goals) or is one flat rule sufficient for v1? Not resolved by the design doc.
- Does an operator need to *filter* the plan list by grounding count (e.g. "show me plans grounded
  in ≤1 signal") as a triage tool, or is the per-card indicator sufficient for v1?
- How should a citation be displayed if its source field changes *between* generation and review
  (e.g. tier is edited after the plan is generated but before an operator reviews it) — show
  point-in-time value, or flag as changed? Left open pending design input.

---

## 4. Capability 3 — Context Completeness Gate

### 4.1 Problem / goal
Today a plan generated from a nearly-empty profile is indistinguishable in the UI from one built
on a rich profile — there is no gate and no label, so operators cannot tell a genuinely
individualized plan from a generic one wearing the same clothes. Goal: check context completeness
*before* generation, and make the outcome — proceed, block, or fall back to a clearly-labeled
generic plan — visible everywhere a plan or partner is shown.

### 4.2 In scope
- A pre-generation check of the minimum required context fields (§1.1) for each partner/goal about
  to be planned.
- Dashboard-level flagging of partners below the completeness threshold (count + filter).
- Entities-level flagging (per-partner completeness meter, missing fields named).
- Two configurable outcomes when a partner fails the check: **block** (no plan generated; gate
  banner shown) or **generic fallback** (a segment-level, clearly-labeled generic plan is generated
  instead).
- Extending `PlanStatus` handling in the review UI with two additional visible states — **blocked**
  and **generic** — layered on the existing `verified/running/parked/failed` model per
  `docs/product/changes/DESIGN-CHANGE.md` §2 (design principle: reuse the four status ramps, no new colour
  language).

### 4.3 Out of scope
- Changing what counts as an `active` Goal or the existing park/proceed gate's five rules
  (`docs/specs/agent-planning-spec.md` §1.3 step 4) — the completeness check is a **new, additional**
  pre-model branch ahead of that gate (per `docs/product/changes/DESIGN-CHANGE.md` §1.4), not a replacement for
  fatigue/quiet-hours/consent/feedback checks, which continue to apply unchanged after a partner
  passes the completeness check.
- Automatically fixing missing fields — the gate flags and links to the fix (Entities drawer,
  `docs/product/changes/DESIGN-CHANGE.md` §6.2 case 2); it does not infer or auto-populate missing data.
- Defining the generic fallback plan's actual content-generation logic (what a "Gold-tier default"
  plan says) — that is a planning/prompting concern (§3.3); this PRD only requires that such a
  plan, when produced, is truthfully labeled and carries no per-partner evidence citations (§3.6).

### 4.4 User stories
- As a **Platform Operator**, I want plans blocked (or clearly labeled as generic) when a partner's
  context is too thin, so I never mistake a generic plan for an individualized one.
- As a **Platform Operator**, I want a dashboard count of partners blocked on incomplete context,
  so I can prioritize data-quality fixes without reviewing every plan individually.
- As a **Business Admin**, I want to see exactly which context fields are missing for a partner in
  my business, with a direct link to fix them, so I can unblock their plan myself.
- As a **Platform Operator**, I want to configure whether an incomplete partner blocks entirely or
  falls back to a generic plan, per the business's risk tolerance, since some businesses would
  rather have *something* go out than nothing (open question — see §4.8).
- As a **Business Admin**, when I open a blocked plan, I want to see the completeness meter and
  missing fields in place of a fake plan body, not a blank or broken screen.

### 4.5 Functional requirements
1. Before an `AgentPlan` is generated for a Goal, the pipeline checks the partner's context against
   the minimum required fields (§1.1) and the pass threshold (6 of 8, with fields 1 and 5
   hard-required).
2. This check runs as a **new pre-model branch** ahead of the existing park/proceed gate's step 4
   (`docs/specs/agent-planning-spec.md` §1.3) — i.e., it is evaluated before, not instead of, the
   existing five park/proceed rules. A partner who fails completeness never reaches the existing
   gate rules for that cycle.
3. On failure, the outcome is one of two **per-Business-configurable** policies (open per
   `docs/product/changes/DESIGN-CHANGE.md` §9, resolved here as a required configuration, not a hardcoded default):
   - **Block:** no `Nudge` content is generated; the plan is marked in the new **blocked** state.
     The reading pane shows only the `ContextGateBanner` (named missing fields, completeness
     meter, "Fix in Entities →" deep link) — no partial/fake plan body.
   - **Generic fallback:** a segment-level plan is generated and marked in the new **generic**
     state; it is visibly, permanently labeled ("Generic plan — built without individualized
     context") and carries no per-partner evidence citations (§3.6).
4. Both **blocked** and **generic** plans are visible and filterable in the Plans list and the
   Dashboard's plan-status totals, alongside the existing four states (`docs/product/changes/DESIGN-CHANGE.md`
   §6.2, §6.4) — they are never hidden or folded silently into `failed`/`parked`.
5. The Entities screen shows, per micro-entrepreneur, a completeness meter (`n/8`) with missing
   required fields named on expand, and a Freshness badge (capability 1) alongside it — one place
   an admin can see and fix both problems.
6. The Dashboard gets two new KPI tiles (`docs/product/changes/DESIGN-CHANGE.md` §6.4): "Context freshness" (%
   refreshed within cadence) and "Blocked on incomplete context" (count below threshold); the
   latter is clickable and filters the plans panel to the blocked slice.
7. A blocked plan is re-evaluated on the same cadence as any other plan (`docs/specs/agent-planning-spec.md`
   §1.2) — if the partner's context is fixed (manually or via a refresh, capability 1) before the
   next cycle, the plan is regenerated normally at that cycle; there is no separate manual
   "unblock" action beyond fixing the underlying data.
8. If policy allows, the blocked-plan reading pane offers "Generate a generic plan instead"
   (`docs/product/changes/DESIGN-CHANGE.md` §6.2 case 2) as an operator-triggered override of the block outcome for
   that one plan — this does not change the Business's default policy, only that instance.

### 4.6 Edge cases
- **Partner passes threshold but is missing a hard-required field (1 or 5):** blocked/generic
  regardless of the 6/8 count — hard-required fields are non-negotiable (§1.1).
- **Partner's completeness flips mid-cycle** (e.g. a bulk upload lands between the gate check and
  plan generation): the check uses the data snapshot at the start of that planning cycle,
  consistent with the existing pipeline's ingest-once-per-cycle model
  (`docs/specs/agent-planning-spec.md` §1.3 step 1) — no re-check mid-cycle.
- **A partner has multiple active Goals, some complete, some not:** the completeness check is
  evaluated **per Goal's planning cycle** (matching §1.1 "unit of planning" in
  `docs/specs/agent-planning-spec.md`), since context sufficiency can depend on goal-specific history
  (field 5/6); a partner can have one Goal proceed normally and another blocked in the same cycle.
- **Refresh job (capability 1) fails for a partner right before their planning cycle:** stale-but-
  present data still counts toward completeness (completeness is about *presence*, not freshness)
  — a partner can be "complete but stale" (grounded evidence, old badge) or "fresh but incomplete"
  (new data, still missing fields); these are two independent, separately-displayed signals, never
  conflated into one status.
- **Award/achievement field (field 7) genuinely has never applied to this partner** (e.g. brand-new
  partner, no awards possible yet): this field must be satisfiable by an explicit "no awards on
  record" state distinct from "unknown/never checked," so a new partner isn't permanently blocked
  waiting for an award that may never come — see §4.8 open question on exactly how this state is
  set.
- **Business has configured "block," but the partner is a VIP/urgent-priority partner:** no special
  override is defined here beyond the operator-triggered "generate generic instead" (§4.5.8); a
  priority-based auto-bypass is not in scope for v1 (flagged, §4.8).
- **Threshold met at generation time, but plan reviewed much later after data regressed:** the
  gate's outcome is fixed at generation time (per the "same as any other plan" cadence, req. 7,
  above) — a reviewer sees the citation/badges as-of generation; they do not see a live re-check
  just from opening the plan.

### 4.7 Impact on existing features — what must NOT break
- **The existing park/proceed gate's five rules** (`docs/specs/agent-planning-spec.md` §1.3 step 4,
  fatigue cap / quiet hours / consent / feedback suppression / Goal-not-active) continue to apply
  unchanged, and only after the new completeness branch passes — existing plans for partners with
  complete context must see **zero behavior change**.
- **Existing `PlanStatus` values and their meanings** (`verified/running/parked/failed`) are
  unchanged for the plans they already applied to; **blocked** and **generic** are new, additional
  states, not renamed or repurposed existing ones (`docs/product/changes/DESIGN-CHANGE.md` §2 design principle —
  new meanings alias existing tokens/ramps, but as *additional* states here, per §6.2's card/pane
  treatment).
- **The daily `.md` export** (`docs/product/prd.md` §7, `docs/architecture/data-model.md` §5.2 step 2, inclusion filter)
  must be extended consistently: a **blocked** plan produces no `Nudge` (same as today's `parked`/
  `failed` exclusion) and surfaces only in `## Withheld`-equivalent reporting; a **generic**
  fallback plan's `Nudge`s, if the Business allows exporting them, must be clearly distinguishable
  in the export the same way they are in the UI (exact export schema handling is a data-model/
  architecture follow-up, flagged in §4.8, not resolved here).
- **Existing partners who already pass completeness** must not regress to `blocked`/`generic` on
  rollout day due to a stricter check than previously existed — this is a **new** gate, so its
  first evaluation for every partner is effectively "first run," and the dashboard's stale/blocked
  counts on day one should be read as a baseline, not a regression signal.
- **Bulk upload and manual CRUD** (`docs/product/prd.md` §4) remain unaffected in their own validation
  rules — this gate is a planning-time check, not an ingestion-time validation; a record can be
  saved successfully in Entities and still fail the completeness gate at planning time.

### 4.8 Open questions
- **Block vs. generic-fallback default** per Business — explicitly left open by
  `docs/product/changes/DESIGN-CHANGE.md` §9; this PRD requires the policy be configurable but does not set a
  platform-wide default.
- Exactly how is the "no awards yet" explicit state (§4.6) set — is it a system-inferred default
  for new partners under some tenure threshold, or does it require an explicit Business Admin
  action? Not resolved.
- Should the daily `.md` export include generic-fallback nudges at all, or are they UI-review-only
  until a human explicitly approves exporting a non-individualized plan? Flagged, not decided.
- Is there a priority-based bypass (e.g. urgent compliance deadline partners never hard-block, only
  ever fall back to generic) — not scoped for v1 per §4.6, but worth a follow-up decision.
- Does "Generate a generic plan instead" (§4.5.8, one-off override) get logged as a form of
  operator feedback/steering (`docs/specs/agent-planning-spec.md` §3), so its effect is auditable the
  same way other steering is? Not resolved.

---

## 5. Cross-cutting requirements (apply to all three capabilities)

- **One visual grammar, no new status colors** — per `docs/product/changes/DESIGN-CHANGE.md` §2/§4, freshness,
  grounding, and completeness all reuse the existing four semantic ramps; this PRD does not
  request any new color language.
- **Backward-safety** — every screen must render correctly for data that predates this change
  (unknown freshness, zero citations, no completeness record) exactly as it does today
  (`docs/product/changes/DESIGN-CHANGE.md` §7). This is a hard requirement for rollout, not an edge case to defer.
- **One source of truth per fact** — a partner's completeness/freshness state must read the same
  whether seen from Plans, Entities, or Dashboard (`docs/product/changes/DESIGN-CHANGE.md` §6.3 — "one truth,
  surfaced at the row where an operator can actually fix it").
- **Accessibility** — color is never the sole signal (text + `aria-label` per
  `docs/product/changes/DESIGN-CHANGE.md` §8); this PRD does not restate the full accessibility spec, only affirms
  it applies to every new state introduced here.

---

## 6. Success criteria (product-level, not implementation)

- 100% of active partners have a determinate freshness state (fresh/stale, not "unknown") within
  one full cadence cycle of the refresh job being enabled.
- 0 plans in the "grounded" (non-fallback) state ship with zero evidence citations once rollout is
  complete (i.e., every individualized plan cites at least one signal, per §3.5.1).
- 0 generic-fallback plans carry a per-partner evidence citation (§3.6 hard rule) — measurable via
  an audit query, not just a UI check.
- % of active partners below the completeness threshold trends toward the Business's chosen
  target as data-quality fixes land (tracked via the new Dashboard KPI, §4.5.6) — the metric itself
  is new; the target value is business-set, consistent with how `docs/product/prd.md` §8 treats all
  numeric targets.

---

**STATUS**
- **Proven:** Read `docs/product/changes/DESIGN-CHANGE.md` in full (the approved spec for this change),
  `docs/architecture/data-model.md` and `docs/specs/agent-planning-spec.md` (to ground field names, the existing
  `AgentPlan`/`Nudge`/`ProgressEvent` model, and the existing park/proceed gate exactly as coded),
  and confirmed `apps/server/src/agent/domain/gate.js` exists in the repo as the gate this change
  extends. `docs/DESIGN.md` does not exist as a separate file — `docs/product/changes/DESIGN-CHANGE.md` §1 states
  it folds the "pre-existing UI" audit into itself (its deliverable was fixed to
  `docs/product/changes/DESIGN-CHANGE.md` + `prototype/redesign.html` only); §1 of that document was read and used
  as the pre-existing-UI context in its place. Wrote `docs/product/changes/PRD-CHANGE.md` covering exactly the
  three requested capabilities as separate sections, each with problem/goal, in/out-of-scope,
  user stories, functional requirements, edge cases, impact on existing features, and open
  questions, plus the required minimum-fields/citation-fields definitions section, all without
  inventing implementation or architecture.
- **Unproven:** No code, schema change, or job was implemented or run — this is a requirements
  document only. The 6-of-8 completeness threshold and the two hard-required fields are a product
  judgment call made explicit here (the design doc left the exact fields/threshold as
  "illustrative," `docs/product/changes/DESIGN-CHANGE.md` §9) — not yet validated with the business.
- **Open questions:** See §2.8, §3.8, §4.8 per capability — notably block-vs-generic default
  policy, whether generic-fallback nudges are exportable, refresh-cadence scope (platform-wide vs.
  per-Business), and how "no awards yet" is distinguished from "never checked."
