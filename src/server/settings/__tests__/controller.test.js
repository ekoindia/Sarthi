'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../db');
const { createSecretStore } = require('../secrets');
const controller = require('../controller');

const OPERATOR = { role: 'operator', userId: 'op-1' };
const ADMIN = { role: 'business_admin', businessId: 'biz-1', userId: 'admin-1' };

function ctxFor(auth) {
  const db = openDb(':memory:');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-ctrl-test-')), 'secrets.enc');
  const secrets = createSecretStore({ file, masterSecret: 'test-master-secret' });
  return { db, secrets, auth };
}

test('getSettings: 401 with no auth', () => {
  const ctx = ctxFor(null);
  const res = controller.getSettings(ctx);
  assert.equal(res.status, 401);
});

test('getSettings: 403 for a business_admin (operator-only)', () => {
  const ctx = ctxFor(ADMIN);
  const res = controller.getSettings(ctx);
  assert.equal(res.status, 403);
});

test('getSettings: 200 for an operator, never includes key material', () => {
  const ctx = ctxFor(OPERATOR);
  controller.putKey(ctx, { provider: 'anthropic', apiKey: 'sk-ant-secret-value' });
  const res = controller.getSettings(ctx);
  assert.equal(res.status, 200);
  assert.equal(JSON.stringify(res.body).includes('sk-ant-secret-value'), false);
  assert.equal(res.body.providers.find((p) => p.id === 'anthropic').hasKey, true);
});

test('putSelection: 422 for an unknown provider', () => {
  const ctx = ctxFor(OPERATOR);
  const res = controller.putSelection(ctx, { provider: 'not-a-real-provider' });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'validation_error');
});

test('putSelection: 403 for a business_admin', () => {
  const ctx = ctxFor(ADMIN);
  const res = controller.putSelection(ctx, { provider: 'offline' });
  assert.equal(res.status, 403);
});

test('putSelection: 200 persists the choice for an operator', () => {
  const ctx = ctxFor(OPERATOR);
  const res = controller.putSelection(ctx, { provider: 'offline' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.provider, 'offline');
});

test('putKey: 422 when apiKey is missing or provider cannot hold a key', () => {
  const ctx = ctxFor(OPERATOR);
  assert.equal(controller.putKey(ctx, { provider: 'anthropic' }).status, 422);
  assert.equal(controller.putKey(ctx, { provider: 'claude_cli', apiKey: 'x' }).status, 422);
  assert.equal(controller.putKey(ctx, { provider: 'offline', apiKey: 'x' }).status, 422);
});

test('putKey then getSettings: hasKey flips true, key never returned', () => {
  const ctx = ctxFor(OPERATOR);
  const put = controller.putKey(ctx, { provider: 'openrouter', apiKey: 'or-secret-key' });
  assert.equal(put.status, 200);

  const get = controller.getSettings(ctx);
  const openrouter = get.body.providers.find((p) => p.id === 'openrouter');
  assert.equal(openrouter.hasKey, true);
  assert.equal(JSON.stringify(get.body).includes('or-secret-key'), false);
});

test('deleteKey: removes a saved key', () => {
  const ctx = ctxFor(OPERATOR);
  controller.putKey(ctx, { provider: 'anthropic', apiKey: 'sk-ant-1' });
  const del = controller.deleteKey(ctx, { provider: 'anthropic' });
  assert.equal(del.status, 200);

  const get = controller.getSettings(ctx);
  assert.equal(get.body.providers.find((p) => p.id === 'anthropic').hasKey, false);
});

test('testProvider: 200 with configured=true for offline, false for an unconfigured anthropic', () => {
  const ctx = ctxFor(OPERATOR);
  const offline = controller.testProvider(ctx, { provider: 'offline' });
  assert.equal(offline.status, 200);
  assert.equal(offline.body.configured, true);

  const anthropic = controller.testProvider(ctx, { provider: 'anthropic' });
  assert.equal(anthropic.status, 200);
  assert.equal(anthropic.body.configured, false);
});
