'use strict';

// Provider catalog for the Settings screen (docs/architecture/llm-provider-architecture.md §6).
// This is metadata only — the real `LlmProvider` adapters (compose() etc.) are a
// separate track's scope (docs/architecture/llm-provider-architecture.md §9 Task b, under
// apps/server/src/agent/reasoning/providers/). This module only needs enough to render
// the Settings UI and report `configured()`-style status, which is this task's
// (Task a) explicit deliverable per §6.3 (`providers: [{id,label,configured,hasKey}]`).

const PROVIDERS = [
  {
    id: 'anthropic',
    label: 'Anthropic API',
    needsKey: true,
    needsModel: false,
    helpText: 'Calls the Anthropic Messages API directly with your API key.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter API',
    needsKey: true,
    needsModel: true,
    helpText: 'Calls OpenRouter with your API key and chosen model (e.g. anthropic/claude-sonnet-5).',
  },
  {
    id: 'claude_cli',
    label: 'Claude Subscription',
    needsKey: false,
    needsModel: false,
    helpText: 'Uses the local Claude Code CLI — works when this host has `claude` logged in. No key stored.',
  },
  {
    id: 'offline',
    label: 'Offline · deterministic (test only)',
    needsKey: false,
    needsModel: false,
    helpText: 'Not a real model — planning is templated. Never used unless explicitly selected.',
  },
];

const PROVIDER_IDS = PROVIDERS.map((p) => p.id);
const KEYABLE_PROVIDER_IDS = PROVIDERS.filter((p) => p.needsKey).map((p) => p.id);

function catalogEntry(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

module.exports = { PROVIDERS, PROVIDER_IDS, KEYABLE_PROVIDER_IDS, catalogEntry };
