# TARA multi-model architecture: the plan

Four layers over one id space. Relational stays the source of truth; graph and vector are derived and can be rebuilt; telemetry is append-only and lives in its own file.

```
Who asks: Planner / Workspace agent / Dashboard / Senders / RMs
              |
        Data router  (one id space: every record is kind:id, e.g. csp:1A850143)
   +-----------+-----------+-----------+
Relational    Graph       Vector     Telemetry
app.db        derived     derived    telemetry.db
(truth)       (rebuilt)   (rebuilt)  (append only)
```

## Rules that hold for every phase

1. Only the relational layer is written to by the business. Graph and vector are built from it; telemetry is built from events. If a derived layer is broken, delete it and rebuild: nothing is lost.
2. Nothing new may slow the daily plan or the senders. Heavy work runs in its own file, its own job, or its own process, and yields to the web server (`agent/yield.js`).
3. Each phase ships behind a setting (off by default), is tested, and can be switched off without a deploy.
4. Planning stays offline. AI is used only where already agreed (Workspace, Insights, instruction breakdown); the new layers add retrieval, not new decisions.
5. Data stays on the Eko server. No outside embedding or analytics service.

## Phase 0: the contract (1 to 2 days)

- `apps/server/src/memory/ids.js`: `ref('csp', code)`, `parse()`. The id of a thing is the same in every layer.
- `apps/server/src/memory/index.js`: the router. At first it only forwards to the layers that exist.
- `layer_status` table (name, enabled, last_built_at, rows, error): the one place that says which layer is built and how fresh.
- Setting per layer: `memory.graph`, `memory.vector`, `memory.telemetry` (off / on).
- Done when: the router answers `status()`; tests cover id parsing and the on/off switches.

## Phase 1: telemetry layer (3 to 5 days)

Why first: lowest risk, immediate value, and it moves write load out of `app.db` (the source of the "database is locked" stalls).

- **Store:** `data/telemetry.db` (SQLite, WAL), opened separately.
  - `telemetry_event(id, ts, kind, subject, value, unit, tags JSON)`, append-only.
  - `telemetry_hourly` and `telemetry_daily`: roll-ups by (kind, subject, tag keys): count, sum, min, max, p50, p95.
  - Retention: raw 30 days, hourly 1 year, daily kept.
- **API:** `telemetry.emit(kind, subject, value, tags)`; never throws, never blocks (in-memory buffer, flushed every 2 seconds in one transaction).
- **What emits** (kinds): `job.run` (duration, outcome), `sync.copy` (rows, lag), `send.batch` (sent, failed, by channel), `call.batch`, `ai.call` (who, model, ms, tokens if known, ok), `workspace.run` (steps, ms), `http.request` (route, ms, status), `queue.depth`, `data.arrival` (latest day in TARA vs the rack).
- **Surfaces:** the existing Telemetry page reads roll-ups (fast); Workspace `telemetry_summary` gets trends ("sends failed 3x the usual since 10:40"); Watchdog rules can read it.
- **Migration:** existing run tables stay (nothing is moved); new events are written in addition for 2 weeks, then pages switch to the new store.
- Done when: page loads from `telemetry.db`; killing `telemetry.db` does not affect plans or sends (events are dropped, logged once); load test of 5,000 events/minute adds under 2% CPU.

## Phase 2: graph layer (4 to 6 days)

- **Store:** `graph_node(id, kind, ref, label, props JSON)` and `graph_edge(src, dst, kind, props, since, until)` in `app.db` (derived), indexed both ways, plus `graph_path(ancestor, node, depth)` for reach queries.
- **Nodes:** csp, agent (org_node), product, goal, instruction, campaign, campaign_day, message, call, rm, dc.
- **Edges:** `reports_to`, `works_under`, `told` (instruction -> agent, with the note), `about` (goal -> product), `planned_by`, `sent_to`, `called`, `part_of` (day -> campaign), `progressed_after` (message -> goal movement within 7 days, with the baseline comparison TARA already makes).
- **Builder:** `memory/graph/build.js`: full rebuild nightly (after the 09:50 sync), incremental after an instruction, a campaign start, or a plan. Idempotent; runs in a transaction per kind; yields.
- **Queries (the point of the layer):**
  - `why(messageId)`: the chain message <- plan <- goal <- focus <- campaign / instruction <- agent <- SBI directive, with each agent's own note.
  - `reach(nodeId)`: every CSP and agent under a node, and what each was told.
  - `blast(instructionId)`: who changes if this instruction is withdrawn.
  - `neighbours(cspCode)`: same branch / AO / RM / district, for peers.
- **Surfaces:** "Why this message?" on the CSP view; Workspace tools `why_chain`, `reach`; Insights uses `neighbours`.
- Done when: `why()` matches the hand-built chain on 20 sampled production messages; rebuild of production size finishes under 60 seconds without blocking requests.

## Phase 3: vector layer, part 1: CSP behaviour vectors (3 to 4 days; no model needed)

- **Profile vector** per CSP, from `src_daily` (last 56 days): share of each scheme and of transactions, weekday pattern, last-14 against previous-14 trend, active-day rate, tier, rural/urban, commission mix. Scaled to 0..1, about 40 numbers.
- **Store:** `vec_item(kind, ref, model, dim, vector BLOB, built_at)`, `model = 'csp-profile-v1'`.
- **Search:** brute-force cosine in memory (540 CSPs is milliseconds); no extension needed.
- **Use:** `similar_csps(code, n)` (peers that actually behave alike, not just the same branch); "what worked for similar CSPs that grew" for Insights and the RM plan; outlier detection.
- Done when: for 30 CSPs a human (an RM) agrees at least 7 of the top 10 similar CSPs are sensible; Insights prompt uses the new peers; the old branch-peer path stays as a fallback.

## Phase 4: vector layer, part 2: meaning search over text (5 to 8 days)

Decide first, in a one-day spike: which local multilingual embedding model runs on the rack without hurting the daily jobs (CPU time per 1,000 texts; memory; quality on Hinglish). If it does not fit, stop here: Phase 3 stands on its own.

- **What is embedded:** Calling Sheet call notes (about 8,000), instructions, sent messages, the FAQ and docs.
- **Build:** a separate job (own process, niceness low) that embeds only new or changed rows, in batches, with a CPU budget per hour.
- **Search:** `search_memory(text, kinds, n)`; filters by business first (tenant isolation), then cosine. At 8,000 to 50,000 rows brute force is fine; move to a SQLite vector extension only past about 100,000.
- **Use:** Workspace agent answers over call notes and docs (retrieval first, then the model writes); "has this been told before?" warning when giving an instruction; duplicate-message detection.
- Guards: the retrieved text is shown with its source; never mixes businesses; phone numbers and names are not embedded.
- Done when: search quality checked on 50 real questions with known answers (at least 80% have the right row in the top 5); job stays under its CPU budget for a week.

## Phase 5: router, governance, documentation (2 to 3 days)

- `memory/index.js` becomes the only entry: `facts()`, `relations()`, `similar()`, `history()`.
- Workspace tool surface moves onto the router (`why_chain`, `reach`, `similar_csps`, `search_memory`, `trend`).
- A "Layers" page (extends Telemetry): per layer, enabled, last build, rows, freshness, errors, and a Rebuild button for the derived ones.
- Docs: add the layer diagram and the id convention to `docs/DATABASE_SCHEMA`; the plan file stays as history.

## Order and effort

| Phase | What | Effort | Risk | Depends on |
|---|---|---|---|---|
| 0 | contract, status, switches | 1 to 2 days | low | none |
| 1 | telemetry | 3 to 5 days | low | 0 |
| 2 | graph | 4 to 6 days | low to medium | 0 |
| 3 | CSP vectors | 3 to 4 days | low | 0 (better with 2) |
| 4 | text embeddings | 5 to 8 days | medium (rack CPU) | spike, 0 |
| 5 | router, page, docs | 2 to 3 days | low | 1 to 3 |

About 3 to 5 weeks of focused work for everything; phases 0 to 3 (about 2 to 3 weeks) give most of the value.

## Risks and how they are handled

- **Rack CPU and the daily plan:** separate file/process, yielding, hourly CPU budgets, off switch per layer.
- **A derived layer goes stale or wrong:** `layer_status` shows freshness; rebuild button; features fall back to the relational answer.
- **Similarity quality:** checked by RMs on samples before any recommendation depends on it.
- **Privacy:** local only; business filter before search; no personal data in embeddings.
- **Scope creep:** each phase has a "done when" test; Phase 4 is optional and gated by the spike.

## Decisions needed from the owner

1. Start order: the plan recommends 0, 1, 2, 3.
2. Is a local embedding model on the rack acceptable (Phase 4), or should text search stay keyword-only (SQLite full-text search) for now?
3. Retention: telemetry raw 30 days, roll-ups kept: agreed?
4. Who validates "similar CSPs" (an RM or the ops lead)?

---
## Status (28 Oct 2026)
Phases 0-5 are built side by side in `memory/` (see `memory/README.md`), tested on a copy of production data (58,936 graph nodes, 124,155 edges, 494 CSP profiles, 38,317 text entries; graph+vector build 12 s). Search by meaning runs through the Claude CLI (expand, recall, judge). Not yet integrated into TARA; replacement happens only on instruction. Open: incremental core sync.
