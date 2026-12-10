'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { anthropicProvider } = require('./anthropic');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');
const { makeBundle, makeToolInput, fakeSecrets, fakeSettings, testConfig } = require('./__tests__/testFixtures');

function withFetch(impl, fn) {
  const original = global.fetch;
  global.fetch = impl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      global.fetch = original;
    });
}

test('anthropic: configured() truth table', () => {
  const noKey = anthropicProvider({ config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() });
  assert.equal(noKey.configured(), false);
  const withKey = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'sk-ant-xxx' }),
    settings: fakeSettings(),
  });
  assert.equal(withKey.configured(), true);
  // No secrets store at all (task a not landed) → not configured, never crashes.
  const noStore = anthropicProvider({ config: testConfig });
  assert.equal(noStore.configured(), false);
});

test('anthropic: compose() throws ProviderNotConfiguredError when no key (never returns local)', async () => {
  const p = anthropicProvider({ config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() });
  await assert.rejects(() => p.compose(makeBundle()), (e) => e instanceof ProviderNotConfiguredError && e.code === 'provider_not_configured');
});

test('anthropic: compose() maps a forced tool_use into a PlanDraft', async () => {
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'sk-ant-xxx' }),
    settings: fakeSettings(),
  });
  let sentBody;
  await withFetch(async (url, init) => {
    assert.match(url, /\/v1\/messages$/);
    assert.equal(init.headers['x-api-key'], 'sk-ant-xxx');
    assert.equal(init.headers['anthropic-version'], '2023-06-01');
    sentBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: 'tool_use', name: 'emit_plan', input: makeToolInput() }] }),
    };
  }, async () => {
    const draft = await p.compose(makeBundle());
    assert.equal(draft.proceed, true);
    assert.equal(draft.nudge.channel, 'whatsapp');
    assert.equal(draft.meta.composer, 'anthropic');
    assert.equal(draft.meta.model, 'claude-opus-4-8'); // from bundle.escalation.model
    assert.equal(draft.nudge.why_progress_event_id, 'evt_123');
  });
  // Forced tool_choice was sent.
  assert.equal(sentBody.tool_choice.name, 'emit_plan');
});

test('anthropic: non-2xx throws ProviderCallError (never a silent local downgrade)', async () => {
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'sk-ant-xxx' }),
    settings: fakeSettings(),
  });
  await withFetch(async () => ({ ok: false, status: 401, json: async () => ({}) }), async () => {
    await assert.rejects(() => p.compose(makeBundle()), (e) => e instanceof ProviderCallError && e.code === 'reasoning_unavailable' && e.retriable === false);
  });
});

test('anthropic: missing tool_use throws ProviderCallError', async () => {
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'sk-ant-xxx' }),
    settings: fakeSettings(),
  });
  await withFetch(async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'hi' }] }) }), async () => {
    await assert.rejects(() => p.compose(makeBundle()), ProviderCallError);
  });
});

test('anthropic: a network-level fetch failure throws ProviderCallError, retriable (never local)', async () => {
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': 'sk-ant-xxx' }),
    settings: fakeSettings(),
  });
  await withFetch(async () => {
    throw new Error('getaddrinfo ENOTFOUND api.anthropic.com');
  }, async () => {
    await assert.rejects(() => p.compose(makeBundle()), (e) => e instanceof ProviderCallError && e.code === 'reasoning_unavailable' && e.retriable === true);
  });
});

test('anthropic: the API key never appears in a thrown error message', async () => {
  const key = 'sk-ant-SECRET-should-never-leak';
  const p = anthropicProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': key }),
    settings: fakeSettings(),
  });
  await withFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }), async () => {
    await assert.rejects(() => p.compose(makeBundle()), (e) => !String(e.message).includes(key) && !String(e.stack).includes(key));
  });
});
