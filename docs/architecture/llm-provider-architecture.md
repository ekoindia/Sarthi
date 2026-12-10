# LLM Provider Architecture — user-configurable reasoning provider

**Owner:** AI / Agent Systems Architecture, Eko Bharat Ventures
**Status:** Draft v1
**Date:** 2026-07-26
**Verify-gate item:** #3 (LLM PROVIDER — make it real and user-configurable)

**Relationship to other docs.** This document specifies the **replaceable reasoning
provider layer** for component **C3 (Agent Planning Engine)**. It sits underneath, and
does not contradict:

- [`docs/architecture/agent-engine-architecture.md`](agent-engine-architecture.md) — owns the
  reasoning contract: the `ReasoningClient` seam (§1), the `PlanningContextBundle` (§2),
  the ≤2-turn compose→validate→repair loop (§3, §6.3), and the forced `emit_plan`
  structured-output schema (§5.1). This document does **not** change that contract — it
  makes the thing behind the seam **user-selectable** instead of env-var-gated, and turns
  the silent local fallback into a **fail-loud** path.
- [`docs/architecture/capabilities/config.md`](capabilities/config.md) — "read all config through one
  `config` module; secrets come from Factory's encrypted per-app vault, never committed."
  The key-storage design here is the app-level realization of that rule for user-entered
  keys (which the vault cannot know ahead of time).
- [`docs/architecture/capabilities/adapters.md`](capabilities/adapters.md) /
  [`apps/server/src/adapters.js`](../../apps/server/src/adapters.js) — the existing provider-seam
  pattern (`PaymentProvider` / `MessageSender`, mock-by-default, one adapter per vendor,
  selected in a factory). **This document reuses that exact pattern** for reasoning.

**Scope.** Provider interface, the four adapters, secure key storage, the Settings screen,
the fail-loud contract, the real wiring edits, and a three-task split. No change to the
`emit_plan` schema, the guardrail rings, or the data model.

> **Model-ID note (honest).** The `claude-api` skill did not execute in this environment
> and is not on disk. Model IDs below (`claude-opus-4-8`, `claude-sonnet-5`,
> `claude-haiku-4-5-20251001`) are taken from the session environment's authoritative
> model list and match the IDs already pinned in
> [`apps/server/src/agent/config.js`](../../apps/server/src/agent/config.js). The Anthropic
> Messages-API shape (`POST /v1/messages`, `anthropic-version: 2023-06-01`, forced
> `tool_choice`) is the shape the existing
> [`anthropicComposer.js`](../../src/server/agent/reasoning/anthropicComposer.js) already
> uses. Re-verify both against `claude-api` before implementation.

---

## 0. The problem in one paragraph

Today the reasoning layer **silently defaults to the deterministic local composer** and
only reaches a real model when two env vars are set. Two concrete places encode that
default:

- [`apps/server/src/agent/config.js:35`](../../apps/server/src/agent/config.js) —
  `reasoningMode: str('AGENT_REASONING_MODE', 'local')` — the default mode is `local`.
- [`apps/server/src/agent/reasoning/reasoningClient.js:14-24`](../../src/server/agent/reasoning/reasoningClient.js)
  — `useAnthropic = mode === 'anthropic' && config.anthropicApiKey`, and on **any**
  Anthropic failure it "fall[s] through to local" (line 21). So a missing key, a bad key,
  or a network blip all downgrade to faked local prose with no signal to the user.

The requirement: a **Settings screen** where the user picks and configures one of three
real providers (Anthropic API, OpenRouter, Claude Subscription via the local `claude`
CLI), keys stored securely, all reasoning routed through the selection, the deterministic
composer surviving **only** as an explicit "Offline / deterministic (test)" option, and a
**loud failure** ("Connect an LLM provider in Settings") when the selected provider is not
configured — never a silent downgrade.

---

## 1. The provider abstraction

One interface, four implementations. The interface is the same `compose` contract the
engine already speaks (agent-engine §5.1), plus a `configured()` probe and identity
metadata — so **no caller above the seam changes shape**.

```ts
// apps/server/src/agent/reasoning/providers/types.d.ts  (illustrative)

/** The emit_plan-shaped draft every provider returns (agent-engine §5.1). */
interface PlanDraft {
  proceed: boolean;
  rationale: string;
  nudge: Nudge | null;                 // channel/what/why/cta/priority/language/...
  meta: { composer: string; model?: string; tier?: string; escalation_level?: number };
}

interface ComposeOpts {
  repairViolation?: string;            // set on the single repair turn (agent-engine §3)
}

/** The reason/complete method + a configured() check the task asks for. */
interface LlmProvider {
  readonly id: 'anthropic' | 'openrouter' | 'claude_cli' | 'offline';
  readonly label: string;              // human label shown in Settings + on the plan

  /**
   * Is this provider usable RIGHT NOW with its current stored config?
   * - anthropic  → an API key is present in the secret store
   * - openrouter → an API key AND a model are present
   * - claude_cli → the `claude` binary is on PATH and reports logged-in
   * - offline    → always true (needs nothing)
   * Cheap/local checks only — never a paid probe call. May be async (CLI check).
   */
  configured(): boolean | Promise<boolean>;

  /**
   * The reason/complete method. Compose one plan for one (ME × Goal) bundle and
   * return the emit_plan-shaped draft (agent-engine §5.1).
   * MUST throw ProviderNotConfiguredError if not configured() (never return a
   * local-composer result to disguise it). MAY throw ProviderCallError on a
   * transient API/CLI failure — the caller decides retry vs. fail (§7).
   */
  compose(bundle: PlanningContextBundle, opts?: ComposeOpts): Promise<PlanDraft>;
}
```

Two typed errors carry the fail-loud contract (§7):

```ts
class ProviderNotConfiguredError extends Error { code = 'provider_not_configured'; providerId: string }
class ProviderCallError        extends Error { code = 'reasoning_unavailable';   providerId: string; retriable: boolean }
```

**Design rules the interface encodes.** (1) `configured()` and `compose()` are the whole
surface — the registry and callers never branch on provider `id`. (2) The *only* provider
allowed to return deterministic prose is `offline`, and it is reached only when the user
has explicitly selected it — every other provider that cannot run **throws** rather than
silently substituting. (3) All four return the identical `PlanDraft` shape, so the
existing validator + one-repair-turn loop
([`reasoningClient.js:27-49`](../../src/server/agent/reasoning/reasoningClient.js)) works
unchanged for every provider.

---

## 2. Adapter specs

New directory `apps/server/src/agent/reasoning/providers/`. Each adapter is ~one file, uses
only Node built-ins (`fetch`, `node:child_process`) — **no new npm dependency**, matching
the codebase's zero-dep philosophy.

### 2.1 `providers/anthropic.js` — Anthropic API

Refactor of the existing
[`anthropicComposer.js`](../../src/server/agent/reasoning/anthropicComposer.js) (keep its
`systemPrompt`/`userMessage`/`EMIT_PLAN_TOOL` verbatim; only change where the key and
model come from and how failure is signalled).

| Aspect | Spec |
|---|---|
| Config it needs | `apiKey` (secret store, key `llm.anthropic.apiKey`); `baseUrl` (default `https://api.anthropic.com`); model IDs from `config.models` (Opus/Sonnet/Haiku, already pinned) |
| `configured()` | `secrets.has('llm.anthropic.apiKey')` — synchronous, no network |
| `compose()` | `POST {baseUrl}/v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`; body `{ model, max_tokens, system, tools:[EMIT_PLAN_TOOL], tool_choice:{type:'tool',name:'emit_plan'}, messages }`. Model chosen by `bundle.escalation` routing (agent-engine §1). Parse the forced `tool_use` block named `emit_plan` → `PlanDraft`. |
| Failure | `!res.ok` or no tool_use → **throw `ProviderCallError`** (was: `return null` → silent local). Network/parse throw → `ProviderCallError`. |
| Key handling | key is read from the secret store **per call** and never logged, never placed in an error message, never returned to the client. |

### 2.2 `providers/openrouter.js` — OpenRouter API

OpenRouter is OpenAI-Chat-Completions-compatible and supports function/tool calling, so
the same `emit_plan` schema is expressed as an OpenAI-style function.

| Aspect | Spec |
|---|---|
| Config it needs | `apiKey` (secret store, key `llm.openrouter.apiKey`); **`model`** free-text (e.g. `anthropic/claude-sonnet-5`, `openai/gpt-...`), stored in non-secret settings (§5) because it is not a secret |
| `configured()` | `secrets.has('llm.openrouter.apiKey') && !!settings.openrouterModel` |
| `compose()` | `POST https://openrouter.ai/api/v1/chat/completions`, header `Authorization: Bearer <key>` (+ optional `HTTP-Referer`/`X-Title`). Body: `{ model, messages:[{role:'system',...},{role:'user',...}], tools:[{type:'function',function:{name:'emit_plan',description,parameters: EMIT_PLAN_TOOL.input_schema}}], tool_choice:{type:'function',function:{name:'emit_plan'}} }`. Reuse the same system/user prompt text as Anthropic. Parse `choices[0].message.tool_calls[0].function.arguments` (JSON string) → same mapping to `PlanDraft`. |
| Failure | non-2xx, no tool_call, or unparseable arguments → **throw `ProviderCallError`**. |
| Notes | The user's chosen model is the whole point of the model field; the tier-routing table (§1) is Anthropic-specific, so for OpenRouter the single configured model is used for all goals (documented in the UI helper text). |

### 2.3 `providers/claudeCli.js` — Claude Subscription (local CLI)

Uses the host's logged-in Claude Code CLI. **No key is stored** — auth lives in the user's
own `claude` login on the host. Runs headless via print mode.

| Aspect | Spec |
|---|---|
| Config it needs | nothing stored; optional `cliPath` (default `claude` on PATH) |
| `configured()` | spawn `claude --version` (or check a login marker); resolves `true` iff the binary exists **and** reports an authenticated session. Result cached briefly to keep the Settings "Test" button and `configured()` cheap. Async. |
| `compose()` | `spawn(cliPath, ['-p', prompt, '--output-format', 'json', '--model', modelId])`, no shell, args array (no interpolation into a shell string). `prompt` = the same system+user text, with an explicit instruction: *"Reply with ONLY a single JSON object matching this schema: <EMIT_PLAN_TOOL.input_schema>. No prose, no code fence."* (The CLI's print mode does not expose forced `tool_choice`, so structured output is instructed, then parsed and validated.) Parse stdout JSON, take `.result`, strip any ```` ```json ```` fence, `JSON.parse` → map to `PlanDraft`. |
| Failure | non-zero exit, timeout, or unparseable result → **throw `ProviderCallError`**. A hard timeout (e.g. 60s) bounds a hung CLI. |
| Safety | never pass the prompt through a shell; cap stdout size; run with the server's own env (the CLI reads the user's `claude` credentials itself). |

Structured-output robustness is not weaker than the API path: any malformed/hallucinated
JSON is caught by the existing **Ring C validator + one repair turn** (agent-engine §6.3),
identical to the API adapters.

### 2.4 `providers/offline.js` — Offline / deterministic (test)

A thin wrapper over the existing
[`localComposer.js`](../../apps/server/src/agent/reasoning/localComposer.js) — **unchanged logic**,
just wrapped in the `LlmProvider` shape.

| Aspect | Spec |
|---|---|
| `id` / `label` | `'offline'` / **"Offline · deterministic (test only)"** |
| `configured()` | always `true` |
| `compose()` | delegates to `local.compose(bundle, opts)` and stamps `meta.composer='offline'` |

This is the *only* provider that produces deterministic prose, and (per §7) it is used
**only** when the user has explicitly selected `offline` in Settings. It is never a
fallback for another provider's failure.

---

## 3. Provider registry + selection resolution

New `apps/server/src/agent/reasoning/providers/index.js`:

```js
// getProvider(settings, secrets, config) -> LlmProvider   (pure factory, adapters.js style)
function getProvider(selection, deps) {
  switch (selection) {                 // selection = the persisted providerId (§5)
    case 'anthropic':  return anthropicProvider(deps);
    case 'openrouter': return openrouterProvider(deps);
    case 'claude_cli': return claudeCliProvider(deps);
    case 'offline':    return offlineProvider(deps);
    default:           return null;     // nothing selected yet → §7 fail-loud
  }
}
```

`deps` bundles `{ config, secrets, settings }` (§4, §5). The registry mirrors
`adapters.js`'s `paymentProvider()`/`messageSender()` factory exactly — the one place that
maps a stored selection to a concrete implementation.

---

## 4. Secure key storage design (exact mechanism)

**Decision: an AES-256-GCM encrypted local secret store, keyed off a Factory-vault master
secret, using only `node:crypto`.** Rationale, decisively:

- **Not OS keychain (keytar).** Factory Build&Run / Ship runs headless on Linux where no
  desktop keychain exists, and `keytar` is a native module that adds an install/build step
  — both violate the app's zero-dep, runs-anywhere posture. An OS keychain also can't be
  provisioned by the Factory vault the way a derived key can.
- **Encrypted file store fits the existing model.** `config.md` already says secrets come
  from Factory's encrypted vault; here we derive a data-encryption key from a
  vault-provisioned master secret and encrypt user-entered keys at rest. Pure
  `node:crypto`, cross-platform, no new dependency.

### 4.1 Mechanism

New module `apps/server/src/secrets.js`:

```
Master key:   APP_SECRET (new env var, Factory-vault-provisioned; dev fallback =
              config.sessionSecret so a local run still works with no setup).
Derivation:   dek = scrypt(APP_SECRET, salt='goal-agents/secrets/v1', 32 bytes)
Cipher:       AES-256-GCM. Per-record random 12-byte IV. 16-byte auth tag.
At rest:      data/secrets.enc  (JSON): { "v":1, "records": {
                 "llm.anthropic.apiKey":  { "iv": b64, "tag": b64, "ct": b64 },
                 "llm.openrouter.apiKey": { "iv": b64, "tag": b64, "ct": b64 } } }
```

API of `secrets.js` (all synchronous, in-process):

```js
secrets.set(key, plaintext)  // encrypt + persist one record
secrets.get(key) -> string|null   // decrypt (used only inside compose(); never logged)
secrets.has(key) -> boolean       // presence check for configured() + the UI
secrets.delete(key)               // remove a stored key
```

### 4.2 Where it must never appear

- **Not in source, not in the repo.** `data/secrets.enc` lives under `data/` and is added
  to `.gitignore` (the `data/` dir is already git-ignored for `*.db`; add
  `data/secrets.enc` explicitly).
- **Never returned to the client.** The Settings API returns only booleans
  (`hasKey: true/false`), never the ciphertext and never the plaintext.
- **Never logged / never in an error string.** Adapters read `secrets.get()` inside
  `compose()` and pass it straight to the request header.
- **`APP_SECRET`** is added to `.env.example` (blank) and documented as vault-provisioned,
  exactly like `SESSION_SECRET`.

---

## 5. Non-secret settings persistence

The **selection** (`providerId`) and the **OpenRouter model** are configuration, not
secrets, and must be auditable — store them in SQLite via a new tiny table.

`db/migrations/0005_app_settings.sql`:

```sql
CREATE TABLE IF NOT EXISTS app_setting (
  key        TEXT PRIMARY KEY,     -- e.g. 'llm.provider', 'llm.openrouter.model'
  value      TEXT,
  updated_at INTEGER NOT NULL,
  updated_by TEXT                  -- actor.userId (data-architecture §0.3 audit column)
);
```

Read/written through a small `apps/server/src/settings.js` helper (`get(key)`, `set(key,value,
actor)`), following the config-module discipline. `llm.provider` defaults to **unset**
(NULL) — there is deliberately **no default provider**, which is what makes the fail-loud
path (§7) the initial state until the user chooses one.

---

## 6. Settings UI spec

A new **"Settings"** tab in the existing vanilla-JS shell
([`apps/server/src/public/app.js`](../../src/server/public/app.js)), operator-only.

### 6.1 Placement & access

- Add `['settings', 'Settings']` to the `TABS` array
  ([`app.js:110-118`](../../src/server/public/app.js)) and a `case 'settings'` in
  `renderTabBody` ([`app.js:319`](../../src/server/public/app.js)).
- **Operator-only.** The tab renders (and the endpoints authorize) only for
  `actor.role === 'operator'` — platform LLM config is platform infra, not per-business.
  For `business_admin` the tab is hidden.

### 6.2 Layout (one card)

```
LLM Provider
( ) Anthropic API            → [API key ______]  ·  status chip
( ) OpenRouter API           → [API key ______] [Model anthropic/claude-sonnet-5]  · chip
( ) Claude Subscription      → (no key) "Uses the `claude` CLI logged in on this host" · chip
( ) Offline · deterministic (test only)   "Not a real model — planning is templated" · chip

[ Test connection ]   [ Save ]
Active provider: <label>        <banner if not configured>
```

- **Radio group** selects exactly one provider.
- API-key fields are `type=password`, **write-only**: they show a "key saved ✓" indicator
  when `hasKey` is true and a blank box to enter/replace; the stored value is never sent
  back to the browser.
- **Status chip** per provider from `configured()`: `configured` (green) / `needs key`
  (amber) / `CLI not logged in` (red).
- **Offline** row is explicitly labelled *"test only — templated, not a real model"* so it
  can never be mistaken for AI planning.
- **Fail-loud banner:** if the active provider is not configured, a red banner reads
  **"Connect an LLM provider in Settings"** — the same string the planning surfaces show
  (§7).
- `data-testid` hooks (`settings-provider-anthropic`, `settings-anthropic-key`,
  `settings-save`, `settings-test`, `settings-status`) for the e2e specs.

### 6.3 Settings API (new routes in `app.js`, operator-guarded)

| Method / path | Body / query | Returns |
|---|---|---|
| `GET /api/v1/settings/llm` | — | `{ provider, openrouterModel, providers: [{id,label,configured,hasKey}] }` — **never any key** |
| `PUT /api/v1/settings/llm` | `{ provider, openrouterModel? }` | persists selection; `200 {ok}` |
| `PUT /api/v1/settings/llm/key` | `{ provider, apiKey }` | `secrets.set('llm.<provider>.apiKey', apiKey)`; `200 {ok}`. `claude_cli`/`offline` reject (no key). |
| `DELETE /api/v1/settings/llm/key` | `{ provider }` | `secrets.delete(...)`; `200 {ok}` |
| `POST /api/v1/settings/llm/test` | `{ provider }` | runs `provider.configured()` (and for CLI the `--version` probe); `{ configured, detail }`. No paid model call. |

---

## 7. Fail-loud contract (the core behavior change)

The selection is resolved from **persisted settings**, not env. The resolution and failure
rules replace the silent-local logic in `reasoningClient.js`:

```
selection = settings.get('llm.provider')            // NULL until user chooses

1. selection is NULL
     → do NOT compose. Planner writes the plan failed/parked with
       withheld_reason = 'provider_not_configured'. API surfaces code
       'provider_not_configured'; UI shows "Connect an LLM provider in Settings".

2. selection = 'offline'
     → allowed: use offlineProvider (explicit, clearly-labelled test path).

3. selection = real provider, but provider.configured() === false
     → throw ProviderNotConfiguredError → same 'provider_not_configured' outcome as (1).
       NEVER fall back to offline/local.

4. selection = real provider, configured, compose() throws ProviderCallError
     → retry with backoff (agent-engine §11). On exhaustion: plan failed,
       withheld_reason = 'reasoning_unavailable'. NEVER fall back to offline/local.
```

The distinction from today: **the deterministic composer is never reached by a failure
path** — only by an explicit `offline` selection. The existing "fall through to local on
any failure" (`reasoningClient.js:21`) is deleted.

`config.reasoningMode` (`config.js:35`) and `config.anthropicApiKey` (`config.js:36`) stop
being the source of truth for provider selection; they may remain as a **migration-only
seed** (if `AGENT_REASONING_MODE=anthropic` and a key exists, one-time seed
`llm.provider='anthropic'`) but the persisted setting governs thereafter.

---

## 8. Wiring points — real paths and the exact edits

### 8.1 Where the silent default lives today (to remove)

| File:line | Today | Change |
|---|---|---|
| [`apps/server/src/agent/config.js:35`](../../apps/server/src/agent/config.js) | `reasoningMode: str('AGENT_REASONING_MODE','local')` | no longer the selector; keep only as optional migration seed (§7). Add `appSecret` read for the secret store. |
| [`apps/server/src/agent/reasoning/reasoningClient.js:13-24`](../../src/server/agent/reasoning/reasoningClient.js) | `useAnthropic = mode==='anthropic' && config.anthropicApiKey`; on failure "fall through to local" | replace with registry resolution (§3) + fail-loud rules (§7). Delete the local fallback. Keep the validate/repair loop (`:27-49`) as-is. |

### 8.2 Where the selection must be threaded in

The engine and planner already accept an injected `reasoningClient`, so the change is
localized to construction:

| File:line | Edit |
|---|---|
| [`apps/server/src/agent/engine.js:22`](../../apps/server/src/agent/engine.js) | `this.reasoningClient = opts.reasoningClient \|\| createReasoningClient(deps)` — pass `{ settings, secrets, config }` so the client resolves the selected provider. |
| [`apps/server/src/agent/planner.js:29`](../../apps/server/src/agent/planner.js) | same: `createReasoningClient(deps)` when none injected. |
| [`apps/server/src/agent/router.js:80-141`](../../apps/server/src/agent/router.js) | `createAgentHandler(db)` builds `deps = { settings: settingsFor(db), secrets, config }` once and passes it into `new AgentEngine({ store, reasoningClient: createReasoningClient(deps) })` / `planGoal`. Surface `provider_not_configured` as a **409** with `{ error:{ code:'provider_not_configured', message:'Connect an LLM provider in Settings' } }` so the UI can render the banner. |
| [`apps/server/src/app.js:86-147`](../../apps/server/src/app.js) | add the `GET/PUT/DELETE/POST /api/v1/settings/llm*` routes (§6.3), operator-guarded, before the 404. |
| [`apps/server/src/public/app.js:110`,`:319`](../../src/server/public/app.js) | add the Settings tab + `renderSettings()` (§6). |

### 8.3 New files

```
apps/server/src/secrets.js                              # AES-256-GCM store (§4)
apps/server/src/settings.js                             # app_setting read/write (§5)
db/migrations/0005_app_settings.sql                   # app_setting table (§5)
apps/server/src/agent/reasoning/providers/types.d.ts    # interface (§1)
apps/server/src/agent/reasoning/providers/index.js      # registry/factory (§3)
apps/server/src/agent/reasoning/providers/anthropic.js  # (§2.1, refactor of anthropicComposer)
apps/server/src/agent/reasoning/providers/openrouter.js # (§2.2)
apps/server/src/agent/reasoning/providers/claudeCli.js  # (§2.3)
apps/server/src/agent/reasoning/providers/offline.js    # (§2.4, wraps localComposer)
```

`.env.example`: add `APP_SECRET=` (blank, vault-provisioned) and a comment that LLM
provider + keys are now set in the in-app **Settings** screen, not via env.

---

## 9. Three small, separately-committable tasks

Ordered so each stands alone, compiles, and has its own tests. Sized to finish inside one
subscription session.

### Task (a) — Settings UI + secure key storage
*Files:* `apps/server/src/secrets.js`, `apps/server/src/settings.js`,
`db/migrations/0005_app_settings.sql`, settings routes in `apps/server/src/app.js`, Settings tab in
`apps/server/src/public/app.js`, `.env.example`, `.gitignore` (+`data/secrets.enc`).
*Deliverable:* operator can select a provider and save/clear keys; keys are AES-GCM
encrypted at rest and never returned to the client; selection persists in `app_setting`.
*Tests:* unit — `secrets.set/get/has/delete` round-trips and that `get` output never
appears in any API response; API — `PUT key` then `GET` returns `hasKey:true` and no key
material; non-operator is 403. **Does not touch the engine** — provider is still resolved
the old way until (b)/(c) land, so this commits green on its own.

### Task (b) — Provider abstraction + three adapters
*Files:* `providers/types.d.ts`, `providers/index.js`, `providers/anthropic.js`,
`providers/openrouter.js`, `providers/claudeCli.js`, `providers/offline.js`.
*Deliverable:* the `LlmProvider` interface, the registry, and four adapters each with
`configured()` + `compose()`, all returning the `emit_plan`-shaped `PlanDraft`; typed
`ProviderNotConfiguredError` / `ProviderCallError`.
*Tests:* per adapter — `configured()` truth table; `compose()` maps a mocked API/CLI
response to a valid `PlanDraft`; failure **throws** (never returns a local result). Uses
`fetch`/`child_process` mocks — no real keys, no network. **Pure library, not yet wired** —
commits green alongside the unchanged engine.

### Task (c) — Wire reasoning to the selected provider (fail-loud)
*Files:* `apps/server/src/agent/reasoning/reasoningClient.js` (resolution + fail-loud, delete
local fallback), `config.js` (drop the selector role, add migration seed), `engine.js` /
`planner.js` / `router.js` (thread `deps`), the `provider_not_configured` 409 + UI banner.
*Deliverable:* all agent reasoning runs through the Settings-selected provider; `offline`
runs only when explicitly chosen; missing/unconfigured provider fails loudly with
"Connect an LLM provider in Settings"; no silent downgrade anywhere.
*Tests:* integration — (1) selection NULL → planning returns `provider_not_configured`,
no deterministic prose emitted; (2) selection `offline` → deterministic plan; (3) selection
`anthropic` with a stubbed provider → model path used and stamped on the plan; (4) provider
configured but `compose` throws → plan `failed:reasoning_unavailable`, **not** local. This
is the commit the Verify-gate re-verify checks.

---

## 10. Security & traceability

| Requirement (Verify item #3) | Where satisfied |
|---|---|
| User selects & configures provider in a Settings menu | §6 Settings UI + §6.3 API |
| Support Anthropic API / OpenRouter / Claude Subscription | §2.1 / §2.2 / §2.3 |
| Keys stored securely, never in source or repo | §4 AES-256-GCM store, gitignored, never returned/logged |
| Route all agent reasoning through the selection | §3 registry + §8.2 wiring |
| Deterministic composer = explicit test option, never the silent default | §2.4 `offline` + §7 rule 2 (only via explicit selection) |
| Fail loud when not configured ("Connect an LLM provider in Settings") | §7 + §6.2 banner + §8.2 409 |
| Small tasks (a)/(b)/(c) | §9 |
| No new schema/guardrail churn | reuses `emit_plan` (agent-engine §5.1), validator/repair loop, `adapters.js` pattern |

---

**STATUS**
- **Proven:** Read the relevant existing docs and code before writing —
  `docs/architecture/agent-engine-architecture.md` (full), `docs/architecture/capabilities/config.md`,
  `docs/architecture/capabilities/storage.md`, and the actual reasoning/wiring source
  (`apps/server/src/agent/reasoning/{reasoningClient,anthropicComposer,localComposer}.js`,
  `agent/config.js`, `agent/engine.js`, `agent/planner.js`, `agent/router.js`,
  `agent/index.js`, `apps/server/src/{app,config,adapters,auth,index}.js`,
  `apps/server/src/public/app.js`, `.env.example`, `package.json`, `.gitignore`). Located the
  silent-default at `agent/config.js:35` and `reasoningClient.js:14-24` and confirmed the
  engine/planner already accept an injected `reasoningClient`, so the wiring change is
  localized. Authored `docs/architecture/llm-provider-architecture.md` covering the interface, four
  adapter specs, the encrypted key-storage mechanism, the Settings UI + API, the fail-loud
  contract, the exact real-path edits, and the three-task split.
- **Unproven:** Design only — no code written, no adapter run, no key stored, no provider
  called, no migration applied, no test executed. The `claude-api` skill did not execute
  in this environment and is absent from disk; the model IDs
  (`claude-opus-4-8`, `claude-sonnet-5`, `claude-haiku-4-5-20251001`) come from the session
  environment's model list and match the IDs already in `agent/config.js`, and the
  Messages-API / OpenRouter tool-calling / Claude-CLI print-mode shapes are described from
  the existing `anthropicComposer.js` and standard vendor patterns — all should be
  re-verified against `claude-api` and each provider's live docs before implementation.
- **Open questions:** (1) Provider scope — is LLM config strictly platform-operator-global
  (assumed here) or can a `business_admin` set a per-business key? (2) Does OpenRouter's
  single configured model need the Opus/Sonnet/Haiku tier routing, or is one model for all
  goals acceptable (assumed acceptable)? (3) Should the Claude CLI adapter allow selecting
  a specific `--model`, or always use the subscription default? (4) Master-key source in
  Factory: confirm a dedicated `APP_SECRET` vault entry vs. reusing `SESSION_SECRET` for
  the DEK derivation.
