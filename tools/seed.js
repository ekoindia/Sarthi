'use strict';

// Standalone entry point to (re-)check/top-up the sample seed data without re-running
// the full `setup` (env + migrate + seed) or `build:web` steps — docs/runbooks/first-run-seed.md §4.
// Usage: node tools/seed.js
// Safe to run at any time against any database: it either fresh-seeds, tops up, or
// no-ops depending on what it finds (docs/runbooks/first-run-seed.md §1-§2), and never touches a
// business other than the sample one it created/found itself.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

function main() {
  loadEnvFile();
  const { getDb } = require(path.join(ROOT, 'apps', 'server', 'src', 'db.js'));
  const { seedSampleData } = require(path.join(__dirname, 'lib', 'seedData.js'));

  const db = getDb();
  const result = seedSampleData(db);

  if (result.mode === 'skip') {
    console.log('seed: existing (non-sample) business data found — nothing to do');
    return;
  }

  console.log(
    `seed: sample business ${result.mode === 'fresh_install' ? 'created' : 'topped up'} — ` +
      `${result.counts.microEntrepreneurs} ME(s), ${result.counts.products} product(s), ` +
      `${result.counts.goals} goal(s), ${result.counts.achievements} achievement(s) added this run`
  );
  if (result.printCredentials) {
    console.log(
      `seed: sample business_admin login — ${result.credentials.admin.email} / ` +
        `${result.credentials.admin.password} (dev/demo credential, not for production use)`
    );
    console.log(
      `seed: sample operator login — ${result.credentials.operator.email} / ` +
        `${result.credentials.operator.password} (dev/demo credential, no business scope by default)`
    );
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };
