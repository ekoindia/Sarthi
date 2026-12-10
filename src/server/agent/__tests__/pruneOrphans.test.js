'use strict';

// Verifies the "prune superseded agent/domain modules" track:
//   AC1 — reasoningClient.js / anthropicComposer.js (superseded by reasoning/providers) are gone.
//   AC2 — agent/index.js drops the createReasoningClient facade export, keeps the real surface.
//   AC3 — localComposer.js and validator.js are retained and genuinely wired to a real caller.
//   AC4 — agent/domain/* modules are retained (not deleted) and each is reachable from a real
//         caller (engine.js/planner.js/index.js), matching the "wire in what's genuinely used" clause.
//   AC5 — no dangling reference to the deleted modules/export remains anywhere in src/ or web/.
//   AC6 — the whole-app reachability/build-check guard passes with zero orphans.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const AGENT_DIR = path.join(ROOT, 'src', 'server', 'agent');
const REASONING_DIR = path.join(AGENT_DIR, 'reasoning');
const DOMAIN_DIR = path.join(AGENT_DIR, 'domain');

test('AC1: superseded reasoningClient.js and anthropicComposer.js are deleted', () => {
  assert.equal(fs.existsSync(path.join(REASONING_DIR, 'reasoningClient.js')), false);
  assert.equal(fs.existsSync(path.join(REASONING_DIR, 'anthropicComposer.js')), false);
});

test('AC2: agent/index.js drops the createReasoningClient facade but keeps the real public surface', () => {
  const agentIndex = require('../index');
  assert.equal('createReasoningClient' in agentIndex, false);
  for (const key of [
    'AgentEngine',
    'planGoal',
    'generateDailyExport',
    'assembleDailyPlan',
    'InMemoryDataStore',
    'computeGoalProgress',
    'config',
    'enums',
  ]) {
    assert.ok(key in agentIndex, `expected agent/index.js to still export ${key}`);
  }
});

test('AC3: localComposer.js and validator.js are retained and required by a real, live caller', () => {
  assert.equal(fs.existsSync(path.join(REASONING_DIR, 'localComposer.js')), true);
  assert.equal(fs.existsSync(path.join(REASONING_DIR, 'validator.js')), true);

  const offlineSrc = fs.readFileSync(
    path.join(REASONING_DIR, 'providers', 'offline.js'),
    'utf8'
  );
  assert.match(offlineSrc, /require\(['"]\.\.\/localComposer['"]\)/);

  const plannerSrc = fs.readFileSync(path.join(AGENT_DIR, 'planner.js'), 'utf8');
  assert.match(plannerSrc, /require\(['"]\.\/reasoning\/validator['"]\)/);

  // Both must actually load without throwing (not just textually referenced).
  assert.doesNotThrow(() => require('../reasoning/localComposer'));
  assert.doesNotThrow(() => require('../reasoning/validator'));
});

test('AC4: every agent/domain/* module is retained and reachable from a real caller', () => {
  const domainFiles = fs
    .readdirSync(DOMAIN_DIR)
    .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
  assert.ok(domainFiles.length > 0, 'expected agent/domain/* to still contain modules');

  const callers = [
    fs.readFileSync(path.join(AGENT_DIR, 'engine.js'), 'utf8'),
    fs.readFileSync(path.join(AGENT_DIR, 'planner.js'), 'utf8'),
    fs.readFileSync(path.join(AGENT_DIR, 'index.js'), 'utf8'),
    // slabRules.js's own live caller — the CSP-level focus layer (migrations/0020).
    fs.readFileSync(path.join(AGENT_DIR, 'focusPlanner.js'), 'utf8'),
  ].join('\n');

  for (const file of domainFiles) {
    const name = file.replace(/\.js$/, '');
    const requireRe = new RegExp(`require\\(['"]\\./domain/${name}['"]\\)`);
    assert.match(
      callers,
      requireRe,
      `expected some real caller (engine.js/planner.js/index.js/focusPlanner.js) to require ./domain/${name}`
    );
    // And it must actually load.
    assert.doesNotThrow(() => require(`../domain/${name}`));
  }
});

test('AC5: no leftover reference anywhere to the deleted modules/export', () => {
  const roots = [path.join(ROOT, 'src'), path.join(ROOT, 'web', 'src')];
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
      // Comments referencing the retired modules by name are fine (history); a live
      // require()/import of the deleted files, or a live use of the dropped export, is not.
      if (/require\(['"][^'"]*reasoningClient['"]\)/.test(content)) offenders.push(`${full}: require reasoningClient`);
      if (/require\(['"][^'"]*anthropicComposer['"]\)/.test(content)) offenders.push(`${full}: require anthropicComposer`);
      if (/\.createReasoningClient\b/.test(content)) offenders.push(`${full}: uses .createReasoningClient`);
    }
  };
  for (const r of roots) walk(r);
  assert.deepEqual(offenders, []);
});

test('AC6: whole-app reachability guard (scripts/build-check.js) reports zero orphans', () => {
  const out = execFileSync('node', ['scripts/build-check.js'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /build-check: ok/);
  assert.doesNotMatch(out, /not reachable/);
});
