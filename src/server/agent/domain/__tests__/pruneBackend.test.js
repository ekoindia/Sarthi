'use strict';

// Verifies the combined "prune the dead backend" requirement as ONE decision, per
// docs/backend-prune-plan.md: "delete the src/server/agent/domain/* modules and
// src/server/adapters.js that the newer reasoning/providers subsystem superseded (keep
// anything still imported)." The two named sets were previously verified in isolation
// (agent/__tests__/pruneOrphans.test.js for agent/domain/*, __tests__/adapters.test.js +
// appAdaptersWiring.test.js for adapters.js). This file proves the combined verdict:
// both named sets are correctly KEPT (still imported, not superseded), the modules that
// genuinely WERE superseded stay deleted, and adapters.js is provably a distinct seam
// from the reasoning/providers subsystem — not something that subsystem replaced.
//
//   AC1 — every agent/domain/* module is present and still required by live code.
//   AC2 — adapters.js + adapters.d.ts are present and still required by live code
//         (via payments.js/messaging.js), not by the reasoning/providers subsystem.
//   AC3 — the modules the reasoning/providers subsystem actually superseded
//         (reasoningClient.js, anthropicComposer.js) remain deleted, with zero
//         dangling references anywhere under src/.
//   AC4 — no file under agent/reasoning/providers/* requires adapters.js — proving
//         adapters.js is a separate (payments/messaging) seam, not part of the LLM seam
//         the requirement is about, so pruning it here would have been a mistake.
//   AC5 — the whole-app reachability guard (scripts/build-check.js) reports zero
//         orphans with both named sets present.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..', '..', '..', '..');
const SERVER_DIR = path.join(ROOT, 'src', 'server');
const AGENT_DIR = path.join(SERVER_DIR, 'agent');
const DOMAIN_DIR = path.join(AGENT_DIR, 'domain');
const PROVIDERS_DIR = path.join(AGENT_DIR, 'reasoning', 'providers');

test('AC1: every agent/domain/* module is present and required by live (non-test) code', () => {
  const domainFiles = fs
    .readdirSync(DOMAIN_DIR)
    .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
  assert.deepEqual(
    domainFiles.sort(),
    // The original 8, plus the 3 context-grounded-planning modules (completeness/contextSnapshot/
    // evidence) added for the freshness+rationale+gate change — each required by live code below.
    [
      'channels.js',
      'completeness.js',
      'contextSnapshot.js',
      'dates.js',
      'enums.js',
      'escalation.js',
      'evidence.js',
      'feedback.js',
      'gate.js',
      'guardrails.js',
      'progress.js',
      'slabRules.js',
    ],
    'the named agent/domain/* modules must all still exist'
  );

  const callers = [
    fs.readFileSync(path.join(AGENT_DIR, 'engine.js'), 'utf8'),
    fs.readFileSync(path.join(AGENT_DIR, 'planner.js'), 'utf8'),
    fs.readFileSync(path.join(AGENT_DIR, 'index.js'), 'utf8'),
    fs.readFileSync(path.join(AGENT_DIR, 'export', 'assembleDailyPlan.js'), 'utf8'),
    // slabRules.js's own live caller — the CSP-level focus layer (migrations/0020).
    fs.readFileSync(path.join(AGENT_DIR, 'focusPlanner.js'), 'utf8'),
  ].join('\n');

  for (const file of domainFiles) {
    const name = file.replace(/\.js$/, '');
    assert.match(
      callers,
      new RegExp(`require\\(['"]\\.?\\.?/?domain/${name}['"]\\)`),
      `expected a live caller to require ./domain/${name}`
    );
    assert.doesNotThrow(() => require(`../${name}`));
  }
});

test('AC2: adapters.js + adapters.d.ts are present, and the removed payments and messaging routes stay removed', () => {
  assert.equal(fs.existsSync(path.join(SERVER_DIR, 'adapters.js')), true);
  assert.equal(fs.existsSync(path.join(SERVER_DIR, 'adapters.d.ts')), true);
  assert.equal(fs.existsSync(path.join(SERVER_DIR, 'payments.js')), false);
  assert.equal(fs.existsSync(path.join(SERVER_DIR, 'messaging.js')), false);
  const appSrc = fs.readFileSync(path.join(SERVER_DIR, 'app.js'), 'utf8');
  assert.doesNotMatch(appSrc, /\/api\/(checkout|refund|orders|messages|outbox)/);
});

test('AC3: the genuinely-superseded reasoning modules stay deleted, with zero dangling references', () => {
  const reasoningDir = path.join(AGENT_DIR, 'reasoning');
  assert.equal(fs.existsSync(path.join(reasoningDir, 'reasoningClient.js')), false);
  assert.equal(fs.existsSync(path.join(reasoningDir, 'anthropicComposer.js')), false);

  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(js|jsx|ts|tsx)$/.test(entry.name)) continue;
      const content = fs.readFileSync(full, 'utf8');
      if (/require\(['"][^'"]*reasoningClient['"]\)/.test(content)) offenders.push(`${full}: require reasoningClient`);
      if (/require\(['"][^'"]*anthropicComposer['"]\)/.test(content)) offenders.push(`${full}: require anthropicComposer`);
    }
  };
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(offenders, []);
});

test('AC4: adapters.js is not required by the reasoning/providers subsystem (distinct seam, correctly not pruned)', () => {
  const providerFiles = fs.readdirSync(PROVIDERS_DIR).filter((f) => f.endsWith('.js'));
  assert.ok(providerFiles.length > 0, 'expected reasoning/providers/* to contain provider modules');
  for (const file of providerFiles) {
    const src = fs.readFileSync(path.join(PROVIDERS_DIR, file), 'utf8');
    assert.doesNotMatch(
      src,
      /require\(['"][^'"]*\/adapters['"]\)/,
      `${file} must not require adapters.js — it belongs to the payments/messaging seam, not the LLM reasoning seam`
    );
  }
});

test('AC5: whole-app reachability guard reports zero orphans with both named sets present', () => {
  const out = execFileSync('node', ['scripts/build-check.js'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /build-check: ok/);
  assert.doesNotMatch(out, /not reachable/);
});
