'use strict';

// Cheap, local "is the Claude Subscription path usable right now" probe
// (docs/llm-provider-architecture.md §2.3/§6.3) — spawns `claude --version` and
// treats a clean exit as "binary present". This is a best-effort presence check for
// the Settings status chip / Test button; it does not itself run reasoning (that is
// the separate provider-adapter track's scope). Result is cached briefly so the
// Settings screen and repeated `configured()` calls stay cheap.

const { spawnSync } = require('node:child_process');

const DEFAULT_TTL_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 3000;

function createClaudeCliProbe(opts = {}) {
  const cliPath = opts.cliPath || process.env.CLAUDE_CLI_PATH || 'claude';
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  let cache = null; // { at, result }

  function probe() {
    const now = Date.now();
    if (cache && now - cache.at < ttlMs) return cache.result;

    let result;
    try {
      // Direct spawn first (no shell) — on a genuinely-missing binary this fails
      // with a real Node ENOENT we can report cleanly. On ENOENT (or EINVAL — see
      // below) we retry via shell:true: on Windows, `claude` is really
      // `claude.cmd`, and a direct CreateProcess call (what spawnSync does
      // without shell:true) never resolves `.cmd`/`.bat` through PATHEXT the way
      // an actual shell invocation would, so a genuinely-installed CLI would
      // otherwise ALSO look like a failure. Gating the retry on "first attempt
      // failed this specific way" keeps a truly-missing binary reporting as
      // not-found (cmd.exe's own "not recognized" text under shell:true doesn't
      // match that), while still finding a real but shim-only-resolvable CLI.
      //
      // Real bug found live 2026-09-04: a BARE name ('claude', no extension,
      // Windows can't find at all via PATH) gives ENOENT — but CLAUDE_CLI_PATH
      // set to a full path already ENDING in `.cmd`/`.bat` gives EINVAL instead
      // (confirmed directly: spawnSync on a real `.cmd` file with no shell:true
      // throws EINVAL, never ENOENT, since Windows CreateProcess can't execute a
      // batch file as a binary at all). Retrying on ENOENT only left that real,
      // explicitly-configured case permanently misreported as "not found."
      let r = spawnSync(cliPath, ['--version'], { timeout: DEFAULT_TIMEOUT_MS, encoding: 'utf8' });
      if (r.error && (r.error.code === 'ENOENT' || r.error.code === 'EINVAL')) {
        // Single command string (no separate `args`) so Node has nothing to
        // unsafely concatenate under shell:true — avoids its DEP0190 warning.
        r = spawnSync(`${cliPath} --version`, { timeout: DEFAULT_TIMEOUT_MS, encoding: 'utf8', shell: true });
      }
      if (r.error) {
        result = { ok: false, detail: r.error.code === 'ENOENT' ? 'claude CLI not found on PATH' : r.error.message };
      } else if (r.status === 0) {
        result = { ok: true, detail: (r.stdout || '').trim() || 'claude CLI available' };
      } else if (/not recognized as an internal or external command|cannot find the (path|file) specified/i.test(r.stderr || r.stdout || '')) {
        // The shell-retry path's own "not found" phrasing (Windows cmd.exe) —
        // same case as a direct ENOENT, just surfaced as text instead of r.error.
        result = { ok: false, detail: 'claude CLI not found on PATH' };
      } else {
        result = { ok: false, detail: (r.stderr || `claude --version exited ${r.status}`).trim() };
      }
    } catch (err) {
      result = { ok: false, detail: err.message };
    }
    cache = { at: now, result };
    return result;
  }

  function reset() {
    cache = null;
  }

  return { probe, reset };
}

module.exports = { createClaudeCliProbe };
