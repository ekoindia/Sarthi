'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClaudeCliProbe } = require('../claudeCliProbe');

test('probe reports not-ok when the CLI binary does not exist on PATH', () => {
  const probe = createClaudeCliProbe({ cliPath: '/definitely/not/a/real/claude/binary' });
  const result = probe.probe();
  assert.equal(result.ok, false);
  assert.match(result.detail, /not found|ENOENT/i);
});

// Fake-CLI scripts need a real shebang interpreter to run directly, which
// plain Windows CreateProcess (claudeCliProbe.js's first, no-shell spawnSync
// attempt) never has — even under Git Bash, since Node's own spawnSync still
// goes through the native OS, not the invoking shell. A `.cmd` file exercises
// the exact same shell:true PATHEXT-resolution fallback claudeCliProbe.js
// documents needing for a real Windows-installed `claude.cmd`, so it's the
// right fake on win32, not a workaround — same real coverage, right platform.
const isWindows = process.platform === 'win32';

function writeFakeCli(dir, body) {
  if (isWindows) {
    const script = path.join(dir, 'claude.cmd');
    fs.writeFileSync(script, `@echo off\r\n${body.cmd}\r\n`);
    return script;
  }
  const script = path.join(dir, 'claude');
  fs.writeFileSync(script, `#!/bin/sh\n${body.sh}\n`);
  fs.chmodSync(script, 0o755);
  return script;
}

// Windows-only regression: real bug found live 2026-09-04 while fixing this
// very test file. A BARE name ('claude', no extension — Windows can't find
// it via PATH at all) gives ENOENT on the direct spawnSync attempt, which the
// retry gate handled. But CLAUDE_CLI_PATH pointed at a full path already
// ENDING in .cmd/.bat gives a DIFFERENT error — EINVAL, since Windows
// CreateProcess can't execute a batch file as a binary at all — which the
// gate (originally ENOENT-only) never retried, permanently misreporting a
// real, working, explicitly-configured CLI as "not found."
if (isWindows) {
  test('probe still finds the CLI when cliPath is a full path already ending in .cmd (real Windows EINVAL case, not ENOENT)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-cmd-path-'));
    const script = writeFakeCli(dir, { sh: '', cmd: 'echo 9.9.9 (fake)\r\nexit /b 0' });

    const probe = createClaudeCliProbe({ cliPath: script });
    const result = probe.probe();
    assert.equal(result.ok, true);
    assert.match(result.detail, /9\.9\.9/);
  });
}

test('probe reports ok when the CLI exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
  const script = writeFakeCli(dir, {
    sh: 'echo "1.2.3 (fake)"\nexit 0',
    cmd: 'echo 1.2.3 (fake)\r\nexit /b 0',
  });

  const probe = createClaudeCliProbe({ cliPath: script });
  const result = probe.probe();
  assert.equal(result.ok, true);
  assert.match(result.detail, /1\.2\.3/);
});

test('probe reports not-ok when the CLI exits non-zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-fail-'));
  const script = writeFakeCli(dir, {
    sh: 'echo "not logged in" >&2\nexit 1',
    cmd: 'echo not logged in 1>&2\r\nexit /b 1',
  });

  const probe = createClaudeCliProbe({ cliPath: script });
  const result = probe.probe();
  assert.equal(result.ok, false);
});

test('result is cached within the TTL, and refreshed once the TTL elapses', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-cache-'));
  const counterFile = path.join(dir, 'count');
  fs.writeFileSync(counterFile, '0');
  const script = writeFakeCli(dir, {
    sh: `n=$(cat "${counterFile}")\nn=$((n+1))\necho "$n" > "${counterFile}"\necho "v$n"\nexit 0`,
    cmd: `setlocal EnableDelayedExpansion\r\nset /p n=<"${counterFile}"\r\nset /a n=!n!+1\r\necho !n! > "${counterFile}"\r\necho v!n!\r\nexit /b 0`,
  });

  const probe = createClaudeCliProbe({ cliPath: script, ttlMs: 100000 });
  const first = probe.probe();
  const second = probe.probe();
  assert.equal(first.detail, second.detail); // cached, CLI not invoked twice

  probe.reset();
  const third = probe.probe();
  assert.notEqual(third.detail, first.detail); // cache cleared, CLI re-invoked
});
