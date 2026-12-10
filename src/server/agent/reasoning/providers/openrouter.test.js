'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openrouterProvider } = require('./openrouter');
const { ProviderNotConfiguredError, ProviderCallError } = require('./errors');
const { makeBundle, makeToolInput, fakeSecrets, fakeSettings, testConfig } = require('./__tests__/testFixtures');

function withFetch(impl, fn) {
  const original = global.fetch;
  global.fetch = impl;
  return Promise.resolve().then(fn).finally(() => {
    global.fetch = original;
  });
}

test('openrouter: configured() needs BOTH a key and a model', () => {
  const base = { config: testConfig };
  assert.equal(openrouterProvider({ ...base, secrets: fakeSecrets(), settings: fakeSettings() }).configured(), false);
  assert.equal(
    openrouterProvider({ ...base, secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'k' }), settings: fakeSettings() }).configured(),
    false // key but no model
  );
  assert.equal(
    openrouterProvider({ ...base, secrets: fakeSecrets(), settings: fakeSettings({ 'llm.openrouter.model': 'openai/gpt-x' }) }).configured(),
    false // model but no key
  );
  assert.equal(
    openrouterProvider({
      ...base,
      secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'k' }),
      settings: fakeSettings({ 'llm.openrouter.model': 'anthropic/claude-sonnet-5' }),
    }).configured(),
    true
  );
});

test('openrouter: compose() throws ProviderNotConfiguredError when unconfigured', async () => {
  const p = openrouterProvider({ config: testConfig, secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'k' }), settings: fakeSettings() });
  await assert.rejects(() => p.compose(makeBundle()), ProviderNotConfiguredError);
});

test('openrouter: compose() maps an OpenAI-style tool_call into a PlanDraft', async () => {
  const p = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'or-key' }),
    settings: fakeSettings({ 'llm.openrouter.model': 'anthropic/claude-sonnet-5' }),
  });
  let sentBody;
  await withFetch(async (url, init) => {
    assert.match(url, /openrouter\.ai\/api\/v1\/chat\/completions$/);
    assert.equal(init.headers.authorization, 'Bearer or-key');
    sentBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { tool_calls: [{ function: { name: 'emit_plan', arguments: JSON.stringify(makeToolInput()) } }] } }],
      }),
    };
  }, async () => {
    const draft = await p.compose(makeBundle());
    assert.equal(draft.proceed, true);
    assert.equal(draft.meta.composer, 'openrouter');
    assert.equal(draft.meta.model, 'anthropic/claude-sonnet-5'); // user-chosen model, all goals
    assert.equal(draft.nudge.what, makeToolInput().nudge.what);
  });
  assert.equal(sentBody.model, 'anthropic/claude-sonnet-5');
  assert.equal(sentBody.tool_choice.function.name, 'emit_plan');
});

test('openrouter: unparseable tool arguments throw ProviderCallError', async () => {
  const p = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'or-key' }),
    settings: fakeSettings({ 'llm.openrouter.model': 'x/y' }),
  });
  await withFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { tool_calls: [{ function: { name: 'emit_plan', arguments: '{not json' } }] } }] }),
  }), async () => {
    await assert.rejects(() => p.compose(makeBundle()), ProviderCallError);
  });
});

test('openrouter: HTTP 429 is retriable, no tool_call throws', async () => {
  const p = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'or-key' }),
    settings: fakeSettings({ 'llm.openrouter.model': 'x/y' }),
  });
  await withFetch(async () => ({ ok: false, status: 429, json: async () => ({}) }), async () => {
    await assert.rejects(() => p.compose(makeBundle()), (e) => e instanceof ProviderCallError && e.retriable === true);
  });
});

test('openrouter: a network-level fetch failure throws ProviderCallError (never local)', async () => {
  const p = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': 'or-key' }),
    settings: fakeSettings({ 'llm.openrouter.model': 'x/y' }),
  });
  await withFetch(async () => {
    throw new Error('socket hang up');
  }, async () => {
    await assert.rejects(() => p.compose(makeBundle()), (e) => e instanceof ProviderCallError && e.retriable === true);
  });
});

test('openrouter: the API key never appears in a thrown error message', async () => {
  const key = 'sk-or-SECRET-should-never-leak';
  const p = openrouterProvider({
    config: testConfig,
    secrets: fakeSecrets({ 'llm.openrouter.apiKey': key }),
    settings: fakeSettings({ 'llm.openrouter.model': 'x/y' }),
  });
  await withFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }), async () => {
    await assert.rejects(() => p.compose(makeBundle()), (e) => !String(e.message).includes(key) && !String(e.stack).includes(key));
  });
});
