'use strict';

// OpenRouter adapter (llm-provider-architecture.md §2.2). OpenRouter is OpenAI
// Chat-Completions-compatible and supports function/tool calling, so the same `emit_plan`
// schema is expressed as an OpenAI-style function and the identical system/user prompt is
// reused. The user-chosen model (free text, e.g. `anthropic/claude-sonnet-5`,
// `openai/gpt-...`) is a non-secret setting, so it comes from `settings`, while the key comes
// from the encrypted secret store. Any failure THROWS — never a silent local downgrade.

const { EMIT_PLAN_TOOL, systemPrompt, userMessage, repairMessage, toolInputToDraft } = require('./prompt');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');

const SECRET_KEY = 'llm.openrouter.apiKey';
const MODEL_SETTING = 'llm.openrouter.model';
const BASE_URL = 'https://openrouter.ai/api/v1';

function openrouterProvider(deps = {}) {
  const secrets = deps.secrets || null;
  const settings = deps.settings || null;

  const id = 'openrouter';
  const label = 'OpenRouter API';

  function model() {
    return settings ? settings.get(MODEL_SETTING) : null;
  }

  // Needs BOTH an API key AND a model (the model field is the whole point of OpenRouter).
  function configured() {
    return Boolean(secrets && secrets.has(SECRET_KEY) && model());
  }

  async function compose(bundle, opts = {}) {
    const chosenModel = model();
    if (!secrets || !secrets.has(SECRET_KEY) || !chosenModel) {
      throw new ProviderNotConfiguredError(id, 'Add an OpenRouter API key and model in Settings');
    }
    const apiKey = secrets.get(SECRET_KEY);
    if (!apiKey) throw new ProviderNotConfiguredError(id, 'Add an OpenRouter API key in Settings');

    const messages = [
      { role: 'system', content: systemPrompt(bundle) },
      { role: 'user', content: userMessage(bundle) },
    ];
    if (opts.repairViolation) {
      messages.push({ role: 'user', content: repairMessage(opts.repairViolation) });
    }
    const body = {
      model: chosenModel,
      messages,
      tools: [
        {
          type: 'function',
          function: {
            name: EMIT_PLAN_TOOL.name,
            description: EMIT_PLAN_TOOL.description,
            parameters: EMIT_PLAN_TOOL.input_schema,
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: EMIT_PLAN_TOOL.name } },
    };

    let res;
    try {
      res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          // Optional attribution headers OpenRouter recommends; harmless if ignored.
          'HTTP-Referer': 'https://goal-based-agents.local',
          'X-Title': 'Goal-Based Agents',
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new ProviderCallError(id, `OpenRouter request failed: ${err.message}`, { retriable: true });
    }
    if (!res.ok) {
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderCallError(id, `OpenRouter API returned HTTP ${res.status}`, { retriable });
    }

    let data;
    try {
      data = await res.json();
    } catch (err) {
      throw new ProviderCallError(id, 'OpenRouter response was not valid JSON', { retriable: true });
    }
    const call =
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      data.choices[0].message.tool_calls &&
      data.choices[0].message.tool_calls[0];
    if (!call || !call.function || typeof call.function.arguments !== 'string') {
      throw new ProviderCallError(id, 'OpenRouter response had no emit_plan tool call', { retriable: true });
    }
    let out;
    try {
      out = JSON.parse(call.function.arguments);
    } catch (err) {
      throw new ProviderCallError(id, 'OpenRouter emit_plan arguments were not valid JSON', { retriable: true });
    }
    return toolInputToDraft(out, bundle, { composer: id, model: chosenModel });
  }

  return { id, label, configured, compose };
}

module.exports = { openrouterProvider, SECRET_KEY, MODEL_SETTING };
