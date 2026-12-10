'use strict';

// Zero-config setup: make the app runnable on a fresh checkout with NO manual steps
// and NO external services. Idempotent — safe to run on every predev/prestart.
//   1. Ensure a .env exists (copied from .env.example, with a real SESSION_SECRET).
//   2. Ensure the data dir exists and migrations are applied (via getDb()).
//   3. Seed a small amount of demo data so the first launch isn't an empty screen.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');

function ensureEnv() {
  const envPath = path.join(ROOT, '.env');
  const examplePath = path.join(ROOT, '.env.example');
  if (fs.existsSync(envPath)) return;
  let contents = fs.existsSync(examplePath) ? fs.readFileSync(examplePath, 'utf8') : 'PORT=3001\nDATABASE_FILE=data/app.db\nSESSION_SECRET=\n';
  // Fill a real random session secret so signed cookies are unforgeable locally.
  const secret = crypto.randomBytes(32).toString('hex');
  contents = contents.replace(/^SESSION_SECRET=.*$/m, `SESSION_SECRET=${secret}`);
  fs.writeFileSync(envPath, contents);
  console.log('setup: wrote .env with a generated SESSION_SECRET');
}

function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function seed(db) {
  // Full first-run seed (sample business, business_admin/operator login, demo
  // micro-entrepreneurs/products/goals/achievements) — docs/runbooks/first-run-seed.md.
  // Idempotent: safe to call on every predev/prestart, never mixes sample data into a
  // database that already has a real (non-sample) business.
  const { seedSampleData } = require(path.join(__dirname, 'lib', 'seedData.js'));
  const result = seedSampleData(db);
  if (result.mode === 'skip') {
    console.log('setup: existing business data found, skipping sample seed');
    return;
  }
  console.log(
    `setup: sample business ready (${result.mode}) — ` +
      `${result.counts.microEntrepreneurs} ME(s), ${result.counts.products} product(s), ` +
      `${result.counts.goals} goal(s), ${result.counts.achievements} achievement(s) added`
  );
  // Only printed the very first time the sample admin/operator rows are created —
  // mirrors the SESSION_SECRET line above; never repeated on a top-up run.
  if (result.printCredentials) {
    console.log(
      `setup: seeded sample business_admin login — ${result.credentials.admin.email} / ` +
        `${result.credentials.admin.password} (dev/demo credential, not for production use)`
    );
    console.log(
      `setup: seeded sample operator login — ${result.credentials.operator.email} / ` +
        `${result.credentials.operator.password} (dev/demo credential, no business scope by default)`
    );
  }
}

function main() {
  ensureEnv();
  loadEnvFile();
  // Require db AFTER env is loaded so DATABASE_FILE / config pick up .env values.
  const { getDb } = require(path.join(ROOT, 'apps', 'server', 'src', 'db.js'));
  const db = getDb();
  seed(db);
  console.log('setup: database ready');
}

if (require.main === module) {
  main();
}

module.exports = { main };
