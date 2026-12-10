'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../db');
const appSettings = require('../appSettingsStore');

test('get returns null for an unset key', () => {
  const db = openDb(':memory:');
  assert.equal(appSettings.get(db, 'llm.provider'), null);
});

test('set then get round-trips a value, and set again upserts (no duplicate rows)', () => {
  const db = openDb(':memory:');
  appSettings.set(db, 'llm.provider', 'anthropic', 'user-1');
  assert.equal(appSettings.get(db, 'llm.provider'), 'anthropic');

  appSettings.set(db, 'llm.provider', 'offline', 'user-2');
  assert.equal(appSettings.get(db, 'llm.provider'), 'offline');

  const rows = db.prepare('SELECT * FROM app_setting WHERE key = ?').all('llm.provider');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].updated_by, 'user-2');
});

test('setting null clears the stored value', () => {
  const db = openDb(':memory:');
  appSettings.set(db, 'llm.openrouter.model', 'anthropic/claude-sonnet-5', 'user-1');
  assert.equal(appSettings.get(db, 'llm.openrouter.model'), 'anthropic/claude-sonnet-5');

  appSettings.set(db, 'llm.openrouter.model', null, 'user-1');
  assert.equal(appSettings.get(db, 'llm.openrouter.model'), null);
});
