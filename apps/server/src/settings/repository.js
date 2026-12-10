'use strict';

// Read/write model for the Settings → LLM Provider screen. Combines the non-secret
// `app_setting` selection (appSettingsStore.js) with the encrypted key presence
// (secrets.js) and the Claude CLI probe (claudeCliProbe.js) into the single view the
// API returns — never the key material itself (docs/architecture/llm-provider-architecture.md §4.2,
// "Never returned to the client. The Settings API returns only booleans").

const appSettings = require('./appSettingsStore');
const { PROVIDERS } = require('./providerCatalog');
const { createClaudeCliProbe } = require('./claudeCliProbe');

const PROVIDER_KEY = 'llm.provider';
const OPENROUTER_MODEL_KEY = 'llm.openrouter.model';

const defaultClaudeProbe = createClaudeCliProbe();

function keyFieldFor(providerId) {
  return `llm.${providerId}.apiKey`;
}

function providerStatus(providerId, db, secretStore, claudeProbe) {
  switch (providerId) {
    case 'anthropic': {
      const hasKey = secretStore.has(keyFieldFor('anthropic'));
      return { hasKey, configured: hasKey, detail: hasKey ? 'API key saved' : 'No API key saved yet' };
    }
    case 'openrouter': {
      const hasKey = secretStore.has(keyFieldFor('openrouter'));
      const model = appSettings.get(db, OPENROUTER_MODEL_KEY);
      const configured = hasKey && Boolean(model);
      let detail = 'API key and model saved';
      if (!hasKey && !model) detail = 'No API key or model saved yet';
      else if (!hasKey) detail = 'No API key saved yet';
      else if (!model) detail = 'No model saved yet';
      return { hasKey, configured, detail };
    }
    case 'claude_cli': {
      const result = claudeProbe.probe();
      return { hasKey: false, configured: result.ok, detail: result.detail };
    }
    case 'offline':
      return { hasKey: false, configured: true, detail: 'Always available — no setup needed' };
    default:
      return { hasKey: false, configured: false, detail: 'Unknown provider' };
  }
}

function getSettings(db, secretStore, claudeProbe = defaultClaudeProbe) {
  const provider = appSettings.get(db, PROVIDER_KEY) || null;
  const openrouterModel = appSettings.get(db, OPENROUTER_MODEL_KEY) || null;
  const providers = PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    needsKey: p.needsKey,
    needsModel: p.needsModel,
    helpText: p.helpText,
    ...providerStatus(p.id, db, secretStore, claudeProbe),
  }));
  const active = providers.find((p) => p.id === provider) || null;
  return {
    provider,
    openrouterModel,
    providers,
    activeConfigured: provider ? Boolean(active && active.configured) : false,
  };
}

function saveSelection(db, { provider, openrouterModel }, actorUserId) {
  appSettings.set(db, PROVIDER_KEY, provider, actorUserId);
  if (openrouterModel !== undefined) {
    appSettings.set(db, OPENROUTER_MODEL_KEY, openrouterModel || null, actorUserId);
  }
}

function saveKey(secretStore, provider, apiKey) {
  secretStore.set(keyFieldFor(provider), apiKey);
}

function deleteKey(secretStore, provider) {
  secretStore.delete(keyFieldFor(provider));
}

module.exports = {
  getSettings,
  saveSelection,
  saveKey,
  deleteKey,
  keyFieldFor,
  PROVIDER_KEY,
  OPENROUTER_MODEL_KEY,
  defaultClaudeProbe,
};
