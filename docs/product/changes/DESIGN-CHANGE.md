# DESIGN-CHANGE — Context-grounded planning: freshness, cited rationale, completeness gate

**Owner:** Product Design · **Status:** Draft, for human approval before build
**Date:** 2026-08-01

**Requester ask (verbatim — Factory-suggested items):**

1. **Scheduled Context Refresh Job** — a recurring (daily/weekly) job that re-pulls each
   micro-entrepreneur's latest performance, achievement, and award data into their profile
   so plans are built on current context, not stale onboarding data.
2. **Context-Grounded Plan Generation with Rationale** — the agent's plan cites which pieces
   of partner context (performance trend, location, awards, …) drove each nudge, surfaced in
   the plan UI so operators can see the plan is individualised, not templated.
3. **Context Completeness Gate** — before an agent generates a plan, check that minimum
   required context fields are populated; if data is missing, flag it in the dashboard and
   either **block** plan generation or fall back to a **clearly-labelled generic plan**.

> **Deliverable-constraint note.** The brief normally wants a separate `docs/DESIGN.md`
> auditing the canon, then this change doc. Deliverables here are fixed to exactly
> `docs/product/changes/DESIGN-CHANGE.md` + `prototype/redesign.html`, so the "what exists today" audit is
> folded into **§1**. §2 onward is the change. **No product code is touched** by this doc or
> the prototype — implementation happens only after a human approves the prototype.

> **Rolling-doc note.** This file previously held the (now **shipped**) three-panel /
> Apple-calm / Eko-logo redesign — see git history (`f77b0a6`, `38e6e19`). That work is
> merged and is now part of the baseline audited in §1; this revision replaces the doc with
> the *next* design change. The `--efd-*` token sheet in `apps/web/src/styles/tokens.css` remains
> the true source of truth for tokens regardless of this doc's section numbers.

---

## 1. The design canon as it exists today (audited from the code, not invented)

Stack: **React 18 + Vite + react-router-dom** (`apps/web/`). Entry `apps/web/src/main.tsx` → `AppShell`
(`apps/web/src/app/AppShell.tsx`), which imports the three stylesheets that make up the system:
`features/entities/design-tokens.css` (legacy `--efd-*`), `styles/tokens.css` (the v2
"Apple-calm" `--efd-*` sheet — **the source of truth**, imported last so it wins the cascade),
and `app/app-shell.css`. Each feature then ships its own CSS (`plans.css`, `dashboard.css`,
`settings.css`, …) that reads through those tokens.

### 1.1 Tokens — the source of truth

`apps/web/src/styles/tokens.css` — a `:root` block of `--efd-*` variables ("Eko Factory Design v2 —
Apple-calm over Eko-warm"), plus a `[data-theme='dark']` mirror.

| Group | Tokens (abridged) | Values |
|---|---|---|
| **Brand** | `--efd-brand` / `-strong` / `-soft` · `--efd-gold` | `#e5670f` amber · `#c1520a` · `#fdecdd` · `#b98811` |
| **Surface / ink** | `--efd-bg` `--efd-surface` `-2` `--efd-ink` `-soft` `-mute` `--efd-line` `-strong` | calm neutral `#f6f6f7`, white cards, ink `#1a1613`, hairlines `#ececee` |
| **Status** | verified / running / parked / failed (`-fg` `-soft` `-line`) | green `#127a38` · blue `#2452c0` · gold `#8a6410` · red `#c0392b` |
| **Type** | `--efd-sans` `--efd-mono` | system-rounded (`-apple-system`, `SF Pro Text`) / `ui-monospace` |
| **Spacing** | `--efd-s1…s8` | 4 · 8 · 12 · 16 · 24 · 32 · 48 · 40 |
| **Radius** | `--efd-r-chip/ctrl/card/sheet` | 4 · 10 · 14 · 16 |
| **Elevation** | `--efd-e1/e2/e3` | soft low-alpha neutral shadows |
| **Shell** | `--efd-rail-w` `--efd-list-w` `--efd-material(-blur)` `--efd-hairline` `--efd-sel(-bar)` | 76px rail · 384px list · frosted chrome · amber selection accent |

Utilities: `.efd-frosted` (sticky frosted chrome with a solid fallback) and `.efd-hairline`.
**Known drift:** `plans.css` still carries a hand-copied `--brand`/`--ink`/… alias set scoped
to `.eko-plans`, same palette, second spelling. This change adds **no** new alias set — every
new token lands in `styles/tokens.css` and is consumed by name.

### 1.2 Screen inventory (the ONLY real screens — every change screen must be one of these)

| Route | Feature dir | What it is |
|---|---|---|
| `/login` | `features/auth` | Email/password sign-in, Eko logo |
| `/dashboard` | `features/dashboard` | Platform/segmented KPIs, trends, plans-to-acknowledge, goals table |
| `/entities` | `features/entities` | Manage Micro-entrepreneurs, Businesses, Goals, Products/Activities, Achievements (list + drawer forms + bulk upload) |
| `/plans`, `/plans/:planId` | `features/plans` | **Agent Plan Review Queue** — the three-panel inbox (list + reading pane) |
| `/settings` | `features/settings` | Operator → LLM Provider; Business Admin → Team |

Global chrome: `shell/AppFrame.tsx` (rail + content grid), `shell/AppRail.tsx` (76px frosted
icon rail, Eko logo top-left, avatar + sign-out), `shell/ThreePaneLayout.tsx`
(`[list] [reading]`).

### 1.3 Component inventory (already built, reusable — this change extends, not replaces)

- **Plans:** `PlanCard`, `PlanDetail`, `RationaleCard` (✦ "Agent rationale" — a brand
  left-bordered card with a free-text body + `--efd-*` meta chips), `NudgeBlock` (What / How /
  Why / CTA), `FeedbackTrail`, `NudgeAgentPanel` (sheet), `Badges` (`PlanStatusPill`,
  `ChannelBadge`, `PriorityTag`), `GoalProgress`, `VersionDiff`, `Toast`.
- **Dashboard:** `KpiTile` / `KpiRow` (supports `tone="alert|up"` + `onClick`), `TrendChart`,
  `ChannelMixCard`, `PlansPanel` + `PlanStatusTotalsStrip`, `GoalsTable`, `FilterBar`,
  `SavedSegmentsBar`, `ExportStatusBadge`.
- **Entities:** `ListHeader`, `Toolbar`/`ToolbarSelect`, `EmptyState`/`ErrorState`, `Drawer`,
  `FormField`, `StatusBadges` (`ActiveStatusPill`), `ConsentDots`, `BulkUploadDialog`,
  `BusinessScopeBar`, `efd-table`.
- **Settings:** `SettingsCard`, `StatusChip`, `ProviderOption`, `FailLoudBanner`, `TeamPage`.

Class vocabulary reused verbatim below: `.eko-btn(--primary/--danger/--sm)`, `.eko-panel`,
`.eko-rationale`, `.eko-pcard`, `.eko-mtag`, `.eko-tag`, `.eko-withheld(--fail)`, `.eko-alert`,
`.efd-panel`, `.efd-table`, `.efd-eyebrow`, `KpiTile`.

### 1.4 The relevant data & domain the change touches

- `MicroEntrepreneur` (`entities/types.ts`) already carries context fields: `tier`,
  `geo_state`/`geo_city`, `tenure_start`, `tags[]`, channel opt-ins, `preferred_*`.
  **Performance / achievement / award context is NOT a first-class profile field today** — it
  lives in `Achievement`/`ProgressEvent` rows and is rolled up per goal. Item 1 makes the
  *latest* rollup a refreshed, timestamped part of the profile the planner reads.
- The **park/proceed gate** exists in code: `apps/server/src/agent/domain/gate.js` runs BEFORE any
  model call, first-true-wins, emitting `decision: skip|park|fail|proceed` with a
  `withheldReason` (`fatigue_cap`, `no_consent`, `quiet_hours`, `goal_already_achieved`,
  `operator_suppressed`, `missing_contact`). Item 3 adds **one new pre-model branch** to this
  same gate — it does not invent a parallel system.
- Plan status is `verified | running | parked | failed`; `RationaleCard` already renders a
  `plan.rationale` string. Item 2 upgrades that string into **cited evidence**.

### 1.5 Honest gaps this change fixes

1. Plans are built once and never re-grounded — onboarding context silently goes stale, and
   nothing in the UI tells an operator *how old* the context behind a plan is.
2. The rationale is a single prose paragraph. An operator cannot see **which** partner facts
   drove the nudge, so "individualised vs templated" is a matter of trust, not evidence.
3. A plan generated on a half-empty profile looks identical to one on a rich profile. There is
   no gate and no label, so a generic plan can masquerade as a tailored one.

---

## 2. What changes, and why

| # | Change | Primary screen(s) | New/served by |
|---|---|---|---|
| 1 | **Context freshness** made visible everywhere a plan or partner is shown, and **configurable** as a scheduled job | Settings (config), Plans, Entities, Dashboard | `ContextRefreshCard`, `ContextFreshnessBadge` |
| 2 | **Grounded rationale** — the agent cites the exact context signals behind each nudge | Plans reading pane + list | extend `RationaleCard`, new `EvidenceChip`/citation row, extend `NudgeBlock` |
| 3 | **Completeness gate** — block or generic-fallback when required context is missing, flagged in the dashboard and on the partner | Plans, Entities, Dashboard | `ContextCompletenessMeter`, `ContextGateBanner`, `GenericPlanBanner`, new plan states |

**Design principle for all three:** *no new colour language, no new layout paradigm.* The
three items are **one story — "is this plan built on good, current, complete context?"** — so
they share one visual grammar: the existing four status ramps carry the new meanings
(verified→**fresh/complete**, parked→**stale/needs-attention**, running→**generic-fallback**,
failed→**hard-blocked**), and everything sits inside the panels/cards that already exist.

---

## 3. Design direction — "Evidence you can see"

The redesign's job is to turn trust into *evidence*. Three small, consistent primitives do all
the work and are reused across every screen:

1. **Freshness dot + relative age** — an 8px status dot with "Refreshed 2h ago" / "Stale · 9d".
   Green = fresh (within cadence), gold = stale (past cadence), blue pulse = refreshing now.
2. **Evidence chip** — a compact `[glyph · label · delta]` chip citing one context signal, e.g.
   `📈 Sales trend +12% MoM`, `🏆 Gold-tier award`, `📍 Jaipur`, `🗓 14-mo tenure`. Chips are
   the atomic unit of "grounded"; they appear in the rationale header and, singly, under each
   nudge's "Why".
3. **Completeness meter** — a segmented 8-cell bar (`n/8 context fields`) with the missing
   fields named on expand. The same meter renders on the partner row and inside a blocked plan.

Restraint: chips are neutral surfaces (`--efd-surface-2` + hairline) with a small coloured
glyph — they must read as *data*, not decoration, and never compete with the amber selection
accent or the primary button.

---

## 4. Tokens — new & changed (single source of truth: `apps/web/src/styles/tokens.css`)

**No new colour ramps.** New meanings alias existing status ramps so contrast pairings stay
proven. Only genuinely-new primitives get new tokens:

```css
:root {
  /* Semantic aliases — new meanings, existing proven ramps (no new colours) */
  --efd-fresh-fg:  var(--efd-verified-fg);   --efd-fresh-soft:  var(--efd-verified-soft);   --efd-fresh-line:  var(--efd-verified-line);
  --efd-stale-fg:  var(--efd-parked-fg);     --efd-stale-soft:  var(--efd-parked-soft);     --efd-stale-line:  var(--efd-parked-line);
  --efd-generic-fg:var(--efd-running-fg);    --efd-generic-soft:var(--efd-running-soft);    --efd-generic-line:var(--efd-running-line);
  --efd-blocked-fg:var(--efd-failed-fg);     --efd-blocked-soft:var(--efd-failed-soft);     --efd-blocked-line:var(--efd-failed-line);

  /* New primitives */
  --efd-evidence-bg:   var(--efd-surface-2);      /* evidence-chip fill */
  --efd-evidence-line: var(--efd-line);           /* evidence-chip border */
  --efd-meter-track:   var(--efd-line-strong);    /* completeness meter empty cell */
  --efd-meter-fill:    var(--efd-brand);          /* completeness meter filled cell */
  --efd-dot:           8px;                        /* freshness dot diameter */
}
```

Dark theme inherits automatically because every value aliases a token that already has a
`[data-theme='dark']` entry. No spacing/radius/type tokens change.

---

## 5. New & changed components

| Component | Kind | Where | Notes |
|---|---|---|---|
| `ContextFreshnessBadge` | **new** | Plans list & reading, Entities row, Dashboard KPI | Dot + relative age. Props: `state: 'fresh'\|'stale'\|'refreshing'`, `refreshedAt`. Pure display, token-driven. |
| `EvidenceChip` | **new** | Rationale header, `NudgeBlock` Why | `[glyph · label · delta?]`. Neutral surface, coloured glyph. |
| `ContextCompletenessMeter` | **new** | Entities ME row/drawer, blocked-plan banner, Dashboard | Segmented `n/total` bar; expandable list of missing fields. |
| `ContextGateBanner` | **new** | Plans reading pane (blocked plan) | `--efd-blocked-*`. States what's missing + "Fix in Entities →" deep link. No plan body rendered. |
| `GenericPlanBanner` | **new** | Plans list card + reading pane (fallback plan) | `--efd-generic-*`. "Generic plan — built without individualised context." Always visible when the plan is a fallback. |
| `ContextRefreshCard` | **new** | Settings (operator) | Cadence radio (Off / Daily / Weekly), time-of-day, last-run status chip, next-run, run history rows, "Run now". Mirrors `SettingsCard` shape. |
| `RationaleCard` | **extend** | Plans reading | Adds a "Grounded in" evidence-chip row + a `ContextFreshnessBadge` in its meta line. Falls back to today's plain body when no citations exist (backward-safe). |
| `NudgeBlock` | **extend** | Plans reading | The "Why" row may carry one `EvidenceChip` citing the driving signal. |
| `PlanCard` | **extend** | Plans list | Small "grounded (n)" indicator, or a `GenericPlanBanner`/blocked strip reusing existing `.eko-withheld` slots. |
| `KpiTile` | **reuse** | Dashboard | Two new tiles (see §6.5) — no component change, `tone="alert"` already exists. |

Everything is **structure + styling driven by tokens**; no feature/business logic is specified
here beyond what the existing gate and rollups already produce.

---

## 6. Screen-by-screen change

### 6.1 Settings (`/settings`, operator) — the job config (ask #1)

A new `ContextRefreshCard` sits **above** the existing LLM Provider `SettingsCard` (same width,
same card grammar). Contents:

- **Cadence** — segmented control: `Off` · `Daily` · `Weekly` (+ day-of-week when Weekly) +
  time-of-day select. Copy: "Re-pull each partner's latest performance, achievements and awards
  into their profile so plans use current context."
- **Status line** — a `StatusChip` for the last run (`Succeeded 03:00` / `Partial` / `Failed`)
  and "Next run: tomorrow 03:00". Uses `--efd-fresh/stale/blocked` tones.
- **Run history** — 5 most-recent rows: timestamp · duration · `N refreshed / N unchanged /
  N failed`. A failed row links to the partners it couldn't refresh.
- **Run now** — a secondary `.eko-btn` to trigger an out-of-band refresh; disabled while running.

*Loading:* skeleton rows. *Empty:* "No refresh has run yet — set a cadence to begin." *Error:*
`FailLoudBanner` (reused) with retry.

### 6.2 Plans — three-panel inbox (asks #2 + #3, the hero)

**List (`ReviewQueue` / `PlanCard`):** each card gains a compact status line under the goal:
- a `ContextFreshnessBadge` (dot + age),
- a "grounded (n)" micro-tag when the plan cites ≥1 signal,
- for a **blocked** plan: a `.eko-withheld--fail` strip "Blocked · N context fields missing"
  with no Acknowledge button (mirrors today's `failed` treatment — "Needs a data fix"),
- for a **generic fallback** plan: a `GenericPlanBanner` strip + a "Generic" pill next to the
  status pill so it can never be mistaken for individualised in the list.

**Reading pane (`PlanDetail`):** three cases, top of pane:
1. **Grounded plan (normal):** the extended `RationaleCard` leads with a **"Grounded in"** row
   of `EvidenceChip`s (the signals that drove the plan) and a freshness badge in its meta.
   Each `NudgeBlock`'s "Why" may cite the specific driving chip, so an operator can trace nudge
   → evidence. This is the core of ask #2.
2. **Blocked plan:** a `ContextGateBanner` replaces the plan body — names the missing required
   fields, shows the `ContextCompletenessMeter` (e.g. 5/8), and offers "Fix in Entities →"
   (deep link to that partner's drawer) and, if policy allows, "Generate a generic plan instead".
3. **Generic fallback plan:** a `GenericPlanBanner` pinned above the rationale; the rationale is
   clearly framed as segment-level ("Built from Gold-tier defaults — not this partner's own
   trend") and carries **no** false evidence chips. This is the honest half of ask #3.

### 6.3 Entities → Micro-entrepreneurs (`/entities`) — the source of truth (asks #1 + #3)

- The `efd-table` gets two columns: **Context** (a compact `ContextCompletenessMeter`, e.g.
  `6/8`, gold when below the required threshold) and **Freshness** (`ContextFreshnessBadge`).
- The ME drawer/detail gains a "Context" section: the meter with each missing required field
  named and linked to the field, plus "Last refreshed …" and a per-partner "Refresh now".
- Below-threshold partners are the same ones the dashboard counts as blocked — one truth,
  surfaced at the row where an operator can actually fix it.

### 6.4 Dashboard (`/dashboard`) — the flag (asks #1 + #3)

Two new `KpiTile`s in the existing `KpiRow` (no new layout):
- **"Context freshness"** — `% of active partners refreshed within cadence`; `tone="alert"`
  when stale share is non-trivial; sub "N stale · last job 03:00".
- **"Blocked on incomplete context"** — count of partners below the required-field threshold;
  `tone="alert"` when > 0; clicking filters the Agent-plans panel to the blocked slice.

The existing "Agent plans — see, notice, acknowledge" panel adds **Blocked** and **Generic** to
its `PlanStatusTotalsStrip` so the two new plan states are visible and filterable alongside
verified/running/parked/failed.

### 6.5 Login, Businesses/Goals/Products, Team — inherit only

No structural change. They pick up the new tokens for free and are out of scope for content.

---

## 7. Interaction & empty / loading / error states

- **Freshness badge:** `fresh` static green dot; `stale` gold dot + age; `refreshing` blue dot
  with a reduced-motion-safe pulse (pulse disabled under `prefers-reduced-motion`). Tooltip
  gives the absolute timestamp.
- **Completeness meter:** hover/focus/expand reveals the named missing fields; keyboard-focusable
  as a `<button>` that opens the same list. At threshold it flips gold→neutral.
- **Evidence chips:** static, non-interactive by default; a chip backed by a `progress_event`
  may link to that event. Overflow wraps; never truncates a label to an unreadable stub.
- **Blocked plan:** the reading pane shows only the `ContextGateBanner` — no skeleton nudges, no
  fake rationale. Primary action is "Fix in Entities →".
- **Generic plan:** banner is *always* rendered first; it is not dismissible.
- **Refresh job loading:** history skeleton; **empty:** "No refresh has run yet"; **error:**
  `FailLoudBanner` + retry. **Running:** last-run chip shows "Running…" with the pulse.
- **Backward-safe:** a plan with no citations and a partner with unknown freshness render exactly
  as today (badge shows "—"), so partial rollout never breaks a screen.

## 8. Accessibility notes

- **Colour is never the only signal.** Every freshness/state colour is paired with text
  ("Stale · 9d", "Blocked", "Generic") and, for the dot, an `aria-label`. Meter state is read as
  "6 of 8 context fields" for screen readers, not conveyed by fill alone.
- **Contrast:** all state text uses the existing `-fg` on `-soft` pairings already validated for
  ≥4.5:1; evidence-chip text is `--efd-ink-soft` on `--efd-surface-2` (≥4.5:1). Meter fill is
  decorative — the `n/8` label carries the meaning.
- **Focus order:** in the reading pane, banner/gate actions come before the nudge list; the
  completeness meter and each evidence-chip link are in the natural tab order with a visible
  `:focus-visible` ring (reuse the shell's amber ring token).
- **Hit targets:** "Refresh now", "Fix in Entities", "Run now", and the meter button are ≥40×40
  (spacing `--efd-s8`/`--efd-s6`). Freshness dot is decorative; its interactive parent (the row)
  is the target.
- **Motion:** the refreshing pulse and any transition are disabled under
  `prefers-reduced-motion` (the token sheet already ships that media query).

## 9. Explicitly out of scope / open questions

- **Which fields are "required" for completeness** (and the pass threshold) is a product/domain
  decision — the design shows the meter and the gate; the field list is illustrative (§6.3).
- **Where the refreshed performance/award data comes from** (source system/integration) is an
  architecture concern; this design assumes the rollup exists and only makes its *recency* and
  *provenance* visible.
- **Block vs generic-fallback default** (per-business policy?) is left to product — the design
  supports both and labels each honestly.
- The `plans.css` `--brand`/`--ink` alias drift is noted but not fixed here (separate cleanup).

## 10. Prototype

`prototype/redesign.html` — one self-contained, clickable mockup (inline CSS, static mock data,
the real Eko logo embedded, screen-to-screen links; no build, no external assets). It shows, in
the shipped three-panel / Apple-calm look: (a) the Plans inbox with a **grounded** plan open —
rationale evidence chips + per-nudge citations + freshness; (b) a **blocked** plan with the gate
banner + completeness meter; (c) a **generic fallback** plan; (d) the Dashboard with the two new
KPIs + Blocked/Generic slices; (e) Settings → Context Refresh job; (f) Entities → partners with
completeness + freshness columns. This is what the human clicks through to approve before any
code is written.
