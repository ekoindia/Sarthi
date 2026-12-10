'use strict';

// The ONE place the agent-planning track reads its environment. Follows the Factory
// config capability (docs/architecture/capabilities/config.md): no other file in this track touches
// process.env. Every var is OPTIONAL with a safe default so the engine runs with zero
// setup — a fresh checkout plans and exports a .md with no secrets provisioned.
//
// Provider selection is NO LONGER env-gated (llm-provider-architecture.md §7, §8.1). The
// live reasoning provider is chosen by the operator in Settings and persisted in the
// `app_setting` table (key `llm.provider`); user-entered keys live in the encrypted secret
// store (apps/server/src/settings/secrets.js). The reasoning is routed through that selection by
// the fail-loud provider client in planner.js — a missing/unconfigured provider FAILS LOUD
// ("Connect an LLM provider in Settings"), it does NOT silently downgrade to templated prose.
//
// `reasoningMode` / `anthropicApiKey` below are retained ONLY as an optional one-time
// migration seed (if a legacy deploy set AGENT_REASONING_MODE=anthropic + a key, the wiring
// layer may seed `llm.provider='anthropic'` on first boot). They are NOT the source of truth
// for provider selection and are never read on the live reasoning path.
//
// Env vars this track reads (add to .env.example when the root config lands):
//   APP_SECRET               secret; master key for the encrypted key store (Factory-vault
//                            provisioned; falls back to SESSION_SECRET then a dev default)
//   AGENT_REASONING_MODE     legacy seed only: local | anthropic     (default: local)
//   ANTHROPIC_API_KEY        legacy seed only; live key comes from the encrypted store
//   AGENT_MODEL_PLANNER      Opus tier id   (default: claude-opus-4-8)
//   AGENT_MODEL_DEFAULT      Sonnet tier id (default: claude-sonnet-5)
//   AGENT_MODEL_VALIDATOR    Haiku tier id  (default: claude-haiku-4-5-20251001)
//   AGENT_FREQUENCY_CAP      platform-default nudges/ME/rolling-7d (default: 3)
//   AGENT_QUIET_START        platform-default quiet-hours start HH:MM (default: 20:00)
//   AGENT_QUIET_END          platform-default quiet-hours end HH:MM   (default: 09:00)
//   AGENT_SEND_DAY_START     earliest business send time HH:MM (default: 09:00)
//   AGENT_SEND_DAY_END       latest business send time HH:MM   (default: 20:00)

function num(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

const config = {
  // Master secret for the encrypted key store (settings/secrets.js resolves it itself;
  // surfaced here so the whole track still reads env through this one module).
  appSecret: process.env.APP_SECRET || null,
  // Legacy migration seed ONLY — NOT the live selector (see header + §7).
  reasoningMode: str('AGENT_REASONING_MODE', 'local'), // 'local' | 'anthropic'
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || null,
  anthropicBaseUrl: str('ANTHROPIC_BASE_URL', 'https://api.anthropic.com'),
  models: {
    planner: str('AGENT_MODEL_PLANNER', 'claude-opus-4-8'),
    default: str('AGENT_MODEL_DEFAULT', 'claude-sonnet-5'),
    validator: str('AGENT_MODEL_VALIDATOR', 'claude-haiku-4-5-20251001'),
  },
  guardrails: {
    platformFrequencyCap: num('AGENT_FREQUENCY_CAP', 3),
    frequencyWindowDays: 7,
    quietHoursDefault: {
      start: str('AGENT_QUIET_START', '20:00'),
      end: str('AGENT_QUIET_END', '09:00'),
    },
    sendDayWindow: {
      start: str('AGENT_SEND_DAY_START', '09:00'),
      end: str('AGENT_SEND_DAY_END', '20:00'),
    },
    // Short-period escalation threshold: fraction of the window remaining below which an
    // at_risk/missed goal may escalate to a more intrusive channel (planning-spec §1.4).
    escalationDaysFraction: 0.2,
  },
  // Context-grounded planning (DESIGN/ARCH/PRD-CHANGE). All three capabilities ship behind
  // flags defaulting OFF so a fresh deploy behaves exactly as before rollout
  // (ACCEPTANCE-CHANGE §"feature flags, defaulting off"): the completeness gate is inert
  // until a Business opts into a Block/Generic policy, and cadence defaults Off.
  contextRefresh: {
    // Scheduled Context Refresh Job cadence (F1). Operator-facing control lives in Settings
    // and is persisted per app_setting; this is only the safe default / dev override.
    cadence: str('AGENT_CONTEXT_REFRESH_CADENCE', 'off'), // 'off' | 'daily' | 'weekly'
    timeOfDay: str('AGENT_CONTEXT_REFRESH_TIME', '03:00'),
    dayOfWeek: num('AGENT_CONTEXT_REFRESH_DOW', 1), // Monday, only used when cadence=weekly
    // Freshness cadence in days: a snapshot older than this reads as "stale" (gold badge),
    // which is NOT a block — completeness ≠ freshness (ARCH-CHANGE §5).
    freshnessDays: num('AGENT_CONTEXT_FRESHNESS_DAYS', 7),
    completeness: {
      // Per-Business default block-vs-generic policy for a below-threshold profile:
      //   'off'     — capability disabled: the completeness check runs but never gates
      //               (pre-rollout behaviour — the existing 5 park/proceed rules alone govern).
      //   'block'   — refuse to plan; write a `failed`+`context_incomplete` plan, no nudge.
      //   'generic' — plan from segment/tier defaults, labelled generic, no evidence chips.
      policy: str('AGENT_CONTEXT_COMPLETENESS_POLICY', 'off'), // 'off' | 'block' | 'generic'
      threshold: num('AGENT_CONTEXT_COMPLETENESS_THRESHOLD', 6), // of 8 (PRD §1.1)
    },
  },
};

module.exports = { config };
