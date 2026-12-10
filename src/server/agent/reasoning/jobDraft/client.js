'use strict';

// draftJob({config, settings, secrets}, description) -> Promise<object>
//
// Reuses the EXISTING provider selection (settings.get('llm.provider')) and
// the EXISTING encrypted secret store — the same "one LLM provider, configured
// once under Settings" the nudge-planning feature already uses
// (../providers/index.js's getProvider/PROVIDER_IDS, unchanged). What's new
// here is a parallel, additive set of small per-provider callers using the
// Job-draft schema (./prompt.js) instead of the nudge schema — the existing
// provider files (anthropic.js/openrouter.js/claudeCli.js) are NOT modified,
// so the tested nudge-planning path can't regress from this feature.

const { JOB_DRAFT_TOOL, systemPrompt, userMessage, repairMessage } = require('./prompt');
const { ProviderNotConfiguredError, ProviderCallError } = require('../providers/errors');
const { getProvider, PROVIDER_IDS } = require('../providers');
const { SECRET_KEY: ANTHROPIC_SECRET_KEY } = require('../providers/anthropic');
const { SECRET_KEY: OPENROUTER_SECRET_KEY, MODEL_SETTING: OPENROUTER_MODEL_SETTING } = require('../providers/openrouter');
const { claudeCliProvider, parseCliOutput, MODEL_SETTING: CLAUDE_CLI_MODEL_SETTING } = require('../providers/claudeCli');
const childProcess = require('node:child_process');

async function callAnthropic({ config, secrets }, description, opts) {
  const apiKey = secrets && secrets.get(ANTHROPIC_SECRET_KEY);
  if (!apiKey) throw new ProviderNotConfiguredError('anthropic', 'Add an Anthropic API key in Settings');

  const model = config.models.default;
  const baseUrl = config.anthropicBaseUrl || 'https://api.anthropic.com';
  const body = {
    model,
    max_tokens: 1024,
    system: systemPrompt(),
    tools: [JOB_DRAFT_TOOL],
    tool_choice: { type: 'tool', name: JOB_DRAFT_TOOL.name },
    messages: [{ role: 'user', content: userMessage(description) }],
  };
  if (opts.repairFieldErrors) body.messages.push({ role: 'user', content: repairMessage(opts.repairFieldErrors) });

  let res;
  try {
    res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ProviderCallError('anthropic', `Anthropic request failed: ${err.message}`, { retriable: true });
  }
  if (!res.ok) throw new ProviderCallError('anthropic', `Anthropic API returned HTTP ${res.status}`, { retriable: res.status === 429 || res.status >= 500 });

  const data = await res.json().catch(() => null);
  const toolUse = data && (data.content || []).find((b) => b.type === 'tool_use' && b.name === JOB_DRAFT_TOOL.name);
  if (!toolUse || !toolUse.input) throw new ProviderCallError('anthropic', 'Anthropic response had no emit_job_draft tool call', { retriable: true });
  return toolUse.input;
}

async function callOpenRouter({ secrets, settings }, description, opts) {
  const apiKey = secrets && secrets.get(OPENROUTER_SECRET_KEY);
  const model = settings && settings.get(OPENROUTER_MODEL_SETTING);
  if (!apiKey || !model) throw new ProviderNotConfiguredError('openrouter', 'Add an OpenRouter API key and model in Settings');

  const messages = [
    { role: 'system', content: systemPrompt() },
    { role: 'user', content: userMessage(description) },
  ];
  if (opts.repairFieldErrors) messages.push({ role: 'user', content: repairMessage(opts.repairFieldErrors) });

  let res;
  try {
    res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://goal-based-agents.local',
        'X-Title': 'Goal-Based Agents',
      },
      body: JSON.stringify({
        model,
        messages,
        tools: [{ type: 'function', function: { name: JOB_DRAFT_TOOL.name, description: JOB_DRAFT_TOOL.description, parameters: JOB_DRAFT_TOOL.input_schema } }],
        tool_choice: { type: 'function', function: { name: JOB_DRAFT_TOOL.name } },
      }),
    });
  } catch (err) {
    throw new ProviderCallError('openrouter', `OpenRouter request failed: ${err.message}`, { retriable: true });
  }
  if (!res.ok) throw new ProviderCallError('openrouter', `OpenRouter API returned HTTP ${res.status}`, { retriable: res.status === 429 || res.status >= 500 });

  const data = await res.json().catch(() => null);
  const call = data?.choices?.[0]?.message?.tool_calls?.[0];
  if (!call || typeof call.function?.arguments !== 'string') {
    throw new ProviderCallError('openrouter', 'OpenRouter response had no emit_job_draft tool call', { retriable: true });
  }
  try {
    return JSON.parse(call.function.arguments);
  } catch (err) {
    throw new ProviderCallError('openrouter', 'OpenRouter emit_job_draft arguments were not valid JSON', { retriable: true });
  }
}

function runClaudeCli(cliPath, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = childProcess.spawn(cliPath, args, { shell: false });
    } catch (err) {
      resolve({ error: err, code: null, stdout: '' });
      return;
    }
    let stdout = '';
    let done = false;
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      finish({ error: new Error('timeout'), timedOut: true, code: null, stdout });
    }, timeoutMs);
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    }
    if (child.stdout) child.stdout.on('data', (d) => (stdout += d.toString()));
    child.on('error', (err) => finish({ error: err, code: null, stdout }));
    child.on('close', (code) => finish({ error: null, code, stdout }));
  });
}

async function callClaudeCli({ settings }, description, opts) {
  const provider = claudeCliProvider({ settings });
  if (!(await provider.configured())) {
    throw new ProviderNotConfiguredError('claude_cli', 'The `claude` CLI is not installed or not logged in on this host');
  }
  const cliPath = (settings && settings.get('llm.claude_cli.path')) || 'claude';
  const model = settings && settings.get(CLAUDE_CLI_MODEL_SETTING);
  const parts = [systemPrompt(), '', userMessage(description)];
  if (opts.repairFieldErrors) parts.push('', repairMessage(opts.repairFieldErrors));
  parts.push('', 'Reply with ONLY a single JSON object matching this schema. No prose, no explanation, no code fence:', JSON.stringify(JOB_DRAFT_TOOL.input_schema));
  const args = ['-p', parts.join('\n'), '--output-format', 'json'];
  if (model) args.push('--model', model);

  const res = await runClaudeCli(cliPath, args, 60_000);
  if (res.timedOut) throw new ProviderCallError('claude_cli', 'claude CLI timed out', { retriable: true });
  if (res.error) throw new ProviderCallError('claude_cli', `claude CLI failed to run: ${res.error.message}`, { retriable: true });
  if (res.code !== 0) throw new ProviderCallError('claude_cli', `claude CLI exited with code ${res.code}`, { retriable: true });

  const out = parseCliOutput(res.stdout);
  if (!out) throw new ProviderCallError('claude_cli', 'claude CLI returned unparseable output', { retriable: true });
  return out;
}

// Offline / deterministic — no network, no LLM. A small heuristic, in the same
// spirit as ../localComposer.js: templated, test/demo-only, NEVER a silent
// fallback for another provider's failure (only reached when 'offline' is the
// actual selection). Good enough to keep the feature usable with zero setup.
function callOffline(_deps, description) {
  const text = String(description || '').toLowerCase();

  const numberMatch = text.match(/(\d+)\s*day/);
  const days = numberMatch ? Number(numberMatch[1]) : 7;
  const op = /less than|under|fewer than/.test(text) ? 'lt' : 'gt';

  const channelType = /whatsapp/.test(text) ? 'whatsapp' : /\bsms\b|text message/.test(text) ? 'sms' : 'email';
  const field = channelType === 'email' ? 'me_email' : 'me_phone';
  const template =
    channelType === 'whatsapp'
      ? '000000~{{me_full_name}}'
      : `Hi {{me_full_name}}, this is a reminder: ${description}`.slice(0, 500);

  return {
    name: description.slice(0, 60) || 'Untitled Job',
    data_source: { type: 'internal', entity: 'goal' },
    conditions: [{ field: 'days_inactive', op, value: days }],
    recipients: [{ label: 'Recipient', channels: [{ type: channelType, field, template }] }],
    cadence: 'manual',
    time_of_day: null,
  };
}

const CALLERS = { anthropic: callAnthropic, openrouter: callOpenRouter, claude_cli: callClaudeCli, offline: callOffline };

async function draftJob({ config, settings, secrets }, description, opts = {}) {
  const selection = settings && settings.get('llm.provider');
  const provider = getProvider(selection, { config, settings, secrets });
  if (!provider) {
    throw new ProviderNotConfiguredError(
      selection || 'none',
      'Connect an LLM provider in Settings before drafting a Job from a description.'
    );
  }
  const caller = CALLERS[provider.id];
  return caller({ config, settings, secrets }, description, opts);
}

module.exports = { draftJob, callOffline, PROVIDER_IDS };
