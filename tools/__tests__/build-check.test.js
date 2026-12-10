'use strict';

// Verifies requirement (1): the reachability scan in tools/build-check.js reports
// zero orphaned src/ modules now that the reasoning/providers subsystem's superseded
// agent/domain/* and adapters.js modules have been deleted/rewired.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'tools', 'build-check.js');

function run() {
  try {
    const stdout = execFileSync('node', [SCRIPT], { cwd: ROOT, encoding: 'utf8' });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.status, stdout: err.stdout || '', stderr: err.stderr || '' };
  }
}

test('build-check exits 0 (app composes, no orphans found)', () => {
  const { code, stdout, stderr } = run();
  assert.equal(code, 0, `expected exit 0, got ${code}. stderr:\n${stderr}`);
  assert.match(stdout, /build-check: ok/);
});

test('build-check reports zero unreachable src/ modules', () => {
  const { stdout, stderr } = run();
  const combined = `${stdout}\n${stderr}`;
  assert.doesNotMatch(
    combined,
    /not reachable from src\/server\/index\.js/,
    'build-check flagged orphaned modules; requirement (1) expects zero'
  );
  assert.match(
    stdout,
    /every src\/ module is reachable from the entry/,
    'expected the explicit zero-orphans confirmation message'
  );
});

test('build-check reports zero unreachable apps/web/src UI modules', () => {
  const { stdout, stderr } = run();
  const combined = `${stdout}\n${stderr}`;
  assert.doesNotMatch(
    combined,
    /not reachable from apps\/web\/src\/main\.tsx/,
    'build-check flagged orphaned UI modules; every designed-UI file must be mounted from the web entry'
  );
  assert.match(
    stdout,
    /every apps\/web\/src UI module is reachable from apps\/web\/src\/main\.tsx/,
    'expected the explicit web-reachability confirmation message'
  );
});
