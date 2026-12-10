'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../db');
const { createSecretStore } = require('../secrets');
const { createClaudeCliProbe } = require('../claudeCliProbe');
const repository = require('../repository');

function freshSecretStore() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-repo-test-')), 'secrets.enc');
  return createSecretStore({ file, masterSecret: 'test-master-secret' });
}

test('getSettings starts unconfigured for every provider except offline', () => {
  const db = openDb(':memory:');
  const secretStore = freshSecretStore();
  const probe = createClaudeCliProbe({ cliPath: '/no/such/claude' });

  const settings = repository.getSettings(db, secretStore, probe);
  assert.equal(settings.provider, null);
  assert.equal(settings.activeConfigured, false);

  const byId = Object.fromEntries(settings.providers.map((p) => [p.id, p]));
  assert.equal(byId.anthropic.configured, false);
  assert.equal(byId.anthropic.hasKey, false);
  assert.equal(byId.openrouter.configured, false);
  assert.equal(byId.claude_cli.configured, false);
  assert.equal(byId.offline.configured, true);
});

test('anthropic becomes configured once a key is saved; never exposes the key value', () => {
  const db = openDb(':memory:');
  const secretStore = freshSecretStore();

  repository.saveKey(secretStore, 'anthropic', 'sk-ant-abc123');
  const settings = repository.getSettings(db, secretStore);
  const anthropic = settings.providers.find((p) => p.id === 'anthropic');

  assert.equal(anthropic.hasKey, true);
  assert.equal(anthropic.configured, true);
  assert.equal(JSON.stringify(settings).includes('sk-ant-abc123'), false);
});

test('openrouter requires both a key and a model to be configured', () => {
  const db = openDb(':memory:');
  const secretStore = freshSecretStore();

  repository.saveKey(secretStore, 'openrouter', 'or-key-123');
  let settings = repository.getSettings(db, secretStore);
  assert.equal(settings.providers.find((p) => p.id === 'openrouter').configured, false);

  repository.saveSelection(db, { provider: 'openrouter', openrouterModel: 'anthropic/claude-sonnet-5' }, 'user-1');
  settings = repository.getSettings(db, secretStore);
  assert.equal(settings.providers.find((p) => p.id === 'openrouter').configured, true);
  assert.equal(settings.openrouterModel, 'anthropic/claude-sonnet-5');
});

test('deleteKey removes a previously saved key', () => {
  const db = openDb(':memory:');
  const secretStore = freshSecretStore();

  repository.saveKey(secretStore, 'anthropic', 'sk-ant-abc123');
  assert.equal(secretStore.has('llm.anthropic.apiKey'), true);

  repository.deleteKey(secretStore, 'anthropic');
  assert.equal(secretStore.has('llm.anthropic.apiKey'), false);
  assert.equal(repository.getSettings(db, secretStore).providers.find((p) => p.id === 'anthropic').configured, false);
});

test('saveSelection persists the active provider and reports activeConfigured accordingly', () => {
  const db = openDb(':memory:');
  const secretStore = freshSecretStore();

  repository.saveSelection(db, { provider: 'offline' }, 'user-1');
  let settings = repository.getSettings(db, secretStore);
  assert.equal(settings.provider, 'offline');
  assert.equal(settings.activeConfigured, true);

  repository.saveSelection(db, { provider: 'anthropic' }, 'user-1');
  settings = repository.getSettings(db, secretStore);
  assert.equal(settings.provider, 'anthropic');
  assert.equal(settings.activeConfigured, false); // no key saved yet
});
