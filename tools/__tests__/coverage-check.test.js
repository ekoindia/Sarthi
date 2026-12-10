'use strict';

// Verifies requirement (2): the requirements-coverage check computes a real,
// re-derivable number (not skipped, not hand-quoted) from docs/specs/functional-spec.md +
// docs/product/tracks/*/test-report.md.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'tools', 'coverage-check.js');

const {
  verdictSpans,
  isCleanPass,
  hasFail,
  resolveEvidence,
  loadUniverse,
} = require('../coverage-check.js');

// --- Unit tests: pure parsing/merge logic, exercised against synthetic fixtures. -------

test('verdictSpans extracts only bold spans that look like a verdict', () => {
  const line = '| §4.7 AC1 | some text | **PASS** | not-bold-PASS | **note (unrelated)** |';
  assert.deepEqual(verdictSpans(line), ['PASS']);
});

test('verdictSpans returns nothing for rows with no verdict-shaped bold span', () => {
  const line = '| §4.7 AC1 | some text | **see below** |';
  assert.deepEqual(verdictSpans(line), []);
});

test('isCleanPass is true only when every span is a bare PASS', () => {
  assert.equal(isCleanPass(['PASS']), true);
  assert.equal(isCleanPass(['PASS', 'PASS']), true);
  assert.equal(isCleanPass(['PASS (half)', 'N/A (half)']), false);
  assert.equal(isCleanPass(['FAIL']), false);
  assert.equal(isCleanPass([]), false);
});

test('hasFail is true if any span mentions FAIL', () => {
  assert.equal(hasFail(['PASS', 'FAIL (regression)']), true);
  assert.equal(hasFail(['PASS', 'N/A']), false);
});

test('resolveEvidence: an explicit FAIL anywhere beats a PASS elsewhere for the same criterion', () => {
  const rows = new Map([
    [
      '10#CC1',
      [
        { cleanPass: true, isFail: false, spans: ['PASS'], track: 'track-a', line: 5 },
        { cleanPass: false, isFail: true, spans: ['FAIL'], track: 'track-b', line: 9 },
      ],
    ],
  ]);
  const resolved = resolveEvidence(rows);
  assert.equal(resolved.get('10#CC1').covered, false);
});

test('resolveEvidence: a clean PASS with no FAIL anywhere counts as covered', () => {
  const rows = new Map([
    [
      '4.7#AC1',
      [{ cleanPass: true, isFail: false, spans: ['PASS'], track: 'track-a', line: 5 }],
    ],
  ]);
  assert.equal(resolveEvidence(rows).get('4.7#AC1').covered, true);
});

test('resolveEvidence: a mixed/partial verdict alone does not count as covered', () => {
  const rows = new Map([
    [
      '4.7#AC1',
      [
        {
          cleanPass: false,
          isFail: false,
          spans: ['PASS (half)', 'N/A (half)'],
          track: 'track-a',
          line: 5,
        },
      ],
    ],
  ]);
  assert.equal(resolveEvidence(rows).get('4.7#AC1').covered, false);
});

test('loadUniverse parses real docs/specs/functional-spec.md into a non-empty AC/CC map keyed by section', () => {
  const universe = loadUniverse();
  assert.ok(universe.size > 0, 'expected at least one criterion parsed');
  // §1.6 Acceptance criteria (Businesses) is known to start at AC1 in the spec.
  assert.ok(universe.has('1.6#AC1'), 'expected §1.6 AC1 to be present in the universe');
  const ac1 = universe.get('1.6#AC1');
  assert.equal(ac1.section, '1.6');
  assert.equal(ac1.type, 'AC');
  assert.match(ac1.text, /Platform Operator/);
});

// --- Integration test: run the real script end-to-end and check the printed number. ----

function run() {
  return execFileSync('node', [SCRIPT], { cwd: ROOT, encoding: 'utf8' });
}

test('coverage-check runs cleanly and prints a real, internally-consistent coverage number', () => {
  const stdout = run();

  assert.match(stdout, /coverage-check: ok/, 'script did not report a clean completion');

  const universeMatch = stdout.match(/universe\s*:\s*(\d+) numbered AC\/CC criteria/);
  const coveredMatch = stdout.match(/covered\s*:\s*(\d+)/);
  const pctMatch = stdout.match(/coverage\s*:\s*([\d.]+)% \((\d+)\/(\d+)\)/);

  assert.ok(universeMatch, 'expected a "universe : N" line');
  assert.ok(coveredMatch, 'expected a "covered  : N" line');
  assert.ok(pctMatch, 'expected a "coverage : X% (Y/Z)" summary line');

  const total = Number(universeMatch[1]);
  const covered = Number(coveredMatch[1]);
  const [, pct, pctCovered, pctTotal] = pctMatch;

  assert.ok(total > 0, 'requirements universe must be non-empty for a real coverage number');
  assert.ok(covered >= 0 && covered <= total, 'covered count must be within [0, total]');
  assert.equal(Number(pctCovered), covered);
  assert.equal(Number(pctTotal), total);

  const expectedPct = Math.round((covered / total) * 1000) / 10;
  assert.equal(Number(pct), expectedPct, 'printed percentage must match covered/total');
});

test('coverage-check is deterministic across re-runs (no transient-error flakiness)', () => {
  const first = run();
  const second = run();
  assert.equal(first, second, 'two consecutive runs against the same repo state must agree');
});
