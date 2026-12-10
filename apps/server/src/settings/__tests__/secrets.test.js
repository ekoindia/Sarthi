'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSecretStore } = require('../secrets');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-secrets-test-')), 'secrets.enc');
}

test('set/get/has/delete round-trip a secret', () => {
  const store = createSecretStore({ file: tmpFile(), masterSecret: 'test-master-secret' });

  assert.equal(store.has('llm.anthropic.apiKey'), false);
  assert.equal(store.get('llm.anthropic.apiKey'), null);

  store.set('llm.anthropic.apiKey', 'sk-ant-super-secret');
  assert.equal(store.has('llm.anthropic.apiKey'), true);
  assert.equal(store.get('llm.anthropic.apiKey'), 'sk-ant-super-secret');

  store.delete('llm.anthropic.apiKey');
  assert.equal(store.has('llm.anthropic.apiKey'), false);
  assert.equal(store.get('llm.anthropic.apiKey'), null);
});

test('plaintext key material never appears in the at-rest file', () => {
  const file = tmpFile();
  const store = createSecretStore({ file, masterSecret: 'test-master-secret' });
  const plaintext = 'sk-or-v1-totally-secret-value-xyz';

  store.set('llm.openrouter.apiKey', plaintext);

  const onDisk = fs.readFileSync(file, 'utf8');
  assert.equal(onDisk.includes(plaintext), false);

  const parsed = JSON.parse(onDisk);
  assert.equal(parsed.records['llm.openrouter.apiKey'].ct !== undefined, true);
  assert.equal(parsed.records['llm.openrouter.apiKey'].iv !== undefined, true);
  assert.equal(parsed.records['llm.openrouter.apiKey'].tag !== undefined, true);
});

test('a different master secret cannot decrypt an existing record (auth tag mismatch)', () => {
  const file = tmpFile();
  const writerStore = createSecretStore({ file, masterSecret: 'secret-A' });
  writerStore.set('llm.anthropic.apiKey', 'value-only-secret-A-should-read');

  const readerStore = createSecretStore({ file, masterSecret: 'secret-B' });
  assert.throws(() => readerStore.get('llm.anthropic.apiKey'));
});

test('two independent keys do not collide', () => {
  const store = createSecretStore({ file: tmpFile(), masterSecret: 'test-master-secret' });
  store.set('llm.anthropic.apiKey', 'anthropic-value');
  store.set('llm.openrouter.apiKey', 'openrouter-value');

  assert.equal(store.get('llm.anthropic.apiKey'), 'anthropic-value');
  assert.equal(store.get('llm.openrouter.apiKey'), 'openrouter-value');

  store.delete('llm.anthropic.apiKey');
  assert.equal(store.get('llm.anthropic.apiKey'), null);
  assert.equal(store.get('llm.openrouter.apiKey'), 'openrouter-value');
});

test('set rejects an empty/non-string value', () => {
  const store = createSecretStore({ file: tmpFile(), masterSecret: 'test-master-secret' });
  assert.throws(() => store.set('llm.anthropic.apiKey', ''));
  assert.throws(() => store.set('llm.anthropic.apiKey', undefined));
});
