'use strict';

// config.js — the ONE place that reads process.env. Validate + default here, per
// docs/architecture/capabilities/config.md. App code imports `config`, never process.env directly.

const fs = require('node:fs');
const path = require('node:path');

// Best-effort .env loader (no dependency). Real values still win if already exported
// in the environment (e.g. Factory injects secrets from its vault at run/ship time).
(function loadDotEnv() {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
})();

function optional(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

// A signed-session secret is required in production, but for a zero-config local run
// we fall back to a stable dev value so the app boots with no manual setup. The
// setup script writes a real random value into .env for anything beyond local dev.
// In production this fallback would sign every session with a value published in this
// source file, so it is fail-closed there: an unset SESSION_SECRET throws at boot
// instead of silently issuing forgeable sessions.
function sessionSecret() {
  const value = process.env.SESSION_SECRET;
  if (value) return value;
  if (optional('NODE_ENV', 'development') === 'production') {
    throw new Error('SESSION_SECRET is required when NODE_ENV=production (refusing to start with an insecure default).');
  }
  return 'dev-insecure-session-secret-change-me';
}

const config = {
  port: Number(optional('PORT', '3000')),
  databaseFile: optional('DATABASE_FILE', path.join('data', 'app.db')),
  sessionSecret: sessionSecret(),

  // Provider seams (docs/architecture/capabilities/adapters.md). Blank => local mock/outbox, so
  // the app runs with no external accounts. Set to a real provider name to go live.
  messagesProvider: optional('MESSAGES_PROVIDER', ''),
};

module.exports = { config };
