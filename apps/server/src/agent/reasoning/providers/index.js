'use strict';

// Reasoning provider registry (llm-provider-architecture.md §3). The ONE place that maps a
// persisted provider selection to a concrete LlmProvider, mirroring adapters.js's
// paymentProvider()/messageSender() factory. Callers above the seam never branch on the
// provider `id` — they get a { id, label, configured(), compose() } object and use it.
//
// `deps` bundles { config, secrets, settings } (secrets + settings are owned by task a — the
// Settings UI + secure store — and injected here). This module knows nothing about how keys
// are stored or how the selection is persisted; it only wires the selection to an adapter.

const { anthropicProvider } = require('./anthropic');
const { openrouterProvider } = require('./openrouter');
const { claudeCliProvider } = require('./claudeCli');
const { offlineProvider } = require('./offline');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');

// The provider ids in the order the Settings screen lists them (§6.2). `offline` is last and
// explicitly a test-only path.
const PROVIDER_IDS = ['anthropic', 'openrouter', 'claude_cli', 'offline'];

const FACTORIES = {
  anthropic: anthropicProvider,
  openrouter: openrouterProvider,
  claude_cli: claudeCliProvider,
  offline: offlineProvider,
};

// getProvider(selection, deps) -> LlmProvider | null
// Returns null when `selection` is unset/unknown — the caller (reasoningClient, task c) then
// takes the §7 fail-loud path (`provider_not_configured`), NEVER a silent local downgrade.
function getProvider(selection, deps = {}) {
  const factory = FACTORIES[selection];
  if (!factory) return null;
  return factory(deps);
}

// Build every provider so the Settings screen can render a status chip per provider
// (§6.2). Returns [{ id, label, configured, hasKey }]. `configured()` may be async (CLI), so
// this is async. Never returns any key material — only booleans (§4.2).
async function describeProviders(deps = {}) {
  const secrets = deps.secrets || null;
  const out = [];
  for (const pid of PROVIDER_IDS) {
    const provider = FACTORIES[pid](deps);
    let configured = false;
    try {
      configured = await provider.configured();
    } catch {
      configured = false;
    }
    out.push({
      id: provider.id,
      label: provider.label,
      configured,
      hasKey: Boolean(secrets && secrets.has(`llm.${pid}.apiKey`)),
    });
  }
  return out;
}

module.exports = {
  getProvider,
  describeProviders,
  PROVIDER_IDS,
  ProviderNotConfiguredError,
  ProviderCallError,
};
