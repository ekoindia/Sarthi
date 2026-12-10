'use strict';

// AES-256-GCM encrypted local secret store for user-entered LLM provider API keys
// (docs/architecture/llm-provider-architecture.md §4). Pure `node:crypto` — no new dependency,
// matching this codebase's zero-dep philosophy and the fact that no root
// package.json exists for this scoped track to add one to (see
// apps/server/src/entities/businesses/db.js for the identical "self-contained" rationale).
//
// Design (spec'd exactly in docs/architecture/llm-provider-architecture.md §4.1):
//   Master key:  APP_SECRET (Factory-vault-provisioned env var). Dev fallback =
//                the same insecure dev default config.js uses for SESSION_SECRET, so
//                a local run still works with zero setup.
//   Derivation:  scrypt(masterSecret, salt='goal-agents/secrets/v1', 32 bytes)
//   Cipher:      AES-256-GCM, random 12-byte IV + 16-byte auth tag per record.
//   At rest:     <file> (JSON): { "v":1, "records": { "<key>": {iv,tag,ct} (base64) } }
//
// Never appears in source, in the repo (data/secrets.enc is gitignored), in a
// client response, or in a log line / error message — callers must read the
// plaintext only at the point of use (e.g. inside a provider's compose() call).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SALT = 'goal-agents/secrets/v1';
const DEV_FALLBACK_SECRET = 'dev-insecure-session-secret-change-me';
const DEFAULT_FILE = process.env.SECRETS_FILE || path.join('data', 'secrets.enc');

function deriveKey(masterSecret) {
  return crypto.scryptSync(masterSecret, SALT, 32);
}

// Creates an independent secret store bound to `file` (or the process default) and
// `masterSecret` (or APP_SECRET / SESSION_SECRET / the dev fallback, resolved lazily
// so a missing env var only matters if a key is actually read/written). Tests pass
// an explicit temp file + secret to get full isolation.
function createSecretStore(opts = {}) {
  const file = opts.file || DEFAULT_FILE;
  const resolveMasterSecret = () =>
    opts.masterSecret || process.env.APP_SECRET || process.env.SESSION_SECRET || DEV_FALLBACK_SECRET;

  function load() {
    if (!fs.existsSync(file)) return { v: 1, records: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return parsed && parsed.records ? parsed : { v: 1, records: {} };
    } catch {
      return { v: 1, records: {} };
    }
  }

  function persist(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  }

  function set(key, plaintext) {
    if (typeof plaintext !== 'string' || plaintext === '') {
      throw new Error('secret value must be a non-empty string');
    }
    const dek = deriveKey(resolveMasterSecret());
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const data = load();
    data.records[key] = { iv: iv.toString('base64'), tag: tag.toString('base64'), ct: ct.toString('base64') };
    persist(data);
  }

  function get(key) {
    const data = load();
    const rec = data.records[key];
    if (!rec) return null;
    const dek = deriveKey(resolveMasterSecret());
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, Buffer.from(rec.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
    const pt = Buffer.concat([decipher.update(Buffer.from(rec.ct, 'base64')), decipher.final()]);
    return pt.toString('utf8');
  }

  function has(key) {
    return Boolean(load().records[key]);
  }

  function del(key) {
    const data = load();
    if (data.records[key]) {
      delete data.records[key];
      persist(data);
    }
  }

  return { set, get, has, delete: del, file };
}

module.exports = { createSecretStore, DEFAULT_FILE };
