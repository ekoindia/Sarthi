'use strict';

// Public surface of the Settings → LLM Provider module — mount
// `createHandler(db, secretStore)` into whatever HTTP server/framework the
// app-bootstrap track wires up, alongside a `createSecretStore()` instance shared
// with (eventually) the reasoning-provider adapters. See
// docs/architecture/llm-provider-architecture.md §8.2/§8.3.

const db = require('./db');
const secrets = require('./secrets');
const appSettings = require('./appSettingsStore');
const providerCatalog = require('./providerCatalog');
const claudeCliProbe = require('./claudeCliProbe');
const repository = require('./repository');
const validation = require('./validation');
const auth = require('./auth');
const controller = require('./controller');
const http = require('./http');

module.exports = {
  ...db,
  secrets,
  appSettings,
  providerCatalog,
  claudeCliProbe,
  repository,
  validation,
  auth,
  controller,
  ...http,
};
