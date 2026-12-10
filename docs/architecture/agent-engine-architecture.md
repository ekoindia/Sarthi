# Agent Planning Engine Architecture — Goal-Based Agent Builder Platform

**Owner:** AI / Agent Systems Architecture, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26

**Relationship to other docs.** This document is the **engine internals** for component **C3
(Agent Planning Engine)** named in [`docs/architecture/system-architecture.md`](system-architecture.md) §2.
It sits underneath, and defers to, three documents and never contradicts them:

- [`docs/specs/agent-planning-spec.md`](../specs/agent-planning-spec.md) owns the **deterministic behavior
  contract** — the 12-step pipeline, the park/proceed gate, channel-selection policy, guardrail
  semantics, and the `.md` field mapping. This document specifies **how that contract is realized
  as a Claude reasoning layer**: which models run, how context is assembled into a prompt, what
  tools the agent calls, how outputs are validated, and how re-planning is triggered and audited.
  Where the two could drift, the planning-spec wins on *what* the agent decides; this document
  wins on *how the engine computes and validates it*.
- [`docs/architecture/data-model.md`](data-model.md) owns the **schema** (`AgentPlan`, `Nudge`,
  `AgentFeedback`, `ProgressEvent`, `Goal`, enums, and the `daily-plan.v1` `.md` contract in §5).
  **This document does not redefine any schema** — it references those entities by their exact
  attribute names and reuses the `.md` block format verbatim.
- [`docs/architecture/system-architecture.md`](system-architecture.md) owns **component boundaries,
  triggering, and topology** (the dirty-queue seam §5, the exporter C6 §8, the modular monolith).
  This document plugs into those seams; it does not re-draw them.

**Scope note.** Engine design only. No endpoint API design, no screen layout, no schema, no
migrations. Code and JSON shown are **illustrative interface shape**, not an implementation. The
PRD explicitly puts the *model/prompt/training architecture* out of the product spec (PRD §5.4,
§9.2) — this document is the internal engineering design that fills exactly that gap, so it is the
one place model IDs, prompt structure, and tool schemas are pinned.

---

## 0. Design stance in one paragraph

The Planning Engine is a **bounded, tool-using Claude agent wrapped in a deterministic harness**.
The harness — plain TypeScript, no model — assembles a read-only **context bundle** for one
`(MicroEntrepreneur × Goal)`, computes progress/pace/gap arithmetically (never by the model),
pre-filters channels and guardrails, and then asks a **Claude model to do the one thing only a
language model should do: reason about the gap and the trend and *compose* the `what` / `why` /
`cta` and choose among the *already-eligible* channels**. The model's output is returned as a
**forced structured tool call**, validated against a strict schema, and then run back through the
same deterministic guardrails a second time (defense in depth) before it becomes an `AgentPlan` +
`Nudge`. The model proposes; code disposes. This split is what makes the spec's reproducibility and
hard-constraint guarantees (planning-spec §1.5, §4) hold even though a stochastic model is in the
loop: **no guardrail, no consent check, no frequency cap, and no factual `why` number is ever
trusted to the model** — the model only ever sees a pre-vetted candidate set and writes prose over
facts the harness computed.

---

## 1. The reasoning layer — which Claude models, and why

All model calls go through one internal `ReasoningClient` (an adapter over the Anthropic Messages
API) so model IDs live in the `config` module (system-architecture §11.2), never inline. Model IDs
are pinned, not floating aliases, so a plan is reproducible against a known model version.

| Role in the engine | Model | Model ID | Why this tier |
|---|---|---|---|
| **Primary planner** — compose `what`/`why`/`cta`, channel rationale, plan `rationale` for a goal at `at_risk`/`missed`, compliance, or first-plan-of-period | **Claude Opus 4.8** | `claude-opus-4-8` | Highest-stakes copy: financial-tone compliance (planning-spec §4.4), deadline framing, and the "why" that a human trusts. Worth the cost on the goals that actually matter. |
| **Default planner** — the high-volume steady state: `on_track` goals, routine period nudges | **Claude Sonnet 5** | `claude-sonnet-5` | The daily sweep is `O(active goals)`; most goals are routine. Sonnet 5 gives near-Opus copy quality at a fraction of the cost/latency for the common case. This is the default the harness uses unless a goal escalates (see routing rule below). |
| **Validator / classifier** — cheap structural checks: does the drafted `why` cite the numbers the harness passed in? is the tone within policy? language detection | **Claude Haiku 4.5** | `claude-haiku-4-5-20251001` | A fast, cheap second model used only as a guard (§6.3), not to plan. Keeps the expensive planner focused on composition. |

**Routing rule (harness-side, deterministic).** The context bundle carries a computed
`escalation_level` (from `pace_status`, goal `priority`, days-remaining, and whether this is a
compliance goal). `at_risk | missed | urgent | compliance | first_plan_of_period` → Opus 4.8;
everything else → Sonnet 5. Haiku 4.5 always runs the post-draft validation pass regardless of
planner tier. The routing decision is stored on the plan (as part of `rationale` metadata) so an
auditor can see which model produced which plan.

**What we deliberately use, from the API:**
- **Forced tool use for structured output** (§5) — `tool_choice: {type: "tool", name: "emit_plan"}`
  guarantees the model returns a schema-shaped object, not free prose we have to parse.
- **Prompt caching** on the large, stable prefix (system prompt + business guardrail config +
  tool schemas) so the per-goal call only pays for the small variable suffix (§4.4). At
  `O(active goals)` calls per sweep this is the dominant cost lever.
- **Extended thinking** enabled on the Opus planner for escalated goals, so the model reasons about
  the gap/trend/channel trade-off before emitting — the thinking is logged to the audit trail but
  never exported.
- **The Batch API** for the nightly full sweep (non-latency-sensitive, thousands of goals), and
  synchronous calls for event-driven single-goal re-plans (§3) where an operator is waiting.

---

## 2. Input context assembly — the "planning context bundle"

The harness assembles one **read-only** `PlanningContextBundle` per `(ME × Goal)` before any model
call. Everything the model is allowed to reason over is in this bundle; the model has **no database
access and no tools that read raw tables** — it can only call the narrow tools in §5, which
themselves read from the pre-assembled bundle. This is what keeps planning reproducible
(planning-spec §1.5): the same bundle always yields the same prompt.

```mermaid
flowchart LR
    subgraph HARNESS["Deterministic harness (no model)"]
        A["Goal + current-window<br/>ProgressEvents"] --> BUNDLE
        B["ME profile:<br/>consent, quiet_hours,<br/>preferred_channel/language"] --> BUNDLE
        C["Business config:<br/>default_channels_allowed,<br/>nudge_frequency_cap, tone policy"] --> BUNDLE
        D["Prior AgentPlan/Nudge<br/>history for this goal"] --> BUNDLE
        E["Active AgentFeedback<br/>matched to this scope"] --> BUNDLE
        F["Computed: progress, pace,<br/>gap, days_remaining, trend delta,<br/>fatigue counter, eligible_channels"] --> BUNDLE
        BUNDLE["PlanningContextBundle<br/>(immutable, per cycle)"]
    end
    BUNDLE --> PROMPT["Prompt assembly (§4)"] --> MODEL["Claude planner"]
```

The bundle has three tiers, mapped to how they enter the prompt:

| Tier | Contents (all by data-model field name) | Source | Enters prompt as |
|---|---|---|---|
| **T1 — Computed facts** (harness owns these; model may not recompute) | `progress_value`, `progress_pct`, `pace_status`, `gap_to_target` (= `target_value − progress_value`, direction-aware), `days_remaining`, `trend_delta` (current vs. prior `ProgressEvent`, planning-spec §1.3 step 3), `nudge_count_in_window`, `eligible_channels` (post-consent, post-`default_channels_allowed`, post-feedback-restriction) | harness arithmetic over `Goal` + `ProgressEvent`s (data-model §2.2 roll-up rule) | a **`<facts>` JSON block** — the ground truth the `why` must cite |
| **T2 — Profile & policy** | `preferred_channel`, `preferred_language`, `quiet_hours`, per-channel `_opt_in` flags, `Business.default_channels_allowed`, `nudge_frequency_cap`, tone/compliance policy for the goal's `ProductActivity.kind`, goal `priority`, `goal_type`, `due_date`/period window | `MicroEntrepreneur`, `Business`, `Goal` | a **`<policy>` block** — constraints the model must honor |
| **T3 — History & steering** | last acknowledged `AgentPlan.version` (`what`/`why`/`cta`/`channel`), channels already used this fatigue window, and every `active` `AgentFeedback` row matched at this scope (`instruction`, `directive_type`, `effective_*`) | `AgentPlan`/`Nudge` history, `AgentFeedback` | a **`<history>` block** and a **`<operator_directives>` block** |

**Context scoping = the tenancy guarantee.** The bundle is built through the `businessId`-scoped
data-access layer (system-architecture §2 invariant 2). A model call for one Business can never see
another Business's data because the bundle physically cannot contain it. `AgentFeedback` matching
(which rows are "active for this goal") is done in the harness at **step 1** of the pipeline
(planning-spec §3.1), not by the model — the model receives only the already-matched directives.

**What is *not* in the bundle:** raw PII beyond what a nudge needs, other partners' data, delivery
outcomes (out of scope, data-model §1.7 note), and any un-vetted channel. If a channel is not in
`eligible_channels`, the model never learns it exists — it cannot select a suppressed channel
because it is not offered one.

---

## 3. The planning / decision loop as a Claude agent

The engine realizes planning-spec §1.3's 12 steps as a **harness-driven sequence with exactly one
(or, on validation failure, at most two) model turns per goal** — *not* an open-ended autonomous
agent loop. This is a deliberate choice: an unbounded ReAct loop would make the "why" non-reproducible
and hard to audit. The steps that are pure arithmetic or hard policy (progress, pace, gap, the
park/proceed gate, consent, frequency cap) run in code; the model is invoked only for the
composition-and-choice steps (5–8, channel rationale) and returns everything in one structured
`emit_plan` call.

```mermaid
sequenceDiagram
    autonumber
    participant Q as Dirty-queue / daily sweep (S2)
    participant H as Engine harness (code)
    participant DAL as Data-access layer
    participant M as Claude planner (Opus/Sonnet)
    participant V as Validator (Haiku)
    participant DB as SQLite

    Q->>H: (business_id, goal_id) to (re)plan
    H->>DAL: assemble PlanningContextBundle (§2)
    Note over H: Steps 1–4 in code: compute progress/pace/gap/trend,<br/>run park/proceed GATE (planning-spec §1.3 step 4)
    alt Gate = park/fail (goal achieved, fatigue cap, no consent, suppressed, quiet hours)
        H->>DB: write AgentPlan(status=parked|failed, withheld_reason), NO model call
    else Gate = proceed
        H->>H: route model tier by escalation_level (§1)
        H->>M: prompt (§4) + tools (§5), tool_choice=emit_plan
        M-->>H: structured emit_plan{what,why,cta,channel,priority,send_window,rationale,success_criterion}
        H->>H: re-apply guardrails to model output (defense in depth, §6.2)
        H->>V: validate why cites T1 facts + tone in policy (§6.3)
        alt Validation fails
            H->>M: one repair turn with the specific violation
            M-->>H: corrected emit_plan
        end
        H->>DB: write AgentPlan(new version) + Nudge(s); set status, is_new_since_review
    end
    H->>DB: link applied AgentFeedback.applied_in_plan_ids (§7)
```

**Why the gate runs before the model, in code.** Planning-spec §1.3 step 4 is a hard, ordered
short-circuit. Running it in the harness means a parked/failed goal costs **zero tokens** (the model
is never called), and a goal can never be nudged past a consent/fatigue wall by a persuasive model —
the wall is upstream of the model. A `parked`/`failed` plan is still written (nothing is silently
skipped, planning-spec §3.3) with its `withheld_reason`; it just carries no model-authored `Nudge`.

**Why at most two model turns.** The first turn composes; if the Haiku validator (§6.3) finds a
factual or tone violation, the harness sends exactly one **repair turn** quoting the specific
violation. A second failure downgrades the plan to `failed` with reason `validation_unrecoverable`
rather than looping — bounded cost, bounded latency, and a human gets a flagged plan instead of a
bad nudge.

**Re-planning is a new version, never an edit** (planning-spec §2.4): each cycle writes a new
`AgentPlan` with incremented `version` and sets the prior version's `superseded_by`. The model is
shown the last acknowledged version in T3 so it can *diff intentionally* — e.g. keep the `cta`
stable if nothing changed, or explain in `rationale` what moved and why.

### 3.1 Re-planning when new achievements arrive

This is the event-driven path (system-architecture §5, planning-spec §1.2). The engine does **not**
poll and does **not** re-plan inline inside the ingestion request:

1. C2 writes a new/updated `ProgressEvent` (from manual edit or bulk commit) and, in the **same
   transaction**, recomputes the goal roll-up and appends a **dirty marker** for
   `(business_id, goal_id)` to the plan queue (system-architecture §5). The upload request returns
   immediately.
2. The engine drains the queue on a short interval (and fully at the daily sweep). **Debounce is
   structural**: ten achievements uploaded for one goal collapse to one marker → one re-plan, not
   ten. This matters because a bulk upload can touch thousands of goals.
3. For each dirty goal, the harness rebuilds the bundle from scratch (T1 facts are always
   recomputed — the roll-up is derived, never cached across cycles, so a *correction* to historical
   data is reflected on the very next cycle with no separate publish step, planning-spec §2.1).
4. If the new achievement changed the `what`/`why`/`cta`/`channel` materially, the harness sets
   `is_new_since_review = true`, which **auto-un-acknowledges** the plan and re-surfaces it in the
   review queue (planning-spec §2.4, §3.4). An achievement that pushes a Monthly goal's current
   period to target flips step-4 rule 2 → `parked (goal_already_achieved)` with no model call.

The key property: **new achievement in → at most one debounced model call → a fresh, versioned,
diffable plan out**, and the operator sees exactly what changed and why (§8, explainability).

---

## 4. Prompt & context structure

Every planner call is a Messages-API request with a **cache-friendly layered prompt**. The layers
are ordered stable-prefix → variable-suffix so the caching boundary (§4.4) falls after the parts
that repeat across every goal in a Business.

### 4.1 System prompt (stable per Business — cached)

A single system prompt string, composed once per Business per sweep, holding:

- **Role & task frame:** "You are a planning agent for one micro-entrepreneur's one goal. You do
  not send messages. You compose the substance and choose among the channels offered to you."
- **The hard rules restated as instructions** (belt-and-suspenders with §6's code enforcement):
  never promise guaranteed returns/earnings; never use coercive or shame framing; every claim in
  `why` must cite a number present in `<facts>`; never invent a channel not in `eligible_channels`;
  never claim progress that did not happen (planning-spec §4.4, §3.2).
- **The composition rubric:** how to frame Monthly vs. one-time movement (pace-within-period vs.
  time-to-deadline, planning-spec §2.2/§2.3), how to size a CTA against the gap and days remaining,
  and how to write a `why` that a reviewer can trust.
- **The Business's tone/compliance policy** and `default_channels_allowed` ceiling.

### 4.2 Tool schemas (stable — cached)

The `tools` array (§5). Stable across all goals in a sweep, so it lives in the cached prefix.

### 4.3 The per-goal user message (variable — not cached)

The small variable payload, four labeled blocks the system prompt tells the model how to read:

```text
<facts>                       # T1 — ground truth; the ONLY numbers the why may cite
{ "metric": "txn_value", "unit": "inr", "progress_value": 48000, "target_value": 50000,
  "progress_pct": 96, "gap_to_target": 2000, "pace_status": "at_risk",
  "days_remaining": 4, "period": "2026-08", "goal_type": "monthly_recurring",
  "trend_delta": "flat 3 days; +₹3-4k/day earlier in period", "last_event_on": "2026-08-11" }
</facts>

<policy>                      # T2 — constraints
{ "eligible_channels": ["sms","whatsapp"], "preferred_channel": "whatsapp",
  "preferred_language": "hi-IN", "quiet_hours": {"start":"20:00","end":"09:00","tz":"Asia/Kolkata"},
  "product_kind": "product", "tone_policy": "financial_strict", "priority": "high" }
</policy>

<history>                     # T3 — last acknowledged version, channels used this window
{ "last_ack_version": { "channel":"whatsapp", "why":"on-track at 90%...", "cta":"Keep it up" },
  "channels_used_this_window": ["whatsapp"] }
</history>

<operator_directives>         # T3 — already-matched active AgentFeedback (may be empty)
[ { "directive_type":"tone", "instruction":"shift send timing earlier for this tier",
    "effective_from":"2026-08-14" } ]
</operator_directives>

Compose the plan for this goal and return it via the emit_plan tool.
```

Note `eligible_channels` is already `["sms","whatsapp"]` — the harness removed `call` (consent
false) and anything the Business disabled **before** the model saw the goal. The model chooses
*within* that set; it cannot widen it.

### 4.4 Caching boundary and cost

The cache breakpoint is placed after §4.2 (system prompt + tool schemas + Business policy). For a
Business with N active goals in one sweep, the large prefix is paid ~once and the N calls each pay
only for the small `<facts>/<policy>/<history>/<operator_directives>` suffix plus output. Combined
with Sonnet-5 defaulting (§1) and the Batch API for the nightly sweep, this keeps `O(active goals)`
planning economically flat as Businesses scale.

---

## 5. Tool definitions the agent uses

The agent is given a small, closed tool set. Most tools are **read-only accessors over the bundle**
(so the model can "pull" a detail rather than us front-loading everything), plus **one terminal
emit tool** that is the structured output. The model cannot reach the database, cannot send a
message, and cannot schedule real work — every "action" tool records intent into the plan the
harness will persist; the downstream Comms Platform executes (system-architecture §8.1).

| Tool | Kind | Purpose | Returns / effect |
|---|---|---|---|
| `query_progress` | read | Pull the computed T1 facts for this goal (redundant with `<facts>` but lets the model re-fetch/confirm and keeps the transcript self-documenting) | the `<facts>` object, verbatim from the harness |
| `list_eligible_channels` | read | Get the pre-vetted channel set with per-channel notes (already used this window? preferred? escalation-appropriate?) | array of `{channel, used_this_window, is_preferred}` from `eligible_channels` |
| `draft_message` | compose (scratch) | Optional intermediate: let the model draft and self-critique `what` before committing in `emit_plan` | echoes the draft back; no persistence |
| `emit_plan` | **terminal, forced** | The structured output. The model MUST end by calling this exactly once; `tool_choice` forces it | the validated `AgentPlan`+`Nudge` payload (§5.1) |

`choose_channel` and `schedule` from the brief are **folded into `emit_plan`** as the `channel` and
`send_window` fields rather than being separate side-effecting tools — because in this architecture
the model never *performs* a channel selection or a scheduling action, it only *records a decision*
that the harness validates and the Comms Platform later executes. Modeling them as separate action
tools would falsely imply the agent dispatches. (`list_eligible_channels` covers the "choose channel"
reasoning input; `send_window` in `emit_plan` covers "schedule.")

### 5.1 `emit_plan` — the structured output schema (forced tool call)

This is the single most important interface in the engine: the JSON Schema the model is forced to
satisfy. Every field maps to an existing `AgentPlan`/`Nudge` attribute (data-model §1.6, §1.7) —
**the schema does not invent storage**, it is the shape the harness maps onto those entities.

```jsonc
{
  "name": "emit_plan",
  "description": "Emit the final plan for this ME×Goal. Call exactly once.",
  "input_schema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["proceed", "rationale"],
    "properties": {
      "proceed": { "type": "boolean",
        "description": "false only if the model concludes no nudge is warranted; harness records park + reason" },
      "rationale": { "type": "string", "minLength": 20,
        "description": "→ AgentPlan.rationale — goal-level reasoning: why this urgency/channel/now" },
      "nudge": {
        "type": "object",
        "additionalProperties": false,
        "required": ["channel", "what", "why", "cta", "priority", "language"],
        "properties": {
          "channel":  { "enum": ["sms","whatsapp","email","call"],
            "description": "→ Nudge.channel; MUST be one of eligible_channels" },
          "what":     { "type": "string", "description": "→ Nudge.what" },
          "why":      { "type": "string",
            "description": "→ Nudge.why; MUST cite a number present in <facts>" },
          "cta":      { "type": "string", "description": "→ Nudge.cta" },
          "cta_link": { "type": "string", "description": "→ Nudge.cta_link (optional)" },
          "priority": { "enum": ["low","normal","high","urgent"], "description": "→ Nudge.priority" },
          "language": { "type": "string", "description": "→ Nudge.language" },
          "send_window": {
            "type": "object", "description": "→ Nudge.send_window; harness clamps to quiet_hours",
            "properties": { "earliest": {"type":"string"}, "latest": {"type":"string"}, "tz": {"type":"string"} }
          },
          "success_criterion": {
            "type": "object",
            "description": "measurable definition of what movement would count as this nudge working (§9)",
            "required": ["metric","target_delta","by"],
            "properties": {
              "metric":       { "type": "string", "description": "the Goal.metric this nudge tries to move" },
              "target_delta": { "type": "number", "description": "movement that = success, e.g. +2000 inr or +1 doc" },
              "by":           { "type": "string", "description": "measurement horizon, e.g. next cycle / due_date" }
            }
          },
          "considered_and_rejected": {
            "type": "array", "items": { "type": "string" },
            "description": "channels/approaches weighed and dropped (§8 explainability #6)"
          }
        }
      }
    }
  }
}
```

Because `tool_choice: {type:"tool", name:"emit_plan"}` forces the call, the model **cannot** answer
in prose — it must return this object or the API errors. That is the structured-output guarantee.

---

## 6. Output validation & guardrails (the model is never trusted)

Guardrails are enforced in **three concentric rings**. The model instruction ring (§4.1) is the
weakest and exists only to raise draft quality; the two code rings are authoritative.

### 6.1 Ring A — pre-model (hard gate, code)

The park/proceed gate and channel pre-filtering already ran in §3 before any tokens were spent.
Consent, `default_channels_allowed`, frequency cap, quiet-hours-only-window, `suppress_contact`,
goal-already-achieved: all decided here. A violation here means **the model is never called**.

### 6.2 Ring B — post-model schema + re-application (hard, code)

The `emit_plan` payload is validated and then run **back through the same deterministic checks**,
because a model could still return a non-eligible channel or an out-of-window time:

| Check | Rule | On violation |
|---|---|---|
| Schema conformance | matches §5.1 JSON Schema | repair turn (§3), then `failed` |
| **Channel eligibility** | `nudge.channel ∈ eligible_channels` | **overridden**: harness drops to the model's next preference in-set, or `failed` if none — the model never expands the set |
| **Consent** | chosen channel's `_opt_in = true` | cannot occur (channel wasn't eligible) — asserted, logged if it does |
| **Frequency cap** | this nudge keeps ME's `nudge_count_in_window ≤ cap` across **all** the ME's goals | park with `withheld_reason = fatigue_cap`, priority-ordered (planning-spec §4.1) |
| **Quiet hours** | `send_window` clamped to the nearest viable time outside `quiet_hours`; if none today → park `quiet_hours` | harness rewrites `send_window`; model value is a hint, not authority |
| **Call approval gate** | if channel = `call` and Business requires pre-export approval | mark held; excluded from export until approved (planning-spec §4.4) |

The rule that matters most: **the harness, not the model, sets the channel/timing/park outcome.**
The model's channel and `send_window` are *proposals*; if they violate a guardrail the code
overrides them silently and records the override in the plan `rationale` for audit.

### 6.3 Ring C — factuality & tone validator (Haiku 4.5)

A cheap second model call the harness makes on every proceeding plan, framed as a **classifier, not
a rewriter**:

- **Factuality:** "Does every number/date in `why` appear in this `<facts>` block? Answer yes/no +
  the first unsupported claim." A `no` triggers the one repair turn (§3). This is the automated
  enforcement of the non-negotiable "every `why` traces to a real `ProgressEvent`"
  (planning-spec §6 #1, §4.4).
- **Tone/compliance:** "Does this copy contain guaranteed-return language, coercion, or shame
  framing? yes/no + span." A `yes` triggers repair.
- **Language:** confirms the drafted copy is in `language`.

Haiku is used here precisely because it is fast and cheap enough to run on every plan without
materially moving sweep cost, and the task (span-level classification against a provided reference)
is well within its capability. The validator's verdict is stored on the plan for audit.

### 6.4 Success criteria per nudge — making "did it work?" measurable

Every proceeding nudge carries a `success_criterion` (§5.1): `{metric, target_delta, by}` — a
**machine-checkable** statement of what movement would count as this nudge working, expressed in the
goal's own `metric`/`unit`. Example: the ₹2,000-gap AePS nudge emits
`{metric: "txn_value", target_delta: 2000, by: "goal_period_end"}`.

This closes the measurement loop: when the **next** `ProgressEvent` arrives (§3.1) and the harness
recomputes T1, it evaluates each open nudge's criterion against the realized `trend_delta` and tags
the prior nudge `succeeded | partial | no_movement`. That tag becomes a T3 history signal the next
cycle's model sees ("last WhatsApp nudge produced no movement"), which is exactly the input
planning-spec §1.4 uses to justify channel escalation. It also feeds the dashboard's per-channel
effectiveness view (system-architecture §7). `success_criterion` is a **derived, deterministic**
artifact (metric + gap + horizon) that the model phrases but the harness could compute unaided —
so it is auditable and not a model hallucination.

> **Schema note (honest):** `success_criterion` and the realized `succeeded/partial/no_movement`
> tag are **not** attributes in `data-model.md` v1's `Nudge`. They are proposed as an **additive**
> extension (a `nudge_success_criterion` JSON column + a derived tag, or a separate lightweight
> `NudgeOutcomeCriterion` row) — additive, so it does not alter the existing schema or the
> `daily-plan.v1` contract. Until adopted, the engine can derive and surface it at runtime without
> persistence. Flagged here rather than silently written into the data model, which this document
> does not own.

---

## 7. The "nudge the agent" feedback mechanism — end to end

A human instruction that adjusts a plan is realized entirely through the existing `AgentFeedback`
entity (data-model §1.8) and the dirty-queue (system-architecture §5). The engine's job is to make
that instruction change the *next* plan, visibly and auditably.

```mermaid
sequenceDiagram
    autonumber
    participant Op as Operator/Admin (review UI)
    participant C4 as C4 Review layer
    participant Q as Dirty-queue
    participant H as Engine harness
    participant M as Claude planner
    participant DB as SQLite

    Op->>C4: "No Call for this segment this month" (or free-text)
    C4->>DB: INSERT AgentFeedback{scope, directive_type, instruction, effective_from/until, status=active}
    C4->>Q: mark every goal in scope dirty (triggers re-plan)
    Q->>H: (business_id, goal_id) for each affected goal
    H->>H: step 1 — MATCH active feedback to this goal's scope (code, not model)
    alt directive is hard (channel_restriction / suppress_contact)
        H->>H: remove channel from eligible_channels / force park BEFORE model call
    end
    H->>M: prompt with <operator_directives> block carrying the instruction
    M-->>H: emit_plan honoring the directive; rationale references it
    H->>H: re-apply guardrails; confirm directive actually took effect
    H->>DB: new AgentPlan version; append this plan.id to AgentFeedback.applied_in_plan_ids
    alt directive had NO applicable effect this cycle
        H->>DB: record "no applicable plans this cycle" outcome (first-class, not silence)
    end
```

**How the adjustment enters the reasoning:**
- **Hard directives** (`channel_restriction`, `suppress_contact`) are applied by the harness in
  **Ring A** — a restricted channel is stripped from `eligible_channels` before the model runs;
  `suppress_contact` forces a `park` with no model call. The model literally cannot violate them.
- **Soft directives** (`tone`, `priority_change`, `other`) are applied at **planning-spec step 9**:
  they are passed to the model in the `<operator_directives>` block *after* the composition rubric,
  so the model drafts from data first, then adjusts. `priority_change` also re-weights the harness's
  frequency-cap ordering (planning-spec §4.1). `tone`/`other` shape copy register only.
- **The hard override boundary is code-enforced** (planning-spec §3.2): no `directive_type` can make
  the model fabricate progress or hide an at-risk status. The `<facts>` block is immutable and the
  Ring C factuality check runs regardless of any directive — an operator can change *how* something
  is said, never *whether the underlying number is true*.

**Persistence & audit (both directions):**
- The instruction persists as an `AgentFeedback` row: who (`created_by` audit column,
  data-architecture §0.3), when (`effective_from`/`created_at`), scope, directive type, duration.
- **Forward trace:** the row's `applied_in_plan_ids` accumulates every `AgentPlan.version` whose
  step 9 actually incorporated it — so "was my steering applied?" is answerable by data, never
  inference (planning-spec §3.3).
- **Backward trace:** each affected plan's `rationale` carries a visible back-reference ("Reflects
  operator feedback from 2026-08-14: no Call this segment").
- **No-effect is explicit:** if a directive matched no goal this cycle (e.g. all in scope were
  already `parked`/`closed`), the harness records a first-class "no applicable plans this cycle"
  outcome the UI surfaces — never silence (planning-spec §3.3).
- **Expiry is automatic:** `effective_until` passing flips `status → expired` (a time-triggered
  dirty-mark at the daily sweep, system-architecture §5), which re-plans the affected goals *without*
  the directive — so a temporary steering cleanly reverts and the reversion is itself a versioned,
  auditable plan change.

**Acknowledge is not steering** (planning-spec §3.4): acknowledging a version records
`acknowledged_by/at` on the plan and does **not** enqueue a re-plan or write `AgentFeedback`. Only
"nudge the agent" changes future planning. A plan that changes after acknowledgment
auto-un-acknowledges via `is_new_since_review` (§3.1).

---

## 8. Explainability — what the engine guarantees is visible

The engine is built so a reviewer can reconstruct "why did the agent decide this" from stored data,
satisfying planning-spec §6's non-negotiables at the point of generation:

| Requirement (planning-spec §6) | How the engine produces it |
|---|---|
| Every `Nudge.why` traces to specific `ProgressEvent` data | Ring C factuality validator *enforces* it; `<facts>` is the only number source the model is given |
| Every `AgentPlan.rationale` is goal-level reasoning | `emit_plan.rationale` is required (`minLength`), distinct from `nudge.why` |
| Every plan states which `AgentFeedback` shaped it | `applied_in_plan_ids` (forward) + `rationale` back-reference (backward), §7 |
| Every `PlanStatus` is justified | `parked`/`failed` always carry a `withheld_reason`/condition set by the harness ring that produced it |
| Changed-since-review is explicit | `is_new_since_review` set on material change; model is shown last-ack version so the diff is intentional |
| Nothing generated-but-hidden | `considered_and_rejected` in `emit_plan` captures weighed-and-dropped channels/approaches; extended-thinking trace is logged (not exported) |

The chosen **model tier** (Opus vs. Sonnet) and the **Ring C verdict** are also stored on the plan,
so an auditor can see not just *what* was decided but *which model decided it and whether the
factuality guard passed*.

---

## 9. Progress measurement & how it is surfaced

Progress is **derived every cycle, never stored independently** (data-model §2.2, planning-spec
§2.1). The engine computes, per goal, at the start of each cycle:

- **Monthly recurring:** windowed to the current period (`current_period_start`→`current_period_end`
  via `period_key`); `progress_pct` = period progress vs. effective target; framing is
  **pace-within-period** ("₹48,000 of ₹50,000, 4 days left, flat a week"), because the business goal
  is month-on-month growth (PRD §1) and a late-period flat trend is the actionable signal even at a
  high cumulative percent.
- **One-time:** cumulative vs. a single `due_date`, no reset; framing is **time-to-deadline + absolute
  remaining gap** ("1 of 2 documents, 4 days to deadline"); urgency compounds monotonically.

These land in T1 (`progress_value`, `progress_pct`, `pace_status`, `gap_to_target`, `days_remaining`,
`trend_delta`) and are surfaced three consistent ways, all reading the **same maintained state** so
they never disagree (system-architecture §9.3):
1. **In the plan** — as the `why` the reviewer reads and the `success_criterion` that will be
   measured next cycle (§6.4).
2. **In the review queue** — pace/plan-status chips mapped to the design tokens (`verified` green,
   `running` blue, `parked` amber, `failed` red; data-model §3.4).
3. **On the dashboard** — via C5's denormalized rollups and `read_*` trend tables
   (system-architecture §7), including the per-channel effectiveness view fed by §6.4's realized tags.

---

## 10. Aggregation into today's `.md` export

The engine **does not render the `.md`** — component C6 (system-architecture §8.3) does, at the
Business's cutoff. The engine's contribution is producing, per goal, a current-version `AgentPlan`
with `Nudge`(s) whose fields map 1:1 to the `daily-plan.v1` block (data-model §5.4; mapping table
in planning-spec §5.1). This document restates the block **only to confirm the engine emits exactly
those fields** — it does not redefine the contract:

```markdown
### Rekha Sharma (ME-AEPS-10293)
- business: AEPS
- preferred_language: hi-IN
- goals_referenced: [G-AEPS-88 (monthly_recurring), G-KYC-5 (one_time)]

#### Nudge N-2026-08-14-0417
- **goal_ref:** G-AEPS-88
- **plan_status:** running
- **channel:** whatsapp
- **priority:** high
- **language:** hi-IN
- **what:** You're ₹2,000 short of this month's ₹50,000 AePS target with 4 days left.
- **why:** Aug GTV is ₹48,000 (96% of target); pace slipped below track after a flat week (last progress 2026-08-11).
- **cta:** Do 3 more AePS cash-outs today to close the gap.
- **send_window:** { earliest: "08:00", latest: "10:00", tz: "Asia/Kolkata" }
```

Alignment guarantees the engine upholds so C6's render is a pure projection:
- Each `emit_plan` field is named to map onto a `Nudge` attribute (§5.1), which maps onto a `.md`
  label (data-model §5.4) — three names for one value, so no field is "computed at export time."
- **Grouping is by ME then Business**, one `###` heading per partner with one `#### Nudge` block per
  goal (per-goal reasoning stays distinct even when delivery consolidates, PRD §5.2) — the engine
  keeps `Nudge.goal_id` denormalized so C6 can group without re-joining.
- **Inclusion eligibility** is the engine's `PlanStatus` output: only `verified`/`running` plans not
  held by the Call-approval gate contribute a `Nudge` to the body; `parked`/`failed` go to
  `## Withheld` with their `withheld_reason` (planning-spec §5.2). The engine sets these statuses;
  C6 filters on them.
- **The `.md` stays presentation-free** — no design tokens, no `rationale` prose, no
  `success_criterion`, no extended-thinking (system-architecture §12). Those are review-UI/audit
  artifacts; the export carries only what the Comms Platform executes.
- A **zero-eligible-nudge day still yields a valid file** (system-architecture §9.4) — the engine
  writing all-`parked` plans is distinguishable downstream from an export failure.

---

## 11. Failure, determinism, and cost governance

- **Model unavailability / API error:** the harness retries with backoff; on exhaustion the goal's
  plan is written `failed` with reason `reasoning_unavailable` and surfaced to operators — never
  silently skipped, and never a stale plan re-exported as current.
- **Determinism vs. a stochastic model:** exact token-level reproduction is not guaranteed, but the
  *decision surface* is: identical bundle → identical gate outcome, identical `eligible_channels`,
  identical guardrail application, and identical `success_criterion` (all code). Only the prose
  wording of `what`/`why`/`cta` varies within the factuality/tone envelope, and every version is
  retained (`superseded_by`) so any past decision is reconstructable (planning-spec §2.4).
- **Cost ceiling:** Sonnet-5 default + Opus only on escalation (§1) + prompt caching (§4.4) + Batch
  API for the nightly sweep + zero tokens for parked/failed goals (Ring A) keep per-sweep cost
  proportional to *escalated* goals, not total goals.
- **Extraction seam preserved:** the engine reads/writes only through the data-access layer and
  drains the shared dirty-queue, so when system-architecture §10's volume trigger fires it becomes a
  separate worker (or a fleet sharded by `business_id`) draining the same queue with no interface
  change — the `ReasoningClient` and prompt/tool contracts are unaffected.

---

## 12. Traceability

| Requirement (this task) | Where satisfied |
|---|---|
| Input context assembly | §2 (PlanningContextBundle, T1/T2/T3) |
| Planning/decision loop | §3 (harness-driven, ≤2 model turns, gate-in-code) |
| Re-plan when new achievements arrive | §3.1 (dirty-queue, debounce, auto-un-ack) |
| Progress measured & surfaced per goal | §9 (+ §2 T1, §6.4 realized tags) |
| Plan data structure | §5.1 `emit_plan` → `AgentPlan`/`Nudge` (references data-model, no re-schema) |
| Aggregate into today's `.md`; align block format | §10 (defers render to C6; block per data-model §5.4) |
| "Nudge the agent" feedback: adjust → regenerate → persist → audit | §7 (`AgentFeedback` + dirty-queue + forward/backward trace) |
| Guardrails: consent/eligibility, frequency caps, tone, success criteria | §6 (three rings) + §6.4 |
| Claude models for reasoning + IDs | §1 (Opus 4.8 / Sonnet 5 / Haiku 4.5, pinned IDs) |
| Prompt/context structure | §4 (layered, cached prefix) |
| Tool definitions | §5 (`query_progress`, `list_eligible_channels`, `draft_message`, `emit_plan`) |
| Structured output validation | §5.1 (forced tool call) + §6 (schema + re-application + validator) |
| Do NOT reimplement schema; reference it | throughout — all fields cited from data-model §1/§3/§5 |

---

**STATUS**
- **Proven:** Read `docs/architecture/system-architecture.md`, `docs/specs/agent-planning-spec.md`, and the relevant
  `docs/architecture/data-model.md` sections (§1.6–§1.10 `AgentPlan`/`Nudge`/`AgentFeedback`/`DashboardSegment`/
  `DailyPlanExport`, §3 enums, §5 the `daily-plan.v1` contract) in full before writing, and confirmed
  the `docs/` directory contents. Authored `docs/architecture/agent-engine-architecture.md` covering every element
  the task named: input context assembly (the three-tier `PlanningContextBundle`); the planning loop
  as a harness-driven, gate-in-code, ≤2-turn Claude agent; event-driven re-planning on new
  achievements via the existing dirty-queue with structural debounce and auto-un-acknowledge;
  per-goal progress measurement (Monthly pace-within-period vs. one-time time-to-deadline) and its
  three consistent surfaces; the `emit_plan` structured-output schema mapped field-by-field onto the
  existing `AgentPlan`/`Nudge` attributes (no new schema); aggregation into the daily `.md` with the
  block format reproduced verbatim from `data-model.md` §5.4 and render explicitly deferred to
  component C6; the "nudge the agent" flow end-to-end (instruction → `AgentFeedback` → dirty-mark →
  matched-in-code → hard vs. soft application → regeneration → forward/backward audit trail →
  automatic expiry); guardrails as three concentric rings with the model never trusted to enforce
  consent/eligibility/frequency/tone; measurable per-nudge success criteria; and the Claude reasoning
  layer with pinned model IDs, layered cache-friendly prompt structure, tool definitions, and
  forced-tool-call structured-output validation.
- **Unproven:** This is a design document only — no engine, harness, prompt, tool, or model call was
  written or executed; no plan was generated against real data; no `.md` was produced; no cost or
  latency figure was measured. The model-tier routing thresholds, the ≤2-turn repair bound, the
  prompt-cache boundary placement, and the Ring-C validator prompts are reasoned design choices, not
  benchmarked. The `claude-api` skill did not execute in this environment and is not present on disk;
  model IDs (`claude-opus-4-8`, `claude-sonnet-5`, `claude-haiku-4-5-20251001`) were taken from the
  authoritative model list in the session environment context rather than confirmed against the skill
  — they should be re-verified against `claude-api` before implementation, and the API mechanics
  (forced `tool_choice`, prompt caching, Batch API, extended thinking) are described from standard
  Anthropic Messages-API patterns, not validated here.
- **Open questions:** Whether `success_criterion` and its realized `succeeded/partial/no_movement`
  tag are adopted as an additive `data-model.md` extension or kept as runtime-derived only (flagged
  in §6.4) — this is a data-model decision this document does not own. Inherits the PRD §11.2 items
  bearing on the engine: whether delivery outcomes ever feed back as a planning signal (would add a
  T-tier to the bundle and reopen the §6.4 loop with real, not inferred, effectiveness), and whether
  any nudge class needs mandatory pre-export approval beyond the per-Business Call gate. The exact
  escalation thresholds, frequency-cap defaults, and quiet-hours defaults remain business-configurable
  (planning-spec §4), not fixed here.
