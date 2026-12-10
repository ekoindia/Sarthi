'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getProvider, describeProviders, PROVIDER_IDS } = require('./index');
const { makeBundle, fakeSecrets, fakeSettings, testConfig } = require('./__tests__/testFixtures');

test('registry: getProvider maps each selection to its adapter, unknown → null', () => {
  const deps = { config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() };
  assert.equal(getProvider('anthropic', deps).id, 'anthropic');
  assert.equal(getProvider('openrouter', deps).id, 'openrouter');
  assert.equal(getProvider('claude_cli', deps).id, 'claude_cli');
  assert.equal(getProvider('offline', deps).id, 'offline');
  // Nothing selected / unknown → null so the caller takes the fail-loud path.
  assert.equal(getProvider(null, deps), null);
  assert.equal(getProvider('bogus', deps), null);
});

test('offline: is the only provider that returns deterministic prose, always configured', async () => {
  const offline = getProvider('offline', { config: testConfig, secrets: fakeSecrets(), settings: fakeSettings() });
  assert.equal(await offline.configured(), true);
  const draft = await offline.compose(makeBundle());
  assert.equal(draft.proceed, true);
  assert.equal(draft.meta.composer, 'offline'); // stamped as the templated/test path
  assert.ok(draft.nudge && typeof draft.nudge.what === 'string');
});

test('describeProviders: returns booleans only — never any key material', async () => {
  const key = 'sk-ant-super-secret';
  const deps = {
    config: testConfig,
    secrets: fakeSecrets({ 'llm.anthropic.apiKey': key }),
    settings: fakeSettings(),
    // Avoid spawning a real CLI in the claude_cli descriptor probe.
    spawn: () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  };
  const list = await describeProviders(deps);
  assert.equal(list.length, PROVIDER_IDS.length);
  const anthropic = list.find((p) => p.id === 'anthropic');
  assert.equal(anthropic.configured, true);
  assert.equal(anthropic.hasKey, true);
  // The serialized descriptor must not leak the key anywhere.
  assert.ok(!JSON.stringify(list).includes(key));
  const offline = list.find((p) => p.id === 'offline');
  assert.equal(offline.configured, true);
  assert.equal(offline.hasKey, false);
});
