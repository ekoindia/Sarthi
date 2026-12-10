'use strict';

// Anthropic API adapter (llm-provider-architecture.md §2.1). A refactor of the original
// anthropicComposer.js: same forced `emit_plan` tool call and layered prompt (now shared in
// prompt.js), but the key comes from the encrypted secret store (task a) instead of an env
// var, and — the core behaviour change — any failure THROWS a typed error instead of
// returning null and silently downgrading to the local composer (§7).
//
// Uses the built-in `fetch` (Node 18+) — no SDK dependency, no install step.

const { EMIT_PLAN_TOOL, systemPrompt, userMessage, repairMessage, toolInputToDraft } = require('./prompt');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');

const SECRET_KEY = 'llm.anthropic.apiKey';

function anthropicProvider(deps = {}) {
  const config = deps.config || require('../../config').config;
  const secrets = deps.secrets || null;

  const id = 'anthropic';
  const label = 'Anthropic API';

  // Cheap, synchronous, no network: is a key present in the secret store?
  function configured() {
    return Boolean(secrets && secrets.has(SECRET_KEY));
  }

  async function compose(bundle, opts = {}) {
    if (!configured()) {
      throw new ProviderNotConfiguredError(id, 'Add an Anthropic API key in Settings');
    }
    // Read the key per-call; never log it, never place it in an error message.
    const apiKey = secrets.get(SECRET_KEY);
    if (!apiKey) throw new ProviderNotConfiguredError(id, 'Add an Anthropic API key in Settings');

    const model = (bundle.escalation && bundle.escalation.model) || config.models.default;
    const baseUrl = config.anthropicBaseUrl || 'https://api.anthropic.com';
    const body = {
      model,
      max_tokens: 1024,
      system: systemPrompt(bundle),
      tools: [EMIT_PLAN_TOOL],
      tool_choice: { type: 'tool', name: 'emit_plan' },
      messages: [{ role: 'user', content: userMessage(bundle) }],
    };
    if (opts.repairViolation) {
      body.messages.push({ role: 'user', content: repairMessage(opts.repairViolation) });
    }

    let res;
    try {
      res = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new ProviderCallError(id, `Anthropic request failed: ${err.message}`, { retriable: true });
    }
    if (!res.ok) {
      // 429/5xx are transient; 4xx (bad key/request) are not worth retrying.
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderCallError(id, `Anthropic API returned HTTP ${res.status}`, { retriable });
    }

    let data;
    try {
      data = await res.json();
    } catch (err) {
      throw new ProviderCallError(id, 'Anthropic response was not valid JSON', { retriable: true });
    }
    const toolUse = (data.content || []).find((b) => b.type === 'tool_use' && b.name === 'emit_plan');
    if (!toolUse || !toolUse.input) {
      throw new ProviderCallError(id, 'Anthropic response had no emit_plan tool call', { retriable: true });
    }
    return toolInputToDraft(toolUse.input, bundle, { composer: id, model });
  }

  return { id, label, configured, compose };
}

module.exports = { anthropicProvider, SECRET_KEY };
